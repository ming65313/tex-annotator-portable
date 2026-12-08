/**
 * Selection-to-TeX Anchor Extraction & DOM Highlight Applicator
 * - Extracts rich multi-anchors (exactTeX, exactText, prefix, suffix, startLine, endLine, contextEnv, nearestLabel, section)
 *   from user DOM selections (including selections spanning KaTeX math spans!) or whole logical blocks.
 * - Renders persistent highlights on the left reading pane and links clicks bidirectionally.
 */

import { offsetToLine } from './tex-parser.js';

/** Extract plain text AND reconstructed TeX from a DOM node/fragment (turning .tex-math back into its data-tex!). */
function extractTeXFromFragment(node) {
  let out = '';
  const walk = (el) => {
    if (el.nodeType === Node.TEXT_NODE) {
      out += el.nodeValue || '';
      return;
    }
    if (el.nodeType !== Node.ELEMENT_NODE) return;
    if (el.classList.contains('block-gutter-actions')) return;
    if (el.classList.contains('tex-math') && el.dataset.tex) {
      out += el.dataset.tex;
      return;
    }
    if (el.classList.contains('katex-mathml') || el.classList.contains('katex-html')) {
      return;
    }
    for (const child of el.childNodes) {
      walk(child);
    }
  };
  walk(node);
  return out;
}

/** Normalize rendered typography back toward LaTeX for matching against rawTeX. */
function normalizeForMatch(s) {
  return s
    .replace(/\u00a0/g, ' ')
    .replace(/—/g, '---')
    .replace(/–/g, '--')
    .replace(/“/g, '``')
    .replace(/”/g, "''")
    .replace(/\s+/g, ' ')
    .trim();
}

/** Find best matching substring inside blockRawTeX corresponding to selected reconstructed TeX. */
function matchInRawTeX(rawTex, candidate) {
  if (!rawTex || !candidate) return null;
  // 1. Direct exact hit
  let idx = rawTex.indexOf(candidate);
  if (idx !== -1) return { start: idx, end: idx + candidate.length, exact: rawTex.slice(idx, idx + candidate.length) };

  // 2. Typography-normalized exact hit
  const normCand = normalizeForMatch(candidate);
  idx = rawTex.indexOf(normCand);
  if (idx !== -1) return { start: idx, end: idx + normCand.length, exact: rawTex.slice(idx, idx + normCand.length) };

  // 3. Whitespace-flexible regex match on tokens (handles line wraps inside .tex paragraphs)
  const trimmed = normCand.slice(0, 260);
  if (trimmed.length >= 4) {
    const tokens = trimmed.split(/\s+/).filter(Boolean);
    if (tokens.length >= 1 && tokens.length <= 40) {
      const escaped = tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      // Allow whitespace or simple LaTeX formatting wrappers between words
      const reStr = escaped.join('[\\s~]+(?:\\\\(?:emph|textbf|textit|textup|mathit|mathrm)\\{)?');
      try {
        const m = rawTex.match(new RegExp(reStr));
        if (m && m.index !== undefined) {
          return { start: m.index, end: m.index + m[0].length, exact: m[0] };
        }
      } catch {
        // ignore regex complexity errors
      }
    }
  }
  return null;
}

/** Find nearest enclosing .tex-block element for a DOM node. */
function findEnclosingBlock(node) {
  let el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  while (el && el !== document.body) {
    if (el.dataset && el.dataset.blockId) return el;
    el = el.parentElement;
  }
  return null;
}

/** Build a multi-anchor from the current browser Selection inside #reader-content. */
export function buildAnchorFromSelection(selection, readerEl, parsedDoc, rawFullTex) {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!readerEl.contains(range.commonAncestorContainer)) return null;

  const exactText = selection.toString().replace(/\s+/g, ' ').trim();
  if (!exactText) return null;

  const startBlockEl = findEnclosingBlock(range.startContainer);
  const endBlockEl = findEnclosingBlock(range.endContainer);
  const blockEl = startBlockEl || endBlockEl;
  if (!blockEl) return null;

  const blockInfo = parsedDoc.blockMap.get(blockEl.dataset.blockId);
  if (!blockInfo) return null;

  // Clone range contents to reconstruct TeX (preserving data-tex on math spans!)
  let candTeX = '';
  const mathAncestor =
    (range.startContainer.nodeType === Node.ELEMENT_NODE
      ? range.startContainer
      : range.startContainer.parentElement
    )?.closest?.('.tex-math');

  if (mathAncestor && mathAncestor.contains(range.endContainer) && mathAncestor.dataset.tex) {
    candTeX = mathAncestor.dataset.tex;
  } else {
    const frag = range.cloneContents();
    candTeX = extractTeXFromFragment(frag).replace(/\s+/g, ' ').trim();
  }

  const normFull = rawFullTex.replace(/\r\n/g, '\n');
  const blockRaw = normFull.slice(blockInfo.startOffset, blockInfo.endOffset);
  const match = matchInRawTeX(blockRaw, candTeX) || matchInRawTeX(blockRaw, exactText);

  let startOffset = blockInfo.startOffset;
  let endOffset = blockInfo.endOffset;
  let exactTeX = candTeX || exactText;

  if (match) {
    startOffset = blockInfo.startOffset + match.start;
    endOffset = blockInfo.startOffset + match.end;
    exactTeX = match.exact;
  } else {
    // Fallback to block range if exact match inside TeX couldn't be pinpointed
    exactTeX = candTeX.length >= 4 ? candTeX : blockInfo.rawTeX.slice(0, 200);
  }

  const startLine = offsetToLine(parsedDoc.lineStarts, startOffset);
  const endLine = offsetToLine(parsedDoc.lineStarts, Math.max(startOffset, endOffset - 1));
  const prefix = normFull.slice(Math.max(0, startOffset - 60), startOffset);
  const suffix = normFull.slice(endOffset, Math.min(normFull.length, endOffset + 60));

  // Rendered text prefix/suffix inside block for DOM highlighting
  const blockPlain = getBlockCleanText(blockEl);
  const textIdx = blockPlain.indexOf(exactText);
  const textPrefix = textIdx > 0 ? blockPlain.slice(Math.max(0, textIdx - 40), textIdx) : '';
  const textSuffix = textIdx >= 0 ? blockPlain.slice(textIdx + exactText.length, textIdx + exactText.length + 40) : '';

  return {
    anchorType: 'selection',
    anchor: {
      blockId: blockInfo.id,
      startLine,
      endLine,
      startOffset,
      endOffset,
      exactTeX,
      exactText: exactText.slice(0, 300),
      prefix,
      suffix,
      textPrefix,
      textSuffix,
      contextEnv: blockInfo.env || 'paragraph',
      nearestLabel: blockInfo.label || '',
      section: blockInfo.section || '',
    },
  };
}

/** Build a multi-anchor for an entire rendered block (theorem, proof, formula, table, figure, paragraph). */
export function buildAnchorFromBlock(blockId, parsedDoc, rawFullTex) {
  const blockInfo = parsedDoc.blockMap.get(blockId);
  if (!blockInfo) return null;
  const normFull = rawFullTex.replace(/\r\n/g, '\n');
  const snippet = blockInfo.rawTeX.length > 260 ? blockInfo.rawTeX.slice(0, 260) : blockInfo.rawTeX;
  const prefix = normFull.slice(Math.max(0, blockInfo.startOffset - 60), blockInfo.startOffset);
  const suffix = normFull.slice(blockInfo.endOffset, Math.min(normFull.length, blockInfo.endOffset + 60));

  return {
    anchorType: 'block',
    anchor: {
      blockId: blockInfo.id,
      startLine: blockInfo.startLine,
      endLine: blockInfo.endLine,
      startOffset: blockInfo.startOffset,
      endOffset: blockInfo.endOffset,
      exactTeX: snippet,
      exactText: `[${blockInfo.env}] L${blockInfo.startLine}-L${blockInfo.endLine}`,
      prefix,
      suffix,
      contextEnv: blockInfo.env || 'paragraph',
      nearestLabel: blockInfo.label || '',
      section: blockInfo.section || '',
    },
  };
}

/** Collect visible text nodes inside a block (excluding gutter action buttons & katex-mathml). */
function collectTextNodes(root) {
  const nodes = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
      const p = node.parentElement;
      if (!p) return NodeFilter.FILTER_REJECT;
      if (p.closest('.block-gutter-actions, .katex-mathml, .tex-label-pill')) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let cur;
  while ((cur = walker.nextNode())) {
    nodes.push(cur);
  }
  return nodes;
}

function getBlockCleanText(blockEl) {
  return collectTextNodes(blockEl)
    .map((n) => n.nodeValue)
    .join('')
    .replace(/\s+/g, ' ');
}

/** Find the best matching .tex-block DOM element for an annotation based on line overlap. */
export function findBlockElForAnnotation(readerEl, ann) {
  const anc = ann.anchor || {};
  const blocks = [...readerEl.querySelectorAll('.tex-block[data-line-start]')];
  if (!blocks.length) return null;

  const sl = Number(anc.startLine) || 0;
  const el = Number(anc.endLine) || sl;

  // Prefer deepest/narrowest block containing sl..el
  let best = null;
  let bestSpan = Infinity;
  for (const b of blocks) {
    const bs = Number(b.dataset.lineStart);
    const be = Number(b.dataset.lineEnd);
    if (sl >= bs && sl <= be) {
      const span = be - bs;
      if (span <= bestSpan) {
        bestSpan = span;
        best = b;
      }
    }
  }
  if (best) return best;

  // Fallback: closest line start
  let closest = null;
  let minDist = Infinity;
  for (const b of blocks) {
    const bs = Number(b.dataset.lineStart);
    const dist = Math.abs(bs - sl);
    if (dist < minDist) {
      minDist = dist;
      closest = b;
    }
  }
  return minDist <= 20 ? closest : null;
}

/**
 * Wrap matching text inside a block element with <mark class="ann-highlight ...">.
 * Returns the first highlighted element, or null if text couldn't be wrapped inline.
 */
function wrapInlineHighlight(blockEl, ann) {
  const anc = ann.anchor || {};
  const target = (anc.exactText || '').trim();
  if (!target || target.length < 2 || ann.anchorType === 'block') return null;

  // Check if target corresponds to a single .tex-math element via exactTeX
  if (anc.exactTeX && (anc.exactTeX.startsWith('$') || anc.exactTeX.startsWith('\\(') || anc.exactTeX.startsWith('\\['))) {
    const maths = blockEl.querySelectorAll('.tex-math[data-tex]');
    for (const m of maths) {
      if (m.dataset.tex === anc.exactTeX) {
        m.classList.add('ann-math-highlight', `ann-color-${ann.color || 'amber'}`);
        m.dataset.annId = ann.id;
        return m;
      }
    }
  }

  // Otherwise locate exactText across visible non-KaTeX text nodes
  const textNodes = collectTextNodes(blockEl).filter((n) => !n.parentElement.closest('.katex'));
  if (!textNodes.length) return null;

  let full = '';
  const map = [];
  for (const tn of textNodes) {
    const val = tn.nodeValue;
    const start = full.length;
    full += val;
    map.push({ node: tn, start, end: full.length });
  }

  // Direct search first, then whitespace-collapsed search
  let matchStart = full.indexOf(target);
  let matchEnd = matchStart !== -1 ? matchStart + target.length : -1;

  if (matchStart === -1) {
    const words = target.split(/\s+/).filter(Boolean).slice(0, 12);
    if (words.length >= 2) {
      const re = new RegExp(
        words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'),
        'i'
      );
      const m = full.match(re);
      if (m && m.index !== undefined) {
        matchStart = m.index;
        matchEnd = m.index + m[0].length;
      }
    }
  }

  if (matchStart === -1 || matchEnd <= matchStart) return null;

  // Wrap intersecting text nodes (iterate backwards so splits don't invalidate earlier offsets)
  let firstMark = null;
  for (let i = map.length - 1; i >= 0; i--) {
    const seg = map[i];
    if (seg.end <= matchStart || seg.start >= matchEnd) continue;
    const localStart = Math.max(0, matchStart - seg.start);
    const localEnd = Math.min(seg.node.nodeValue.length, matchEnd - seg.start);
    if (localEnd <= localStart) continue;

    try {
      const range = document.createRange();
      range.setStart(seg.node, localStart);
      range.setEnd(seg.node, localEnd);
      const mark = document.createElement('mark');
      mark.className = `ann-highlight ann-color-${ann.color || 'amber'}${
        ann.status === 'resolved' ? ' is-resolved' : ''
      }`;
      mark.dataset.annId = ann.id;
      mark.title = (ann.body || '').slice(0, 120);
      range.surroundContents(mark);
      firstMark = mark;
    } catch {
      // Ignore overlapping range wrap edge cases; block badge still links cleanly
    }
  }
  return firstMark;
}

/**
 * Apply all current-file annotations as visual highlights + block badges onto #reader-content.
 * Returns Map<annId, HTMLElement> for scrolling and aligned-mode positioning.
 */
export function applyHighlightsToReader(readerEl, annotations, activeAnnId = null) {
  const anchorDomMap = new Map();

  // Clear previous highlights & block badges
  readerEl.querySelectorAll('mark.ann-highlight').forEach((m) => {
    const parent = m.parentNode;
    while (m.firstChild) parent.insertBefore(m.firstChild, m);
    parent.removeChild(m);
    parent.normalize();
  });
  readerEl.querySelectorAll('.ann-math-highlight').forEach((el) => {
    el.className = el.className
      .split(/\s+/)
      .filter((c) => !c.startsWith('ann-'))
      .join(' ');
    delete el.dataset.annId;
  });
  readerEl.querySelectorAll('.tex-block.has-block-ann').forEach((el) => {
    el.classList.remove('has-block-ann', 'is-ann-active');
    el.querySelectorAll('.block-ann-pills').forEach((p) => p.remove());
  });

  const blockAnnGroups = new Map();

  for (const ann of annotations) {
    if (ann.anchorStatus === 'orphaned') continue;
    const blockEl = findBlockElForAnnotation(readerEl, ann);
    if (!blockEl) continue;

    let targetEl = null;
    if (ann.anchorType !== 'block') {
      targetEl = wrapInlineHighlight(blockEl, ann);
    }

    if (!targetEl) {
      // Attach block-level pill indicator
      blockEl.classList.add('has-block-ann');
      if (!blockAnnGroups.has(blockEl)) blockAnnGroups.set(blockEl, []);
      blockAnnGroups.get(blockEl).push(ann);
      targetEl = blockEl;
    }

    if (ann.id === activeAnnId) {
      targetEl.classList.add('is-ann-active');
    }
    anchorDomMap.set(ann.id, targetEl);
  }

  // Render subtle pill chips on blocks that have block-level or formula-level annotations
  for (const [blockEl, anns] of blockAnnGroups.entries()) {
    const bar = document.createElement('div');
    bar.className = 'block-ann-pills';
    for (const a of anns) {
      const btn = document.createElement('button');
      btn.className = `block-ann-pill ann-color-${a.color || 'amber'}${a.status === 'resolved' ? ' is-resolved' : ''}${
        a.id === activeAnnId ? ' is-ann-active' : ''
      }`;
      btn.dataset.annId = a.id;
      const tagTxt = (a.tags && a.tags[0]) || '批注';
      btn.textContent = `${tagTxt}: ${(a.body || '').slice(0, 26)}${(a.body || '').length > 26 ? '…' : ''}`;
      bar.appendChild(btn);
    }
    blockEl.insertBefore(bar, blockEl.firstChild);
  }

  return anchorDomMap;
}

/** O(1) active highlight switch without tearing down or re-walking DOM highlights. */
export function setActiveHighlight(readerEl, activeAnnId) {
  readerEl.querySelectorAll('.is-ann-active').forEach((el) => el.classList.remove('is-ann-active'));
  if (!activeAnnId) return;
  const escaped = CSS.escape(activeAnnId);
  readerEl
    .querySelectorAll(`[data-ann-id="${escaped}"]`)
    .forEach((el) => el.classList.add('is-ann-active'));
}
