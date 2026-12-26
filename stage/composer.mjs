/** Composer editing helpers and the composer rendering block. */
import React from 'react';
import { Box, Text } from 'ink';
import stringWidth from 'string-width';
import { graphemes } from './text-utils.mjs';

const h = React.createElement;

export function wordLeft(text, cursor) {
  const chars = graphemes(text);
  let i = Math.max(0, Math.min(Number(cursor) || 0, chars.length)) - 1;
  while (i > 0 && /\s/.test(chars[i])) i -= 1;
  while (i > 0 && !/\s/.test(chars[i - 1])) i -= 1;
  return i;
}

export function wordRight(text, cursor) {
  const chars = graphemes(text);
  let i = Math.max(0, Math.min(Number(cursor) || 0, chars.length));
  while (i < chars.length && !/\s/.test(chars[i])) i += 1;
  while (i < chars.length && /\s/.test(chars[i])) i += 1;
  return i;
}

export function lineNav(text, cursor, dir) {
  const chars = graphemes(text);
  const pos = Math.max(0, Math.min(Number(cursor) || 0, chars.length));
  const start = chars.lastIndexOf('\n', pos - 1) + 1;
  const col = pos - start;
  if (dir < 0) {
    if (start === 0) return null;
    const prevStart = chars.lastIndexOf('\n', start - 2) + 1;
    return Math.min(prevStart + col, start - 1);
  }
  const nextBreak = chars.indexOf('\n', pos);
  if (nextBreak < 0) return null;
  const nextEnd = chars.indexOf('\n', nextBreak + 1);
  const lineEnd = nextEnd < 0 ? chars.length : nextEnd;
  return Math.min(nextBreak + 1 + col, lineEnd);
}

export function killToLineStart(value, cursor) {
  const chars = graphemes(value);
  if (cursor <= 0) return { value: chars.join(''), cursor: 0 };
  const start = chars.lastIndexOf('\n', Math.max(0, cursor - 1)) + 1;
  const from = start === cursor && cursor > 0 ? start - 1 : start;
  return { value: chars.slice(0, from).join('') + chars.slice(cursor).join(''), cursor: from };
}

export function killToLineEnd(value, cursor) {
  const chars = graphemes(value);
  const nl = chars.indexOf('\n', cursor);
  const to = nl < 0 ? chars.length : nl === cursor ? nl + 1 : nl;
  return { value: chars.slice(0, cursor).join('') + chars.slice(to).join(''), cursor };
}

export function deleteWordForward(value, cursor) {
  const chars = graphemes(value);
  return { value: chars.slice(0, cursor).join('') + chars.slice(wordRight(value, cursor)).join(''), cursor };
}

/** Strip bracketed-paste markers and normalise CRLF to LF. */
export function sanitizeComposerInput(input) {
  return String(input || '')
    .replace(/\u001b\[(?:200|201)~/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
}

export const COMPOSER_MAX_LINES = 8;

/**
 * Wrap the composer text into terminal rows and locate the cursor.
 *
 * The prompt symbol is part of the first row, so the first row has its width
 * less the symbol. Hard newlines start a new row. The returned window always
 * contains the cursor row, so a large draft never hides the character being
 * typed. The result is pure data: callers render the rows without relying on
 * Ink's implicit wrapping.
 */
export function layoutComposer(value, cursor, width, promptSymbol = '❯', maxLines = COMPOSER_MAX_LINES) {
  const text = String(value == null ? '' : value);
  const charsAll = graphemes(text);
  const pos = Math.max(0, Math.min(Number(cursor) || 0, charsAll.length));
  const prompt = `${String(promptSymbol || '❯')} `;
  const contentWidth = Math.max(6, Number(width) || 20);
  const promptWidth = stringWidth(prompt);
  const lines = [];
  let chars = [];
  let used = 0;
  let capacity = Math.max(1, contentWidth - promptWidth - 1);
  let found = false;
  let cursorLine = 0;
  let cursorIndex = 0;

  const commit = () => {
    lines.push({ prefix: lines.length === 0 ? prompt : '', chars });
    chars = [];
    used = 0;
    // Reserve one cell for the cursor block even when the draft ends on a full
    // row; otherwise the inverse cursor is clipped by the row width.
    capacity = Math.max(1, contentWidth - 1);
  };

  let offset = 0;
  for (const glyph of charsAll) {
    const glyphWidth = stringWidth(glyph);
    if (glyph === '\n') {
      if (!found && pos === offset) {
        found = true;
        cursorLine = lines.length;
        cursorIndex = chars.length;
      }
      commit();
      offset += 1;
      continue;
    }
    if (used > 0 && used + glyphWidth > capacity) commit();
    if (!found && pos === offset) {
      found = true;
      cursorLine = lines.length;
      cursorIndex = chars.length;
    }
    chars.push(glyph);
    used += glyphWidth;
    offset += 1;
  }
  if (!found) {
    cursorLine = lines.length;
    cursorIndex = chars.length;
  }
  commit();

  const totalLines = lines.length;
  const visible = Math.max(1, Math.min(Math.max(1, Number(maxLines) || 1), totalLines));
  const start = Math.max(0, Math.min(totalLines - visible, cursorLine - visible + 1));
  return {
    lines: lines.slice(start, start + visible),
    cursorLine: cursorLine - start,
    cursorIndex,
    start,
    totalLines,
  };
}

export function ComposerView({
  composer, composerCursor, view, lastLine, composerHint, t, bodyWidth, composerRule, layout = null,
  boxRef = null,
}) {
  const rows = [];
  if (layout && layout.lines.length) {
    layout.lines.forEach((line, i) => {
      const active = i === layout.cursorLine;
      const prefix = line.prefix || '';
      if (!prefix && !line.chars.length && !active) {
        rows.push(h(Text, { key: `composer-row-${i}`, wrap: 'truncate-end' }, ' '));
        return;
      }
      if (!active) {
        rows.push(h(Text, { key: `composer-row-${i}`, wrap: 'truncate-end' },
          prefix ? h(Text, { color: t.label }, prefix) : null,
          h(Text, { color: t.text }, line.chars.join('') || ' ')));
        return;
      }
      const cursorIndex = Math.max(0, Math.min(Number(layout.cursorIndex) || 0, line.chars.length));
      const before = line.chars.slice(0, cursorIndex).join('');
      const cursorGlyph = line.chars[cursorIndex] || ' ';
      const after = line.chars.slice(cursorIndex + 1).join('');
      rows.push(h(Text, { key: `composer-row-${i}`, wrap: 'truncate-end' },
        prefix ? h(Text, { color: t.label }, prefix) : null,
        before ? h(Text, { color: t.text }, before) : null,
        h(Text, { color: t.primary, inverse: true }, cursorGlyph),
        after ? h(Text, { color: t.text }, after) : null));
    });
  } else {
    rows.push(h(Text, { key: 'composer-hint', wrap: 'truncate-end' },
      h(Text, { color: t.label }, `${t.promptSymbol} `),
      h(Text, {
        color: 'gray',
        italic: view !== 'stage' && !!lastLine,
        dimColor: view !== 'stage' && !!lastLine,
      }, view === 'stage' ? composerHint : (lastLine || composerHint))));
  }
  return h(Box, { ref: boxRef, flexDirection: 'column', flexShrink: 0, width: bodyWidth },
    h(Text, { color: t.border, dimColor: true }, composerRule),
    ...rows,
    h(Text, { color: t.border, dimColor: true }, composerRule));
}
