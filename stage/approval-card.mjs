/**
 * Approval card, keyboard handling, and screen-budget layout.
 * Extracted verbatim from entry.mjs at v0.92.0.
 */
import React from 'react';
import { Box, Text } from 'ink';
import { useClickArea } from './click-area.mjs';
import { wrapDisplayLine } from './text-utils.mjs';
import wrapAnsi from 'wrap-ansi';
import { toolTrailLabel } from './tool-labels.mjs';

const h = React.createElement;

export function isEnterKey(input, key) {
  // Composer submit treats any CR/LF in the chunk as Enter. The card must do
  // the same: some terminals deliver one read of CR+LF, or a digit key and its
  // CR/LF in one chunk, which is not key.return and is not a single CR or LF,
  // so the approval branch used to swallow it.
  if (key && (key.return || key.enter)) return true;
  const raw = String(input || '');
  return raw.length > 0 && /[\r\n]/.test(raw);
}

export function isEscapeKey(input, key) {
  if (key && key.escape) return true;
  return String(input || '') === '\u001b';
}

export function approvalAction(input, key, selected, choices) {
  if (isEscapeKey(input, key)) return { kind: 'choose', choice: 'deny' };

  const raw = String(input || '');
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 1 && n <= choices.length) {
    return { kind: 'choose', choice: choices[n - 1] };
  }

  // A terminal can deliver several keys in one read. Count the arrow sequences
  // in the chunk so Down/Down/Enter selects the highlighted option rather than
  // the stale default. This is also why Enter must be handled after the moves.
  const ups = (raw.match(/\u001b\[A/g) || []).length;
  const downs = (raw.match(/\u001b\[B/g) || []).length;
  const move = downs - ups;

  if (isEnterKey(input, key)) {
    const index = Math.max(0, Math.min(selected + move, choices.length - 1));
    return { kind: 'choose', choice: choices[index] || 'deny' };
  }

  if (move !== 0) return { kind: 'move', delta: move };
  if (!key) return { kind: 'noop' };
  if (key.upArrow) return { kind: 'move', delta: -1 };
  if (key.downArrow) return { kind: 'move', delta: 1 };
  return { kind: 'noop' };
}

/** Numeric strings are accepted; missing, empty or non-numeric stays invalid. */
function coerceGeneration(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function approvalAnswer(entry, choice) {
  if (entry.server_request_id) {
    return { path: 'server', id: entry.server_request_id, result: { choice } };
  }
  const generation = coerceGeneration(entry.execution_generation);
  if (entry.source === 'event' && entry.prompt_id && generation !== null) {
    return {
      path: 'canonical',
      method: 'approval.respond',
      params: {
        session_id: entry.session_id,
        prompt_id: entry.prompt_id,
        execution_generation: generation,
        choice,
      },
    };
  }
  return {
    path: 'legacy',
    method: 'approval.respond',
    params: {
      session_id: entry.session_id,
      request_id: entry.request_id,
      choice,
    },
  };
}

const APPROVAL_LABELS = {
  once: 'Approve once',
  session: 'Approve for session',
  always: 'Always allow',
  deny: 'Deny',
};


export function approvalCommandLines(approval, columns, maxLines = 6) {
  const innerWidth = Math.max(16, columns - 6);
  const command = String(approval.command || approval.description || '');
  const wrapped = wrapDisplayLine(command, innerWidth);
  const limit = Math.max(0, Math.floor(maxLines));
  if (!limit) return [];
  if (wrapped.length <= limit) return wrapped.slice(0, limit);
  const shown = wrapped.slice(0, Math.max(0, limit - 1));
  const omitted = wrapped.length - shown.length;
  return [...shown, `… ${omitted} more line${omitted === 1 ? '' : 's'}`];
}

export function approvalCardRows(approval, columns, maxLines = 6) {
  const choices = approval.choices && approval.choices.length ? approval.choices : ['once', 'deny'];
  const botName = (approval.bot && approval.bot.name) || 'profile';
  const header = `⚠ Approval required · ${botName}${approval.tool_name ? ` · ${toolTrailLabel(approval.tool_name)}` : ''}`;
  const hint = `↑/↓ select · Enter confirm · 1-${choices.length} pick · Esc deny`;
  const innerWidth = Math.max(10, columns - 6);
  const wrapCount = (line) => Math.max(1, wrapAnsi(line, innerWidth, { trim: false, hard: true }).split('\n').length);
  const headerRows = wrapCount(header);
  const hintRows = wrapCount(hint);
  // Top and bottom border rows, wrapped header, command rows, wrapped hint, choices.
  return 2 + headerRows + approvalCommandLines(approval, columns, maxLines).length + hintRows + choices.length;
}

/**
 * Screen budget for an approval card.
 *
 * The card's visible box (its border rows, not the one-row top margin) is placed
 * so its center lands on the terminal's middle row. The transcript viewport
 * above it absorbs the freed rows, and a spacer below it keeps the composer,
 * status board and tab row on the last rows. When the terminal is too short for
 * that split, the card falls back to the bottom-of-transcript layout.
 */
export function approvalLayout({ rows, approvalRows, fixedChromeRows, menuRows = 0 }) {
  const bottomChromeRows = Math.max(0, fixedChromeRows - 2);
  const centeredCardStart = Math.floor((rows - approvalRows) / 2);
  const centeredViewport = Math.max(1, centeredCardStart - 3);
  const spaceAfterCenteredCard = approvalRows
    ? rows - (2 + centeredViewport + 1 + approvalRows + bottomChromeRows + menuRows)
    : 0;
  const centered = approvalRows > 0 && centeredCardStart >= 3 && spaceAfterCenteredCard >= 0;
  const viewportHeight = approvalRows
    ? (centered ? centeredViewport : Math.max(1, rows - (fixedChromeRows + approvalRows + menuRows + 1)))
    : Math.max(1, rows - 1 - fixedChromeRows - menuRows);
  return {
    centered,
    viewportHeight,
    bottomSpacer: centered ? spaceAfterCenteredCard : 0,
    cardStart: centered ? centeredCardStart : null,
    cardCenter: centered ? centeredCardStart + approvalRows / 2 : null,
  };
}

export function ApprovalCard({ approval, selected, t, columns, maxCommandRows = 6, registerClickArea, onChoose }) {
  const width = Math.max(20, columns - 2);
  const choices = approval.choices && approval.choices.length ? approval.choices : ['once', 'deny'];
  const lines = approvalCommandLines(approval, columns, maxCommandRows);
  const sel = Math.max(0, Math.min(selected, choices.length - 1));
  const choicesRef = React.useRef(null);
  const areaKey = `approval:${approval.request_id}`;
  useClickArea(choicesRef, {
    key: areaKey,
    kind: 'approval',
    registerClickArea,
    build: () => ({
      choices,
      requestId: approval.request_id,
      onChoose,
    }),
    deps: [onChoose, choices.length, approval.request_id],
  });
  return h(Box, {
    width,
    flexShrink: 0,
    borderStyle: 'double',
    borderColor: t.warn,
    paddingX: 1,
    marginTop: 1,
    flexDirection: 'column',
  },
  h(Text, { color: t.warn, bold: true, wrap: 'wrap' },
    `⚠ Approval required · ${approval.bot.name}${approval.tool_name ? ` · ${toolTrailLabel(approval.tool_name)}` : ''}`),
  ...lines.map((line, i) => h(Text, {
    key: `approval-command-${i}`,
    color: t.text,
    wrap: 'wrap',
  }, line || ' ')),
  h(Text, { color: t.muted, dimColor: true },
    `↑/↓ select · Enter confirm · 1-${choices.length} pick · Esc deny`),
  h(Box, { ref: choicesRef, flexDirection: 'column' },
    ...choices.map((choice, i) => h(Text, {
      key: `approval-choice-${i}`,
      color: i === sel ? t.primary : t.text,
      bold: i === sel,
      backgroundColor: i === sel ? t.completionCurrentBg : undefined,
      wrap: 'truncate-end',
    }, `${i === sel ? '▸ ' : '  '}${i + 1}. ${APPROVAL_LABELS[choice] || choice}`))));
}
