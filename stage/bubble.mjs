/**
 * Bubble rendering: dialogue frames, mentions, tool cards, inline diffs.
 * Extracted verbatim from entry.mjs at v0.92.0.
 */
import React from 'react';
import { Box, Text } from 'ink';
import {
  isAmbientMachine, bubbleAlignment, bubbleParts, machineRowLines, formatBubbleStamp, MAX_DIFF_LINES,
} from './transcript-model.mjs';
import { trimTrailingSpaces, stripAnsi, compactPreview } from './text-utils.mjs';
import { toolTrailLabel } from './tool-labels.mjs';
import { useClickArea } from './click-area.mjs';
import { upsertToolPartInArray } from './turn-parts.mjs';
import { clearStreamLine, noteStreamBox } from './stream-paint.mjs';
import { showReasoning } from './stage-config.mjs';

const h = React.createElement;
const TOOL_CALL_COLOR = '#8A8F98';
const MENTION_COLOR = '#4DA6FF';
const DIFF_ADDED_BG = '#14532d';
const DIFF_REMOVED_BG = '#7f1d1d';

const DIFF_FILE_RE = /^a\/(.+?) → b\/(.+)$/m;

// Display paths resolve cwd-relative first, then home-relative, then absolute.
export function mentionSegments(text) {
  const value = String(text || '');
  const re = /@(?!everyone\b|all\b)[A-Za-z][\w-]*/g;
  const segments = [];
  let last = 0;
  for (const match of value.matchAll(re)) {
    const start = match.index;
    const prev = start > 0 ? value[start - 1] : '';
    if (prev && /[A-Za-z0-9_]/.test(prev)) continue;
    if (start > last) segments.push({ text: value.slice(last, start), mention: false });
    segments.push({ text: match[0], mention: true });
    last = start + match[0].length;
  }
  if (last < value.length) segments.push({ text: value.slice(last), mention: false });
  return segments.length ? segments : [{ text: value, mention: false }];
}

function renderMentions(text, keyPrefix = 'text') {
  const value = String(text || '');
  const segments = mentionSegments(value);
  if (!segments.some((segment) => segment.mention)) return value;
  return segments.map((segment, index) => (segment.mention
    ? h(Text, {
      key: `${keyPrefix}-mention-${index}`,
      color: MENTION_COLOR,
    }, segment.text)
    : segment.text));
}

export function displayPath(path, cwd) {
  let p = String(path || '').trim();
  if (p.startsWith('//')) p = p.slice(1);
  if (!p || !p.startsWith('/')) return p;
  const home = process.env.HOME || '';
  const base = String(cwd || '').replace(/\/+$/, '');
  if (base && p.startsWith(`${base}/`)) return p.slice(base.length + 1);
  if (home && (p === home || p.startsWith(`${home}/`))) return `~${p.slice(home.length)}`;
  return p;
}

// Stock collapses the `a/<path> → b/<path>` header into one path line.
function diffFileLabel(line, cwd) {
  const match = DIFF_FILE_RE.exec(String(line || ''));
  if (!match) return null;
  const oldPath = displayPath(match[1], cwd);
  const newPath = displayPath(match[2], cwd);
  return oldPath === newPath ? newPath : `${oldPath} → ${newPath}`;
}

export function splitDiffFences(text) {
  const src = String(text || '');
  const re = /```[ \t]*diff[ \t]*\r?\n([\s\S]*?)```/gi;
  re.lastIndex = 0;
  const first = re.exec(src);
  if (!first) return null;
  re.lastIndex = 0;
  const parts = [];
  let last = 0;
  let match;
  while ((match = re.exec(src))) {
    const before = src.slice(last, match.index);
    if (before) parts.push({ kind: 'text', text: before });
    const diff = match[1].replace(/[ \t]+$/gm, '').trim();
    if (diff) parts.push({ kind: 'diff', text: diff });
    last = re.lastIndex;
  }
  const after = src.slice(last);
  if (after) parts.push({ kind: 'text', text: after });
  return parts.length ? parts : null;
}


export function upsertToolPart(bubble, tool) {
  return { ...bubble, parts: upsertToolPartInArray(bubble && bubble.parts, tool) };
}

function renderDiffPart(diff, t, partIndex = 0, prefix = '', cwd = '') {
  const allLines = String(diff || '').replace(/\r\n?/g, '\n').split('\n');
  const lines = allLines.slice(0, MAX_DIFF_LINES);
  const omitted = allLines.length - lines.length;
  const rendered = lines.map((line, i) => {
    const clean = stripAnsi(line).replace(/[ \t]+$/, '');
    const fileLabel = diffFileLabel(clean, cwd);
    if (fileLabel) {
      return h(Text, {
        key: `diff-${partIndex}-${i}`,
        color: t.text,
        bold: true,
        wrap: 'truncate-end',
      }, prefix + fileLabel);
    }
    const add = clean.startsWith('+');
    const del = clean.startsWith('-');
    const hunk = clean.startsWith('@@');
    return h(Text, {
      key: `diff-${partIndex}-${i}`,
      color: add || del ? '#ffffff' : hunk ? t.muted : undefined,
      backgroundColor: add ? DIFF_ADDED_BG : del ? DIFF_REMOVED_BG : undefined,
      dimColor: !add && !del && !hunk && clean.startsWith(' '),
      wrap: 'truncate-end',
    }, prefix + (clean || ' '));
  });
  if (omitted > 0) {
    rendered.push(h(Text, {
      key: `diff-${partIndex}-omitted`,
      color: t.muted,
      dimColor: true,
      wrap: 'truncate-end',
    }, prefix + `… ${omitted} more diff line${omitted === 1 ? '' : 's'}`));
  }
  return h(Box, { key: `diff-part-${partIndex}`, flexDirection: 'column', marginTop: 1 }, rendered);
}

function renderToolPart(part, t, partIndex = 0, ctx = {}) {
  const name = toolTrailLabel(part.name || 'tool');
  const cwd = ctx.cwd || '';
  const context = compactPreview(stripAnsi(part.context || part.args_text || ''), 80);
  const summary = compactPreview(stripAnsi(part.summary || part.result_text || ''), 180);
  const status = String(part.status || (part.duration_s != null ? 'done' : 'active'));
  const duration = typeof part.duration_s === 'number' ? ` ${part.duration_s.toFixed(1)}s` : '';
  const mark = status === 'waiting_approval' ? ' …' : status === 'timed_out' || status === 'error' ? ' ✗' : status === 'done' ? ' ✓' : ' …';
  const call = context ? `${name}("${context}")` : name;
  const lead = `🔧 ${call}`;
  const header = `${lead}${duration}${mark}`;
  const children = [
    h(Text, {
      key: `tool-${partIndex}-header`,
      color: TOOL_CALL_COLOR,
      italic: true,
      wrap: 'truncate-end',
    }, header),
  ];
  if (summary) {
    children.push(h(Text, {
      key: `tool-${partIndex}-summary`,
      color: TOOL_CALL_COLOR,
      wrap: 'truncate-end',
      dimColor: true,
    }, summary));
  }
  if (part.diff) children.push(renderDiffPart(part.diff, t, partIndex, '│ ', cwd));
  return h(Box, { key: `tool-part-${partIndex}`, flexDirection: 'column' }, children);
}

/**
 * Local wall-clock stamp for a bubble: `YYYY-MM-DD HH:MM`.
 * Bubble `at` is epoch milliseconds (Date.now() or event created_at * 1000).
 */


export function Bubble({ b, displayText, t, bubbleWidth, bodyWidth, bots, cwd, tick, registerClickArea, onCopy, copyText, hitOffset = 0, borderColor: borderOverride = '' }) {
  const user = b.speaker === 'You';
  const machine = b.machine === true;
  const copyRef = React.useRef(null);
  const retryRef = React.useRef(null);
  const streamRef = React.useRef(null);
  const copyKey = `copy:${b.id}`;
  const clipboardText = copyText == null ? String(b.text || '') : String(copyText);
  const [copied, setCopied] = React.useState(false);
  const copiedTimerRef = React.useRef(null);
  const showCopied = React.useCallback(() => {
    setCopied(true);
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = setTimeout(() => {
      copiedTimerRef.current = null;
      setCopied(false);
    }, 1200);
  }, []);
  React.useEffect(() => () => {
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
  }, []);
  React.useLayoutEffect(() => {
    if (b.done) {
      clearStreamLine(b.id);
      return undefined;
    }
    noteStreamBox(b.id, streamRef.current, t && t.text);
    return () => clearStreamLine(b.id);
  });

  useClickArea(copyRef, {
    key: copyKey,
    kind: 'copy',
    registerClickArea,
    offset: Number(hitOffset || 0),
    padX: 1,
    padY: 1,
    build: () => ({
      onCopy: () => {
        const ok = onCopy(clipboardText);
        if (ok !== false) showCopied();
      },
    }),
    deps: [onCopy, clipboardText, showCopied],
  });
  useClickArea(retryRef, {
    key: `retry:${b.id}`,
    kind: 'retry',
    registerClickArea: b.retryProfile ? registerClickArea : undefined,
    offset: Number(hitOffset || 0),
    build: () => ({ retryProfile: b.retryProfile }),
    deps: [b.retryProfile],
  });
  const parts = bubbleParts(b, displayText);
  const hasDiff = parts.some((part) => part.kind === 'diff');
  const lastTextIndex = parts.reduce((idx, part, i) => (part.kind === 'text' ? i : idx), -1);
  const dots = b.done ? '' : '.'.repeat(1 + (tick % 3));
  const bubbleText = displayText == null ? (b.text || '') : displayText;
  const ambient = isAmbientMachine(b);
  const stamp = b.timestamps === false ? '' : formatBubbleStamp(b.at);

  // System chatter gets its own full-width centred row: no bubble frame, no
  // speaker label. Anything a profile actually says or does keeps a bubble.
  if (ambient) {
    const rows = machineRowLines(b.done ? bubbleText : `${bubbleText}${dots}`, bodyWidth);
    const tagLine = [b.tag, stamp].filter(Boolean).join(' · ');
    return h(Box, {
      ref: b.retryProfile ? retryRef : undefined,
      width: bodyWidth,
      flexShrink: 0,
      flexDirection: 'column',
      marginTop: 1,
      alignItems: 'center',
    },
      tagLine ? h(Text, { color: t.muted, dimColor: true, wrap: 'truncate-end' }, tagLine) : null,
      rows.map((line, i) => h(Text, {
        key: `machine-${i}`,
        color: 'gray',
        dimColor: true,
        wrap: 'truncate-end',
      }, line)));
  }

  const align = bubbleAlignment(b);

  const borderColor = user ? t.accent : (borderOverride || b.borderColor || t.border);
  const edgeColor = machine ? 'gray' : borderColor;
  const topRule = `┏${'━'.repeat(Math.max(0, bubbleWidth - 2))}┓`;
  const bottomRule = `┗${'━'.repeat(Math.max(0, bubbleWidth - 2))}┛`;

  return h(Box, {
    width: bodyWidth,
    flexShrink: 0,
    justifyContent: align,
    marginTop: 1,
  },
    h(Box, {
      width: bubbleWidth,
      flexShrink: 0,
      flexDirection: 'column',
    },
      h(Text, { color: edgeColor, dimColor: machine }, topRule),
      h(Box, { flexDirection: 'column', paddingX: 1 },
        h(Box, {
          flexDirection: 'row',
          width: Math.max(10, bubbleWidth - 2),
          justifyContent: 'space-between',
        },
          h(Box, { flexGrow: 1, flexShrink: 1 },
            user
              ? h(Text, { color: t.muted, dimColor: true, wrap: 'truncate-end' },
                `You${stamp ? ` · ${stamp}` : ''}`)
              : machine
                ? (stamp ? h(Text, { color: t.muted, dimColor: true, wrap: 'truncate-end' }, stamp) : null)
                : h(Text, { color: t.label, bold: true, wrap: 'truncate-end' },
                  `${t.toolPrefix} ${b.speaker}${b.interrupted ? '  · interrupted' : ''}${stamp ? ` · ${stamp}` : ''}`)),
          h(Box, { ref: copyRef, width: 4, height: 1, flexShrink: 0, justifyContent: 'flex-end' },
            h(Text, {
              color: copied ? (t.ok || '#4caf50') : t.muted,
              dimColor: !copied,
              bold: copied,
            }, copied ? ' ☑ ' : ' ⧉ '))),
        b.tag ? h(Text, { color: t.muted, dimColor: true, wrap: 'truncate-end' }, b.tag) : null,
        parts.map((part, i) => {
          if (part.kind === 'reasoning') {
            if (!showReasoning()) return null;
            const reasoning = trimTrailingSpaces(part.text);
            if (!reasoning) return null;
            return h(Text, {
              key: `reasoning-${i}`,
              color: t.muted,
              dimColor: true,
              wrap: 'wrap',
            }, `💭 ${reasoning}`);
          }
          if (part.kind === 'tool') {
            return renderToolPart(part, t, i, { cwd, width: Math.max(20, bubbleWidth - 4) });
          }
          if (part.kind === 'diff') return renderDiffPart(part.text, t, i, '', cwd);
          const rawText = displayText != null && i === lastTextIndex ? displayText : part.text;
          const text = trimTrailingSpaces(rawText);
          if (displayText != null && hasDiff && i !== lastTextIndex) return null;
          if (!text) {
            if (hasDiff) return null;
            const pending = !b.done;
            const body = pending ? `thinking${dots}` : (b.interrupted ? '*[interrupted]* — send the message again' : '');
            if (!body) return null;
            return h(Text, {
              key: `part-${i}`,
              color: pending ? (t.primary || '#FFD700') : t.muted,
              wrap: 'wrap',
              dimColor: !pending,
              bold: pending,
            }, body);
          }
          return h(Box, {
            key: `part-${i}`,
            ref: !b.done && i === lastTextIndex ? streamRef : undefined,
            flexDirection: 'column',
          },
            h(Text, {
              color: machine ? 'gray' : (user ? t.label : t.text),
              wrap: 'wrap',
              dimColor: machine || !String(part.text || '').trim(),
            }, machine ? text : renderMentions(text, `part-${i}`)));
        })),
      h(Text, { color: edgeColor, dimColor: machine }, bottomRule)));
}

export const MemoBubble = React.memo(Bubble);
