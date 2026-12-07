/**
 * Export Modal:
 * - Markdown Annotation Report (by section or by tag)
 * - Structured AI Revision Prompt (with exact line numbers & surrounding TeX source)
 * - TeX Writeback (% [ANNOTATION] comments or \todo[inline]{...}, with optional .annotated.tex copy)
 */

import { api } from './api.js';

export class ExportModal {
  constructor(rootEl, { onToast }) {
    this.root = rootEl;
    this.onToast = onToast;
    this.currentFile = '';
    this.lastOutput = '';
    this.lastMode = 'markdown';
    this._render();
  }

  _render() {
    this.root.innerHTML = `
      <div class="modal-backdrop" id="export-backdrop" hidden>
        <div class="modal-dialog export-dialog" role="dialog" aria-modal="true">
          <div class="modal-head">
            <h3>导出批注清单</h3>
            <button class="icon-btn" id="export-close" title="关闭">×</button>
          </div>

          <div class="export-controls">
            <div class="export-mode-tabs" id="export-mode-tabs">
              <button class="seg-btn active" data-mode="markdown">Markdown 报告</button>
              <button class="seg-btn" data-mode="ai_prompt">AI 改稿 Prompt</button>
              <button class="seg-btn" data-mode="tex_comments">写回 .tex 注释</button>
              <button class="seg-btn" data-mode="tex_todo">写回 \\todo 宏</button>
            </div>
            <div class="export-options">
              <label class="chk-label"><input type="checkbox" id="exp-only-open" checked /> 仅导出待处理批注</label>
              <label class="chk-label"><input type="checkbox" id="exp-project-scope" /> 包含全项目关联文件</label>
              <select id="exp-group-by" class="select-sm">
                <option value="file">按章节/文件分组</option>
                <option value="tag">按标签分组</option>
              </select>
            </div>
          </div>

          <div class="export-preview-wrap">
            <textarea id="export-preview" class="export-preview" readonly></textarea>
          </div>

          <div class="modal-foot">
            <span class="export-meta" id="export-meta"></span>
            <div class="modal-foot-btns">
              <button class="btn btn-sm btn-ghost" id="exp-write-copy" hidden>保存为 .annotated.tex 副本</button>
              <button class="btn btn-sm btn-ghost" id="exp-download">下载文件</button>
              <button class="btn btn-sm btn-primary" id="exp-copy">一键复制</button>
            </div>
          </div>
        </div>
      </div>
    `;

    this.backdrop = this.root.querySelector('#export-backdrop');
    this.previewEl = this.root.querySelector('#export-preview');
    this.metaEl = this.root.querySelector('#export-meta');
    this.onlyOpenEl = this.root.querySelector('#exp-only-open');
    this.projScopeEl = this.root.querySelector('#exp-project-scope');
    this.groupByEl = this.root.querySelector('#exp-group-by');
    this.writeCopyBtn = this.root.querySelector('#exp-write-copy');

    this.root.querySelector('#export-close').addEventListener('click', () => this.close());
    this.backdrop.addEventListener('click', (e) => {
      if (e.target === this.backdrop) this.close();
    });

    this.root.querySelector('#export-mode-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-mode]');
      if (!btn) return;
      this.lastMode = btn.dataset.mode;
      this.root.querySelectorAll('#export-mode-tabs .seg-btn').forEach((b) =>
        b.classList.toggle('active', b === btn)
      );
      this._syncOptionVisibility();
      this._refresh();
    });

    [this.onlyOpenEl, this.projScopeEl, this.groupByEl].forEach((el) =>
      el.addEventListener('change', () => this._refresh())
    );

    this.root.querySelector('#exp-copy').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(this.lastOutput);
        this.onToast?.('已复制到剪贴板');
      } catch {
        this.previewEl.select();
        document.execCommand('copy');
        this.onToast?.('已复制到剪贴板');
      }
    });

    this.root.querySelector('#exp-download').addEventListener('click', () => {
      const ext = this.lastMode.startsWith('tex_') ? 'tex' : 'md';
      const base = (this.currentFile.split('/').pop() || 'paper').replace(/\.tex$/i, '');
      const filename = `${base}_${this.lastMode}.${ext}`;
      const blob = new Blob([this.lastOutput], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    });

    this.writeCopyBtn.addEventListener('click', async () => {
      try {
        const res = await api.exportAnnotations({
          file: this.currentFile,
          mode: this.lastMode,
          onlyOpen: this.onlyOpenEl.checked,
          writeCopy: true,
        });
        if (res.writtenPath) {
          this.onToast?.(`已生成副本：${res.writtenPath}`);
        }
      } catch (err) {
        this.onToast?.(`保存副本失败：${err.message}`, 'error');
      }
    });
  }

  _syncOptionVisibility() {
    const isTex = this.lastMode.startsWith('tex_');
    this.groupByEl.hidden = this.lastMode !== 'markdown';
    this.projScopeEl.parentElement.hidden = isTex;
    this.writeCopyBtn.hidden = !isTex;
  }

  open(currentFile) {
    this.currentFile = currentFile;
    this.backdrop.hidden = false;
    this._syncOptionVisibility();
    this._refresh();
  }

  close() {
    this.backdrop.hidden = true;
  }

  async _refresh() {
    if (!this.currentFile) return;
    this.previewEl.value = '正在生成预览...';
    try {
      const res = await api.exportAnnotations({
        file: this.currentFile,
        mode: this.lastMode,
        scope: this.projScopeEl.checked ? 'project' : 'file',
        onlyOpen: this.onlyOpenEl.checked,
        groupBy: this.groupByEl.value,
      });
      this.lastOutput = res.content || '';
      this.previewEl.value = this.lastOutput;
      this.metaEl.textContent = `包含 ${res.count || 0} 条批注 · ${this.lastOutput.length} 字符`;
    } catch (err) {
      this.previewEl.value = `导出失败：${err.message}`;
    }
  }
}
