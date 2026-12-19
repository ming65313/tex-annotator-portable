import {sourceHit,flashSourceText} from './position.js';
/**
 * Lightweight TeX Source Editor with Soft-Wrap (default ON),
 * Wrapped-Line-Accurate Line Numbers (via Mirror + ResizeObserver),
 * Dirty State, Jump-to-Line, Annotated Line Indicators, and Selection-to-Annotate.
 */

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Normalize CRLF/CR to LF to match HTML <textarea>.value normalization per spec. */
function normalizeEol(text) {
  return String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export class TexSourceEditor {
  constructor(containerEl, { onSave, onChange, onAnnotateSelection, onDoubleClickLine }) {
    this.container = containerEl;
    this.onSave = onSave;
    this.onChange = onChange;
    this.onAnnotateSelection = onAnnotateSelection;
    this.onDoubleClickLine = onDoubleClickLine;
    this.originalContent = '';
    this.annotatedLines = new Set();
    this.lineTops = [0];
    this._gutterRaf = null;
    this._gutterTimer = null;
    this._lastMeasuredWidth = 0;
    this._renderShell();
  }

  _renderShell() {
    this.container.innerHTML = `
      <div class="source-body">
        <div class="source-gutter" aria-hidden="true"></div>
        <div class="source-editor-wrap">
          <div class="source-mirror" aria-hidden="true"></div>
          <textarea class="source-textarea is-wrapped" spellcheck="false" wrap="soft"></textarea>
        </div>
      </div>
    `;

    this.dirtyDot = document.querySelector('.source-dirty-dot');
    this.cursorPosEl = document.querySelector('.source-cursor-pos');
    this.gutter = this.container.querySelector('.source-gutter');
    this.mirror = this.container.querySelector('.source-mirror');
    this.textarea = this.container.querySelector('.source-textarea');
    this.saveBtn = document.querySelector('[data-act="save"]');

    const ta = this.textarea;
    ta.addEventListener('input', () => this._clearJump());
    ta.addEventListener('scroll', () => {
      if (this._flashLabel && ta.scrollTop !== this._flashTop) this._clearLineFlash();
      if (ta._pulseTop != null && (ta.scrollTop !== ta._pulseTop || ta.scrollLeft !== ta._pulseLeft)) this._clearTextFlash();
      this.gutter.scrollTop = this.textarea.scrollTop;
    });

    this.textarea.addEventListener('input', () => {
      this._updateDirty();
      this._scheduleGutterRender(180);
      if (this.onChange) this.onChange(this.textarea.value);
    });

    const updateCursor = () => {
      const pos = this.textarea.selectionStart || 0;
      const before = this.textarea.value.slice(0, pos);
      const lines = before.split('\n');
      this.cursorPosEl.textContent = `行 ${lines.length}, 列 ${lines[lines.length - 1].length + 1}`;
    };
    this.textarea.addEventListener('keyup', updateCursor);
    this.textarea.addEventListener('click', updateCursor);

    this.textarea.addEventListener('dblclick', (event) => {
      const pos=sourceHit(this.textarea,event);
      const lineNo=this.textarea.value.slice(0,pos).split('\n').length;
      this.onDoubleClickLine?.(lineNo,pos);
    });

    this.textarea.addEventListener('keydown', (e) => {
      // Tab inserts 2 spaces
      if (e.key === 'Tab') {
        e.preventDefault();
        const start = this.textarea.selectionStart;
        const end = this.textarea.selectionEnd;
        const val = this.textarea.value;
        this.textarea.value = val.slice(0, start) + '  ' + val.slice(end);
        this.textarea.selectionStart = this.textarea.selectionEnd = start + 2;
        this.textarea.dispatchEvent(new Event('input', {bubbles:true}));
      }
    });

    this.saveBtn.addEventListener('click', () => {
      if (this.onSave) this.onSave(this.textarea.value);
    });

    // Debounced ResizeObserver avoids rebuilding gutter 60 times/sec while dragging panes
    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(() => {
        const w = this.textarea.clientWidth;
        if (w > 40 && w !== this._lastMeasuredWidth) {
          this._clearJump();
          this._scheduleGutterRender(140);
        }
      });
      this._resizeObserver.observe(this.textarea);
    }
  }

  setContent(text, annotations = []) {
    this._clearJump();
    const norm = normalizeEol(text);
    this.textarea.value = norm;
    this.cursorPosEl.textContent = '行 1, 列 1';
    // Read back from textarea.value so originalContent matches any browser-normalized line endings 1-to-1
    this.originalContent = this.textarea.value;
    this.setAnnotations(annotations);
    this._scheduleGutterRender();
    this._updateDirty();
  }

  getContent() {
    return this.textarea.value;
  }

  isDirty() {
    return this.textarea.value !== this.originalContent;
  }

  markSaved(newContent) {
    this.originalContent = newContent !== undefined ? normalizeEol(newContent) : this.textarea.value;
    this._updateDirty();
  }

  setAnnotations(annotations = []) {
    const next = new Set();
    for (const a of annotations) {
      if (a.anchorStatus === 'orphaned') continue;
      const sl = Number(a.anchor?.startLine);
      if (sl > 0) next.add(sl);
    }
    if (next.size === this.annotatedLines.size && [...next].every(n => this.annotatedLines.has(n))) return;
    this.annotatedLines = next;
    this._scheduleGutterRender();
  }

  _updateDirty() {
    const dirty = this.isDirty();
    this.dirtyDot.hidden = !dirty;
    this.saveBtn.disabled = !dirty || !!this.saving;
    const status=this.saving?'saving':dirty?'dirty':'saved';
    if(this.saveBtn.dataset.status!==status){
      this.saveBtn.dataset.status=status;
      this.saveBtn.querySelector('span').textContent=this.saving?'保存中':dirty?'保存':'已保存';
      this.saveBtn.title=this.saving?'正在保存':dirty?'保存当前文件 (Ctrl+S)':'所有修改已保存 (Ctrl+S)';
    }
  }

  _scheduleGutterRender(delayMs = 0) {
    if (this._gutterTimer) {
      clearTimeout(this._gutterTimer);
      this._gutterTimer = null;
    }
    if (this._gutterRaf) {
      cancelAnimationFrame(this._gutterRaf);
      this._gutterRaf = null;
    }
    const run = () => {
      this._gutterRaf = requestAnimationFrame(() => {
        this._gutterRaf = null;
        this._renderGutter();
      });
    };
    if (delayMs > 0) {
      this._gutterTimer = setTimeout(() => {
        this._gutterTimer = null;
        run();
      }, delayMs);
    } else {
      run();
    }
  }

  _renderGutter() {
    // Skip expensive mirror measurement when source editor is hidden (e.g. Render-only mode)
    if (this.container.offsetParent === null) return;
    const lines = this.textarea.value.split('\n');
    const lineHeight = parseFloat(getComputedStyle(this.textarea).lineHeight) || 21;
    const heights = new Array(lines.length);
    const tops = new Array(lines.length);

    const taWidth = this.textarea.clientWidth;
    if (taWidth > 40) {
      // Keep only this document's line heights. Width changes invalidate wrapping.
      const cache = this._lastMeasuredWidth === taWidth && this._lineHeight === lineHeight
        ? this._measured : null;
      const measured = new Map(), missing = [];
      for (const line of lines) {
        if (!line || measured.has(line)) continue;
        const height = cache?.get(line);
        measured.set(line, height);
        if (height === undefined) missing.push(line);
      }
      if (missing.length) {
        this.mirror.style.width = taWidth + 'px';
        this.mirror.innerHTML = missing.map(line =>
          '<div class="mirror-line">' + escapeHtml(line) + '</div>').join('');
        let child = this.mirror.firstElementChild;
        for (const line of missing) {
          measured.set(line, Math.max(lineHeight, child.offsetHeight));
          child = child.nextElementSibling;
        }
        this.mirror.replaceChildren();
      }
      this._lastMeasuredWidth = taWidth;
      this._lineHeight = lineHeight;
      this._measured = measured;
      let acc = 0;
      for (let i = 0; i < lines.length; i++) {
        const h = measured.get(lines[i]) ?? lineHeight;
        heights[i] = h;
        tops[i] = acc;
        acc += h;
      }
    } else {
      this._measured = null;
      this._lastMeasuredWidth = taWidth;
      let acc = 0;
      for (let i = 0; i < lines.length; i++) {
        heights[i] = lineHeight;
        tops[i] = acc;
        acc += lineHeight;
      }
    }

    this.lineTops = tops;

    // Resizing keeps line numbers intact. Update only changed rows.
    const reuse = this.gutter.childElementCount === lines.length;
    const parts = [];
    let row = this.gutter.firstElementChild;
    for (let i = 0; i < lines.length; i++) {
      const lineNo = i + 1;
      const hasAnn = this.annotatedLines.has(lineNo);
      if (reuse) {
        if (this._lineHeights?.[i] !== heights[i]) row.style.height = heights[i] + 'px';
        row.classList.toggle('has-ann', hasAnn);
        row = row.nextElementSibling;
        continue;
      }
      parts.push(
        `<div class="gutter-line${hasAnn ? ' has-ann' : ''}" data-line="${lineNo}" style="height:${heights[i]}px"><span>${lineNo}</span></div>`
      );
    }
    this._lineHeights = heights;
    if (!reuse) this.gutter.innerHTML = parts.join('');
    this.gutter.scrollTop = this.textarea.scrollTop;
  }

  jumpToLine(lineNo) {
    // Ensure wrapped heights are up-to-date (especially right after switching into split/source mode)
    this._renderGutter();

    const lines = this.textarea.value.split('\n');
    const target = Math.max(1, Math.min(lines.length, Number(lineNo) || 1));
    let offset = 0;
    for (let i = 0; i < target - 1; i++) {
      offset += lines[i].length + 1;
    }
    this.textarea.focus({preventScroll:true});
    this.textarea.setSelectionRange(offset, offset);

    const lineHeight = parseFloat(getComputedStyle(this.textarea).lineHeight) || 21;
    const targetTop = this.lineTops[target - 1] ?? (target - 1) * lineHeight;
    const halfView = Math.max(lineHeight * 4, Math.floor((this.textarea.clientHeight || 300) * 0.35));
    const scrollTarget = Math.max(0, targetTop - halfView);
    this.textarea.scrollTop = scrollTarget;
    this.gutter.scrollTop = scrollTarget;
    this.cursorPosEl.textContent = `行 ${target}, 列 1`;

    this.flashLine(target);
    flashSourceText(this.textarea, offset, offset + lines[target - 1].length);
  }

  _clearTextFlash() {
    const ta = this.textarea;
    if (ta._pulseTop == null) return;
    ta.parentElement.querySelectorAll('.jump-pulse').forEach(mark => mark.remove());
    ta._pulseTop = ta._pulseLeft = null;
  }

  _clearLineFlash() {
    clearTimeout(this._flashTimer);
    this._flashLabel?.classList.remove('is-jump-flash');
    this._flashLabel = null;
  }

  _clearJump() {
    this._clearLineFlash();
    this._clearTextFlash();
  }

  flashLine(lineNo) {
    this._clearJump();
    if (this.gutter.childElementCount !== this.textarea.value.split('\n').length) {
      cancelAnimationFrame(this._gutterRaf);
      this._gutterRaf = null;
      this._renderGutter();
    }
    const label = this.gutter.children[lineNo - 1]?.firstElementChild;
    if (!label) return;
    this._flashLabel = label;
    this._flashTop = this.textarea.scrollTop;
    label.classList.add('is-jump-flash');
    this._flashTimer = setTimeout(() => this._clearLineFlash(), 1200);
  }
}
