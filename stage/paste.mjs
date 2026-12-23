/**
 * Large-paste collapse, matching the stock Hermes TUI.
 *
 * A paste of five or more lines, or 2000 or more characters, is replaced by a
 * `[[ … N lines … ]]` chip in the composer. The chip's body is kept on a token
 * and expanded again for the model payload at submit time. Ctrl+P toggles the
 * chip back into editable text and folds it back.
 */

import { graphemes } from './text-utils.mjs';

export const LARGE_PASTE_LINES = 5;
export const LARGE_PASTE_CHARS = 2000;
export const MAX_PASTE_CHARS = 8000;
export const MAX_PASTE_TOKENS = 8;

const WS_RE = /\s+/g;

export function graphemeLength(value) {
  return graphemes(String(value ?? '')).length;
}

export function sliceGraphemes(value, max) {
  const limit = Math.max(0, Math.floor(Number(max) || 0));
  return graphemes(String(value ?? '')).slice(0, limit).join('');
}

/** Stock strips incidental trailing newlines from a clipboard paste. */
export function stripTrailingPasteNewlines(value) {
  return String(value ?? '').replace(/[\r\n]+$/, '');
}

export function edgePreviewParts(s, head = 16, tail = 28) {
  const one = String(s == null ? '' : s).replace(WS_RE, ' ').trim().replace(/\]\]/g, '] ]');
  if (!one) return { head: '', tail: '', full: '' };
  const chars = graphemes(one);
  if (chars.length <= head + tail + 4) return { head: one, tail: '', full: one };
  return {
    head: chars.slice(0, head).join('').trimEnd(),
    tail: chars.slice(-tail).join('').trimStart(),
    full: one,
  };
}

/** Single-line head/tail preview used inside the chip label. */
export function edgePreview(s, head = 16, tail = 28) {
  const parts = edgePreviewParts(s, head, tail);
  return parts.tail ? `${parts.head}.. ${parts.tail}` : parts.full;
}

/** `[[ <preview> N lines ]]` chip label for a collapsed paste. */
export function pasteTokenLabel(text, lineCount) {
  const preview = edgePreviewParts(text);
  const chip = `${lineCount} lines`;
  if (!preview.full) return `[[ ${chip} ]]`;
  return preview.tail
    ? `[[ ${preview.head}.. ${chip} .. ${preview.tail} ]]`
    : `[[ ${preview.full} ${chip} ]]`;
}

export function shouldCollapsePaste(text, lineCount) {
  return lineCount >= LARGE_PASTE_LINES || graphemeLength(text) >= LARGE_PASTE_CHARS;
}

export function stripPasteChips(value) {
  return String(value ?? '').replace(/\[\[[^\n]*?\]\]/g, ' ');
}

export function capPasteBody(value, limit = MAX_PASTE_CHARS) {
  const text = String(value ?? '');
  if (graphemeLength(text) <= limit) return text;
  const marker = '\n… [paste truncated]';
  return sliceGraphemes(text, Math.max(0, limit - graphemeLength(marker))) + marker;
}

/**
 * Keep `span` on the same characters across an edit `prev` -> `next`.
 * Typing inside the span (or at its end) grows it; typing before shifts it;
 * replacing the whole span ends it.
 */
export function shiftSpan(prev, next, span) {
  if (!span) return null;
  if (prev === next) return span;

  const max = Math.min(prev.length, next.length);
  let head = 0;
  while (head < max && prev[head] === next[head]) head += 1;

  let tail = 0;
  while (tail < max - head && prev[prev.length - 1 - tail] === next[next.length - 1 - tail]) {
    tail += 1;
  }

  const oldEnd = prev.length - tail;
  const newEnd = next.length - tail;
  const delta = newEnd - oldEnd;
  let { end, start } = span;

  if (oldEnd <= start) {
    start += delta;
    end += delta;
  } else if (head > end) {
    // edit after the span: nothing moves
  } else if (head >= start && oldEnd <= end) {
    end += delta;
  } else if (head <= start && oldEnd >= end) {
    return null;
  } else if (head < start) {
    start = head;
    end += delta;
  } else {
    end = newEnd;
  }

  return end > start ? { end, start } : null;
}

/** Every chip occurrence in `value`, in text order. */
function tokenChips(value, tokens) {
  const seen = new Map();
  const chips = [];
  for (const token of tokens || []) {
    const from = seen.get(token.label) ?? 0;
    const at = value.indexOf(token.label, from);
    if (at < 0) continue;
    seen.set(token.label, at + token.label.length);
    chips.push({ at, token });
  }
  return chips.sort((a, b) => a.at - b.at);
}

export const pasteChips = (value, tokens) =>
  tokenChips(value, tokens).filter((c) => c.token.kind === 'paste' || c.token.kind == null);

/**
 * Expand the chip under the cursor (or the last chip) into editable text.
 * The token leaves the list: its body is now ordinary draft text inside `span`.
 */
export function expandPasteChip(value, cursor, tokens) {
  const chips = pasteChips(value, tokens);
  const chip = chips.find((c) => cursor >= c.at && cursor <= c.at + c.token.label.length)
    ?? chips.at(-1);
  if (!chip) return null;

  const text = chip.token.text ?? '';
  return {
    cursor: chip.at + text.length,
    span: { end: chip.at + text.length, start: chip.at },
    tokens: (tokens || []).filter((t) => t !== chip.token),
    value: value.slice(0, chip.at) + text + value.slice(chip.at + chip.token.label.length),
  };
}

/**
 * Fold the expanded span back into a chip whose payload is the span's current
 * text. A span that holds another live chip is not folded.
 */
export function collapsePasteSpan(value, span, tokens) {
  if (tokenChips(value, tokens || []).some(
    (c) => c.at < span.end && c.at + c.token.label.length > span.start,
  )) {
    return null;
  }

  const text = capPasteBody(value.slice(span.start, span.end));
  const label = pasteTokenLabel(text, text.split('\n').length);
  const token = { kind: 'paste', label, text };
  const before = value.slice(0, span.start).split(label).length - 1;
  let seen = 0;
  let at = (tokens || []).length;
  for (let i = 0; i < (tokens || []).length; i += 1) {
    if (tokens[i].label === label && seen++ === before) {
      at = i;
      break;
    }
  }

  return {
    cursor: span.start + label.length,
    tokens: [...tokens.slice(0, at), token, ...tokens.slice(at)],
    value: value.slice(0, span.start) + label + value.slice(span.end),
  };
}

/** Replace each chip occurrence with its stored body, in list order. */
export function expandTokens(value, tokens) {
  let out = String(value ?? '');
  for (const token of tokens || []) {
    const at = out.indexOf(token.label);
    if (at < 0) continue;
    out = out.slice(0, at) + (token.text ?? '') + out.slice(at + token.label.length);
  }
  return out;
}
