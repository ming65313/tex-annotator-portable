/**
 * Historical Snapshots Modal (Anti-Deletion & Write-Before-Overwrite Protection)
 * - Lists deduplicated disk snapshots with clear reason labels & line deltas vs current file
 * - Supports Diff View (current -> snapshot) & Full Source View
 * - Supports Manual Milestone Archive, Pin/Unpin (permanent protection), Download, Delete, & Restore
 */

import { api } from './api.js';
import { escapeHtml } from './tex-parser.js';

const REASON_LABELS = {
  initial: '初始底稿',
  manual: '手动存档',
  before_save: '保存前备份',
  before_apply: '采纳AI修改前',
  before_restore: '恢复前备份',
  external: '外部修改留档',
  open: '历史打开存档',
};

function renderUnifiedDiffHtml(diffObj) {
  if (!diffObj) return '<div class="snap-diff-empty">无差异数据</div>';
  if (diffObj.identical) {
    return '<div class="snap-diff-empty">该快照与当前磁盘上的 .tex 文件完全一致。</div>';
  }
  const lines = (diffObj.unified || '').split('\n');
  const htmlLines = lines.map((ln) => {
    let cls = 'sdiff-ctx';
    if (ln.startsWith('+++') || ln.startsWith('---')) cls = 'sdiff-meta';
    else if (ln.startsWith('@@')) cls = 'sdiff-hunk';
    else if (ln.startsWith('+')) cls = 'sdiff-add';
    else if (ln.startsWith('-')) cls = 'sdiff-del';
    return `<div class="sdiff-line ${cls}">${escapeHtml(ln || ' ')}</div>`;
  });
  return `
    <div class="sdiff-summary">
      恢复此快照将：<span class="sdiff-stat-add">找回 +${diffObj.addedLines} 行</span> ·
      <span class="sdiff-stat-del">移除 -${diffObj.removedLines} 行</span>
    </div>
    <div class="sdiff-code">${htmlLines.join('')}</div>
  `;
}

export class SnapshotsModal {
  constructor(rootEl, { onRestore, onCountChange, onToast }) {
    this.root = rootEl;
    this.onRestore = onRestore;
    this.onCountChange = onCountChange;
    this.onToast = onToast;
    this.currentFile = '';
    this.data = null;
    this.selectedSnapId = null;
    this.selectedMeta = null;
    this.previewContent = '';
    this.previewDiff = null;
    this.viewTab = 'diff'; // diff | source
    this._render();
  }

  _render() {
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <div class="modal-backdrop" id="snap-backdrop" hidden>
        <div class="modal-dialog snap-dialog" role="dialog" aria-modal="true">
          <div class="modal-head">
            <h3>历史快照（写前自动留档 · 防误删）</h3>
            <button class="icon-btn" id="snap-close" title="关闭">×</button>
          </div>

          <div class="snap-body">
            <div class="snap-list-col">
              <div class="snap-list-toolbar">
                <button class="btn btn-xs btn-primary full-width" id="snap-create-manual">＋ 手动存档当前版本</button>
              </div>
              <div class="snap-list-scroll" id="snap-list-scroll"></div>
            </div>

            <div class="snap-preview-col">
              <div class="snap-preview-head">
                <div class="snap-preview-left">
                  <div class="seg-group" id="snap-view-tabs">
                    <button class="seg-btn active" data-tab="diff">与当前差异</button>
                    <button class="seg-btn" data-tab="source">完整源码</button>
                  </div>
                  <span id="snap-preview-title" class="snap-preview-title">选择一个快照</span>
                </div>
                <div class="snap-preview-actions">
                  <button class="btn btn-xs btn-ghost" id="snap-pin" disabled title="锁定后永不被自动清理">📌 锁定</button>
                  <button class="btn btn-xs btn-ghost" id="snap-download" disabled>下载</button>
                  <button class="btn btn-xs btn-ghost" id="snap-delete" disabled>删除</button>
                  <button class="btn btn-xs btn-primary" id="snap-restore" disabled>恢复为此版本</button>
                </div>
              </div>
              <div id="snap-diff-view" class="snap-diff-view"></div>
              <textarea id="snap-preview-ta" class="export-preview snap-preview-ta" readonly hidden></textarea>
            </div>
          </div>

          <div class="modal-foot">
            <span class="export-meta">每次保存源码、采纳 AI 修改或恢复快照前都会自动留档（保留最近 50 份，带 📌 锁定的快照永久保留）；恢复后仍可按 <code>Ctrl+Z</code> 撤回。</span>
            <button class="btn btn-sm btn-ghost" id="snap-done">关闭</button>
          </div>
        </div>
      </div>
    `;
    this.root.appendChild(wrap);

    this.backdrop = wrap.querySelector('#snap-backdrop');
    this.listScroll = wrap.querySelector('#snap-list-scroll');
    this.manualBtn = wrap.querySelector('#snap-create-manual');
    this.viewTabs = wrap.querySelector('#snap-view-tabs');
    this.previewTitle = wrap.querySelector('#snap-preview-title');
    this.diffView = wrap.querySelector('#snap-diff-view');
    this.previewTa = wrap.querySelector('#snap-preview-ta');
    this.pinBtn = wrap.querySelector('#snap-pin');
    this.downloadBtn = wrap.querySelector('#snap-download');
    this.deleteBtn = wrap.querySelector('#snap-delete');
    this.restoreBtn = wrap.querySelector('#snap-restore');

    const close = () => this.close();
    wrap.querySelector('#snap-close').addEventListener('click', close);
    wrap.querySelector('#snap-done').addEventListener('click', close);
    this.backdrop.addEventListener('click', (e) => {
      if (e.target === this.backdrop) close();
    });

    this.viewTabs.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tab]');
      if (!btn) return;
      this._setViewTab(btn.dataset.tab);
    });

    this.manualBtn.addEventListener('click', async () => {
      const note = prompt('为本次手动存档写一句备注（可选，例如“重构第3节前”或“投稿定稿”）：', '');
      if (note === null) return;
      try {
        const created = await api.createSnapshot(this.currentFile, note.trim());
        this.onToast?.('已手动存档并永久锁定');
        await this._reload(created.id);
      } catch (err) {
        this.onToast?.(`存档失败：${err.message}`, 'error');
      }
    });

    this.pinBtn.addEventListener('click', async () => {
      if (!this.selectedSnapId || !this.selectedMeta) return;
      try {
        const updated = await api.toggleSnapshotPin(
          this.currentFile,
          this.selectedSnapId,
          !this.selectedMeta.pinned
        );
        this.onToast?.(updated.pinned ? '已锁定快照（永久保留）' : '已取消锁定');
        await this._reload(this.selectedSnapId);
      } catch (err) {
        this.onToast?.(`操作失败：${err.message}`, 'error');
      }
    });

    this.deleteBtn.addEventListener('click', async () => {
      if (!this.selectedSnapId) return;
      if (!confirm('确认删除这条历史快照吗？')) return;
      try {
        await api.deleteSnapshot(this.currentFile, this.selectedSnapId);
        this.onToast?.('已删除历史快照');
        await this._reload(null);
      } catch (err) {
        this.onToast?.(`删除失败：${err.message}`, 'error');
      }
    });

    this.downloadBtn.addEventListener('click', () => {
      if (!this.previewContent || !this.selectedSnapId) return;
      const base = (this.currentFile.split('/').pop() || 'paper').replace(/\.tex$/i, '');
      const blob = new Blob([this.previewContent], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${base}_${this.selectedSnapId}.tex`;
      a.click();
      URL.revokeObjectURL(url);
    });

    this.restoreBtn.addEventListener('click', async () => {
      if (!this.selectedSnapId || !this.selectedMeta) return;
      const label = `${REASON_LABELS[this.selectedMeta.reason] || '历史快照'} (${this.selectedMeta.localTime || ''})`;
      if (
        !confirm(
          `确认将 ${this.currentFile} 恢复为「${label}」吗？\n（恢复前会自动备份当前版本，且恢复后可按 Ctrl+Z 撤回）`
        )
      ) {
        return;
      }
      await this.onRestore?.(this.selectedSnapId, label);
      this.close();
    });
  }

  _setViewTab(tab) {
    this.viewTab = tab;
    this.viewTabs.querySelectorAll('.seg-btn').forEach((b) =>
      b.classList.toggle('active', b.dataset.tab === tab)
    );
    this.diffView.hidden = tab !== 'diff';
    this.previewTa.hidden = tab !== 'source';
  }

  async open(currentFile) {
    this.currentFile = currentFile;
    this.backdrop.hidden = false;
    await this._reload(null);
  }

  close() {
    this.backdrop.hidden = true;
  }

  async _reload(preferSnapId) {
    this.listScroll.innerHTML = '<div class="nav-empty">正在加载快照...</div>';
    this.previewTa.value = '';
    this.diffView.innerHTML = '';
    this._disablePreviewActions();

    try {
      this.data = await api.getSnapshots(this.currentFile);
      this.onCountChange?.((this.data.snapshots || []).length);
      this._renderList();
      const snaps = this.data.snapshots || [];
      const pick =
        (preferSnapId && snaps.find((s) => s.id === preferSnapId)?.id) ||
        snaps.find((s) => !s.isCurrent)?.id ||
        snaps[0]?.id;
      if (pick) {
        await this._selectSnapshot(pick);
      } else {
        this.diffView.innerHTML = '<div class="snap-diff-empty">暂无历史快照</div>';
      }
    } catch (err) {
      this.listScroll.innerHTML = `<div class="nav-empty">加载失败：${escapeHtml(err.message)}</div>`;
    }
  }

  _disablePreviewActions() {
    this.pinBtn.disabled = true;
    this.downloadBtn.disabled = true;
    this.deleteBtn.disabled = true;
    this.restoreBtn.disabled = true;
  }

  _renderList() {
    const snaps = this.data?.snapshots || [];
    if (!snaps.length) {
      this.listScroll.innerHTML = '<div class="nav-empty">暂无历史快照</div>';
      return;
    }

    const curSha = this.data?.currentSha256 || '';
    const curLines = this.data?.currentLineCount;

    this.listScroll.innerHTML = snaps
      .map((s) => {
        const reasonText = REASON_LABELS[s.reason] || '历史快照';
        const pinIcon = s.pinned ? '📌 ' : '';
        const isCurrent =
          s.isCurrent !== undefined
            ? Boolean(s.isCurrent)
            : Boolean(curSha && (s.normSha256 === curSha || s.sha256 === curSha));
        const lineDelta =
          s.lineDelta !== undefined
            ? Number(s.lineDelta)
            : curLines !== undefined
            ? Number(s.lineCount || 0) - Number(curLines)
            : 0;

        let badge = '';
        if (isCurrent) {
          badge = '<span class="snap-same-pill">当前版本</span>';
        } else if (lineDelta > 0) {
          badge = `<span class="snap-more-pill" title="该快照比当前文件多 ${lineDelta} 行（可能是删改前的版本）">多 +${lineDelta} 行</span>`;
        } else if (lineDelta < 0) {
          badge = `<span class="snap-diff-pill">少 ${Math.abs(lineDelta)} 行</span>`;
        } else {
          badge = '<span class="snap-diff-pill">内容不同</span>';
        }

        return `
          <button class="snap-item${s.id === this.selectedSnapId ? ' active' : ''}" data-snap-id="${escapeHtml(s.id)}">
            <div class="snap-item-top">
              <span class="snap-item-title">${pinIcon}${escapeHtml(reasonText)}</span>
              ${badge}
            </div>
            ${s.note ? `<div class="snap-item-note">${escapeHtml(s.note)}</div>` : ''}
            <div class="snap-item-meta">${escapeHtml(s.localTime || s.createdAt)} · ${s.lineCount} 行</div>
          </button>
        `;
      })
      .join('');

    this.listScroll.querySelectorAll('.snap-item').forEach((btn) => {
      btn.addEventListener('click', () => this._selectSnapshot(btn.dataset.snapId));
    });
  }

  async _selectSnapshot(snapId) {
    this.selectedSnapId = snapId;
    this.listScroll.querySelectorAll('.snap-item').forEach((b) =>
      b.classList.toggle('active', b.dataset.snapId === snapId)
    );
    this.diffView.innerHTML = '<div class="snap-diff-empty">正在对比差异...</div>';
    this.previewTa.value = '正在读取快照内容...';
    this._disablePreviewActions();

    try {
      const res = await api.getSnapshotContent(this.currentFile, snapId, true);
      const meta = res.snapshot || {};
      this.selectedMeta = meta;
      this.previewContent = res.content || '';
      this.previewDiff = res.diff || null;

      this.previewTa.value = this.previewContent;
      this.diffView.innerHTML = renderUnifiedDiffHtml(this.previewDiff);

      const curSha = this.data?.currentSha256 || '';
      const isSame = this.previewDiff
        ? Boolean(this.previewDiff.identical)
        : Boolean(curSha && (meta.normSha256 === curSha || meta.sha256 === curSha));
      const reasonText = REASON_LABELS[meta.reason] || '历史快照';
      this.previewTitle.textContent = `${reasonText} · ${meta.localTime || ''}`;

      // If backend didn't return diff (e.g. legacy server) but hashes match, show clean message
      if (!this.previewDiff && isSame) {
        this.diffView.innerHTML = '<div class="snap-diff-empty">该快照与当前磁盘上的 .tex 文件完全一致。</div>';
      }

      // Default to source tab if identical, diff tab if there are changes
      this._setViewTab(isSame ? 'source' : 'diff');

      this.pinBtn.disabled = false;
      this.pinBtn.textContent = meta.pinned ? '📌 已锁定' : '📌 锁定';
      this.downloadBtn.disabled = false;
      this.deleteBtn.disabled = Boolean(meta.pinned);
      this.deleteBtn.title = meta.pinned ? '已锁定快照受保护，取消锁定后可删' : '删除此快照';
      this.restoreBtn.disabled = isSame;
      this.restoreBtn.textContent = isSame ? '即当前版本' : '恢复为此版本';
    } catch (err) {
      this.diffView.innerHTML = `<div class="snap-diff-empty">读取失败：${escapeHtml(err.message)}</div>`;
      this.previewTa.value = `读取失败：${err.message}`;
    }
  }
}
