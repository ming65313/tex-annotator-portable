/**
 * Right-pane Annotation Panel UI:
 * - Filter by status, tag, search query, scope (file vs project)
 * - Toggle between List Mode and Aligned Margin Mode
 * - Markdown + LaTeX composer & inline card editing (with paper's KaTeX macros!)
 * - Replies thread, status toggle, rebind orphaned anchor workflow
 */

import { escapeHtml, renderMarkdownWithMath } from './tex-parser.js';

export const PRESET_TAGS = ['错误', '疑问', '修改建议', '审稿意见', '灵感', '证明细节'];
export const PRESET_COLORS = [
  { id: 'amber', label: '琥珀黄' },
  { id: 'rose', label: '警示红' },
  { id: 'sky', label: '思考蓝' },
  { id: 'emerald', label: '确认绿' },
  { id: 'violet', label: '灵感紫' },
];
export const PRIORITY_OPTIONS = [
  { id: 'high', label: '高', full: '高优先级（重要）', rank: 0 },
  { id: 'medium', label: '中', full: '中优先级（普通）', rank: 1 },
  { id: 'low', label: '低', full: '低优先级（次要）', rank: 2 },
];

function normPriority(p) {
  return p === 'high' || p === 'low' ? p : 'medium';
}

function nextPriority(p) {
  const cur = normPriority(p);
  return cur === 'high' ? 'medium' : cur === 'medium' ? 'low' : 'high';
}

function formatTime(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return iso.slice(0, 16);
  }
}

export class AnnotationsPanel {
  constructor(containerEl, callbacks) {
    this.container = containerEl;
    this.cb = callbacks;

    this.annotations = [];
    this.activeAnnId = null;
    this.katexMacros = {};
    this.currentFile = '';

    this.filter = {
      status: 'all', // all | open | resolved | orphaned
      author: 'all', // all | user | ai
      priority: '', // '' | high | medium | low
      sortBy: 'line', // line | priority
      tag: '',
      query: '',
      scope: 'file', // file | project
      layout: 'list', // list | aligned
    };

    this.draft = null; // { anchorType, anchor, color, tags, body }
    this.editingId = null;
    this.replyingId = null;

    this._renderChrome();
  }

  _renderChrome() {
    this.container.innerHTML = `
      <div class="ann-header">
        <div class="ann-header-top">
          <div class="ann-title-group">
            <h2 class="ann-panel-title">批注</h2>
            <span class="ann-count-badge" id="ann-total-count">0</span>
          </div>
          <div class="ann-header-controls">
            <div class="seg-group" id="ann-scope-group" title="切换批注范围">
              <button class="seg-btn active" data-scope="file">本文件</button>
              <button class="seg-btn" data-scope="project">全项目</button>
            </div>
            <button class="btn btn-xs btn-ghost" id="ann-layout-btn" title="切换列表模式 / 跟随左侧对齐模式">对齐模式</button>
          </div>
        </div>

        <div class="ann-filter-row">
          <div class="status-pills" id="ann-status-pills">
            <button class="pill active" data-status="all">全部</button>
            <button class="pill" data-status="open">待处理</button>
            <button class="pill" data-status="resolved">已解决</button>
            <button class="pill" data-status="orphaned">需重绑</button>
          </div>
          <div class="author-pills" id="ann-author-pills" title="按批注来源筛选">
            <button class="pill pill-mini active" data-author="all">全部</button>
            <button class="pill pill-mini" data-author="user">我</button>
            <button class="pill pill-mini" data-author="ai">AI</button>
          </div>
        </div>

        <div class="ann-search-row">
          <input type="search" id="ann-search-input" class="input-sm" placeholder="搜索批注或引用内容..." />
          <select id="ann-priority-select" class="select-sm" title="按优先级筛选">
            <option value="">全优先级</option>
            <option value="high">仅高优先级</option>
            <option value="medium">中优先级</option>
            <option value="low">低优先级</option>
          </select>
          <select id="ann-tag-select" class="select-sm" title="按标签筛选">
            <option value="">全部标签</option>
          </select>
          <button class="btn btn-xs btn-ghost" id="ann-sort-btn" title="切换按行号排序 / 按优先级置顶排序">按行号</button>
        </div>
      </div>

      <div class="ann-composer-host" id="ann-composer-host"></div>
      <div class="ann-list" id="ann-list"></div>
    `;

    this.countBadge = this.container.querySelector('#ann-total-count');
    this.composerHost = this.container.querySelector('#ann-composer-host');
    this.listEl = this.container.querySelector('#ann-list');
    this.searchInput = this.container.querySelector('#ann-search-input');
    this.prioritySelect = this.container.querySelector('#ann-priority-select');
    this.tagSelect = this.container.querySelector('#ann-tag-select');
    this.sortBtn = this.container.querySelector('#ann-sort-btn');
    this.layoutBtn = this.container.querySelector('#ann-layout-btn');

    this.container.querySelector('#ann-scope-group').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-scope]');
      if (!btn) return;
      const scope = btn.dataset.scope;
      if (scope === this.filter.scope) return;
      this.filter.scope = scope;
      this.container.querySelectorAll('#ann-scope-group .seg-btn').forEach((b) =>
        b.classList.toggle('active', b.dataset.scope === scope)
      );
      this.cb.onScopeChange?.(scope);
    });

    this.container.querySelector('#ann-status-pills').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-status]');
      if (!btn) return;
      this.filter.status = btn.dataset.status;
      this.container.querySelectorAll('#ann-status-pills .pill').forEach((b) =>
        b.classList.toggle('active', b.dataset.status === this.filter.status)
      );
      this.renderList();
    });

    this.container.querySelector('#ann-author-pills').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-author]');
      if (!btn) return;
      this.filter.author = btn.dataset.author;
      this.container.querySelectorAll('#ann-author-pills .pill').forEach((b) =>
        b.classList.toggle('active', b.dataset.author === this.filter.author)
      );
      this.renderList();
    });

    this.searchInput.addEventListener('input', () => {
      this.filter.query = this.searchInput.value.trim().toLowerCase();
      this.renderList();
    });

    this.prioritySelect.addEventListener('change', () => {
      this.filter.priority = this.prioritySelect.value;
      this.renderList();
    });

    this.tagSelect.addEventListener('change', () => {
      this.filter.tag = this.tagSelect.value;
      this.renderList();
    });

    this.sortBtn.addEventListener('click', () => {
      this.filter.sortBy = this.filter.sortBy === 'line' ? 'priority' : 'line';
      const byPri = this.filter.sortBy === 'priority';
      this.sortBtn.classList.toggle('active', byPri);
      this.sortBtn.textContent = byPri ? '按优先级' : '按行号';
      this.renderList();
    });

    this.layoutBtn.addEventListener('click', () => {
      this.filter.layout = this.filter.layout === 'list' ? 'aligned' : 'list';
      this.layoutBtn.classList.toggle('active', this.filter.layout === 'aligned');
      this.layoutBtn.textContent = this.filter.layout === 'aligned' ? '列表模式' : '对齐模式';
      this.listEl.classList.toggle('is-aligned-mode', this.filter.layout === 'aligned');
      this.renderList();
      this.cb.onLayoutChange?.(this.filter.layout);
    });
  }

  setData({ annotations, katexMacros, currentFile, activeAnnId }) {
    this.annotations = annotations || [];
    if (katexMacros) this.katexMacros = katexMacros;
    if (currentFile !== undefined) this.currentFile = currentFile;
    if (activeAnnId !== undefined) this.activeAnnId = activeAnnId;
    this._refreshTagOptions();
    this.renderList();
  }

  setActive(annId, scrollIntoView = false) {
    this.activeAnnId = annId;
    this.listEl.querySelectorAll('.ann-card').forEach((card) => {
      card.classList.toggle('is-active', card.dataset.annId === annId);
    });
    if (scrollIntoView && annId) {
      const card = this.listEl.querySelector(`.ann-card[data-ann-id="${CSS.escape(annId)}"]`);
      if (card) card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  openDraft({ anchorType, anchor, color = 'amber', initialTag = '', priority = 'medium' }) {
    this.draft = {
      anchorType: anchorType || 'selection',
      anchor,
      color,
      priority: normPriority(priority),
      tags: initialTag ? [initialTag] : ['修改建议'],
      body: '',
    };
    this._renderComposer();
    const ta = this.composerHost.querySelector('textarea');
    if (ta) ta.focus();
  }

  closeDraft() {
    this.draft = null;
    this.composerHost.innerHTML = '';
  }

  _refreshTagOptions() {
    const set = new Set(PRESET_TAGS);
    for (const a of this.annotations) {
      for (const t of a.tags || []) set.add(t);
    }
    const prev = this.filter.tag;
    this.tagSelect.innerHTML =
      '<option value="">全部标签</option>' +
      [...set].map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
    this.tagSelect.value = set.has(prev) ? prev : '';
  }

  _renderComposer() {
    if (!this.draft) {
      this.composerHost.innerHTML = '';
      return;
    }
    const d = this.draft;
    const anc = d.anchor || {};
    const loc = anc.startLine
      ? anc.endLine && anc.endLine !== anc.startLine
        ? `L${anc.startLine}–L${anc.endLine}`
        : `L${anc.startLine}`
      : '';
    const quotePreview = (anc.exactText || anc.exactTeX || '').slice(0, 140);

    const colorDots = PRESET_COLORS.map(
      (c) =>
        `<button type="button" class="color-dot dot-${c.id}${d.color === c.id ? ' selected' : ''}" data-color="${c.id}" title="${c.label}"></button>`
    ).join('');

    const tagChips = PRESET_TAGS.map(
      (t) =>
        `<button type="button" class="tag-chip${d.tags.includes(t) ? ' selected' : ''}" data-tag="${escapeHtml(t)}">${escapeHtml(t)}</button>`
    ).join('');

    const priBtns = PRIORITY_OPTIONS.map(
      (p) =>
        `<button type="button" class="pri-pick-btn pri-${p.id}${d.priority === p.id ? ' selected' : ''}" data-pri="${p.id}" title="${p.full}">${p.label}</button>`
    ).join('');

    this.composerHost.innerHTML = `
      <div class="ann-composer ann-color-border-${d.color}">
        <div class="composer-header">
          <span class="composer-title">新建批注 ${loc ? `<code class="loc-badge">${loc}</code>` : ''}</span>
          <div class="composer-head-right">
            <div class="pri-picker" title="设置批注优先级">${priBtns}</div>
            <div class="color-dots">${colorDots}</div>
          </div>
        </div>
        ${
          quotePreview
            ? `<div class="composer-quote" title="${escapeHtml(anc.exactTeX || '')}">${escapeHtml(quotePreview)}${(anc.exactText || '').length > 140 ? '…' : ''}</div>`
            : ''
        }
        <div class="composer-tags">
          ${tagChips}
          <input type="text" class="custom-tag-input" placeholder="+自定义标签回车" />
        </div>
        <div class="composer-tabs">
          <button type="button" class="tab-btn active" data-tab="write">编辑 (支持 Markdown + $LaTeX$)</button>
          <button type="button" class="tab-btn" data-tab="preview">公式预览</button>
        </div>
        <textarea class="composer-textarea" rows="4" placeholder="输入批注内容，可直接写 $...$ 或 $$...$$，甚至直接使用论文导言区自定义宏...">${escapeHtml(d.body)}</textarea>
        <div class="composer-preview" hidden></div>
        <div class="composer-footer">
          <span class="composer-hint">Ctrl+Enter 保存</span>
          <div class="composer-btns">
            <button type="button" class="btn btn-xs btn-ghost" data-act="cancel">取消</button>
            <button type="button" class="btn btn-xs btn-primary" data-act="submit">保存批注</button>
          </div>
        </div>
      </div>
    `;

    const box = this.composerHost.querySelector('.ann-composer');
    const ta = box.querySelector('.composer-textarea');
    const previewEl = box.querySelector('.composer-preview');
    const customTagInput = box.querySelector('.custom-tag-input');

    box.querySelectorAll('.pri-pick-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        d.priority = btn.dataset.pri;
        box.querySelectorAll('.pri-pick-btn').forEach((b) => b.classList.toggle('selected', b === btn));
      });
    });

    box.querySelectorAll('.color-dot').forEach((btn) => {
      btn.addEventListener('click', () => {
        d.color = btn.dataset.color;
        box.className = `ann-composer ann-color-border-${d.color}`;
        box.querySelectorAll('.color-dot').forEach((b) => b.classList.toggle('selected', b === btn));
      });
    });

    box.querySelectorAll('.tag-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tag = btn.dataset.tag;
        if (d.tags.includes(tag)) d.tags = d.tags.filter((x) => x !== tag);
        else d.tags.push(tag);
        btn.classList.toggle('selected', d.tags.includes(tag));
      });
    });

    customTagInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const val = customTagInput.value.trim();
        if (val && !d.tags.includes(val)) {
          d.tags.push(val);
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'tag-chip selected';
          chip.dataset.tag = val;
          chip.textContent = val;
          chip.addEventListener('click', () => {
            d.tags = d.tags.filter((x) => x !== val);
            chip.remove();
          });
          customTagInput.before(chip);
        }
        customTagInput.value = '';
      }
    });

    box.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab;
        box.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
        if (tab === 'preview') {
          previewEl.innerHTML = renderMarkdownWithMath(ta.value, this.katexMacros);
          previewEl.hidden = false;
          ta.hidden = true;
        } else {
          previewEl.hidden = true;
          ta.hidden = false;
          ta.focus();
        }
      });
    });

    ta.addEventListener('input', () => {
      d.body = ta.value;
    });

    const submit = async () => {
      const body = ta.value.trim();
      if (!body) {
        ta.focus();
        return;
      }
      await this.cb.onCreate?.({
        anchorType: d.anchorType,
        anchor: d.anchor,
        color: d.color,
        priority: d.priority,
        tags: d.tags,
        body,
      });
      this.closeDraft();
    };

    ta.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        submit();
      } else if (e.key === 'Escape') {
        this.closeDraft();
      }
    });

    box.querySelector('[data-act="cancel"]').addEventListener('click', () => this.closeDraft());
    box.querySelector('[data-act="submit"]').addEventListener('click', submit);
  }

  getFilteredAnnotations() {
    const { status, author, priority, sortBy, tag, query } = this.filter;
    const filtered = this.annotations.filter((a) => {
      const isAi = (a.author || '').toLowerCase().startsWith('ai');
      if (author === 'ai' && !isAi) return false;
      if (author === 'user' && isAi) return false;
      if (priority && normPriority(a.priority) !== priority) return false;
      if (status === 'open' && a.status === 'resolved') return false;
      if (status === 'resolved' && a.status !== 'resolved') return false;
      if (status === 'orphaned' && a.anchorStatus !== 'orphaned') return false;
      if (tag && !(a.tags || []).includes(tag)) return false;
      if (query) {
        const hay = [
          a.body,
          a.anchor?.exactTeX,
          a.anchor?.exactText,
          a.anchor?.section,
          (a.tags || []).join(' '),
          (a.replies || []).map((r) => r.body).join(' '),
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    const priRank = { high: 0, medium: 1, low: 2 };
    filtered.sort((a, b) => {
      if (sortBy === 'priority') {
        const pa = priRank[normPriority(a.priority)] ?? 1;
        const pb = priRank[normPriority(b.priority)] ?? 1;
        if (pa !== pb) return pa - pb;
      }
      if (a.file !== b.file) return (a.file || '').localeCompare(b.file || '');
      return (Number(a.anchor?.startLine) || 0) - (Number(b.anchor?.startLine) || 0);
    });
    return filtered;
  }

  renderList() {
    const items = this.getFilteredAnnotations();
    const openCount = this.annotations.filter((a) => a.status !== 'resolved').length;
    this.countBadge.textContent = `${items.length}/${this.annotations.length}`;
    this.countBadge.title = `待处理 ${openCount} 条`;

    if (!items.length) {
      this.listEl.innerHTML = `
        <div class="ann-empty">
          <div class="ann-empty-icon">✦</div>
          <div class="ann-empty-title">${this.annotations.length ? '当前筛选条件下没有批注' : '还没有批注'}</div>
          <div class="ann-empty-desc">在左侧选中任意文字、公式，或点击段落/定理旁边的「批注」按钮即可开始记录。</div>
        </div>
      `;
      return;
    }

    this.listEl.innerHTML = items.map((a) => this._renderCardHtml(a)).join('');
    this._bindCardEvents();
  }

  _renderCardHtml(a) {
    const anc = a.anchor || {};
    const sl = anc.startLine || '?';
    const el = anc.endLine && anc.endLine !== sl ? `–L${anc.endLine}` : '';
    const isResolved = a.status === 'resolved';
    const isOrphaned = a.anchorStatus === 'orphaned';
    const isReanchored = a.anchorStatus === 'reanchored';
    const isActive = a.id === this.activeAnnId;
    const isEditing = a.id === this.editingId;
    const isAi = (a.author || '').toLowerCase().startsWith('ai');
    const pri = normPriority(a.priority);
    const priInfo = PRIORITY_OPTIONS.find((p) => p.id === pri) || PRIORITY_OPTIONS[1];
    const sugText = (a.suggestedTeX || '').trim();
    const sugAction = (a.suggestionAction || (sugText ? 'replace' : '')).toLowerCase();
    const hasSuggestion = Boolean(sugAction && (sugAction === 'delete' || sugText));
    const isOtherFile = this.filter.scope === 'project' && a.file && a.file !== this.currentFile;

    const tagsHtml = (a.tags || [])
      .map((t) => `<span class="card-tag">${escapeHtml(t)}</span>`)
      .join('');

    const quoteDisplay = (anc.exactText || anc.exactTeX || '').trim();
    const repliesHtml = (a.replies || [])
      .map(
        (r) => `
        <div class="ann-reply">
          <div class="ann-reply-body">${renderMarkdownWithMath(r.body, this.katexMacros)}</div>
          <div class="ann-reply-meta">${formatTime(r.createdAt)}</div>
        </div>
      `
      )
      .join('');

    return `
      <article class="ann-card ann-color-border-${a.color || 'amber'}${isResolved ? ' is-resolved' : ''}${
      isActive ? ' is-active' : ''
    }${isOrphaned ? ' is-orphaned' : ''}" data-ann-id="${escapeHtml(a.id)}" data-file="${escapeHtml(a.file || '')}">
        <div class="ann-card-head">
          <div class="ann-card-loc">
            <button class="pri-badge pri-${pri}" data-act="cycle-priority" title="${priInfo.full}（点击可快速切换高/中/低）">${priInfo.label}</button>
            ${isAi ? `<span class="ai-badge" title="由 AI 无侵入写入的审读批注">${escapeHtml((a.author || 'AI').toUpperCase())}</span>` : ''}
            ${isOtherFile ? `<span class="card-file-pill" title="${escapeHtml(a.file)}">${escapeHtml(a.file.split('/').pop())}</span>` : ''}
            <button class="loc-badge clickable" data-act="jump" title="跳转到正文位置">L${sl}${el}</button>
            ${anc.contextEnv && anc.contextEnv !== 'paragraph' ? `<span class="env-badge">${escapeHtml(anc.contextEnv)}</span>` : ''}
            ${isReanchored ? `<span class="anchor-flag flag-reanchored" title="原文件修改后已自动重新定位">已重定位</span>` : ''}
            ${isOrphaned ? `<span class="anchor-flag flag-orphaned" title="原句可能已被删改">⚠️ 需重绑</span>` : ''}
          </div>
          <div class="ann-card-actions">
            <button class="icon-btn" data-act="toggle-status" title="${isResolved ? '重新打开' : '标记为已解决'}">${isResolved ? '↩' : '✓'}</button>
            <button class="icon-btn" data-act="jump-source" title="定位源码">‹/›</button>
            <button class="icon-btn" data-act="edit" title="编辑批注">✎</button>
            <button class="icon-btn danger" data-act="delete" title="删除批注">×</button>
          </div>
        </div>

        ${
          quoteDisplay
            ? `<div class="ann-card-quote" data-act="jump" title="点击定位原文">
                 <span class="quote-text">${escapeHtml(quoteDisplay.slice(0, 130))}${quoteDisplay.length > 130 ? '…' : ''}</span>
               </div>`
            : ''
        }

        ${
          isOrphaned
            ? `<div class="orphan-banner">
                 <span>原文已变更，无法自动匹配。</span>
                 <button class="btn btn-xs btn-ghost" data-act="rebind">重新绑定位置</button>
               </div>`
            : ''
        }

        ${
          isEditing
            ? `<div class="card-edit-box">
                 <textarea class="card-edit-ta" rows="4">${escapeHtml(a.body || '')}</textarea>
                 <div class="card-edit-tags">
                   <div class="pri-picker" title="调整优先级">
                     ${PRIORITY_OPTIONS.map(
                       (p) =>
                         `<button type="button" class="pri-pick-btn pri-${p.id}${pri === p.id ? ' selected' : ''}" data-edit-pri="${p.id}">${p.label}</button>`
                     ).join('')}
                   </div>
                   ${PRESET_TAGS.map(
                     (t) =>
                       `<button type="button" class="tag-chip${(a.tags || []).includes(t) ? ' selected' : ''}" data-edit-tag="${escapeHtml(t)}">${escapeHtml(t)}</button>`
                   ).join('')}
                 </div>
                 <div class="card-edit-actions">
                   <button class="btn btn-xs btn-ghost" data-act="cancel-edit">取消</button>
                   <button class="btn btn-xs btn-primary" data-act="save-edit">保存</button>
                 </div>
               </div>`
            : `<div class="ann-card-body">${renderMarkdownWithMath(a.body, this.katexMacros)}</div>`
        }

        ${
          hasSuggestion
            ? this._renderSuggestionBox(a, anc, sugAction, sugText)
            : ''
        }

        <div class="ann-card-foot">
          <div class="ann-card-tags">${tagsHtml}</div>
          <div class="ann-card-meta">
            <span>${formatTime(a.updatedAt || a.createdAt)}</span>
            <button class="link-btn" data-act="toggle-reply">追评${(a.replies || []).length ? ` (${a.replies.length})` : ''}</button>
          </div>
        </div>

        ${repliesHtml ? `<div class="ann-replies">${repliesHtml}</div>` : ''}

        ${
          this.replyingId === a.id
            ? `<div class="reply-box">
                 <textarea class="reply-ta" rows="2" placeholder="追加回复或修改记录（支持 $LaTeX$）..."></textarea>
                 <div class="reply-actions">
                   <button class="btn btn-xs btn-ghost" data-act="cancel-reply">取消</button>
                   <button class="btn btn-xs btn-primary" data-act="submit-reply">发送</button>
                 </div>
               </div>`
            : ''
        }
      </article>
    `;
  }

  _renderSuggestionBox(a, anc, action, sugText) {
    const metaMap = {
      replace: { badge: '修改建议', cls: 'act-replace', btn: '采纳修改', applied: '✓ 已采纳修改' },
      delete: { badge: '删除建议', cls: 'act-delete', btn: '采纳删除', applied: '✓ 已采纳删除' },
      insert_after: { badge: '后方增加', cls: 'act-insert', btn: '采纳增加', applied: '✓ 已采纳增加' },
      insert_before: { badge: '前方增加', cls: 'act-insert', btn: '采纳增加', applied: '✓ 已采纳增加' },
    };
    const m = metaMap[action] || metaMap.replace;
    const exact = (anc.exactTeX || '').trim();
    let diffHtml = '';

    if (action === 'delete') {
      diffHtml = `<pre class="diff-line diff-del diff-strike">- ${escapeHtml(exact || '（删除锚定片段）')}</pre>`;
    } else if (action === 'insert_after') {
      diffHtml =
        (exact ? `<pre class="diff-line diff-ctx">  ${escapeHtml(exact.slice(-140))}</pre>` : '') +
        `<pre class="diff-line diff-add">+ ${escapeHtml(sugText)}</pre>`;
    } else if (action === 'insert_before') {
      diffHtml =
        `<pre class="diff-line diff-add">+ ${escapeHtml(sugText)}</pre>` +
        (exact ? `<pre class="diff-line diff-ctx">  ${escapeHtml(exact.slice(0, 140))}</pre>` : '');
    } else {
      diffHtml =
        (!a.appliedAt && exact ? `<pre class="diff-line diff-del">- ${escapeHtml(exact)}</pre>` : '') +
        `<pre class="diff-line diff-add">+ ${escapeHtml(sugText)}</pre>`;
    }

    return `
      <div class="suggestion-box">
        <div class="suggestion-head">
          <span class="suggestion-title">
            <span class="sug-act-badge ${m.cls}">${m.badge}</span>
          </span>
          ${
            a.appliedAt
              ? `<span class="applied-flag">${m.applied}</span>`
              : `<div class="suggestion-btns">
                   ${sugText ? `<button class="btn btn-xs btn-ghost" data-act="copy-suggest" title="复制建议代码">复制</button>` : ''}
                   <button class="btn btn-xs ${action === 'delete' ? 'btn-danger-sm' : 'btn-primary'}" data-act="apply-suggest" title="仅在你确认后执行此改动">${m.btn}</button>
                 </div>`
          }
        </div>
        ${diffHtml}
      </div>
    `;
  }

  _bindCardEvents() {
    this.listEl.querySelectorAll('.ann-card').forEach((card) => {
      const id = card.dataset.annId;
      const ann = this.annotations.find((a) => a.id === id);
      if (!ann) return;

      card.addEventListener('click', (e) => {
        if (e.target.closest('button, textarea, input, a')) return;
        this.cb.onSelect?.(ann);
      });

      card.querySelectorAll('[data-act="jump"]').forEach((el) =>
        el.addEventListener('click', () => this.cb.onSelect?.(ann))
      );

      card.querySelector('[data-act="jump-source"]')?.addEventListener('click', () => {
        this.cb.onJumpSource?.(ann);
      });

      card.querySelector('[data-act="cycle-priority"]')?.addEventListener('click', () => {
        this.cb.onUpdate?.(ann, { priority: nextPriority(ann.priority) });
      });

      card.querySelector('[data-act="toggle-status"]')?.addEventListener('click', () => {
        const nextStatus = ann.status === 'resolved' ? 'open' : 'resolved';
        this.cb.onUpdate?.(ann, { status: nextStatus });
      });

      card.querySelector('[data-act="delete"]')?.addEventListener('click', () => {
        if (confirm('确认删除这条批注吗？')) {
          this.cb.onDelete?.(ann);
        }
      });

      card.querySelector('[data-act="rebind"]')?.addEventListener('click', () => {
        this.cb.onStartRebind?.(ann);
      });

      card.querySelector('[data-act="copy-suggest"]')?.addEventListener('click', () => {
        this.cb.onCopySuggestion?.(ann);
      });

      card.querySelector('[data-act="apply-suggest"]')?.addEventListener('click', () => {
        this.cb.onApplySuggestion?.(ann);
      });

      card.querySelector('[data-act="edit"]')?.addEventListener('click', () => {
        this.editingId = this.editingId === id ? null : id;
        this.renderList();
      });

      card.querySelector('[data-act="cancel-edit"]')?.addEventListener('click', () => {
        this.editingId = null;
        this.renderList();
      });

      card.querySelectorAll('[data-edit-pri]').forEach((btn) => {
        btn.addEventListener('click', () => {
          card.querySelectorAll('[data-edit-pri]').forEach((b) => b.classList.toggle('selected', b === btn));
        });
      });

      card.querySelectorAll('[data-edit-tag]').forEach((chip) => {
        chip.addEventListener('click', () => chip.classList.toggle('selected'));
      });

      card.querySelector('[data-act="save-edit"]')?.addEventListener('click', async () => {
        const ta = card.querySelector('.card-edit-ta');
        const selectedPri = card.querySelector('[data-edit-pri].selected')?.dataset.editPri || normPriority(ann.priority);
        const selectedTags = [...card.querySelectorAll('[data-edit-tag].selected')].map(
          (b) => b.dataset.editTag
        );
        // Preserve any custom tags not in PRESET_TAGS
        const customTags = (ann.tags || []).filter((t) => !PRESET_TAGS.includes(t));
        const body = ta.value.trim();
        if (!body) return;
        this.editingId = null;
        await this.cb.onUpdate?.(ann, { body, priority: selectedPri, tags: [...selectedTags, ...customTags] });
      });

      card.querySelector('[data-act="toggle-reply"]')?.addEventListener('click', () => {
        this.replyingId = this.replyingId === id ? null : id;
        this.renderList();
        const rta = this.listEl.querySelector(`.ann-card[data-ann-id="${CSS.escape(id)}"] .reply-ta`);
        if (rta) rta.focus();
      });

      card.querySelector('[data-act="cancel-reply"]')?.addEventListener('click', () => {
        this.replyingId = null;
        this.renderList();
      });

      card.querySelector('[data-act="submit-reply"]')?.addEventListener('click', async () => {
        const rta = card.querySelector('.reply-ta');
        const body = rta.value.trim();
        if (!body) return;
        this.replyingId = null;
        await this.cb.onAddReply?.(ann, body);
      });
    });
  }

  /**
   * Align cards vertically to match their left-pane highlight positions (Google Docs / Word style)
   * when layout === 'aligned'.
   */
  syncAlignedPositions(readerScrollEl, anchorDomMap) {
    if (this.filter.layout !== 'aligned') {
      this.listEl.querySelectorAll('.ann-card').forEach((c) => {
        c.style.marginTop = '';
      });
      return;
    }

    const readerRect = readerScrollEl.getBoundingClientRect();
    const listRect = this.listEl.getBoundingClientRect();
    const cards = [...this.listEl.querySelectorAll('.ann-card')];
    let prevBottom = 0;

    for (const card of cards) {
      card.style.marginTop = '0px';
      const target = anchorDomMap.get(card.dataset.annId);
      if (!target) continue;
      const targetRect = target.getBoundingClientRect();
      // Target top relative to scroll container content top
      const desiredTop = Math.max(0, targetRect.top - readerRect.top + readerScrollEl.scrollTop - (listRect.top - readerRect.top));
      const naturalTop = prevBottom;
      const gap = Math.max(8, desiredTop - naturalTop);
      card.style.marginTop = `${Math.min(gap, 420)}px`;
      prevBottom = naturalTop + Math.min(gap, 420) + card.offsetHeight;
    }
  }
}
