/**
 * Composer draft store and view.
 *
 * Keystrokes update this store and re-render only ComposerHost. The Stage root
 * reads the store through a ref and is told only when the visible row count or
 * the slash-menu row count changes, because those change the transcript viewport.
 */
import React from 'react';
import { Box, Text, useStdout } from 'ink';
import stringWidth from 'string-width';
import { slashCatalogItems, composerToken, isAtWord, isPathWord, mergeAtItems } from './commands.mjs';
import { ComposerView, layoutComposer, sanitizeComposerInput, wordLeft, wordRight } from './composer.mjs';
import { scrollbarLines } from './transcript-model.mjs';
import { measureBox } from './box-metrics.mjs';
import {
  shouldCollapsePaste, pasteTokenLabel, pasteChips, shiftSpan, expandPasteChip,
  collapsePasteSpan, capPasteBody, graphemeLength, sliceGraphemes,
  stripTrailingPasteNewlines, MAX_PASTE_CHARS, MAX_PASTE_TOKENS,
} from './paste.mjs';

const h = React.createElement;

function ansiFg(color, text) {
  if (!text) return '';
  if (typeof color === 'string' && color.startsWith('#') && color.length >= 7) {
    const r = Number.parseInt(color.slice(1, 3), 16);
    const g = Number.parseInt(color.slice(3, 5), 16);
    const b = Number.parseInt(color.slice(5, 7), 16);
    return `\x1b[38;2;${r};${g};${b}m${text}\x1b[39m`;
  }
  if (color === 'gray') return `\x1b[90m${text}\x1b[39m`;
  return text;
}

function padAnsi(ansi, visible, width) {
  const gap = width - stringWidth(visible);
  if (gap <= 0) return ansi;
  return `${ansi}${' '.repeat(gap)}`;
}

function composerRowAnsi(line, active, cursorIndex, t, width) {
  const prefix = line.prefix || '';
  const chars = line.chars;
  const idx = Math.max(0, Math.min(cursorIndex, chars.length));
  const before = active ? chars.slice(0, idx).join('') : '';
  const glyph = active ? (chars[idx] || ' ') : '';
  const after = active ? chars.slice(idx + 1).join('') : '';
  const rest = active ? '' : (chars.join('') || (prefix ? '' : ' '));
  const visible = active ? `${prefix}${before}${glyph}${after}` : `${prefix}${rest}`;
  const ansi = active
    ? ansiFg(t.label, prefix) + ansiFg(t.text, before) + `\x1b[7m${ansiFg(t.primary, glyph)}\x1b[27m` + ansiFg(t.text, after)
    : ansiFg(t.label, prefix) + ansiFg(t.text, rest);
  return padAnsi(ansi, visible, width);
}

function hintAnsi(promptSymbol, hint, t, width) {
  const prefix = `${promptSymbol} `;
  const visible = `${prefix}${hint}`;
  const ansi = ansiFg(t.label, prefix) + `\x1b[90m\x1b[3m${hint}\x1b[23m\x1b[39m`;
  return padAnsi(ansi, visible, width);
}

function paintComposerAt(stdout, metrics, rows) {
  let seq = '\x1b7';
  const col = Math.max(1, metrics.x + 1);
  for (let i = 0; i < rows.length; i += 1) {
    const row = Math.max(1, metrics.y + 2 + i);
    seq += `\x1b[${row};${col}H${rows[i]}`;
  }
  seq += '\x1b8';
  stdout.write(seq);
}

export function createComposerStore(depsRef) {
  let text = '';
  let cursor = 0;
  let tokens = [];
  let span = null;
  let undo = [];
  let redo = [];
  let historyIndex = null;
  let historyDraft = '';
  let historyTokens = [];
  let historySpan = null;
  let listener = null;

  const deps = () => depsRef.current || {};
  const emit = () => { if (listener) listener(); };
  const snapshot = () => ({
    text,
    cursor,
    tokens: tokens.map((token) => ({ ...token })),
    span: span ? { ...span } : null,
  });

  const commit = (next, caret) => {
    text = String(next ?? '');
    cursor = caret == null ? text.length : Math.max(0, Math.min(caret, text.length));
    emit();
  };

  const pushUndo = () => {
    undo.push(snapshot());
    if (undo.length > 100) undo.shift();
    redo = [];
    historyIndex = null;
  };

  const setText = (next, caret, record = false) => {
    const before = text;
    const beforeCursor = cursor;
    const value = typeof next === 'function' ? next(before) : String(next ?? '');
    const nextCaret = caret == null ? value.length : Math.max(0, Math.min(caret, value.length));
    if (record && (value !== before || nextCaret !== beforeCursor)) {
      pushUndo();
      if (span) span = shiftSpan(before, value, span);
    }
    if (value === '' && before !== '') {
      tokens = [];
      span = null;
    }
    commit(value, nextCaret);
  };

  const insertText = (raw, record = true) => {
    const value = sanitizeComposerInput(raw);
    if (!value) return;
    if (!span) {
      const chip = pasteChips(text, tokens)
        .find((entry) => cursor > entry.at && cursor < entry.at + entry.token.label.length);
      if (chip) {
        const labelLen = chip.token.label.length;
        const offset = Math.max(0, Math.min(labelLen, cursor - chip.at));
        const expanded = expandPasteChip(text, chip.at, tokens);
        if (expanded) {
          const bodyLen = Math.max(0, expanded.span.end - expanded.span.start);
          const bodyCursor = expanded.span.start + (labelLen <= 0 ? 0 : Math.round((offset / labelLen) * bodyLen));
          pushUndo();
          tokens = expanded.tokens;
          span = { start: expanded.span.start, end: expanded.span.end + value.length };
          const next = expanded.value.slice(0, bodyCursor) + value + expanded.value.slice(bodyCursor);
          setText(next, bodyCursor + value.length, false);
          return;
        }
      }
    }
    setText(text.slice(0, cursor) + value + text.slice(cursor), cursor + value.length, record);
  };

  const paste = (raw) => {
    let body = stripTrailingPasteNewlines(sanitizeComposerInput(raw));
    if (!body) return;
    const d = deps();
    if (d.isBlocked && d.isBlocked()) return;
    if (d.onPasteDismiss) d.onPasteDismiss();
    if (span) {
      const spanText = text.slice(span.start, span.end);
      const remaining = MAX_PASTE_CHARS - graphemeLength(spanText);
      if (remaining <= 0) {
        d.notify?.(`paste limit reached (${MAX_PASTE_CHARS} characters)`);
        return;
      }
      if (graphemeLength(body) > remaining) {
        body = sliceGraphemes(body, remaining);
        d.notify?.(`paste truncated to ${MAX_PASTE_CHARS} characters`);
      }
      setText(text.slice(0, cursor) + body + text.slice(cursor), cursor + body.length, true);
      return;
    }
    const lineCount = body.split('\n').length;
    if (shouldCollapsePaste(body, lineCount)) {
      if (tokens.length >= MAX_PASTE_TOKENS) {
        d.notify?.(`paste chip limit reached (${MAX_PASTE_TOKENS})`);
        return;
      }
      const capped = capPasteBody(body);
      if (graphemeLength(body) > MAX_PASTE_CHARS) {
        d.notify?.(`paste truncated to ${MAX_PASTE_CHARS} characters`);
      }
      const label = pasteTokenLabel(capped, capped.split('\n').length);
      const token = { kind: 'paste', label, text: capped };
      const before = pasteChips(text, tokens).filter((chip) => chip.at < cursor).length;
      pushUndo();
      tokens = [...tokens.slice(0, before), token, ...tokens.slice(before)];
      setText(text.slice(0, cursor) + label + text.slice(cursor), cursor + label.length, false);
      return;
    }
    insertText(body);
  };

  const togglePaste = () => {
    if (span) {
      const shifted = shiftSpan(text, text, span);
      if (!shifted) {
        span = null;
        return true;
      }
      const collapsed = collapsePasteSpan(text, shifted, tokens);
      if (!collapsed) {
        span = null;
        return true;
      }
      if (collapsed.tokens.length > MAX_PASTE_TOKENS) {
        deps().notify?.(`paste chip limit reached (${MAX_PASTE_TOKENS})`);
        return true;
      }
      pushUndo();
      tokens = collapsed.tokens;
      span = null;
      setText(collapsed.value, collapsed.cursor, false);
      return true;
    }
    const expanded = expandPasteChip(text, cursor, tokens);
    if (!expanded) return false;
    pushUndo();
    tokens = expanded.tokens;
    span = expanded.span;
    setText(expanded.value, expanded.cursor, false);
    return true;
  };

  const deleteBackward = (word = false) => {
    if (cursor <= 0) return;
    if (!span) {
      const from = word ? wordLeft(text, cursor) : cursor - 1;
      const chip = pasteChips(text, tokens)
        .find((entry) => from < entry.at + entry.token.label.length && cursor > entry.at);
      if (chip) {
        pushUndo();
        tokens = tokens.filter((token) => token !== chip.token);
        setText(text.slice(0, chip.at) + text.slice(chip.at + chip.token.label.length), chip.at, false);
        return;
      }
    }
    const start = word ? wordLeft(text, cursor) : cursor - 1;
    setText(text.slice(0, start) + text.slice(cursor), start, true);
  };

  const deleteForward = (word = false) => {
    if (cursor >= text.length) return;
    if (!span) {
      const to = word ? wordRight(text, cursor) : cursor + 1;
      const chip = pasteChips(text, tokens)
        .find((entry) => cursor < entry.at + entry.token.label.length && to > entry.at);
      if (chip) {
        pushUndo();
        tokens = tokens.filter((token) => token !== chip.token);
        setText(text.slice(0, chip.at) + text.slice(chip.at + chip.token.label.length), chip.at, false);
        return;
      }
    }
    const end = word ? wordRight(text, cursor) : cursor + 1;
    setText(text.slice(0, cursor) + text.slice(end), cursor, true);
  };

  const moveCursor = (next) => {
    cursor = Math.max(0, Math.min(Number(next) || 0, text.length));
    emit();
  };

  const undoEdit = () => {
    const prev = undo.pop();
    if (!prev) return;
    redo.push(snapshot());
    tokens = prev.tokens.map((token) => ({ ...token }));
    span = prev.span ? { ...prev.span } : null;
    historyIndex = null;
    commit(prev.text, prev.cursor);
  };

  const redoEdit = () => {
    const next = redo.pop();
    if (!next) return;
    undo.push(snapshot());
    tokens = next.tokens.map((token) => ({ ...token }));
    span = next.span ? { ...next.span } : null;
    historyIndex = null;
    commit(next.text, next.cursor);
  };

  const recallHistory = (dir) => {
    const entries = deps().getHistoryEntries ? deps().getHistoryEntries() : [];
    if (!entries.length) return;
    if (historyIndex == null) {
      if (dir > 0) return;
      historyDraft = text;
      historyTokens = tokens.map((token) => ({ ...token }));
      historySpan = span ? { ...span } : null;
      historyIndex = entries.length - 1;
    } else {
      historyIndex += dir;
    }
    if (historyIndex >= entries.length) {
      historyIndex = null;
      tokens = historyTokens.map((token) => ({ ...token }));
      span = historySpan ? { ...historySpan } : null;
      commit(historyDraft, historyDraft.length);
      return;
    }
    if (historyIndex < 0) historyIndex = 0;
    const entry = entries[historyIndex];
    tokens = entry.pastes.map((p) => ({ kind: 'paste', label: p.label, text: p.text }));
    span = null;
    commit(entry.text, entry.text.length);
  };

  const clearPastes = () => {
    tokens = [];
    span = null;
  };

  const reset = () => {
    clearPastes();
    undo = [];
    redo = [];
    historyIndex = null;
    historyDraft = '';
    historyTokens = [];
    historySpan = null;
    commit('', 0);
  };

  // Fold an expanded paste back into its chip for the payload. Does not emit:
  // submit clears the draft immediately after, and a render in between would
  // flash the folded chip.
  const prepareSubmit = () => {
    let displayRaw = text;
    if (!String(displayRaw).trim()) return null;
    const snapshot = {
      text,
      cursor,
      tokens: tokens.map((token) => ({ ...token })),
      span: span ? { ...span } : null,
    };
    if (span) {
      const shifted = shiftSpan(displayRaw, displayRaw, span);
      const collapsed = shifted ? collapsePasteSpan(displayRaw, shifted, tokens) : null;
      if (collapsed) {
        displayRaw = collapsed.value;
        tokens = collapsed.tokens;
      }
      span = null;
    }
    const live = tokens.filter((token) => displayRaw.includes(token.label));
    return {
      displayRaw,
      tokens: live,
      restore: () => {
        tokens = snapshot.tokens;
        span = snapshot.span;
        commit(snapshot.text, snapshot.cursor);
      },
    };
  };

  return {
    get text() { return text; },
    get cursor() { return cursor; },
    get tokens() { return tokens; },
    subscribe(fn) {
      listener = fn;
      return () => { if (listener === fn) listener = null; };
    },
    setText,
    insertText,
    paste,
    togglePaste,
    deleteBackward,
    deleteForward,
    moveCursor,
    undo: undoEdit,
    redo: redoEdit,
    recallHistory,
    clearPastes,
    reset,
    prepareSubmit,
  };
}

export function slashModel(text, {
  slashOpen, skillsProfile, skillCatalog, skillCatalogState, skillCatalogError, atItems, cursor,
}) {
  const token = composerToken(text, cursor);
  const leadingSlash = token.startsWith('/') && String(text || '').trimStart().startsWith('/');
  const menuKind = slashOpen
    ? (isAtWord(token) ? 'at' : leadingSlash ? 'slash' : (isPathWord(token) ? 'path' : ''))
    : '';
  const slashQuery = isAtWord(token) ? token : '';
  const commandQuery = (token.split(/\s+/)[0] || '/').toLowerCase();
  const localCatalog = slashCatalogItems(null);
  const loadedCatalog = Array.isArray(skillCatalog) && skillCatalog.length ? skillCatalog : localCatalog;
  const matchedSlash = menuKind === 'slash'
    ? loadedCatalog.filter((item) => item.text.toLowerCase().startsWith(commandQuery))
    : [];
  const slashMenuItems = menuKind === 'slash'
    ? (skillCatalogState === 'error' && skillsProfile && !matchedSlash.length
      ? [{ display: '⚠ commands unavailable', text: '', meta: skillCatalogError || 'Catalog fetch failed', busy: true }]
      : matchedSlash.length
        ? matchedSlash.map((item) => ({
          display: `${item.kind === 'skill' ? '⚡' : '›'} ${item.text}`,
          text: item.text,
          meta: item.meta,
          kind: item.kind,
        }))
        : [{ display: '› no matching commands', text: '', meta: 'Esc closes', busy: true }])
    : [];
  const atMenuItems = (menuKind === 'at' || menuKind === 'path')
    ? (Array.isArray(atItems) && atItems.length
      ? atItems
      : (menuKind === 'at' ? mergeAtItems(slashQuery, []) : [{ display: '› no matching paths', text: '', meta: 'Esc closes', busy: true }]))
    : [];
  const items = (menuKind === 'at' || menuKind === 'path')
    ? atMenuItems
    : menuKind === 'slash' ? slashMenuItems : [];
  return { menuKind, items, token };
}

export function ComposerHost({
  store,
  bodyWidth,
  maxLines,
  promptSymbol,
  t,
  view,
  lastLine,
  composerHint,
  slashOpen,
  slashIndex,
  slashVisible,
  skillsProfile,
  skillCatalog,
  skillCatalogState,
  skillCatalogError,
  atItems,
  slashItemsRef,
  onVisibleLines,
  onSlashRows,
}) {
  const [, setRev] = React.useState(0);
  const boxRef = React.useRef(null);
  const metricsRef = React.useRef(null);
  const paintRef = React.useRef(() => false);
  const { stdout } = useStdout();
  const stdoutRef = React.useRef(stdout);
  stdoutRef.current = stdout;
  React.useEffect(() => store.subscribe(() => {
    let painted = false;
    try { painted = paintRef.current(); } catch { painted = false; }
    if (!painted) setRev((n) => n + 1);
  }), [store]);

  const text = store.text;
  const cursor = store.cursor;
  const layout = text
    ? layoutComposer(text, cursor, bodyWidth, promptSymbol, maxLines)
    : null;
  const { items } = slashModel(text, {
    slashOpen, skillsProfile, skillCatalog, skillCatalogState, skillCatalogError, atItems, cursor,
  });
  if (slashItemsRef) slashItemsRef.current = items;

  const slashOffset = Math.max(0, Math.min(
    slashIndex - Math.floor(Math.max(0, slashVisible) / 2),
    Math.max(0, items.length - Math.max(0, slashVisible)),
  ));
  const slashWindow = items.slice(slashOffset, slashOffset + Math.max(0, slashVisible));
  const menuRows = slashOpen && items.length && slashVisible > 0 ? slashWindow.length : 0;
  const visibleLines = layout ? layout.lines.length : 1;

  const onVisibleLinesRef = React.useRef(onVisibleLines);
  const onSlashRowsRef = React.useRef(onSlashRows);
  onVisibleLinesRef.current = onVisibleLines;
  onSlashRowsRef.current = onSlashRows;
  // Measure on every render: a wrap changes the composer's height and the
  // parent re-renders with a smaller transcript viewport, which moves the
  // composer's top row. The direct paint path must use the new y, or the next
  // keystroke paints the wrapped rows one row too low and the line duplicates.
  React.useLayoutEffect(() => {
    onVisibleLinesRef.current?.(visibleLines);
    onSlashRowsRef.current?.(menuRows);
    const node = boxRef.current;
    const measured = node ? measureBox(node) : null;
    metricsRef.current = measured && measured.height >= 3
      ? {
        x: measured.x,
        y: measured.y,
        width: Math.round(measured.width),
        contentRows: Math.max(1, Math.round(measured.height) - 2),
      }
      : null;
  });

  const slashNameWidth = Math.max(8, ...slashWindow.map((item) => item.display.length)) + 2;
  const slashMetaMax = Math.max(8, ...slashWindow.map((item) => item.meta.length));
  const slashMenuWidth = Math.min(bodyWidth, Math.max(24, slashNameWidth + slashMetaMax + 2 + 1));
  const composerRule = '─'.repeat(Math.max(20, bodyWidth));
  paintRef.current = () => {
    const metrics = metricsRef.current;
    const out = stdoutRef.current;
    if (!metrics || !out || !out.isTTY) return false;
    if (slashOpen || menuRows > 0) return false;
    const fresh = store.text
      ? layoutComposer(store.text, store.cursor, bodyWidth, promptSymbol, maxLines)
      : null;
    const lines = fresh ? fresh.lines.length : 1;
    if (lines !== metrics.contentRows) return false;
    const rows = fresh
      ? fresh.lines.map((line, i) => composerRowAnsi(
        line,
        i === fresh.cursorLine,
        fresh.cursorIndex,
        t,
        metrics.width,
      ))
      : [hintAnsi(promptSymbol, view === 'stage' ? composerHint : (lastLine || composerHint), t, metrics.width)];
    if (rows.length !== metrics.contentRows) return false;
    paintComposerAt(out, metrics, rows);
    return true;
  };

  return h(React.Fragment, null,
    menuRows > 0 ? h(Box, {
      alignSelf: 'flex-start',
      backgroundColor: t.completionBg,
      flexDirection: 'row',
      width: slashMenuWidth,
    },
      h(Box, { flexDirection: 'column', flexGrow: 1 },
        ...slashWindow.map((item, i) => {
          const idx = slashOffset + i;
          const activeItem = idx === slashIndex;
          return h(Box, {
            key: item.text || `${item.display}:${idx}`,
            backgroundColor: activeItem ? t.completionCurrentBg : undefined,
            flexDirection: 'row',
            width: '100%',
          },
            h(Box, { flexShrink: 0, width: slashNameWidth },
              h(Text, {
                bold: activeItem,
                color: activeItem ? t.primary : t.text,
                wrap: 'truncate-end',
              }, ` ${item.display}`)),
            h(Box, { flexGrow: 1 },
              h(Text, {
                color: activeItem ? t.accent : t.muted,
                wrap: 'truncate-end',
              }, item.meta)));
        })),
      h(Box, {
        backgroundColor: t.completionBg,
        flexDirection: 'column',
        width: 1,
      },
        ...scrollbarLines(slashOffset, items.length, slashWindow.length).map((ch, i) =>
          h(Text, { key: i, color: ch === '┃' ? t.primary : t.muted }, ch)))) : null,
    h(ComposerView, {
      composer: text,
      composerCursor: cursor,
      view,
      lastLine,
      composerHint,
      t,
      bodyWidth,
      composerRule,
      layout,
      boxRef,
    }));
}
