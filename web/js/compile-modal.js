/**
 * LaTeX Compile & Clean Auxiliary Files Modal
 * - Covers common recipes: Auto, XeLaTeX, pdfLaTeX, LuaLaTeX, +BibTeX/+Biber, latexmk
 * - Clickable error/warning diagnostics jump straight to the exact source line
 * - Preview generated PDF in browser or system PDF viewer
 * - Safe auxiliary file preview & one-click cleanup (never touches .tex/.pdf/.bib/.json)
 */

import { api } from './api.js';
import { escapeHtml } from './tex-parser.js';

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export class CompileModal {
  constructor(rootEl, { onJumpLine, onToast }) {
    this.root = rootEl;
    this.onJumpLine = onJumpLine;
    this.onToast = onToast;
    this.recipes = [];
    this.currentFile = '';
    this.pdfRelPath = '';
    this.recommendedRecipe = 'xelatex';
    this.selectedRecipe = 'auto';
    this.isCompiling = false;
    this._render();
  }

  _render() {
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <div class="modal-backdrop" id="compile-backdrop" hidden>
        <div class="modal-dialog compile-dialog" role="dialog" aria-modal="true">
          <div class="modal-head">
            <h3>编译 LaTeX 与清除辅助文件</h3>
            <button class="icon-btn" id="compile-close" title="关闭">×</button>
          </div>

          <div class="compile-body">
            <!-- Section 1: Compile -->
            <section class="compile-section">
              <div class="compile-row">
                <label class="compile-label" for="compile-recipe">编译方式：</label>
                <select id="compile-recipe" class="select-sm compile-select"></select>
                <label class="chk-label" title="打开子文件时自动编译所属主入口 .tex">
                  <input type="checkbox" id="compile-use-main" checked /> 编译项目主文件
                </label>
              </div>
              <div class="compile-actions-row">
                <button class="btn btn-sm btn-primary" id="btn-run-compile">▶ 开始编译</button>
                <button class="btn btn-sm btn-ghost" id="btn-view-pdf" disabled>在浏览器预览 PDF</button>
                <button class="btn btn-sm btn-ghost" id="btn-open-pdf-sys" disabled>系统默认阅读器打开 PDF</button>
                <span id="compile-status-text" class="compile-status-text"></span>
              </div>

              <div id="compile-diags" class="compile-diags" hidden></div>

              <details id="compile-log-details" class="compile-log-details">
                <summary>展开查看完整编译日志</summary>
                <pre id="compile-log-pre" class="compile-log-pre">尚未执行编译。</pre>
              </details>
            </section>

            <!-- Section 2: Clean Aux Files -->
            <section class="compile-section aux-section">
              <div class="aux-head">
                <div class="aux-title-wrap">
                  <strong>清除辅助文件</strong>
                  <span class="aux-safe-hint">仅清理 .aux / .log / .out / .toc / .bbl / .synctex.gz 等临时文件，绝不删除 .tex / .pdf / .bib / 批注</span>
                </div>
                <div class="aux-controls">
                  <select id="aux-scope" class="select-sm">
                    <option value="stem">仅当前论文同名辅助文件</option>
                    <option value="dir">当前文件夹内全部辅助文件</option>
                  </select>
                  <button class="btn btn-sm btn-ghost" id="btn-clean-aux">清除辅助文件</button>
                </div>
              </div>
              <div id="aux-list-preview" class="aux-list-preview">正在扫描辅助文件...</div>
            </section>
          </div>

          <div class="modal-foot">
            <span class="export-meta" id="compile-target-hint"></span>
            <button class="btn btn-sm btn-ghost" id="compile-done">关闭</button>
          </div>
        </div>
      </div>
    `;
    this.root.appendChild(wrap);

    this.backdrop = wrap.querySelector('#compile-backdrop');
    this.recipeSel = wrap.querySelector('#compile-recipe');
    this.useMainChk = wrap.querySelector('#compile-use-main');
    this.runBtn = wrap.querySelector('#btn-run-compile');
    this.viewPdfBtn = wrap.querySelector('#btn-view-pdf');
    this.openPdfSysBtn = wrap.querySelector('#btn-open-pdf-sys');
    this.statusText = wrap.querySelector('#compile-status-text');
    this.diagsEl = wrap.querySelector('#compile-diags');
    this.logDetails = wrap.querySelector('#compile-log-details');
    this.logPre = wrap.querySelector('#compile-log-pre');
    this.auxScopeSel = wrap.querySelector('#aux-scope');
    this.cleanAuxBtn = wrap.querySelector('#btn-clean-aux');
    this.auxPreviewEl = wrap.querySelector('#aux-list-preview');
    this.targetHintEl = wrap.querySelector('#compile-target-hint');

    const close = () => this.close();
    wrap.querySelector('#compile-close').addEventListener('click', close);
    wrap.querySelector('#compile-done').addEventListener('click', close);
    this.backdrop.addEventListener('click', (e) => {
      if (e.target === this.backdrop) close();
    });

    this.recipeSel.addEventListener('change', () => {
      this.selectedRecipe = this.recipeSel.value;
      api.updatePrefs({ compileRecipe: this.selectedRecipe }).catch(() => {});
    });

    this.runBtn.addEventListener('click', () => this._runCompile());

    this.viewPdfBtn.addEventListener('click', () => {
      if (!this.pdfRelPath) return;
      window.open(`/api/pdf?path=${encodeURIComponent(this.pdfRelPath)}`, '_blank', 'noopener');
    });

    this.openPdfSysBtn.addEventListener('click', async () => {
      if (!this.pdfRelPath) return;
      try {
        await api.openPdfExternal(this.pdfRelPath);
      } catch (err) {
        this.onToast?.(`打开 PDF 失败：${err.message}`, 'error');
      }
    });

    this.auxScopeSel.addEventListener('change', () => this._refreshAux());
    this.cleanAuxBtn.addEventListener('click', () => this._cleanAux());
  }

  setRecipes(recipes, savedRecipe = 'auto') {
    this.recipes = recipes || [];
    this.selectedRecipe = savedRecipe || 'auto';
    this._populateRecipes();
  }

  _populateRecipes() {
    const rec = this.recommendedRecipe || 'xelatex';
    this.recipeSel.innerHTML = this.recipes
      .map((r) => {
        const label =
          r.id === 'auto'
            ? `智能推荐（当前推荐：${rec}）`
            : r.available
            ? r.label
            : `${r.label} [本机未安装]`;
        return `<option value="${escapeHtml(r.id)}"${!r.available ? ' disabled' : ''}>${escapeHtml(label)}</option>`;
      })
      .join('');
    this.recipeSel.value = this.selectedRecipe;
    if (!this.recipeSel.value) {
      this.recipeSel.value = 'auto';
    }
  }

  open({ currentFile, recommendedRecipe, pdfRelPath }) {
    this.currentFile = currentFile;
    this.recommendedRecipe = recommendedRecipe || 'xelatex';
    this.pdfRelPath = pdfRelPath || '';
    this._populateRecipes();
    this._syncPdfButtons();
    this.targetHintEl.textContent = `当前文件：${currentFile}`;
    this.backdrop.hidden = false;
    this._refreshAux();
  }

  close() {
    this.backdrop.hidden = true;
  }

  _syncPdfButtons() {
    const hasPdf = Boolean(this.pdfRelPath);
    this.viewPdfBtn.disabled = !hasPdf;
    this.openPdfSysBtn.disabled = !hasPdf;
  }

  async _runCompile() {
    if (this.isCompiling || !this.currentFile) return;
    this.isCompiling = true;
    this.runBtn.disabled = true;
    this.runBtn.textContent = '编译中...';
    this.statusText.textContent = '正在调用本地 TeX 引擎编译，请稍候...';
    this.statusText.className = 'compile-status-text is-running';
    this.diagsEl.hidden = true;

    try {
      const res = await api.compileTex({
        path: this.currentFile,
        recipe: this.recipeSel.value,
        useMainFile: this.useMainChk.checked,
      });
      this.pdfRelPath = res.pdfRelPath || '';
      this._syncPdfButtons();
      this.logPre.textContent = res.log || '(无日志输出)';

      if (res.ok) {
        this.statusText.textContent = `✓ 编译成功（${res.resolvedRecipe} · ${res.elapsedSeconds}s）`;
        this.statusText.className = 'compile-status-text is-ok';
        this.onToast?.(`编译成功：${res.pdfName} (${res.elapsedSeconds}s)`);
      } else {
        this.statusText.textContent = `✕ 编译失败${res.failedStep ? `：${res.failedStep}` : ''}（${res.elapsedSeconds}s）`;
        this.statusText.className = 'compile-status-text is-err';
        this.logDetails.open = true;
      }

      const diags = res.diagnostics || [];
      if (diags.length) {
        this.diagsEl.hidden = false;
        this.diagsEl.innerHTML = diags
          .map(
            (d) => `
            <button class="diag-row diag-${d.level}" ${d.line ? `data-line="${d.line}"` : ''}>
              <span class="diag-badge">${d.level === 'error' ? '错误' : '警告'}</span>
              ${d.line ? `<code class="loc-badge">L${d.line}</code>` : ''}
              <span class="diag-msg">${escapeHtml(d.message)}</span>
            </button>
          `
          )
          .join('');
        this.diagsEl.querySelectorAll('.diag-row[data-line]').forEach((btn) => {
          btn.addEventListener('click', () => {
            this.close();
            this.onJumpLine?.(Number(btn.dataset.line));
          });
        });
      }
      await this._refreshAux();
    } catch (err) {
      this.statusText.textContent = `✕ ${err.message}`;
      this.statusText.className = 'compile-status-text is-err';
      this.onToast?.(`编译出错：${err.message}`, 'error');
    } finally {
      this.isCompiling = false;
      this.runBtn.disabled = false;
      this.runBtn.textContent = '▶ 开始编译';
    }
  }

  async _refreshAux() {
    if (!this.currentFile) return;
    try {
      const res = await api.listAux(this.currentFile, this.auxScopeSel.value);
      const files = res.files || [];
      this.cleanAuxBtn.disabled = files.length === 0;
      if (!files.length) {
        this.auxPreviewEl.innerHTML = '<span class="aux-empty">当前没有需要清理的辅助文件。</span>';
        return;
      }
      const pills = files
        .map((f) => `<span class="aux-pill" title="${formatBytes(f.size)}">${escapeHtml(f.name)}</span>`)
        .join('');
      this.auxPreviewEl.innerHTML = `
        <div class="aux-summary">发现 ${files.length} 个辅助文件（共 ${formatBytes(res.totalBytes)}）：</div>
        <div class="aux-pills">${pills}</div>
      `;
    } catch (err) {
      this.auxPreviewEl.innerHTML = `<span class="aux-empty">扫描失败：${escapeHtml(err.message)}</span>`;
    }
  }

  async _cleanAux() {
    if (!this.currentFile) return;
    try {
      const res = await api.cleanAux(this.currentFile, this.auxScopeSel.value);
      if (res.removedCount > 0) {
        this.onToast?.(`已清除 ${res.removedCount} 个辅助文件（释放 ${formatBytes(res.freedBytes)}）`);
      } else {
        this.onToast?.('没有可清除的辅助文件');
      }
      await this._refreshAux();
    } catch (err) {
      this.onToast?.(`清理失败：${err.message}`, 'error');
    }
  }
}
