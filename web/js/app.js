/**
 * Main Application Controller for TeX Annotator.
 */

import { api } from './api.js';
import { escapeHtml, parseLatexDocument } from './tex-parser.js';
import {
  applyHighlightsToReader,
  buildAnchorFromBlock,
  buildAnchorFromSelection,
  setActiveHighlight,
} from './anchors.js';
import { TexSourceEditor } from './editor.js';
import { AnnotationsPanel, PRESET_COLORS } from './annotations-ui.js';
import { ExportModal } from './export-modal.js';
import { SnapshotsModal } from './snapshots-modal.js';
import { CompileModal } from './compile-modal.js';
import { FindBar } from './find-bar.js';

const MAX_UNDO_STEPS = 50;

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

const state = {
  workspaceRoot: '',
  appDir: '',
  tree: [],
  currentFile: '',
  fileData: null,
  parsedDoc: null,
  annotations: [],
  scope: 'file', // file | project
  viewMode: 'render', // render | source | split
  activeAnnId: null,
  anchorDomMap: new Map(),
  pendingSelection: null,
  rebindingAnn: null,
  watchTimer: null,
  lastSha: '',
  lastAnnSha: '',
  navTab: 'files', // files | outline
  theme: localStorage.getItem('tex_ann_theme') || 'paper',
  annPaneHidden: localStorage.getItem('tex_ann_right_hidden') === '1',
  undoStack: [],
  redoStack: [],
  isRestoringHistory: false,
  previewDirty: false,
};

// DOM references
const el = {
  app: document.getElementById('app'),
  navSidebar: document.getElementById('nav-sidebar'),
  navToggleBtn: document.getElementById('btn-toggle-nav'),
  navContent: document.getElementById('nav-content'),
  wsPathLabel: document.getElementById('ws-path-label'),
  wsChangeBtn: document.getElementById('btn-change-ws'),
  fileTitle: document.getElementById('current-file-title'),
  defaultFileBtn: document.getElementById('btn-default-file'),
  projectBadge: document.getElementById('project-info-badge'),
  viewModeGroup: document.getElementById('view-mode-group'),
  undoBtn: document.getElementById('btn-undo'),
  redoBtn: document.getElementById('btn-redo'),
  findBtn: document.getElementById('btn-find'),
  compileBtn: document.getElementById('btn-compile'),
  snapshotsBtn: document.getElementById('btn-snapshots'),
  snapCountBadge: document.getElementById('snap-count-badge'),
  aiGuideBtn: document.getElementById('btn-ai-guide'),
  toggleAnnBtn: document.getElementById('btn-toggle-ann'),
  exportBtn: document.getElementById('btn-export'),
  shutdownBtn: document.getElementById('btn-shutdown'),
  themeBtn: document.getElementById('btn-theme'),
  refreshBtn: document.getElementById('btn-refresh'),
  rebindBanner: document.getElementById('rebind-banner'),
  rebindCancelBtn: document.getElementById('btn-cancel-rebind'),
  leftPane: document.getElementById('left-pane'),
  readerScroll: document.getElementById('reader-scroll'),
  readerContent: document.getElementById('reader-content'),
  sourceHost: document.getElementById('source-host'),
  splitHandle: document.getElementById('split-handle'),
  rightPane: document.getElementById('right-pane'),
  selectionPopover: document.getElementById('selection-popover'),
  refTooltip: document.getElementById('ref-tooltip'),
  modalRoot: document.getElementById('modal-root'),
  toastHost: document.getElementById('toast-host'),
};

function showToast(msg, type = 'info') {
  const node = document.createElement('div');
  node.className = `toast toast-${type}`;
  node.textContent = msg;
  el.toastHost.appendChild(node);
  requestAnimationFrame(() => node.classList.add('show'));
  setTimeout(() => {
    node.classList.remove('show');
    setTimeout(() => node.remove(), 250);
  }, 3000);
}

function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.dataset.theme = theme;
  localStorage.setItem('tex_ann_theme', theme);
  const labels = { paper: '纸张', light: '纯白', dark: '深色' };
  el.themeBtn.textContent = `主题: ${labels[theme] || theme}`;
}

function updateHistoryButtons() {
  const uTop = state.undoStack[state.undoStack.length - 1];
  const rTop = state.redoStack[state.redoStack.length - 1];
  el.undoBtn.disabled = !uTop || state.isRestoringHistory;
  el.redoBtn.disabled = !rTop || state.isRestoringHistory;
  el.undoBtn.title = uTop ? `撤回：${uTop.label} (Ctrl+Z)` : '撤回 (Ctrl+Z)';
  el.redoBtn.title = rTop ? `重做：${rTop.label} (Ctrl+Y)` : '重做 (Ctrl+Y)';
}

function applyAnnPaneVisibility(hidden) {
  state.annPaneHidden = Boolean(hidden);
  localStorage.setItem('tex_ann_right_hidden', state.annPaneHidden ? '1' : '0');
  el.rightPane.classList.toggle('is-hidden', state.annPaneHidden);
  el.splitHandle.classList.toggle('is-hidden', state.annPaneHidden);
  updateToggleAnnButton();
  if (state.viewMode !== 'render') {
    sourceEditor._scheduleGutterRender();
  }
}

function updateToggleAnnButton() {
  const count = state.annotations.length;
  el.toggleAnnBtn.classList.toggle('active', state.annPaneHidden);
  if (state.annPaneHidden) {
    el.toggleAnnBtn.textContent = count > 0 ? `显示批注 (${count})` : '显示批注';
  } else {
    el.toggleAnnBtn.textContent = '隐藏批注';
  }
}

function ensureAnnPaneVisible() {
  if (state.annPaneHidden) {
    applyAnnPaneVisibility(false);
  }
}

function updateDefaultFileButton() {
  if (!state.currentFile || !state.fileData) {
    el.defaultFileBtn.hidden = true;
    return;
  }
  el.defaultFileBtn.hidden = false;
  const isDef = Boolean(state.fileData.isDefaultFile);
  el.defaultFileBtn.classList.toggle('is-default', isDef);
  el.defaultFileBtn.textContent = isDef ? '★ 默认文件' : '☆ 设为默认';
  el.defaultFileBtn.title = isDef
    ? '已设为默认打开文件（再次点击可取消默认，恢复为自动打开上次的 .tex）'
    : '设为每次启动默认打开的 .tex（未设置时默认打开上一次的 .tex）';
}

function scrollPreviewToSourceLine(lineNo) {
  const ln = Number(lineNo) || 1;
  const candidates = [...el.readerContent.querySelectorAll('[data-line-start][data-line-end]')];
  if (!candidates.length) return;

  // Prefer the narrowest (most specific) block/nested-paragraph containing lineNo
  let best = null;
  let bestSpan = Infinity;
  for (const node of candidates) {
    const s = Number(node.dataset.lineStart);
    const e = Number(node.dataset.lineEnd);
    if (ln >= s && ln <= e) {
      const span = e - s;
      if (span <= bestSpan) {
        bestSpan = span;
        best = node;
      }
    }
  }

  // Fallback: closest line start if user double-clicked a blank line or comment
  if (!best) {
    let minDist = Infinity;
    for (const node of candidates) {
      const s = Number(node.dataset.lineStart);
      const dist = Math.abs(s - ln);
      if (dist < minDist) {
        minDist = dist;
        best = node;
      }
    }
  }

  if (best) {
    best.scrollIntoView({ behavior: 'smooth', block: 'center' });
    best.classList.remove('flash-focus');
    void best.offsetWidth;
    best.classList.add('flash-focus');
    setTimeout(() => best.classList.remove('flash-focus'), 1200);
  }
}

function pinpointLineInsideBlock(blockEl, clickedEl) {
  const startLine = Number(blockEl.dataset.lineStart) || 1;
  const endLine = Number(blockEl.dataset.lineEnd) || startLine;
  if (endLine <= startLine || !state.fileData?.content) return startLine;

  const lines = state.fileData.content.replace(/\r\n/g, '\n').split('\n');
  // 1. If double-clicked on a math span, search its exact data-tex inside startLine..endLine
  const mathEl = clickedEl?.closest?.('.tex-math[data-tex]');
  const mathTex = mathEl?.dataset?.tex || '';
  if (mathTex) {
    const needle = mathTex.slice(0, 40).trim();
    for (let ln = startLine; ln <= Math.min(endLine, lines.length); ln++) {
      if (lines[ln - 1].includes(needle)) return ln;
    }
  }
  // 2. Otherwise search the double-clicked selected word inside startLine..endLine
  const word = (window.getSelection()?.toString() || '').trim();
  if (word.length >= 2) {
    for (let ln = startLine; ln <= Math.min(endLine, lines.length); ln++) {
      if (lines[ln - 1].includes(word)) return ln;
    }
  }
  return startLine;
}

function updateSnapshotBadge(explicitCount = null) {
  const count = explicitCount !== null ? explicitCount : Number(state.fileData?.snapshotCount || 0);
  if (count > 0) {
    el.snapCountBadge.textContent = String(count);
    el.snapCountBadge.hidden = false;
  } else {
    el.snapCountBadge.hidden = true;
  }
}

function getCurrentFileAnnotationsCopy() {
  return deepClone(state.annotations.filter((a) => a.file === state.currentFile));
}

function pushHistory({ label, file, beforeTex = null, afterTex = null, beforeAnns = null, afterAnns = null }) {
  state.undoStack.push({
    label,
    file,
    before: { tex: beforeTex, annotations: beforeAnns },
    after: { tex: afterTex, annotations: afterAnns },
  });
  if (state.undoStack.length > MAX_UNDO_STEPS) {
    state.undoStack.shift();
  }
  state.redoStack = [];
  updateHistoryButtons();
}

async function applyHistorySnapshot(targetFile, snap, actionMsg) {
  state.isRestoringHistory = true;
  updateHistoryButtons();
  try {
    if (targetFile && targetFile !== state.currentFile) {
      await openFile(targetFile, { preserveHistory: true });
    }
    const scrollTop = el.readerScroll.scrollTop;
    const payload = { path: targetFile || state.currentFile };
    if (snap.tex !== null && snap.tex !== undefined) payload.content = snap.tex;
    if (snap.annotations !== null && snap.annotations !== undefined) payload.annotations = snap.annotations;

    const restored = await api.restoreState(payload);
    state.fileData = restored;
    state.lastSha = restored.sha256;
    state.lastAnnSha = restored.annSha256 || '';
    await loadAnnotationsForScope(restored.annotations);
    if (snap.tex !== null && snap.tex !== undefined) {
      sourceEditor.setContent(restored.content, state.annotations);
      renderDocument();
      el.readerScroll.scrollTop = scrollTop;
    } else {
      refreshHighlightsAndPanel();
    }
    updateSnapshotBadge();
    refreshTreeCounts();
    showToast(actionMsg);
  } catch (err) {
    showToast(`操作失败：${err.message}`, 'error');
  } finally {
    state.isRestoringHistory = false;
    updateHistoryButtons();
  }
}

async function performUndo() {
  if (state.isRestoringHistory || !state.undoStack.length) return;
  const entry = state.undoStack.pop();
  state.redoStack.push(entry);
  await applyHistorySnapshot(entry.file, entry.before, `已撤回：${entry.label}`);
}

async function performRedo() {
  if (state.isRestoringHistory || !state.redoStack.length) return;
  const entry = state.redoStack.pop();
  state.undoStack.push(entry);
  await applyHistorySnapshot(entry.file, entry.after, `已重做：${entry.label}`);
}

// Initialize sub-components
const sourceEditor = new TexSourceEditor(el.sourceHost, {
  async onSave(newContent) {
    if (!state.currentFile || !state.fileData) return;
    const beforeTex = state.fileData.content;
    const beforeAnns = getCurrentFileAnnotationsCopy();
    sourceEditor.saveBtn.disabled = true;
    sourceEditor.saveBtn.textContent = '保存中...';
    try {
      const saved = await api.saveFile(state.currentFile, newContent);
      state.fileData = saved;
      state.lastSha = saved.sha256;
      state.lastAnnSha = saved.annSha256 || '';
      sourceEditor.markSaved(saved.content);
      await loadAnnotationsForScope(saved.annotations);
      pushHistory({
        label: '保存源码修改',
        file: state.currentFile,
        beforeTex,
        afterTex: saved.content,
        beforeAnns,
        afterAnns: deepClone(saved.annotations || []),
      });
      if (state.viewMode === 'source') {
        // Preview is hidden in source-only mode: defer re-render until switching back
        state.previewDirty = true;
        annotationsPanel.setData({
          annotations: state.annotations,
          katexMacros: state.parsedDoc?.macroCtx?.katexMacros || {},
          currentFile: state.currentFile,
          activeAnnId: state.activeAnnId,
        });
        updateToggleAnnButton();
      } else {
        const scrollTop = el.readerScroll.scrollTop;
        renderDocument();
        el.readerScroll.scrollTop = scrollTop;
      }
      updateSnapshotBadge();
      showToast('已保存 .tex（旧版已自动备份至历史快照，可按 Ctrl+Z 撤回）');
    } catch (err) {
      showToast(`保存失败：${err.message}`, 'error');
    } finally {
      sourceEditor.saveBtn.textContent = '保存 (Ctrl+S)';
      sourceEditor._updateDirty();
    }
  },
  onAnnotateSelection(anchorPayload) {
    if (state.rebindingAnn) {
      completeRebind(anchorPayload);
      return;
    }
    ensureAnnPaneVisible();
    annotationsPanel.openDraft(anchorPayload);
  },
  onDoubleClickLine(lineNo) {
    if (state.viewMode === 'split') {
      scrollPreviewToSourceLine(lineNo);
    }
  },
});

const annotationsPanel = new AnnotationsPanel(el.rightPane, {
  async onScopeChange(scope) {
    state.scope = scope;
    await loadAnnotationsForScope();
    refreshHighlightsAndPanel();
  },
  onLayoutChange() {
    requestAnimationFrame(() =>
      annotationsPanel.syncAlignedPositions(el.readerScroll, state.anchorDomMap)
    );
  },
  async onCreate({ anchorType, anchor, color, priority, tags, body }) {
    if (!state.currentFile) return;
    const beforeAnns = getCurrentFileAnnotationsCopy();
    try {
      const created = await api.createAnnotation({
        file: state.currentFile,
        anchorType,
        anchor,
        color,
        priority: priority || 'medium',
        tags,
        body,
      });
      state.annotations.push(created);
      state.activeAnnId = created.id;
      pushHistory({
        label: '新建批注',
        file: state.currentFile,
        beforeAnns,
        afterAnns: getCurrentFileAnnotationsCopy(),
      });
      refreshHighlightsAndPanel();
      refreshTreeCounts();
      showToast('批注已保存');
    } catch (err) {
      showToast(`保存批注失败：${err.message}`, 'error');
    }
  },
  async onUpdate(ann, patch) {
    const targetFile = ann.file || state.currentFile;
    const beforeAnns = deepClone(state.annotations.filter((a) => a.file === targetFile));
    try {
      const updated = await api.updateAnnotation(ann.id, { file: targetFile, ...patch });
      const idx = state.annotations.findIndex((a) => a.id === ann.id);
      if (idx !== -1) state.annotations[idx] = updated;
      pushHistory({
        label: patch.status ? '切换批注状态' : patch.priority && !patch.body ? '调整批注优先级' : '编辑批注',
        file: targetFile,
        beforeAnns,
        afterAnns: deepClone(state.annotations.filter((a) => a.file === targetFile)),
      });
      refreshHighlightsAndPanel();
    } catch (err) {
      showToast(`更新失败：${err.message}`, 'error');
    }
  },
  async onDelete(ann) {
    const targetFile = ann.file || state.currentFile;
    const beforeAnns = deepClone(state.annotations.filter((a) => a.file === targetFile));
    try {
      await api.deleteAnnotation(ann.id, targetFile);
      state.annotations = state.annotations.filter((a) => a.id !== ann.id);
      if (state.activeAnnId === ann.id) state.activeAnnId = null;
      pushHistory({
        label: '删除批注',
        file: targetFile,
        beforeAnns,
        afterAnns: deepClone(state.annotations.filter((a) => a.file === targetFile)),
      });
      refreshHighlightsAndPanel();
      refreshTreeCounts();
      showToast('批注已删除（可按 Ctrl+Z 撤回）');
    } catch (err) {
      showToast(`删除失败：${err.message}`, 'error');
    }
  },
  async onAddReply(ann, body) {
    const targetFile = ann.file || state.currentFile;
    const beforeAnns = deepClone(state.annotations.filter((a) => a.file === targetFile));
    try {
      const updated = await api.addReply(ann.id, targetFile, body);
      const idx = state.annotations.findIndex((a) => a.id === ann.id);
      if (idx !== -1) state.annotations[idx] = updated;
      pushHistory({
        label: '追加回复',
        file: targetFile,
        beforeAnns,
        afterAnns: deepClone(state.annotations.filter((a) => a.file === targetFile)),
      });
      refreshHighlightsAndPanel();
    } catch (err) {
      showToast(`回复失败：${err.message}`, 'error');
    }
  },
  async onSelect(ann) {
    if (ann.file && ann.file !== state.currentFile) {
      await openFile(ann.file);
    }
    state.activeAnnId = ann.id;
    annotationsPanel.setActive(ann.id, false);
    setActiveHighlight(el.readerContent, ann.id);
    scrollToAnnotationInLeft(ann);
  },
  async onJumpSource(ann) {
    if (ann.file && ann.file !== state.currentFile) {
      await openFile(ann.file);
    }
    if (state.viewMode === 'render') setViewMode('split');
    sourceEditor.jumpToLine(ann.anchor?.startLine || 1);
  },
  onStartRebind(ann) {
    state.rebindingAnn = ann;
    el.rebindBanner.hidden = false;
    showToast('请在左侧划选目标文字，或点击段落旁的「批注」完成重新绑定');
  },
  async onCopySuggestion(ann) {
    try {
      await navigator.clipboard.writeText(ann.suggestedTeX || '');
      showToast('已复制建议 LaTeX 代码');
    } catch {
      showToast('复制失败，请手动选中复制', 'error');
    }
  },
  async onApplySuggestion(ann) {
    if (sourceEditor.isDirty()) {
      showToast('源码编辑器有未保存修改，请先保存后再采纳建议', 'error');
      return;
    }
    const loc = ann.anchor?.startLine ? `L${ann.anchor.startLine}` : '';
    const act = (ann.suggestionAction || (ann.suggestedTeX ? 'replace' : '')).toLowerCase();
    const actLabels = {
      replace: '修改建议（替换对应片段）',
      delete: '删除建议（删除对应片段）',
      insert_after: '增加建议（在锚点后插入内容）',
      insert_before: '增加建议（在锚点前插入内容）',
    };
    const actLabel = actLabels[act] || '修改建议';
    if (!confirm(`确认采纳这条${actLabel}，并更新 ${ann.file} (${loc}) 吗？\n（更新前会自动留存历史快照，且可随时按 Ctrl+Z 撤回）`)) {
      return;
    }
    const targetFile = ann.file || state.currentFile;
    const beforeTex = state.fileData?.content || '';
    const beforeAnns = deepClone(state.annotations.filter((a) => a.file === targetFile));
    try {
      const updated = await api.applySuggestion(ann.id, targetFile);
      state.fileData = updated;
      state.lastSha = updated.sha256;
      state.lastAnnSha = updated.annSha256 || '';
      await loadAnnotationsForScope(updated.annotations);
      pushHistory({
        label: `采纳 AI ${act === 'delete' ? '删除' : act.startsWith('insert') ? '增加' : '修改'}建议`,
        file: targetFile,
        beforeTex,
        afterTex: updated.content,
        beforeAnns,
        afterAnns: deepClone(updated.annotations || []),
      });
      sourceEditor.setContent(updated.content, state.annotations);
      renderDocument();
      updateSnapshotBadge();
      showToast('已采纳建议并更新 .tex（旧版已自动备份，可按 Ctrl+Z 撤回）');
    } catch (err) {
      showToast(`采纳失败：${err.message}`, 'error');
    }
  },
});

const exportModal = new ExportModal(el.modalRoot, { onToast: showToast });

const compileModal = new CompileModal(el.modalRoot, {
  onToast: showToast,
  onJumpLine(lineNo) {
    if (state.viewMode === 'render') setViewMode('split');
    sourceEditor.jumpToLine(lineNo);
  },
});

const findBar = new FindBar(document.body, {
  getViewMode: () => state.viewMode,
  getReaderEl: () => el.readerContent,
  getSourceEditor: () => sourceEditor,
  getRawTeX: () => (sourceEditor.isDirty() ? sourceEditor.getContent() : state.fileData?.content || ''),
  scrollPreviewToLine: (lineNo) => scrollPreviewToSourceLine(lineNo),
  onToast: showToast,
  async onApplyReplace(newContent, historyLabel) {
    if (!state.currentFile || !state.fileData) return false;
    const beforeTex = state.fileData.content;
    const beforeAnns = getCurrentFileAnnotationsCopy();
    try {
      const saved = await api.saveFile(state.currentFile, newContent);
      state.fileData = saved;
      state.lastSha = saved.sha256;
      state.lastAnnSha = saved.annSha256 || '';
      await loadAnnotationsForScope(saved.annotations);
      pushHistory({
        label: historyLabel || '查找替换',
        file: state.currentFile,
        beforeTex,
        afterTex: saved.content,
        beforeAnns,
        afterAnns: deepClone(saved.annotations || []),
      });
      sourceEditor.setContent(saved.content, state.annotations);
      if (state.viewMode === 'source') {
        state.previewDirty = true;
        annotationsPanel.setData({
          annotations: state.annotations,
          katexMacros: state.parsedDoc?.macroCtx?.katexMacros || {},
          currentFile: state.currentFile,
          activeAnnId: state.activeAnnId,
        });
      } else {
        const scrollTop = el.readerScroll.scrollTop;
        renderDocument();
        el.readerScroll.scrollTop = scrollTop;
      }
      updateSnapshotBadge();
      return true;
    } catch (err) {
      showToast(`替换失败：${err.message}`, 'error');
      return false;
    }
  },
});

const snapshotsModal = new SnapshotsModal(el.modalRoot, {
  onToast: showToast,
  onCountChange(cnt) {
    updateSnapshotBadge(cnt);
  },
  async onRestore(snapshotId, label) {
    if (!state.currentFile || !state.fileData) return;
    const beforeTex = state.fileData.content;
    const beforeAnns = getCurrentFileAnnotationsCopy();
    try {
      const restored = await api.restoreState({
        path: state.currentFile,
        snapshotId,
      });
      state.fileData = restored;
      state.lastSha = restored.sha256;
      state.lastAnnSha = restored.annSha256 || '';
      await loadAnnotationsForScope(restored.annotations);
      pushHistory({
        label: `恢复为${label}`,
        file: state.currentFile,
        beforeTex,
        afterTex: restored.content,
        beforeAnns,
        afterAnns: deepClone(restored.annotations || []),
      });
      sourceEditor.setContent(restored.content, state.annotations);
      renderDocument();
      updateSnapshotBadge();
      showToast(`已恢复为「${label}」（可按 Ctrl+Z 撤回）`);
    } catch (err) {
      showToast(`恢复失败：${err.message}`, 'error');
    }
  },
});

async function completeRebind(anchorPayload) {
  const ann = state.rebindingAnn;
  if (!ann) return;
  const targetFile = ann.file || state.currentFile;
  const beforeAnns = deepClone(state.annotations.filter((a) => a.file === targetFile));
  try {
    const updated = await api.rebindAnnotation(
      ann.id,
      targetFile,
      anchorPayload.anchor,
      anchorPayload.anchorType
    );
    const idx = state.annotations.findIndex((a) => a.id === ann.id);
    if (idx !== -1) state.annotations[idx] = updated;
    pushHistory({
      label: '重新绑定批注位置',
      file: targetFile,
      beforeAnns,
      afterAnns: deepClone(state.annotations.filter((a) => a.file === targetFile)),
    });
    state.rebindingAnn = null;
    el.rebindBanner.hidden = true;
    state.activeAnnId = updated.id;
    refreshHighlightsAndPanel();
    showToast('已重新绑定批注位置');
  } catch (err) {
    showToast(`重新绑定失败：${err.message}`, 'error');
  }
}

el.rebindCancelBtn.addEventListener('click', () => {
  state.rebindingAnn = null;
  el.rebindBanner.hidden = true;
});

function setViewMode(mode) {
  state.viewMode = mode;
  el.leftPane.dataset.mode = mode;
  el.viewModeGroup.querySelectorAll('.seg-btn').forEach((b) =>
    b.classList.toggle('active', b.dataset.mode === mode)
  );
  if (mode !== 'source' && state.previewDirty && state.fileData) {
    state.previewDirty = false;
    renderDocument();
  }
  if (mode !== 'render') {
    sourceEditor._scheduleGutterRender();
  }
}

async function loadAnnotationsForScope(fileLevelAnns = null) {
  if (!state.currentFile) {
    state.annotations = [];
    return;
  }
  if (state.scope === 'file' && fileLevelAnns) {
    state.annotations = fileLevelAnns;
    return;
  }
  const res = await api.getAnnotations(state.currentFile, state.scope);
  state.annotations = res.annotations || [];
}

function renderDocument() {
  if (!state.fileData) return;
  state.previewDirty = false;
  const parsed = parseLatexDocument(state.fileData.content, state.fileData.project || {});
  state.parsedDoc = parsed;
  el.readerContent.innerHTML = parsed.html;

  // Render outline if active
  if (state.navTab === 'outline') renderNavContent();

  refreshHighlightsAndPanel();
}

function refreshHighlightsOnly() {
  if (!state.parsedDoc) return;
  const fileAnns = state.annotations.filter((a) => a.file === state.currentFile);
  state.anchorDomMap = applyHighlightsToReader(el.readerContent, fileAnns, state.activeAnnId);
  sourceEditor.setAnnotations(fileAnns);
}

function refreshHighlightsAndPanel() {
  refreshHighlightsOnly();
  annotationsPanel.setData({
    annotations: state.annotations,
    katexMacros: state.parsedDoc?.macroCtx?.katexMacros || {},
    currentFile: state.currentFile,
    activeAnnId: state.activeAnnId,
  });
  updateToggleAnnButton();
  requestAnimationFrame(() =>
    annotationsPanel.syncAlignedPositions(el.readerScroll, state.anchorDomMap)
  );
}

function scrollToAnnotationInLeft(ann) {
  if (state.viewMode === 'source') {
    sourceEditor.jumpToLine(ann.anchor?.startLine || 1);
    return;
  }
  const target = state.anchorDomMap.get(ann.id);
  if (target) {
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target.classList.remove('flash-focus');
    void target.offsetWidth;
    target.classList.add('flash-focus');
    setTimeout(() => target.classList.remove('flash-focus'), 1200);
  } else if (ann.anchor?.startLine) {
    showToast(`该批注位于 L${ann.anchor.startLine}（可能已失效，可点击“需重绑”重新定位）`);
  }
}

async function openFile(relPath, { preserveHistory = false } = {}) {
  if (sourceEditor.isDirty()) {
    if (!confirm('当前源码有未保存的修改，确认切换文件并丢弃未保存内容吗？')) return;
  }
  try {
    const data = await api.getFile(relPath);
    const fileSwitched = data.path !== state.currentFile;
    state.currentFile = data.path;
    state.fileData = data;
    state.lastSha = data.sha256;
    state.lastAnnSha = data.annSha256 || '';
    state.activeAnnId = null;

    if (fileSwitched && !preserveHistory) {
      state.undoStack = [];
      state.redoStack = [];
      updateHistoryButtons();
    }

    el.fileTitle.textContent = data.path;
    el.fileTitle.title = data.absPath;

    const projFiles = data.project?.projectFiles || [];
    const macroCount = (data.project?.macros || []).length;
    el.projectBadge.textContent =
      projFiles.length > 1
        ? `多文件项目 (${projFiles.length} 文件 · ${macroCount} 宏)`
        : `${data.lineCount} 行 · ${macroCount} 自定义宏`;

    await loadAnnotationsForScope(data.annotations);
    sourceEditor.setContent(data.content, state.annotations);
    renderDocument();
    renderNavContent();
    updateSnapshotBadge();
    updateDefaultFileButton();
    el.readerScroll.scrollTop = 0;

    startWatchingFile();
  } catch (err) {
    showToast(`打开文件失败：${err.message}`, 'error');
  }
}

function startWatchingFile() {
  if (state.watchTimer) clearInterval(state.watchTimer);
  state.watchTimer = setInterval(async () => {
    if (!state.currentFile) return;
    try {
      const st = await api.watchFile(state.currentFile);
      const texChanged = Boolean(st.sha256 && st.sha256 !== state.lastSha);
      const annChanged = (st.annSha256 || '') !== state.lastAnnSha;

      if (texChanged && !sourceEditor.isDirty()) {
        const scrollTop = el.readerScroll.scrollTop;
        const data = await api.getFile(state.currentFile);
        state.fileData = data;
        state.lastSha = data.sha256;
        state.lastAnnSha = data.annSha256 || '';
        await loadAnnotationsForScope(data.annotations);
        sourceEditor.setContent(data.content, state.annotations);
        renderDocument();
        el.readerScroll.scrollTop = scrollTop;
        showToast('检测到 .tex 被外部修改，已自动刷新并校准批注');
      } else if (annChanged) {
        state.lastAnnSha = st.annSha256 || '';
        await loadAnnotationsForScope();
        refreshHighlightsAndPanel();
        refreshTreeCounts();
        showToast(`批注已实时同步（共 ${state.annotations.length} 条）`);
      }
    } catch {
      // ignore transient watch errors
    }
  }, 2500);
}

async function refreshTreeCounts(fullReload = false) {
  if (!fullReload && state.currentFile) {
    // Fast O(1) in-place badge update without re-walking the workspace or rebuilding tree DOM
    const cnt = state.annotations.filter((a) => a.file === state.currentFile).length;
    const btn = el.navContent.querySelector(`.tree-file[data-path="${CSS.escape(state.currentFile)}"]`);
    if (btn) {
      let badge = btn.querySelector('.tree-ann-count');
      if (cnt > 0) {
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'tree-ann-count';
          btn.appendChild(badge);
        }
        badge.textContent = String(cnt);
      } else if (badge) {
        badge.remove();
      }
    }
    return;
  }
  try {
    const res = await api.getTree();
    state.tree = res.tree || [];
    if (state.navTab === 'files') renderNavContent();
  } catch {
    // ignore
  }
}

// Left Navigation (Files & Outline)
function renderTreeNodes(nodes, depth = 0) {
  return nodes
    .map((n) => {
      if (n.type === 'dir') {
        const isOpen =
          depth < 1 || (state.currentFile && state.currentFile.startsWith(n.path + '/'));
        return `
          <details class="tree-dir" ${isOpen ? 'open' : ''}>
            <summary class="tree-dir-label" style="padding-left:${8 + depth * 12}px">
              <span class="tree-chevron">▸</span>
              <span class="tree-dir-name">${escapeHtml(n.name)}</span>
            </summary>
            <div class="tree-children">${renderTreeNodes(n.children || [], depth + 1)}</div>
          </details>
        `;
      }
      const isActive = n.path === state.currentFile;
      return `
        <button class="tree-file${isActive ? ' active' : ''}" data-path="${escapeHtml(n.path)}" style="padding-left:${14 + depth * 12}px" title="${escapeHtml(n.path)}">
          <span class="tree-file-ext ext-${n.ext.slice(1)}">${escapeHtml(n.ext.slice(1))}</span>
          <span class="tree-file-name">${escapeHtml(n.name)}</span>
          ${n.annotationCount ? `<span class="tree-ann-count">${n.annotationCount}</span>` : ''}
        </button>
      `;
    })
    .join('');
}

function renderNavContent() {
  if (state.navTab === 'files') {
    const projFiles = state.fileData?.project?.projectFiles || [];
    const projSection =
      projFiles.length > 1
        ? `<div class="nav-section-label">当前关联项目 (${projFiles.length})</div>
           <div class="proj-files-list">
             ${projFiles
               .map(
                 (pf) =>
                   `<button class="tree-file${pf === state.currentFile ? ' active' : ''}" data-path="${escapeHtml(pf)}">
                      <span class="tree-file-ext ext-tex">tex</span>
                      <span class="tree-file-name">${escapeHtml(pf.split('/').pop())}</span>
                    </button>`
               )
               .join('')}
           </div>
           <div class="nav-section-label">工作区文件</div>`
        : '';

    el.navContent.innerHTML =
      projSection +
      (state.tree.length
        ? `<div class="tree-root">${renderTreeNodes(state.tree)}</div>`
        : '<div class="nav-empty">当前目录未找到 .tex 文件</div>');

    el.navContent.querySelectorAll('.tree-file[data-path]').forEach((btn) => {
      btn.addEventListener('click', () => openFile(btn.dataset.path));
    });
  } else {
    const items = state.parsedDoc?.outline || [];
    if (!items.length) {
      el.navContent.innerHTML = '<div class="nav-empty">当前文档暂无章节或定理大纲</div>';
      return;
    }
    el.navContent.innerHTML = `
      <div class="outline-list">
        ${items
          .map(
            (o) => `
            <button class="outline-item level-${o.level} kind-${o.kind}" data-block-id="${escapeHtml(o.id)}" data-line="${o.line}" title="L${o.line}">
              <span class="outline-title">${escapeHtml(o.title)}</span>
              <span class="outline-line">L${o.line}</span>
            </button>
          `
          )
          .join('')}
      </div>
    `;
    el.navContent.querySelectorAll('.outline-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (state.viewMode === 'source') {
          sourceEditor.jumpToLine(btn.dataset.line);
          return;
        }
        const target = el.readerContent.querySelector(
          `[data-block-id="${CSS.escape(btn.dataset.blockId)}"]`
        );
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    });
  }
}

// Selection Floating Popover inside Reader
function hideSelectionPopover() {
  el.selectionPopover.hidden = true;
  state.pendingSelection = null;
}

function showSelectionPopover(anchorPayload, rect) {
  state.pendingSelection = anchorPayload;
  const pop = el.selectionPopover;
  if (state.rebindingAnn) {
    pop.innerHTML = `<button class="btn btn-xs btn-primary" data-pop="rebind">绑定到此处</button>`;
  } else {
    const dots = PRESET_COLORS.map(
      (c) => `<button class="color-dot dot-${c.id}" data-pop-color="${c.id}" title="用${c.label}批注"></button>`
    ).join('');
    pop.innerHTML = `
      <button class="btn btn-xs btn-primary" data-pop="annotate">＋ 添加批注</button>
      <div class="pop-dots">${dots}</div>
    `;
  }
  pop.hidden = false;

  const left = Math.max(12, Math.min(window.innerWidth - 260, rect.left + rect.width / 2 - 110));
  const top = Math.max(54, rect.top - 44);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
}

el.selectionPopover.addEventListener('mousedown', (e) => {
  e.preventDefault(); // Preserve selection until click fires
});

el.selectionPopover.addEventListener('click', (e) => {
  const payload = state.pendingSelection;
  if (!payload) return;
  const rebindBtn = e.target.closest('[data-pop="rebind"]');
  if (rebindBtn) {
    hideSelectionPopover();
    window.getSelection()?.removeAllRanges();
    completeRebind(payload);
    return;
  }
  const colorBtn = e.target.closest('[data-pop-color]');
  const annBtn = e.target.closest('[data-pop="annotate"]');
  if (colorBtn || annBtn) {
    const color = colorBtn ? colorBtn.dataset.popColor : 'amber';
    hideSelectionPopover();
    window.getSelection()?.removeAllRanges();
    ensureAnnPaneVisible();
    annotationsPanel.openDraft({ ...payload, color });
  }
});

// Reader Mouse / Click Interactions
el.readerContent.addEventListener('mouseup', () => {
  setTimeout(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !state.parsedDoc || !state.fileData) {
      hideSelectionPopover();
      return;
    }
    const built = buildAnchorFromSelection(sel, el.readerContent, state.parsedDoc, state.fileData.content);
    if (!built) {
      hideSelectionPopover();
      return;
    }
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    showSelectionPopover(built, rect);
  }, 15);
});

document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('#selection-popover')) {
    hideSelectionPopover();
  }
});

el.readerContent.addEventListener('dblclick', (e) => {
  if (state.viewMode !== 'split') return;
  if (e.target.closest('button, a, summary')) return;
  const targetEl = e.target.closest('[data-line-start][data-line-end]');
  if (!targetEl) return;
  const line = pinpointLineInsideBlock(targetEl, e.target);
  sourceEditor.jumpToLine(line);
});

el.readerContent.addEventListener('click', (e) => {
  // 1. Click highlight or block-ann-pill -> focus annotation card in right panel
  const annTarget = e.target.closest('[data-ann-id]');
  if (annTarget && !e.target.closest('.block-gutter-actions')) {
    const annId = annTarget.dataset.annId;
    ensureAnnPaneVisible();
    state.activeAnnId = annId;
    annotationsPanel.setActive(annId, true);
    setActiveHighlight(el.readerContent, annId);
    return;
  }

  // 2. Block gutter "批注" button
  const annBlockBtn = e.target.closest('[data-action="annotate-block"]');
  if (annBlockBtn && state.parsedDoc && state.fileData) {
    const built = buildAnchorFromBlock(annBlockBtn.dataset.blockId, state.parsedDoc, state.fileData.content);
    if (built) {
      if (state.rebindingAnn) completeRebind(built);
      else {
        ensureAnnPaneVisible();
        annotationsPanel.openDraft(built);
      }
    }
    return;
  }

  // 3. Block gutter "L123" jump to source
  const jumpSrcBtn = e.target.closest('[data-action="jump-source"]');
  if (jumpSrcBtn) {
    if (state.viewMode === 'render') setViewMode('split');
    sourceEditor.jumpToLine(jumpSrcBtn.dataset.line);
    return;
  }

  // 4. \input{...} open child file
  const inputBtn = e.target.closest('[data-open-input]');
  if (inputBtn) {
    const target = inputBtn.dataset.openInput;
    const baseDir = state.currentFile.includes('/')
      ? state.currentFile.slice(0, state.currentFile.lastIndexOf('/') + 1)
      : '';
    const candidate = target.endsWith('.tex') ? baseDir + target : baseDir + target + '.tex';
    openFile(candidate);
    return;
  }

  // 5. \ref / \eqref click-to-jump
  const refLink = e.target.closest('.tex-ref');
  if (refLink) {
    e.preventDefault();
    const key = refLink.dataset.refKey;
    const entry = state.parsedDoc?.labelMap?.get(key);
    if (entry?.blockId) {
      const target = el.readerContent.querySelector(`[data-block-id="${CSS.escape(entry.blockId)}"]`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.add('flash-focus');
        setTimeout(() => target.classList.remove('flash-focus'), 1200);
        return;
      }
    }
    if (entry?.file && entry.file !== state.currentFile) {
      openFile(entry.file);
    }
    return;
  }

  // 6. \cite click-to-jump to bibliography item
  const citeLink = e.target.closest('.tex-cite');
  if (citeLink) {
    e.preventDefault();
    const key = citeLink.dataset.citeKey;
    const target = document.getElementById(`bib-${key}`);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.add('flash-focus');
      setTimeout(() => target.classList.remove('flash-focus'), 1200);
    }
  }
});

// Cross-reference & Citation Hover Tooltip
let tooltipTimer = null;
el.readerContent.addEventListener('mouseover', (e) => {
  const refEl = e.target.closest('.tex-ref, .tex-cite');
  if (!refEl) return;
  clearTimeout(tooltipTimer);

  let title = '';
  let bodyHtml = '';
  if (refEl.classList.contains('tex-ref')) {
    const entry = state.parsedDoc?.labelMap?.get(refEl.dataset.refKey);
    if (!entry) return;
    title = `${entry.title || entry.display} (L${entry.line})`;
    bodyHtml = entry.preview || '';
  } else {
    const entry = state.parsedDoc?.bibMap?.get(refEl.dataset.citeKey);
    if (!entry) return;
    title = `[${entry.label}] ${entry.key}`;
    bodyHtml = entry.html || escapeHtml(entry.text || '');
  }

  el.refTooltip.innerHTML = `<div class="tooltip-title">${escapeHtml(title)}</div><div class="tooltip-body">${bodyHtml}</div>`;
  const r = refEl.getBoundingClientRect();
  el.refTooltip.style.left = `${Math.max(12, Math.min(window.innerWidth - 380, r.left))}px`;
  el.refTooltip.style.top = `${Math.min(window.innerHeight - 160, r.bottom + 8)}px`;
  el.refTooltip.hidden = false;
});

el.readerContent.addEventListener('mouseout', (e) => {
  if (e.target.closest('.tex-ref, .tex-cite')) {
    tooltipTimer = setTimeout(() => {
      el.refTooltip.hidden = true;
    }, 180);
  }
});

// Sync aligned margin cards on scroll
el.readerScroll.addEventListener('scroll', () => {
  if (annotationsPanel.filter.layout === 'aligned') {
    annotationsPanel.syncAlignedPositions(el.readerScroll, state.anchorDomMap);
  }
});

// Resizable Split Handle between Left Pane & Right Annotations Pane (rAF-throttled)
(function setupResizer() {
  let dragging = false;
  let rafId = null;
  let pendingX = 0;

  el.splitHandle.addEventListener('mousedown', (e) => {
    dragging = true;
    document.body.classList.add('is-resizing');
    e.preventDefault();
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    pendingX = e.clientX;
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      const rightW = Math.max(300, Math.min(640, window.innerWidth - pendingX));
      el.rightPane.style.width = `${rightW}px`;
    });
  });
  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    document.body.classList.remove('is-resizing');
    if (state.viewMode !== 'render') {
      sourceEditor._scheduleGutterRender(60);
    }
  });
})();

// Top Bar Controls
el.navToggleBtn.addEventListener('click', () => {
  el.navSidebar.classList.toggle('collapsed');
  if (state.viewMode !== 'render') {
    sourceEditor._scheduleGutterRender(80);
  }
});

document.getElementById('nav-tabs').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-nav-tab]');
  if (!btn) return;
  state.navTab = btn.dataset.navTab;
  document.querySelectorAll('#nav-tabs .seg-btn').forEach((b) =>
    b.classList.toggle('active', b.dataset.navTab === state.navTab)
  );
  renderNavContent();
});

el.undoBtn.addEventListener('click', () => performUndo());
el.redoBtn.addEventListener('click', () => performRedo());

el.defaultFileBtn.addEventListener('click', async () => {
  if (!state.currentFile || !state.fileData) return;
  const currentlyDefault = Boolean(state.fileData.isDefaultFile);
  try {
    await api.updatePrefs({ defaultFile: currentlyDefault ? '' : state.currentFile });
    state.fileData.isDefaultFile = !currentlyDefault;
    updateDefaultFileButton();
    showToast(
      state.fileData.isDefaultFile
        ? `已将 ${state.currentFile} 设为默认打开文件`
        : '已取消默认文件（下次启动将自动打开上一次阅读的 .tex）'
    );
  } catch (err) {
    showToast(`设置失败：${err.message}`, 'error');
  }
});

el.findBtn.addEventListener('click', () => {
  if (!state.currentFile) {
    showToast('请先打开一个 .tex 文件');
    return;
  }
  findBar.open({ autoReadClipboard: true, showReplace: false });
});

el.compileBtn.addEventListener('click', () => {
  if (!state.currentFile || !state.fileData) {
    showToast('请先打开一个 .tex 文件');
    return;
  }
  if (sourceEditor.isDirty()) {
    showToast('提示：源码有未保存修改，编译将针对已保存的磁盘文件');
  }
  compileModal.open({
    currentFile: state.currentFile,
    recommendedRecipe: state.fileData.recommendedRecipe,
    pdfRelPath: state.fileData.pdfRelPath,
  });
});

el.snapshotsBtn.addEventListener('click', () => {
  if (!state.currentFile) {
    showToast('请先打开一个 .tex 文件');
    return;
  }
  snapshotsModal.open(state.currentFile);
});

// Global Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z shortcut
window.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const key = e.key.toLowerCase();
  if (key !== 'z' && key !== 'y') return;

  const active = document.activeElement;
  const inTextInput =
    active &&
    (active.tagName === 'INPUT' ||
      active.tagName === 'TEXTAREA' ||
      active.isContentEditable);

  if (inTextInput) {
    // Allow native character-level undo while typing inside any input/textarea,
    // EXCEPT when inside the source editor with zero unsaved edits (so Ctrl+Z right after Ctrl+S undoes the save!).
    const isCleanSourceTa =
      active.classList?.contains('source-textarea') && !sourceEditor.isDirty();
    if (!isCleanSourceTa) return;
  }

  if (key === 'z' && !e.shiftKey) {
    if (state.undoStack.length) {
      e.preventDefault();
      performUndo();
    }
  } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
    if (state.redoStack.length) {
      e.preventDefault();
      performRedo();
    }
  }
});

el.viewModeGroup.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-mode]');
  if (!btn) return;
  setViewMode(btn.dataset.mode);
});

el.aiGuideBtn.addEventListener('click', async () => {
  if (!state.fileData) {
    showToast('请先打开一个 .tex 文件');
    return;
  }
  const absPath = state.fileData.absPath;
  const appDir = state.appDir || 'tex-annotator';
  const pyHint = `${appDir}\\runtime\\python\\python.exe`;
  const scriptPath = `${appDir}\\scripts\\ai_annotate.py`;
  const guidePath = `${appDir}\\AI_ANNOTATION_GUIDE.md`;
  const promptText = [
    `请帮我审读论文文件：${absPath}`,
    '',
    '【重要协作规则】',
    '1. 严禁直接修改任何 .tex 原文件，只做只读审读！',
    '2. 请把你的审读意见通过专用脚本写入批注文件，我会打开 TeX Annotator 逐条审核决定是否采纳：',
    `   （如本机无系统 python，可用便携版：${pyHint}）`,
    `   - 查看已有批注：python "${scriptPath}" list --file "${absPath}"`,
    `   - 写入修改建议：python "${scriptPath}" add --file "${absPath}" --quote "原文精确LaTeX片段" --line 行号 --action replace --suggest "修改后的LaTeX" --tags "修改建议" --color amber --body "批注内容(支持Markdown和$LaTeX$)"`,
    `   - 写入删除建议：python "${scriptPath}" add --file "${absPath}" --quote "要删除的精确LaTeX片段" --line 行号 --action delete --tags "精简" --color rose --body "删除理由"`,
    `   - 写入增加建议：python "${scriptPath}" add --file "${absPath}" --quote "锚点LaTeX片段" --line 行号 --action insert_after --suggest "要插入的新LaTeX" --tags "证明细节" --color emerald --body "补充理由"（也支持 --action insert_before）`,
    `   - 批量写入批注：python "${scriptPath}" batch --file "${absPath}" --input batch.json（JSON每项支持 action: replace|delete|insert_after|insert_before）`,
    '3. 优先级与颜色约定：支持 --priority high|medium|low（批量 JSON 中 "priority": "high"|"medium"|"low"）；rose=潜在错误/删除，amber=修改/需补充说明，sky=疑问/结构建议，emerald=新增/核验通过，violet=拓展灵感。',
    `4. 详细格式见：${guidePath}`,
    '',
    '请先重点帮我审读：（在这里写上你想让 AI 重点检查的章节、定理或问题）',
  ].join('\n');

  try {
    await navigator.clipboard.writeText(promptText);
    showToast('已复制「AI 无侵入审读指令」，可直接粘贴发给任意 AI');
  } catch {
    prompt('请复制以下 AI 审读指令：', promptText);
  }
});

el.toggleAnnBtn.addEventListener('click', () => {
  applyAnnPaneVisibility(!state.annPaneHidden);
});

window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    const k = e.key.toLowerCase();
    if (k === 'f' || k === 'h') {
      if (!state.currentFile) return;
      e.preventDefault();
      findBar.open({ autoReadClipboard: true, showReplace: k === 'h' });
      return;
    }
  }
  if (e.key === 'F3' && findBar.isOpen) {
    e.preventDefault();
    if (e.shiftKey) findBar.prev();
    else findBar.next();
    return;
  }
  if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'a') {
    e.preventDefault();
    applyAnnPaneVisibility(!state.annPaneHidden);
  }
});

el.exportBtn.addEventListener('click', () => {
  if (!state.currentFile) {
    showToast('请先打开一个 .tex 文件');
    return;
  }
  exportModal.open(state.currentFile);
});

el.shutdownBtn.addEventListener('click', async () => {
  if (sourceEditor.isDirty()) {
    if (!confirm('当前源码有未保存修改，仍要关闭后台服务吗？')) return;
  } else if (!confirm('确认关闭 TeX Annotator 后台服务吗？')) {
    return;
  }
  try {
    if (state.watchTimer) clearInterval(state.watchTimer);
    await api.shutdown();
    document.body.innerHTML = `
      <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;font-family:'Segoe UI','Microsoft YaHei',sans-serif;color:#444;gap:10px;">
        <h2 style="margin:0;">TeX Annotator 服务已安全关闭</h2>
        <p style="margin:0;color:#777;">现在可以关闭此浏览器标签页。下次使用时重新双击 start.bat 即可。</p>
      </div>
    `;
  } catch (err) {
    showToast(`关闭失败：${err.message}`, 'error');
  }
});

el.themeBtn.addEventListener('click', () => {
  const order = ['paper', 'light', 'dark'];
  const next = order[(order.indexOf(state.theme) + 1) % order.length];
  applyTheme(next);
});

el.refreshBtn.addEventListener('click', async () => {
  if (state.currentFile) {
    await openFile(state.currentFile);
    showToast('已重新加载并校准批注');
  }
  await refreshTreeCounts(true);
});

el.wsChangeBtn.addEventListener('click', async () => {
  const nextRoot = prompt('输入新的本地论文文件夹路径：', state.workspaceRoot);
  if (!nextRoot || nextRoot.trim() === state.workspaceRoot) return;
  try {
    const res = await api.setWorkspace(nextRoot.trim());
    state.workspaceRoot = res.workspaceRoot;
    state.tree = res.tree || [];
    el.wsPathLabel.textContent = state.workspaceRoot;
    el.wsPathLabel.title = state.workspaceRoot;
    renderNavContent();
    showToast('工作区目录已切换');
  } catch (err) {
    showToast(`切换失败：${err.message}`, 'error');
  }
});

// Re-render automatically if KaTeX finishes loading asynchronously from CDN
window.addEventListener('katex-ready', () => {
  if (state.fileData) {
    renderDocument();
  }
});

// Boot
async function boot() {
  applyTheme(state.theme);
  applyAnnPaneVisibility(state.annPaneHidden);
  setViewMode('render');

  // Wait briefly for local/CDN KaTeX to initialize
  for (let i = 0; i < 25 && !window.katex; i++) {
    await new Promise((r) => setTimeout(r, 80));
  }

  try {
    const cfg = await api.getConfig();
    state.workspaceRoot = cfg.workspaceRoot;
    state.appDir = cfg.appDir || '';
    compileModal.setRecipes(cfg.recipes || [], cfg.prefs?.compileRecipe || 'auto');
    el.wsPathLabel.textContent = cfg.workspaceRoot;
    el.wsPathLabel.title = cfg.workspaceRoot;

    const treeRes = await api.getTree();
    state.tree = treeRes.tree || [];
    renderNavContent();

    // Check URL ?open=... (e.g. from Windows right-click menu) before default/last file
    const urlParams = new URLSearchParams(window.location.search);
    const urlOpen = urlParams.get('open');
    const initialTarget = urlOpen || cfg.defaultFile;
    if (urlOpen) {
      window.history.replaceState({}, '', '/');
    }
    if (initialTarget) {
      await openFile(initialTarget);
    }
  } catch (err) {
    showToast(`初始化失败：${err.message}`, 'error');
  }
}

boot();
