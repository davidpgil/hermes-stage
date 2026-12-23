/**
 * Pure transcript model for Hermes Stage.
 *
 * This module owns line budgeting, virtual-window math, timestamp buckets,
 * scrollbar geometry, and ordering. It has no React and no gateway state.
 */
import stringWidth from 'string-width';
import wrapAnsi from 'wrap-ansi';
import { wrapDisplayLine, trimTrailingSpaces, compactPreview } from './text-utils.mjs';
import { hasToolPartInArray, hasDiffPartInArray, ensureFinalText } from './turn-parts.mjs';
import { showReasoning } from './stage-config.mjs';

export function isAmbientMachine(b) {
  return Boolean(b && b.machine === true && b.peerIndicator !== true);
}

export function bubbleAlignment(b) {
  if (!b) return 'flex-end';
  if (isAmbientMachine(b)) return 'center';
  if (b.speaker === 'You') return 'flex-start';
  if (b.peerIndicator === true) return 'flex-start';
  return b.asksPeer === true ? 'flex-start' : 'flex-end';
}

export function centerLine(text, width) {
  const w = stringWidth(text);
  if (w >= width) return text;
  const left = Math.floor((width - w) / 2);
  return `${' '.repeat(left)}${text}${' '.repeat(width - w - left)}`;
}

export function machineRowLines(text, width) {
  const frame = Math.max(8, width);
  const clean = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  const lines = [];
  for (const raw of clean.split('\n')) {
    if (!raw.trim()) {
      lines.push(' '.repeat(frame));
      continue;
    }
    let current = '';
    for (const word of raw.trim().split(/ +/)) {
      if (stringWidth(word) > frame) {
        if (current) { lines.push(centerLine(current, frame)); current = ''; }
        for (const piece of wrapDisplayLine(word, frame)) {
          if (piece) lines.push(centerLine(piece, frame));
        }
        continue;
      }
      const candidate = current ? `${current} ${word}` : word;
      if (!current || stringWidth(candidate) <= frame) current = candidate;
      else { lines.push(centerLine(current, frame)); current = word; }
    }
    if (current) lines.push(centerLine(current, frame));
  }
  return lines.length ? lines : [' '.repeat(frame)];
}

export const MAX_DIFF_LINES = 12;

function diffLinesOf(value) {
  const text = String(value == null ? '' : value).replace(/\r\n?/g, '\n');
  return text ? text.split('\n').length : 0;
}

function diffBudget(value) {
  const total = diffLinesOf(value);
  if (!total) return 0;
  return 1 + Math.min(MAX_DIFF_LINES, total) + (total > MAX_DIFF_LINES ? 1 : 0);
}

/**
 * Rows a text block occupies under the same wrap rule Ink uses (`wrap-ansi`
 * with word wrapping and hard word breaks). Counting characters and taking
 * ceil() undercounts word-wrapped rows, which made the virtual window shorter
 * than the rendered transcript and clipped bubbles at the viewport edge.
 */
export function wrappedLineCount(value, width) {
  const text = String(value == null ? '' : value).replace(/\r\n?/g, '\n');
  const w = Math.max(1, Math.floor(Number(width) || 1));
  let count = 0;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/[ \t]+$/, '');
    if (!line) { count += 1; continue; }
    count += wrapAnsi(line, w, { trim: false, hard: true }).split('\n').length;
  }
  return Math.max(1, count);
}

export function bubbleParts(b, shownDisplay = null) {
  const parts = Array.isArray(b.parts) && b.parts.length
    ? b.parts
    : [{ kind: 'text', text: shownDisplay == null ? b.text : shownDisplay }];
  if (b && b.done && b.text) {
    const current = parts
      .filter((part) => part && part.kind === 'text')
      .map((part) => String(part.text || ''))
      .join('')
      .trim();
    if (current !== String(b.text).trim()) return ensureFinalText(parts, b.text);
  }
  return parts;
}

export function bubbleLineBudget(b, bubbleWidth, displayText = null, bodyWidth = bubbleWidth) {
  // Done bubbles are rendered with their stored parts, not a streaming display
  // string. Do not apply the streaming diff-hiding rule to them.
  const shownDisplay = b && b.done ? null : displayText;
  if (isAmbientMachine(b)) {
    const text = shownDisplay == null ? (b.text || '') : shownDisplay;
    const metaRow = (b.tag || (b.timestamps !== false && formatBubbleStamp(b.at))) ? 1 : 0;
    return machineRowLines(text, Math.max(8, bodyWidth)).length + metaRow + 1;
  }
  const width = Math.max(8, bubbleWidth - 2);
  const parts = bubbleParts(b, shownDisplay);
  const lastTextIndex = parts.reduce((idx, part, i) => (part.kind === 'text' ? i : idx), -1);
  const hasDiff = parts.some((part) => part.kind === 'diff');
  let lines = 0;
  parts.forEach((part, i) => {
    if (part.kind === 'tool') {
      let toolLines = 1;
      if (compactPreview(part.summary || part.result_text || '')) toolLines += 1;
      if (part.diff) toolLines += diffBudget(part.diff);
      lines += toolLines;
      return;
    }
    if (part.kind === 'diff') {
      lines += diffBudget(part.text);
      return;
    }
    if (part.kind === 'reasoning') {
      if (!showReasoning()) return;
      const reasoning = trimTrailingSpaces(part.text);
      if (!reasoning) return;
      lines += wrappedLineCount(`💭 ${reasoning}`, width);
      return;
    }
    // A displayed diff hides every text part except the last one.
    if (shownDisplay != null && hasDiff && i !== lastTextIndex) return;
    const raw = shownDisplay != null && i === lastTextIndex ? shownDisplay : part.text;
    const text = trimTrailingSpaces(raw);
    if (!text) {
      if (hasDiff) return;
      lines += 1;
      return;
    }
    lines += wrappedLineCount(text, width);
  });
  return Math.max(1, lines) + 3 + (b.tag ? 1 : 0) + 1;
}

export function tailWindow(items, lineBudget, bubbleWidth, getDisplay = () => null) {
  const out = [];
  let used = 0;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    out.push(item);
    used += bubbleLineBudget(item, bubbleWidth, getDisplay(item));
    if (used >= lineBudget) break;
  }
  return out.reverse();
}

export function virtualTranscriptWindow(items, heights, bannerHeight, topOffset, viewportHeight) {
  const banner = Math.max(0, Number(bannerHeight) || 0);
  const view = Math.max(1, Number(viewportHeight) || 1);
  const totalHeight = banner + heights.reduce((sum, h) => sum + (Number(h) || 0), 0);
  const maxScroll = Math.max(0, totalHeight - view);
  const top = Math.max(0, Math.min(maxScroll, Number(topOffset) || 0));
  const spans = [];
  if (banner > 0) spans.push({ type: 'banner', start: 0, end: banner });
  let cum = banner;
  for (let i = 0; i < items.length; i += 1) {
    const h = Math.max(0, Number(heights[i]) || 0);
    spans.push({ type: 'bubble', index: i, start: cum, end: cum + h });
    cum += h;
  }
  if (!spans.length) {
    return { startBubble: 0, endBubble: -1, includeBanner: false, localOffset: 0,
      totalHeight, maxScroll, top };
  }
  let si = spans.findIndex((span) => top < span.end);
  if (si < 0) si = spans.length - 1;
  let ei = si;
  while (ei < spans.length && spans[ei].end < top + view) ei += 1;
  if (ei >= spans.length) ei = spans.length - 1;
  const includeBanner = spans[si].type === 'banner';
  const startBubble = includeBanner ? 0 : spans[si].index;
  const endBubble = spans[ei].type === 'bubble' ? spans[ei].index : startBubble - 1;
  return {
    startBubble,
    endBubble,
    includeBanner,
    localOffset: Math.max(0, top - spans[si].start),
    totalHeight,
    maxScroll,
    top,
  };
}

export function bubbleOffset(heights, bannerHeight, index) {
  let offset = Math.max(0, Number(bannerHeight) || 0);
  for (let i = 0; i < index; i += 1) offset += Math.max(0, Number(heights[i]) || 0);
  return offset;
}

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function timeBuckets(items) {
  const out = [];
  let year = null;
  let month = null;
  let day = null;
  items.forEach((item, index) => {
    const ms = Number(item && item.at);
    if (!Number.isFinite(ms)) return;
    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) return;
    const y = date.getFullYear();
    const m = date.getMonth();
    const d = date.getDate();
    if (y !== year) {
      out.push({ level: 0, label: String(y), index, key: `y${y}`, year: y, month: null, day: null });
      year = y; month = null; day = null;
    }
    if (m !== month) {
      out.push({ level: 1, label: MONTH_LABELS[m], index, key: `m${y}-${m}`, year: y, month: m, day: null });
      month = m; day = null;
    }
    if (d !== day) {
      out.push({ level: 2, label: String(d).padStart(2, '0'), index, key: `d${y}-${m}-${d}`, year: y, month: m, day: d });
      day = d;
    }
  });
  return out;
}

export function timelinePrefix(level) {
  if (Number(level) === 0) return '';
  if (Number(level) === 1) return '├ ';
  if (Number(level) === 2) return '│ ├ ';
  return '';
}

/** Nearest year and month buckets at or before the active bucket. */
export function timelineContext(buckets, activeBucket) {
  if (!Array.isArray(buckets) || !buckets.length) {
    return { yearIndex: -1, monthIndex: -1, yearLabel: '', monthLabel: '' };
  }
  const idx = Math.max(0, Math.min(buckets.length - 1, Number(activeBucket) || 0));
  let yearIndex = -1;
  let monthIndex = -1;
  for (let i = idx; i >= 0; i -= 1) {
    if (buckets[i].level === 0) { yearIndex = i; break; }
  }
  for (let i = idx; i >= 0; i -= 1) {
    if (buckets[i].level === 1) { monthIndex = i; break; }
  }
  return {
    yearIndex,
    monthIndex,
    yearLabel: yearIndex >= 0 ? buckets[yearIndex].label : '',
    monthLabel: monthIndex >= 0 ? buckets[monthIndex].label : '',
  };
}

export function scrollbarLines(offset, total, visible) {
  const vp = Math.max(0, Math.min(visible, total));
  if (!vp) return [];
  if (total <= vp) return Array(vp).fill('┃');
  const thumb = Math.max(1, Math.round((vp * vp) / total));
  const travel = Math.max(1, vp - thumb);
  const pos = Math.max(0, Math.min(offset, total - vp));
  const track = Math.max(1, total - vp);
  const top = Math.max(0, Math.min(travel, Math.round((pos / track) * travel)));
  const below = Math.max(0, vp - top - thumb);
  return [
    ...Array(top).fill('│'),
    ...Array(thumb).fill('┃'),
    ...Array(below).fill('│'),
  ];
}

/**
 * Dominant profile speaker for each scrollbar row, weighted by bubble height.
 * Rows with no profile speech (the user, machine rows, or the banner) return
 * null so the caller can fall back to the muted track color.
 */
export function scrollbarSpeakers(items, heights, bannerHeight, rows) {
  const count = Math.max(0, Math.floor(Number(rows) || 0));
  const out = new Array(count).fill(null);
  const list = Array.isArray(items) ? items : [];
  const hs = Array.isArray(heights) ? heights : [];
  const banner = Math.max(0, Number(bannerHeight) || 0);
  let total = banner;
  for (let i = 0; i < list.length; i += 1) total += Math.max(0, Number(hs[i]) || 0);
  if (!count || total <= 0) return out;
  const spans = [];
  let cum = banner;
  for (let i = 0; i < list.length; i += 1) {
    const h = Math.max(0, Number(hs[i]) || 0);
    const speaker = list[i] && list[i].speaker;
    if (h > 0 && speaker && speaker !== 'You') spans.push({ speaker, start: cum, end: cum + h });
    cum += h;
  }
  if (!spans.length) return out;
  for (let r = 0; r < count; r += 1) {
    const start = (r / count) * total;
    const end = ((r + 1) / count) * total;
    const weights = new Map();
    for (const span of spans) {
      const overlap = Math.min(end, span.end) - Math.max(start, span.start);
      if (overlap > 0) weights.set(span.speaker, (weights.get(span.speaker) || 0) + overlap);
    }
    let best = null;
    let bestWeight = 0;
    for (const [speaker, weight] of weights) {
      if (weight > bestWeight) { best = speaker; bestWeight = weight; }
    }
    out[r] = best;
  }
  return out;
}

export function formatBubbleStamp(at) {
  const ms = Number(at);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function sortBubblesByAt(items) {
  return (Array.isArray(items) ? items.slice() : [])
    .sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));
}

export function hasToolPart(bubble) {
  return hasToolPartInArray(bubble && bubble.parts);
}

export function hasDiffPart(bubble) {
  return hasDiffPartInArray(bubble && bubble.parts);
}

export function transcriptOrder(items) {
  const list = Array.isArray(items) ? items : [];
  return sortBubblesByAt(list.filter((b) => {
    if (!b) return false;
    if (b.done) return Boolean(b.text || hasToolPart(b) || hasDiffPart(b));
    return true;
  }));
}
