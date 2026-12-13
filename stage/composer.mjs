/** Composer editing helpers and the composer rendering block. */
import React from 'react';
import { Box, Text } from 'ink';

const h = React.createElement;

export function wordLeft(text, cursor) {
  const s = String(text || '');
  let i = Math.max(0, Math.min(cursor, s.length)) - 1;
  while (i > 0 && /\s/.test(s[i])) i -= 1;
  while (i > 0 && !/\s/.test(s[i - 1])) i -= 1;
  return i;
}

export function wordRight(text, cursor) {
  const s = String(text || '');
  let i = Math.max(0, Math.min(cursor, s.length));
  while (i < s.length && !/\s/.test(s[i])) i += 1;
  while (i < s.length && /\s/.test(s[i])) i += 1;
  return i;
}

export function lineNav(text, cursor, dir) {
  const s = String(text || '');
  const pos = Math.max(0, Math.min(cursor, s.length));
  const start = s.lastIndexOf('\n', pos - 1) + 1;
  const col = pos - start;
  if (dir < 0) {
    if (start === 0) return null;
    const prevStart = s.lastIndexOf('\n', start - 2) + 1;
    return Math.min(prevStart + col, start - 1);
  }
  const nextBreak = s.indexOf('\n', pos);
  if (nextBreak < 0) return null;
  const nextEnd = s.indexOf('\n', nextBreak + 1);
  const lineEnd = nextEnd < 0 ? s.length : nextEnd;
  return Math.min(nextBreak + 1 + col, lineEnd);
}

export function killToLineStart(value, cursor) {
  const s = String(value || '');
  const start = s.lastIndexOf('\n', Math.max(0, cursor - 1)) + 1;
  const from = start === cursor && cursor > 0 ? start - 1 : start;
  return { value: s.slice(0, from) + s.slice(cursor), cursor: from };
}

export function killToLineEnd(value, cursor) {
  const s = String(value || '');
  const nl = s.indexOf('\n', cursor);
  const to = nl < 0 ? s.length : nl === cursor ? nl + 1 : nl;
  return { value: s.slice(0, cursor) + s.slice(to), cursor };
}

export function deleteWordForward(value, cursor) {
  const s = String(value || '');
  return { value: s.slice(0, cursor) + s.slice(wordRight(s, cursor)), cursor };
}

/** Strip bracketed-paste markers and normalise CRLF to LF. */
export function sanitizeComposerInput(input) {
  return String(input || '')
    .replace(/\u001b\[(?:200|201)~/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
}

export function ComposerView({
  composer, composerCursor, view, lastLine, composerHint, t, bodyWidth, composerRule,
}) {
  return h(Box, { flexDirection: 'column', flexShrink: 0, width: bodyWidth },
    h(Text, { color: t.border, dimColor: true }, composerRule),
    composer
      ? h(Text, { wrap: 'wrap' },
        h(Text, { color: t.label }, `${t.promptSymbol} `),
        h(Text, { color: t.text }, composer.slice(0, composerCursor)),
        h(Text, { color: t.primary, inverse: true },
          composer[composerCursor] === '\n' ? ' ' : (composer[composerCursor] || ' ')),
        h(Text, { color: t.text },
          composer.slice(composer[composerCursor] === '\n' ? composerCursor : composerCursor + 1)))
      : h(Text, { wrap: 'truncate-end' },
        h(Text, { color: t.label }, `${t.promptSymbol} `),
        h(Text, {
          color: 'gray',
          italic: view !== 'stage' && !!lastLine,
          dimColor: view !== 'stage' && !!lastLine,
        }, view === 'stage' ? composerHint : (lastLine || composerHint))),
    h(Text, { color: t.border, dimColor: true }, composerRule));
}
