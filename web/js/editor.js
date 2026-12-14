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
    this.wrapEnabled = true;
    this.lineTops = [0];
    this._gutterRaf = null;
    this._gutterTimer = null;
    this._lastMeasuredWidth = 0;
    this._renderShell();
  }

  _renderShell() {
    this.container.innerHTML = `
      <div class="source-toolbar">
        <div class="source-status">
          <span class="source-dirty-dot" hidden>● 未保存</span>
          <span class="source-cursor-pos">行 1, 列 1</span>
        </div>
        <div class="source-actions">
          <button class="btn btn-sm btn-ghost active" data-act="toggle-wrap" title="开启/关闭超长行自动换行">自动换行</button>
          <button class="btn btn-sm btn-ghost" data-act="annotate-sel" title="为当前选中的源码行创建批注">批注选中源码</button>
          <button class="btn btn-sm btn-primary" data-act="save" title="保存修改 (Ctrl+S)">保存 (Ctrl+S)</button>
        </div>
      </div>
      <div class="source-body">
        <div class="source-gutter" aria-hidden="true"></div>
        <div class="source-editor-wrap">
          <div class="source-mirror" aria-hidden="true"></div>
          <textarea class="source-textarea is-wrapped" spellcheck="false" wrap="soft"></textarea>
        </div>
      </div>
    `;

    this.dirtyDot = this.container.querySelector('.source-dirty-dot');
    this.cursorPosEl = this.container.querySelector('.source-cursor-pos');
    this.gutter = this.container.querySelector('.source-gutter');
    this.mirror = this.container.querySelector('.source-mirror');
    this.textarea = this.container.querySelector('.source-textarea');
    this.wrapBtn = this.container.querySelector('[data-act="toggle-wrap"]');
    this.saveBtn = this.container.querySelector('[data-act="save"]');
    this.annBtn = this.container.querySelector('[data-act="annotate-sel"]');

    this.textarea.addEventListener('scroll', () => {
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

    this.textarea.addEventListener('dblclick', () => {
      if (!this.onDoubleClickLine) return;
      const pos = this.textarea.selectionStart || 0;
      const lineNo = this.textarea.value.slice(0, pos).split('\n').length;
      this.onDoubleClickLine(lineNo);
    });

    this.textarea.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (this.onSave) this.onSave(this.textarea.value);
      }
      // Tab inserts 2 spaces
      if (e.key === 'Tab') {
        e.preventDefault();
        const start = this.textarea.selectionStart;
        const end = this.textarea.selectionEnd;
        const val = this.textarea.value;
        this.textarea.value = val.slice(0, start) + '  ' + val.slice(end);
        this.textarea.selectionStart = this.textarea.selectionEnd = start + 2;
        this._updateDirty();
        this._scheduleGutterRender();
      }
    });

    this.wrapBtn.addEventListener('click', () => {
      this.setWrap(!this.wrapEnabled);
    });

    this.saveBtn.addEventListener('click', () => {
      if (this.onSave) this.onSave(this.textarea.value);
    });

    this.annBtn.addEventListener('click', () => {
      this._triggerSourceAnnotation();
    });

    // Debounced ResizeObserver avoids rebuilding gutter 60 times/sec while dragging panes
    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(() => {
        if (!this.wrapEnabled) return;
        const w = this.textarea.clientWidth;
        if (w > 40 && Math.abs(w - this._lastMeasuredWidth) >= 2) {
          this._scheduleGutterRender(140);
        }
      });
      this._resizeObserver.observe(this.textarea);
    }
  }

  setWrap(enabled) {
    this.wrapEnabled = Boolean(enabled);
    this.textarea.setAttribute('wrap', this.wrapEnabled ? 'soft' : 'off');
    this.textarea.classList.toggle('is-wrapped', this.wrapEnabled);
    this.wrapBtn.classList.toggle('active', this.wrapEnabled);
    this._scheduleGutterRender();
  }

  setContent(text, annotations = []) {
    const norm = normalizeEol(text);
    this.textarea.value = norm;
    // Read back from textarea.value so originalContent matches any browser-normalized line endings 1-to-1
    this.originalContent = this.textarea.value;
    this.setAnnotations(annotations);
    this._updateDirty();
  }

  getContent() {
    return this.textarea.value;
  }

  isDirty() {
    return normalizeEol(this.textarea.value) !== normalizeEol(this.originalContent);
  }

  markSaved(newContent) {
    this.originalContent = newContent !== undefined ? normalizeEol(newContent) : this.textarea.value;
    this._updateDirty();
  }

  setAnnotations(annotations = []) {
    this.annotatedLines = new Set();
    for (const a of annotations) {
      if (a.anchorStatus === 'orphaned') continue;
      const sl = Number(a.anchor?.startLine);
      if (sl > 0) this.annotatedLines.add(sl);
    }
    this._scheduleGutterRender();
  }

  _updateDirty() {
    const dirty = this.isDirty();
    this.dirtyDot.hidden = !dirty;
    this.saveBtn.disabled = !dirty;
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
    if (this.wrapEnabled && taWidth > 40) {
      this._lastMeasuredWidth = taWidth;
      // Measure exact wrapped height of each logical line in one single layout pass
      this.mirror.style.width = `${taWidth}px`;
      this.mirror.innerHTML = lines
        .map((ln) => `<div class="mirror-line">${ln.length ? escapeHtml(ln) : '\u00a0'}</div>`)
        .join('');
      const children = this.mirror.children;
      let acc = 0;
      for (let i = 0; i < lines.length; i++) {
        const h = children[i] ? Math.max(lineHeight, children[i].offsetHeight) : lineHeight;
        heights[i] = h;
        tops[i] = acc;
        acc += h;
      }
      // Clear mirror DOM after measurement to keep DOM light
      this.mirror.innerHTML = '';
    } else {
      this._lastMeasuredWidth = taWidth;
      let acc = 0;
      for (let i = 0; i < lines.length; i++) {
        heights[i] = lineHeight;
        tops[i] = acc;
        acc += lineHeight;
      }
    }

    this.lineTops = tops;

    const parts = [];
    for (let i = 0; i < lines.length; i++) {
      const lineNo = i + 1;
      const hasAnn = this.annotatedLines.has(lineNo);
      parts.push(
        `<div class="gutter-line${hasAnn ? ' has-ann' : ''}" data-line="${lineNo}" style="height:${heights[i]}px">${lineNo}</div>`
      );
    }
    this.gutter.innerHTML = parts.join('');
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
    const lineEnd = offset + (lines[target - 1]?.length || 0);
    this.textarea.focus();
    this.textarea.setSelectionRange(offset, lineEnd);

    const lineHeight = parseFloat(getComputedStyle(this.textarea).lineHeight) || 21;
    const targetTop = this.lineTops[target - 1] ?? (target - 1) * lineHeight;
    const halfView = Math.max(lineHeight * 4, Math.floor((this.textarea.clientHeight || 300) * 0.35));
    const scrollTarget = Math.max(0, targetTop - halfView);
    this.textarea.scrollTop = scrollTarget;
    this.gutter.scrollTop = scrollTarget;
    this.cursorPosEl.textContent = `行 ${target}, 列 1`;

    // Flash target line number in gutter for instant visual confirmation
    const gLine = this.gutter.querySelector(`.gutter-line[data-line="${target}"]`);
    if (gLine) {
      gLine.classList.remove('is-jump-flash');
      void gLine.offsetWidth;
      gLine.classList.add('is-jump-flash');
      setTimeout(() => gLine.classList.remove('is-jump-flash'), 1200);
    }
  }

  _triggerSourceAnnotation() {
    const val = this.textarea.value;
    let start = this.textarea.selectionStart || 0;
    let end = this.textarea.selectionEnd || start;
    // If nothing selected, select current line
    if (start === end) {
      start = val.lastIndexOf('\n', start - 1) + 1;
      end = val.indexOf('\n', end);
      if (end === -1) end = val.length;
    }
    const exactTeX = val.slice(start, end).trim();
    if (!exactTeX) return;

    const startLine = val.slice(0, start).split('\n').length;
    const endLine = val.slice(0, Math.max(start, end - 1)).split('\n').length;
    const prefix = val.slice(Math.max(0, start - 60), start);
    const suffix = val.slice(end, Math.min(val.length, end + 60));

    if (this.onAnnotateSelection) {
      this.onAnnotateSelection({
        anchorType: 'source',
        anchor: {
          startLine,
          endLine,
          startOffset: start,
          endOffset: end,
          exactTeX,
          exactText: exactTeX.slice(0, 220),
          prefix,
          suffix,
          contextEnv: 'source',
          nearestLabel: '',
          section: '',
        },
      });
    }
  }
}
