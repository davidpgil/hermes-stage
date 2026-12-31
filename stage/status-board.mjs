/** Panel bar and focused-profile data row for Hermes Stage. */
import React from 'react';
import { Box, Text } from 'ink';
import stringWidth from 'string-width';
import { fitText } from './text-utils.mjs';
import { activeToolLabel } from './tool-labels.mjs';
import { useClickArea } from './click-area.mjs';
import { scrollbarLines } from './transcript-model.mjs';
import { tabIndicator } from './rail-cursors.mjs';
import { isManualCron, MANUAL_CRON_GLYPH } from './cron-watch.mjs';

export function StagePanelBar({ focusedName, total, view, t, columns, version }) {
  const width = Math.max(10, columns - 2);
  const lens = view && view !== 'stage' ? `${String(view).split(' · ')[0]} lens` : 'room';
  const compact = columns < 60;
  const head = compact
    ? `Stage v${version} · ${lens} · ${total} · `
    : `Hermes Stage v${version} · ${lens} · ${total} profiles · focus `;
  const nameWidth = Math.max(1, width - stringWidth(head));
  return React.createElement(Box, { width, marginBottom: 0 },
    React.createElement(Text, { wrap: 'truncate-end', width },
      React.createElement(Text, { color: t.primary, bold: true }, head),
      React.createElement(Text, { color: 'yellow', bold: true }, fitText(focusedName, nameWidth))));
}

export function shortModelLabel(model) {
  return String(model || '')
    .split('/')
    .pop()
    .replace(/^claude[-_]/i, '')
    .replace(/^anthropic[-_]/i, '')
    .replace(/[-_]/g, ' ')
    .replace(/\b(\d+)\s+(\d+)\b/g, '$1.$2')
    .trim();
}

export function effortLabel(effort, wire) {
  const value = String(effort || '').trim().toLowerCase();
  const sent = String(wire || '').trim().toLowerCase();
  if (!value || value === 'medium' || value === 'normal' || value === 'default') return '';
  return sent && sent !== value ? `${value}→${sent}` : value;
}

export function statusModelLabel(runtime, modelHint = '') {
  const model = shortModelLabel((runtime && runtime.model) || modelHint || '');
  const effort = effortLabel(runtime && runtime.reasoning_effort, runtime && runtime.reasoning_effort_wire);
  const fast = runtime && runtime.fast ? 'fast' : '';
  return [model || '—', effort, fast].filter(Boolean).join(' ');
}

export function statusActivity(status, { hasApproval = false, unreadCount = 0, tick = 0, t = {}, work = '' } = {}) {
  const mark = tabIndicator({
    status, count: unreadCount, needsApproval: hasApproval, tick, t, work,
  });
  const raw = String(status || '');
  let label = 'ready';
  if (hasApproval) label = 'approval';
  else if (unreadCount > 0) label = 'unread';
  else if (raw.startsWith('stopping')) label = 'stopping';
  else if (raw.startsWith('streaming')) label = 'streaming';
  else if (raw.startsWith('queued')) label = 'queued';
  else if (raw.startsWith('waiting')) label = 'waiting';
  else if (raw === 'error') label = 'error';
  else if (raw === 'offline') label = 'offline';
  else if (raw === 'connecting') label = 'connecting';
  else if (raw === 'not-ready') label = 'asleep';
  else if (raw && raw !== 'ready') label = raw.replace(/…$/, '');
  const busy = /^(stopping|streaming|queued|waiting)/.test(raw);
  return {
    glyph: mark.glyph, label, color: mark.color, busy, nameColor: mark.nameColor || '',
  };
}

function ctxBar(pct, w = 10) {
  const p = Math.max(0, Math.min(100, Number(pct) || 0));
  const filled = Math.round((p / 100) * w);
  return '█'.repeat(filled) + '░'.repeat(w - filled);
}

function ctxBarColor(pct, t) {
  if (pct == null) return t.muted;
  if (pct >= 95) return t.error;
  if (pct > 80) return t.error;
  if (pct >= 50) return t.warn;
  return t.ok;
}

function compactNumber(n) {
  const v = Number(n) || 0;
  if (v >= 999950) return `${(v / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (v >= 999.5) return `${(v / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
  return String(Math.round(v));
}

function formatDurationMs(ms) {
  const total = Math.max(0, Math.floor(Number(ms) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${s}s` : `${s}s`;
}

const MAX_DURATION_WIDTH = Math.max(stringWidth('59m 59s'), stringWidth('99h 59m'));

function promptCacheWidestTimeLeft(warmUntil, nowMs) {
  const hours = Math.floor(Math.max(0, warmUntil - nowMs / 1000) / 3600);
  return hours ? `${hours}h 59m` : '<1m';
}

function toMs(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n < 1e11 ? n * 1000 : n;
}

function shortCwd(cwd, max = 28) {
  const value = String(cwd || '');
  if (!value) return '';
  const home = process.env.HOME || '';
  const p = home && value.startsWith(home) ? `~${value.slice(home.length)}` : value;
  return p.length <= max ? p : `…${p.slice(-(max - 1))}`;
}

function fmtCwdBranch(cwd, branch, max = 40) {
  if (!branch) return shortCwd(cwd, max);
  const tag = ` (${branch.length > 16 ? `…${branch.slice(-15)}` : branch})`;
  return `${shortCwd(cwd, Math.max(8, max - tag.length))}${tag}`;
}

function shortProject(name, max = 18) {
  const value = String(name || '').trim();
  return value.length <= max ? value : `${value.slice(0, Math.max(1, max - 1))}…`;
}

function fmtProjectCwdBranch(cwd, branch, projectName, max = 40) {
  const project = shortProject(projectName);
  if (!project) return fmtCwdBranch(cwd, branch, max);
  const separator = ' · ';
  const remaining = max - project.length - separator.length;
  if (remaining < 8) return shortProject(project, max);
  const label = `${project}${separator}${fmtCwdBranch(cwd, branch, remaining)}`;
  return stringWidth(label) <= max ? label : fitText(label, max);
}

/** Width split between pinned left essentials and the right title/cwd label. */
export function statusRuleWidths(cols, rightLabel, minLeftContent = 0, minTailContent = 0) {
  const width = Math.max(1, Math.floor(cols || 1));
  const desiredSeparatorWidth = width >= 24 ? 3 : 1;
  const baseMinLeft = width >= 24 ? 8 : 1;
  const minLeftWidth = Math.min(width, Math.max(baseMinLeft, Math.floor(minLeftContent)));
  const maxRightWidth = Math.max(0, width - desiredSeparatorWidth - minLeftWidth - minTailContent);

  if (!rightLabel || maxRightWidth < 12) {
    return { leftWidth: width, rightWidth: 0, separatorWidth: 0 };
  }

  const rightWidth = Math.max(0, Math.min(stringWidth(rightLabel), maxRightWidth));
  const separatorWidth = rightWidth > 0 ? desiredSeparatorWidth : 0;
  const leftWidth = Math.max(1, width - separatorWidth - rightWidth);
  return { leftWidth, rightWidth, separatorWidth };
}

/** Stock progressive-disclosure gates for the status tail. */
export function statusBarSegments(cols) {
  const w = Math.max(1, Math.floor(cols || 1));
  return {
    compactCtx: w < 72,
    bar: w >= 72,
    duration: w >= 76,
    compressions: w >= 80,
    voice: w >= 84,
    bg: w >= 88,
    subagents: w >= 92,
    cacheHit: w >= 96,
    latency: w >= 104,
    tps: w >= 110,
  };
}

function promptCacheLive(warmUntil, nowMs) {
  return typeof warmUntil === 'number' && Number.isFinite(warmUntil)
    ? nowMs < warmUntil * 1000
    : undefined;
}

function promptCacheTimeLeft(warmUntil, nowMs) {
  const remaining = Math.floor(warmUntil - nowMs / 1000);
  if (remaining < 60) return '<1m';
  const minutes = Math.floor(remaining / 60) % 60;
  const hours = Math.floor(remaining / 3600);
  return hours ? (minutes ? `${hours}h ${minutes}m` : `${hours}h`) : `${minutes}m`;
}

export function StatusDataRow({
  runtime,
  status,
  live,
  t,
  columns,
  tool,
  unreadCount,
  thinking,
  queuedCount,
  capacityInfo,
  modelHint,
  hasApproval,
  work,
  focused,
  tick,
}) {
  const u = (runtime && runtime.usage) || {};
  const max = Number(u.context_max) || 0;
  const used = Number(u.context_used) || 0;
  const total = Number(u.total) || 0;
  const pct = typeof u.context_percent === 'number'
    ? Math.max(0, Math.min(100, Math.round(u.context_percent)))
    : (max ? Math.max(0, Math.min(100, Math.round((used / max) * 100))) : null);
  const estimated = u.context_estimated ? '~' : '';
  const segs = statusBarSegments(columns);
  const contextLabel = max
    ? (segs.compactCtx
      ? `${estimated}${compactNumber(used)} tok`
      : `${estimated}${compactNumber(used)}/${compactNumber(max)}`)
    : total > 0
      ? `${compactNumber(total)} tok`
      : '';
  const bar = !segs.compactCtx && max && pct !== null ? ctxBar(pct) : '';
  const pctText = pct !== null ? `${estimated}${pct}%` : '';
  const barColor = ctxBarColor(pct, t);
  const model = fitText(statusModelLabel(runtime, modelHint), Math.max(8, columns - 30));
  const activity = statusActivity(status, { hasApproval, unreadCount, tick, t, work });
  const busy = activity.busy;
  const now = Date.now();

  let stateText = activity.glyph ? `${activity.glyph} ${activity.label}` : activity.label;
  if (busy) {
    const started = live && live.startedAt
      ? Number(live.startedAt)
      : toMs(runtime && runtime.started_at);
    if (started > 0) stateText += ` · ${formatDurationMs(now - started)}`;
  }

  const chunks = [];
  chunks.push({ key: 'lead', prefix: '', text: '─ ', color: t.border });
  chunks.push({ key: 'state', prefix: '', text: stateText, color: activity.color });
  chunks.push({ key: 'model', prefix: ' │ ', text: model, color: t.muted });
  if (contextLabel) chunks.push({ key: 'ctx', prefix: ' │ ', text: contextLabel, color: t.muted });

  const title = runtime && runtime.title && !String(runtime.title).startsWith('Group: ')
    ? String(runtime.title)
    : '';
  const rightLabel = title
    ? title
    : fmtProjectCwdBranch(
      runtime && runtime.cwd,
      runtime && runtime.branch,
      runtime && runtime.project ? runtime.project.name : '',
      28,
    );

  const essentialWidth = () => chunks.reduce(
    (sum, c) => sum + stringWidth(c.prefix) + stringWidth(c.text),
    0,
  );
  for (const key of ['state', 'model', 'ctx']) {
    let total = essentialWidth();
    if (total <= columns) break;
    const chunk = chunks.find((entry) => entry.key === key);
    if (!chunk) continue;
    const minText = key === 'state' ? 8 : key === 'model' ? 10 : 6;
    const prefixWidth = stringWidth(chunk.prefix);
    const current = prefixWidth + stringWidth(chunk.text);
    const floor = prefixWidth + minText;
    const reduce = Math.min(total - columns, current - floor);
    if (reduce <= 0) continue;
    chunk.text = fitText(chunk.text, Math.max(minText, stringWidth(chunk.text) - reduce));
  }

  const essentialsWidth = essentialWidth();
  const { leftWidth, rightWidth, separatorWidth } = statusRuleWidths(columns, rightLabel, essentialsWidth, 34);
  let tailBudget = Math.max(0, leftWidth - essentialsWidth);
  const tail = [];
  const fitsWidth = (w) => {
    if (tailBudget < w) return false;
    tailBudget -= w;
    return true;
  };
  const fits = (text) => fitsWidth(stringWidth(' │ ') + stringWidth(text));
  const addTail = (key, text, color) => tail.push({ key, prefix: ' │ ', text, color });

  if (segs.bar && bar && fits(`[${bar}] ${pctText}`)) {
    addTail('bar', `[${bar}] ${pctText}`, barColor);
  }
  if (focused && fits('◉ focus')) addTail('focus', '◉ focus', t.warn);
  if (tool) {
    const label = activeToolLabel(tool, now);
    const brief = label ? fitText(label, 10) : '';
    if (brief && fits(brief)) addTail('tool', brief, t.tool || t.accent);
  } else if (thinking && fits('◇ Thinking…')) {
    addTail('thinking', '◇ Thinking…', t.muted);
  }

  const startedAt = toMs(runtime && runtime.started_at);
  const sessionDuration = startedAt > 0 ? formatDurationMs(now - startedAt) : '';
  if (segs.duration && sessionDuration
      && fitsWidth(stringWidth(' │ ') + stringWidth('◷ ') + MAX_DURATION_WIDTH)) {
    addTail('duration', `◷ ${sessionDuration}`, t.muted);
  }

  const lastActive = toMs(runtime && runtime.last_active_at);
  if (!busy && lastActive > 0) {
    const idleText = `✓ ${formatDurationMs(now - lastActive)}`;
    if (fitsWidth(stringWidth(' │ ') + stringWidth('✓ ') + MAX_DURATION_WIDTH)) {
      addTail('idle', idleText, t.muted);
    }
  }

  const warmUntil = u.cache_warm_until;
  const cacheLive = promptCacheLive(warmUntil, now);
  if (segs.duration && cacheLive !== undefined) {
    const cacheText = cacheLive
      ? `● live ${promptCacheTimeLeft(warmUntil, now)}`
      : '○ cold';
    const cacheMaxWidth = cacheLive
      ? stringWidth(`● live ${promptCacheWidestTimeLeft(warmUntil, now)}`)
      : stringWidth('○ cold');
    if (fitsWidth(stringWidth(' │ ') + cacheMaxWidth)) {
      addTail('cache', cacheText, cacheLive ? t.ok : t.warn);
    }
  }

  if (segs.compressions && typeof u.compressions === 'number' && u.compressions > 0
      && fits(`cmp ${u.compressions}`)) {
    addTail('compressions', `cmp ${u.compressions}`,
      u.compressions >= 10 ? t.error : u.compressions >= 5 ? t.warn : t.muted);
  }

  if (segs.cacheHit && typeof u.cache_hit_pct === 'number'
      && fits(`◎ ${u.cache_hit_pct}%`)) {
    addTail('cache-hit', `◎ ${u.cache_hit_pct}%`,
      u.cache_hit_pct >= 70 ? t.ok : u.cache_hit_pct >= 40 ? t.warn : t.muted);
  }

  if (segs.latency && typeof u.avg_latency_s === 'number'
      && fits(`◷ ${u.avg_latency_s.toFixed(1)}s`)) {
    addTail('latency', `◷ ${u.avg_latency_s.toFixed(1)}s`, t.muted);
  }

  const tpsValue = typeof u.avg_tps === 'number' && u.avg_tps > 0
    ? u.avg_tps
    : (live && typeof live.tps === 'number' ? live.tps : 0);
  if (segs.tps && tpsValue > 0 && fits(`↑ ${Math.round(tpsValue)} t/s`)) {
    addTail('tps', `↑ ${Math.round(tpsValue)} t/s`, t.muted);
  }

  const subagents = typeof u.active_subagents === 'number' ? u.active_subagents : 0;
  if (segs.subagents && subagents > 0 && fits(`⛓ ${subagents}`)) {
    addTail('subagents', `⛓ ${subagents}`, t.muted);
  }

  if (!busy && subagents > 0) {
    const resume = subagents === 1
      ? '↩ resumes when subagent finishes'
      : `↩ resumes when ${subagents} subagents finish`;
    if (fits(resume)) addTail('resume', resume, t.muted);
  }

  if (typeof u.dev_credits_spent_micros === 'number') {
    const credits = `Δ ${(u.dev_credits_spent_micros / 10000).toFixed(1)}¢`;
    if (fits(credits)) addTail('credits', credits, t.accent);
  }

  // Stage-only surfaces, after the stock tail so they yield first.
  if (queuedCount > 0 && fits(`⏸ ${queuedCount} queued`)) {
    addTail('queued', `⏸ ${queuedCount} queued`, t.muted);
  }
  if (capacityInfo && capacityInfo.max) {
    const cap = `cap ${capacityInfo.max}/${capacityInfo.slots}${capacityInfo.mode === 'serial' ? ' serial' : ''}`;
    if (fits(cap)) addTail('capacity', cap, t.muted);
  }

  const left = React.createElement(Box, {
    flexDirection: 'row',
    width: leftWidth,
    flexShrink: 1,
    overflow: 'hidden',
  },
  ...chunks.flatMap((c) => [
    c.prefix ? React.createElement(Text, { key: `${c.key}-sep`, color: t.border }, c.prefix) : null,
    React.createElement(Text, { key: c.key, color: c.color, wrap: 'truncate-end' }, c.text),
  ]),
  ...tail.flatMap((c) => [
    React.createElement(Text, { key: `${c.key}-sep`, color: t.border }, c.prefix),
    React.createElement(Text, { key: c.key, color: c.color, wrap: 'truncate-end' }, c.text),
  ]));

  return React.createElement(Box, {
    height: 1,
    width: columns,
    flexShrink: 0,
    flexDirection: 'row',
  },
  left,
  rightWidth > 0
    ? React.createElement(Text, { key: 'status-sep', color: t.border },
      separatorWidth >= 3 ? ' ─ ' : ' ')
    : null,
  rightWidth > 0
    ? React.createElement(Box, { width: rightWidth, flexShrink: 0 },
      React.createElement(Text, {
        color: title ? t.accent : t.label,
        bold: !!title,
        wrap: 'truncate-end',
      }, rightLabel))
    : null);
}

/**
 * Debug-only prompt-size panel. It reads the last per-turn ledger entry and is
 * rendered as its own row above the data row, never as a stock data-row field.
 * Token counts are estimates (4 chars/token); the ledger keeps the exact chars.
 */
export function PromptSizePanel({ entry, t, columns }) {
  if (!entry) return null;
  const width = Math.max(10, columns - 2);
  const tok = entry.injected_tokens || {};
  const header = Number(tok.header) || 0;
  const summary = Number(tok.summary) || 0;
  const delta = Number(tok.delta) || 0;
  const total = header + summary + delta;
  const text = `prompt-size · @${entry.profile} · round ${entry.round} · hdr ${header} · sum ${summary} · delta ${delta} · total ${total} tok · delivered ${entry.events_delivered} · skipped ${entry.events_skipped} · fan-out ${entry.fan_out}`;
  return React.createElement(Box, { width, height: 1, flexShrink: 0 },
    React.createElement(Text, { color: t.muted, wrap: 'truncate-end' }, text));
}

/** Rows a board panel actually renders: header, cards, and the comment hint. */
export function boardPanelRows(board, maxRows = 5) {
  if (!board) return 0;
  const cards = Array.isArray(board.cards) ? board.cards : [];
  return 2 + Math.min(cards.length, Math.max(0, maxRows));
}

/** Debug-only board panel: room-tagged card counts plus open cards and a comment hint. */
export function BoardPanel({ board, t, columns, maxRows = 5 }) {
  if (!board) return null;
  const width = Math.max(10, columns - 2);
  const counts = board.counts || {};
  const parts = Object.entries(counts).map(([status, n]) => `${status} ${n}`).join(' · ');
  const cards = Array.isArray(board.cards) ? board.cards.slice(0, maxRows) : [];
  const lines = [`board · ${parts || 'empty'}`];
  for (const card of cards) {
    lines.push(`  ${card.id} ${card.status} @${card.assignee} ${card.title}`);
  }
  lines.push('comment: /board comment <task_id> <text>');
  return React.createElement(Box, { flexDirection: 'column', width, flexShrink: 0 },
    ...lines.map((line, i) => React.createElement(Text, {
      key: i, color: t.muted, wrap: 'truncate-end',
    }, line)));
}

/**
 * All-profile activity panel: one row per install profile with its status, the
 * current tool when streaming, and the group thread it shares (empty when solo).
 * Rows past maxRows collapse into one "… N more" line.
 */
export function ActivityPanel({ activity, t, columns, maxRows = 8 }) {
  const rows = Array.isArray(activity) ? activity : [];
  if (!rows.length) return null;
  const width = Math.max(10, columns - 2);
  const shown = rows.slice(0, maxRows);
  const more = rows.length - shown.length;
  const lines = shown.map((row) => {
    const mark = tabIndicator({
      status: row.status, work: row.work, tick: 0, t,
    });
    const glyph = mark.glyph;
    const tool = row.tool ? ` · ${row.tool}` : '';
    const group = row.group ? ` · ${row.group}` : '';
    return `${glyph} ${row.name} · ${row.status}${tool}${group}`;
  });
  if (more > 0) lines.push(`… ${more} more`);
  return React.createElement(Box, { flexDirection: 'column', width, flexShrink: 0 },
    ...lines.map((line, i) => React.createElement(Text, {
      key: i, color: t.muted, wrap: 'truncate-end',
    }, line)));
}

const CHOICE_MARK = '▸ ';
const CHOICE_BG = '#3a3000';

function choiceProps(selected, t) {
  return {
    color: selected ? (t.primary || '#FFD700') : t.text,
    backgroundColor: selected ? CHOICE_BG : undefined,
    bold: !!selected,
  };
}

function wrapToWidth(text, width) {
  const inner = Math.max(1, width);
  const lines = [];
  for (const para of String(text || '').replace(/\r/g, '').split('\n')) {
    if (para === '') {
      lines.push('');
      continue;
    }
    let rest = para;
    while (rest) {
      let end = 1;
      while (end < rest.length && stringWidth(rest.slice(0, end + 1)) <= inner) end += 1;
      lines.push(rest.slice(0, end));
      rest = rest.slice(end);
    }
  }
  return lines;
}

function messageLines(messages, width) {
  const lines = [];
  for (const message of messages || []) {
    if (!message) continue;
    if (message.reasoning_content) {
      lines.push(...wrapToWidth(`💭 ${message.reasoning_content}`, width).map((text) => ({ text, dim: true })));
    }
    if (message.content) {
      lines.push(...wrapToWidth(String(message.content), width).map((text) => ({ text, dim: false })));
    }
    if (message.tool_name) lines.push({ text: fitText(`⚙ ${message.tool_name}`, width), dim: true });
  }
  return lines;
}

function TranscriptBody({
  messages, t, width, maxRows = 12, scroll = 0,
  registerClickArea = null, onScroll = null, onScrollTo = null,
  empty = 'no messages', areaKey = 'transcript',
}) {
  const inner = Math.max(8, width - 6);
  const all = messageLines(messages, inner);
  const total = all.length;
  const windowRows = Math.max(1, maxRows);
  const start = Math.max(0, Math.min(Number(scroll) || 0, Math.max(0, total - windowRows)));
  const list = all.slice(start, start + windowRows);
  const range = total ? `${start + 1}-${start + list.length} of ${total}` : '0 of 0';
  const showScrollbar = total > windowRows;
  const ref = React.useRef(null);
  const scrollbarRef = React.useRef(null);
  const maxStart = Math.max(0, total - windowRows);
  useClickArea(scrollbarRef, {
    key: `${areaKey}-scrollbar`,
    kind: 'scrollbar',
    registerClickArea,
    build: (box) => ({
      onScrollTo: (row) => {
        const span = Math.max(1, box.height - 1);
        const fraction = Math.max(0, Math.min(1, (row - box.y) / span));
        onScrollTo?.(Math.round(fraction * maxStart));
      },
    }),
    deps: [total, windowRows, onScrollTo],
  });
  useClickArea(ref, {
    key: areaKey,
    kind: 'panel',
    registerClickArea,
    build: () => ({ onScroll: (delta) => onScroll?.(delta) }),
    deps: [start, total, onScroll],
  });
  const marks = scrollbarLines(start, total, windowRows);
  const body = list.map((line, i) => React.createElement(Text, {
    key: `${areaKey}-${start + i}`,
    color: line.dim ? t.muted : t.text,
    dimColor: false,
    wrap: 'truncate-end',
  }, line.text || ' '));
  return React.createElement(React.Fragment, null,
    React.createElement(Text, { color: t.muted, dimColor: true, wrap: 'truncate-end' },
      `PgUp/PgDn or wheel · ${range}`),
    React.createElement(Box, { flexDirection: 'row', width: Math.max(8, width - 4), flexShrink: 0 },
      React.createElement(Box, { ref, flexDirection: 'column', flexGrow: 1, flexShrink: 1 },
        ...body,
        list.length ? null : React.createElement(Text, { color: t.muted, dimColor: true }, empty)),
      showScrollbar ? React.createElement(Box, {
        ref: scrollbarRef, width: 3, flexDirection: 'column', flexShrink: 0,
      },
        ...marks.map((ch, i) => React.createElement(Text, {
          key: `bar-${i}`, color: ch === '┃' ? '#ffffff' : t.muted,
        }, ch === '┃' ? '██ ' : ' │ '))) : null));
}

/**
 * Read-only reasoning panel for one delegated leaf. The leaf is a subagent
 * session under the delegating profile, not a profile and not a board card.
 * The composer below it asks the parent profile to steer the leaf.
 */
export function LeafPanel({
  leaf, messages, t, columns, maxRows = 12, scroll = 0,
  registerClickArea = null, onScroll = null, onScrollTo = null,
}) {
  if (!leaf) return null;
  const width = Math.max(10, columns - 2);
  const rows = [];
  const indent = leaf.nested ? '  ' : '';
  rows.push(React.createElement(Text, {
    color: t.primary, bold: true, wrap: 'truncate-end',
  }, `${indent}🍃 ${leaf.goal || leaf.subagentId || 'delegation leaf'}`));
  rows.push(React.createElement(Text, {
    color: t.muted, dimColor: true, wrap: 'truncate-end',
  }, `${indent}${leaf.state || ''} · ${leaf.subagentId || ''} · ${leaf.sessionId || ''}`));
  rows.push(React.createElement(Text, {
    color: t.muted, dimColor: true, wrap: 'truncate-end',
  }, 'ask parent to steer: type below and press Enter'));
  rows.push(React.createElement(TranscriptBody, {
    messages, t, width, maxRows, scroll, registerClickArea, onScroll, onScrollTo,
    empty: 'no leaf messages', areaKey: 'leaf-trace',
  }));
  return React.createElement(Box, {
    width, flexDirection: 'column', flexShrink: 0, borderStyle: 'round', borderColor: t.border, paddingX: 1,
  }, ...rows);
}

/**
 * Recent delegation history for one delegator. Rows are clickable: selecting a
 * row opens that leaf's panel. The history is the durable ledger, so completed
 * and failed leaves stay reachable after their live state clears.
 */
export function LeafHistoryPanel({
  leaves, t, columns, maxRows = 12, onSelect, registerClickArea, scroll = 0,
  onScroll = null, onScrollTo = null, selectedIndex = 0,
}) {
  const all = Array.isArray(leaves) ? leaves : [];
  const total = all.length;
  const start = Math.max(0, Math.min(Number(scroll) || 0, Math.max(0, total - maxRows)));
  const list = all.slice(start, start + maxRows);
  const width = Math.max(10, columns - 2);
  const showScrollbar = total > maxRows;
  const listWidth = Math.max(8, width - (showScrollbar ? 5 : 2));
  const ref = React.useRef(null);
  const scrollbarRef = React.useRef(null);
  const rows = list.map((leaf, i) => {
    const indent = leaf.nested ? '  ' : '';
    const state = leaf.state || 'unknown';
    const goal = leaf.goal || leaf.subagentId || 'leaf';
    const selected = start + i === selectedIndex;
    const text = `${CHOICE_MARK}${indent}🍃 ${goal} · ${state} · ${leaf.subagentId || ''}`;
    return React.createElement(Text, {
      key: `history-${i}`, ...choiceProps(selected, t), wrap: 'truncate-end', width: listWidth,
    }, fitText(text, listWidth));
  });
  useClickArea(scrollbarRef, {
    key: 'leaf-history-scrollbar',
    kind: 'scrollbar',
    registerClickArea,
    build: (box) => ({
      onScrollTo: (row) => {
        const span = Math.max(1, box.height - 1);
        const fraction = Math.max(0, Math.min(1, (row - box.y) / span));
        const maxStart = Math.max(0, total - maxRows);
        onScrollTo?.(Math.round(fraction * maxStart));
      },
    }),
    deps: [total, maxRows, onScrollTo],
  });
  useClickArea(ref, {
    key: 'leaf-history',
    kind: 'panel',
    registerClickArea,
    build: () => ({
      rows: list.map((leaf, i) => ({ start: i + 3, rows: 1, index: start + i })),
      onSelect: (index) => onSelect?.(all[index]),
      onScroll: (delta) => onScroll?.(delta),
    }),
    deps: [list.length, start, total, onScroll],
  });
  const range = total ? `${start + 1}-${start + list.length} of ${total}` : '0 of 0';
  const trackRows = Math.max(1, list.length);
  const lines = showScrollbar ? scrollbarLines(start, total, trackRows) : [];
  const padded = showScrollbar ? Array.from({ length: trackRows }, (_, i) => lines[i] || ' ') : [];
  return React.createElement(Box, {
    ref, width, flexDirection: 'column', flexShrink: 0,
    borderStyle: 'round', borderColor: t.border, paddingX: 1,
  },
    React.createElement(Text, { color: t.primary, bold: true, wrap: 'truncate-end' },
      `⧗ leaf history · ${total}`),
    React.createElement(Text, { color: t.muted, dimColor: true, wrap: 'truncate-end' },
      `PgUp/PgDn or wheel · ${range}`),
    React.createElement(Box, { flexDirection: 'row', width: width - 2, flexShrink: 0 },
      React.createElement(Box, { flexDirection: 'column', flexGrow: 1, flexShrink: 1 },
        ...rows,
        list.length ? null : React.createElement(Text, { color: t.muted, dimColor: true }, 'no delegation history')),
      showScrollbar ? React.createElement(Box, {
        ref: scrollbarRef, width: 3, flexDirection: 'column', flexShrink: 0,
      },
        ...padded.map((ch, i) => React.createElement(Text, {
          key: `scroll-${i}`, color: ch === '┃' ? '#ffffff' : t.muted,
        }, ch === '┃' ? '██ ' : ' │ '))) : null));
}

/**
 * Read-only panel for one delegated Kanban card. The card link is the board's
 * parent-child relation; the child profile is a worker, not a chat participant.
 * The panel shows the card, its parent, tenant, session id, and any worker
 * messages so an archived card with no run is not an empty click.
 */
export function DelegatedPanel({
  card, worker, messages, t, columns, maxRows = 12, scroll = 0,
  registerClickArea = null, onScroll = null, onScrollTo = null,
}) {
  if (!card) return null;
  const width = Math.max(10, columns - 2);
  const rows = [];
  rows.push(React.createElement(Text, {
    color: t.primary, bold: true, wrap: 'truncate-end',
  }, `↳ delegated · ${card.profile || 'unknown'} · ${card.status || 'unknown'}`));
  rows.push(React.createElement(Text, {
    color: t.text, wrap: 'truncate-end',
  }, `card ${card.cardId || ''} · ${card.title || 'untitled'}`));
  rows.push(React.createElement(Text, {
    color: t.muted, dimColor: true, wrap: 'truncate-end',
  }, `parent ${card.parent || '—'} · tenant ${card.tenant || '—'}`));
  const sessionId = card.sessionId || (worker && worker.sessionId) || '';
  rows.push(React.createElement(Text, {
    color: t.muted, dimColor: true, wrap: 'truncate-end',
  }, sessionId ? `session ${sessionId}` : 'session none (card archived before run)'));
  if (worker) {
    rows.push(React.createElement(Text, {
      color: t.muted, dimColor: true, wrap: 'truncate-end',
    }, `worker ${worker.executionId || ''} · ${worker.kind || ''} · ${worker.status || ''}`));
  }
  rows.push(React.createElement(TranscriptBody, {
    messages, t, width, maxRows, scroll, registerClickArea, onScroll, onScrollTo,
    empty: 'no worker messages', areaKey: 'delegated-trace',
  }));
  return React.createElement(Box, {
    width, flexDirection: 'column', flexShrink: 0, borderStyle: 'round', borderColor: t.border, paddingX: 1,
  }, ...rows);
}

/**
 * Read-only cron panel: the profile's scheduled jobs, their schedule, and the
 * next run. Scrolls with PgUp/PgDn and Shift+Up/Down.
 */
export function CronPanel({
  jobs, profile, t, columns, maxRows = 12, scroll = 0,
  selectedId = '', selectedIndex = 0, onSelect = null, registerClickArea = null,
  onScroll = null, onScrollTo = null,
}) {
  const width = Math.max(10, columns - 2);
  const all = Array.isArray(jobs) ? jobs : [];
  const total = all.length;
  const selected = selectedId ? all.find((job) => String(job.id || job.name) === String(selectedId)) : null;
  const ref = React.useRef(null);
  const start = Math.max(0, Math.min(Number(scroll) || 0, Math.max(0, total - maxRows)));
  const list = selected ? [] : all.slice(start, start + maxRows);
  const rowSpans = list.map((job) => (isManualCron(job) ? 1 : 2));
  let cursor = 2;
  const hitRows = rowSpans.map((span, i) => {
    const entry = { start: cursor, rows: span, index: start + i };
    cursor += span;
    return entry;
  });
  useClickArea(ref, {
    key: 'cron-list',
    kind: 'panel',
    registerClickArea: selected ? undefined : registerClickArea,
    build: () => ({
      rows: hitRows,
      onSelect: (index) => onSelect?.(all[index]),
    }),
    deps: [list.length, start, total, onSelect, selectedId],
  });
  if (selected) {
    const manual = isManualCron(selected);
    const title = manual ? 'manual' : (selected.name || selected.id || 'job');
    const schedule = manual ? 'manual' : (selected.schedule || '—');
    const state = selected.enabled === false ? 'disabled' : (selected.state || 'scheduled');
    const next = selected.next_run_at ? String(selected.next_run_at).replace('T', ' ').slice(0, 16) : '—';
    const prompt = String(selected.prompt || '').trim();
    const body = prompt || 'no prompt';
    return React.createElement(Box, {
      width, flexDirection: 'column', flexShrink: 0, borderStyle: 'round', borderColor: t.border, paddingX: 1,
    },
      React.createElement(Text, { color: t.primary, bold: true, wrap: 'truncate-end' },
        `⏰ cron · ${profile || 'profile'} · ${total} job${total === 1 ? '' : 's'}`),
      React.createElement(Text, { color: t.muted, dimColor: true, wrap: 'truncate-end' },
        'Escape returns to the list'),
      React.createElement(Text, { color: t.text, wrap: 'truncate-end' },
        manual ? `${MANUAL_CRON_GLYPH} manual` : title),
      manual && selected.name
        ? React.createElement(Text, { color: t.text, wrap: 'wrap' }, selected.name)
        : null,
      React.createElement(Text, { color: t.muted, dimColor: true, wrap: 'truncate-end' },
        `${schedule} · ${state} · next ${next}`),
      React.createElement(TranscriptBody, {
        messages: [{ content: body }],
        t, width, maxRows, scroll, registerClickArea, onScroll, onScrollTo,
        empty: 'no prompt', areaKey: 'cron-detail',
      }));
  }
  const rows = [];
  rows.push(React.createElement(Text, {
    color: t.primary, bold: true, wrap: 'truncate-end',
  }, `⏰ cron · ${profile || 'profile'} · ${total} job${total === 1 ? '' : 's'}`));
  rows.push(React.createElement(Text, {
    color: t.muted, dimColor: true, wrap: 'truncate-end',
  }, `click a job · ${total ? `${start + 1}-${start + list.length} of ${total}` : '0 of 0'}`));
  list.forEach((job, i) => {
    const state = job.enabled === false ? 'disabled' : (job.state || 'scheduled');
    const next = job.next_run_at ? String(job.next_run_at).replace('T', ' ').slice(0, 16) : '—';
    const selected = start + i === selectedIndex;
    const mark = choiceProps(selected, t);
    if (isManualCron(job)) {
      rows.push(React.createElement(Text, {
        key: `cron-${i}`, ...mark, wrap: 'truncate-end',
      }, `${CHOICE_MARK}${MANUAL_CRON_GLYPH} manual`));
      return;
    }
    rows.push(React.createElement(Text, {
      key: `cron-name-${i}`, ...mark, wrap: 'truncate-end',
    }, `${CHOICE_MARK}${job.name || job.id || 'job'}`));
    rows.push(React.createElement(Text, {
      key: `cron-when-${i}`, color: t.muted, backgroundColor: selected ? CHOICE_BG : undefined, dimColor: !selected, wrap: 'truncate-end',
    }, `    ${job.schedule || '—'} · ${state} · next ${next}`));
  });
  if (!list.length) {
    rows.push(React.createElement(Text, { color: t.muted, dimColor: true }, 'no cron jobs'));
  }
  return React.createElement(Box, {
    ref, width, flexDirection: 'column', flexShrink: 0, borderStyle: 'round', borderColor: t.border, paddingX: 1,
  }, ...rows);
}

/**
 * Read-only list of a profile's delegated Kanban cards. The list scrolls with
 * PgUp/PgDn; selecting a card opens the per-card DelegatedPanel.
 */
export function DelegatedListPanel({
  cards, profile, t, columns, maxRows = 12, scroll = 0,
  onSelect = null, registerClickArea = null, onScroll = null, onScrollTo = null,
  selectedIndex = 0,
}) {
  const width = Math.max(10, columns - 2);
  const all = Array.isArray(cards) ? cards : [];
  const total = all.length;
  const start = Math.max(0, Math.min(Number(scroll) || 0, Math.max(0, total - maxRows)));
  const list = all.slice(start, start + maxRows);
  const showScrollbar = total > maxRows;
  const listWidth = Math.max(8, width - (showScrollbar ? 5 : 2));
  const ref = React.useRef(null);
  const scrollbarRef = React.useRef(null);
  const rows = list.map((card, i) => {
    const selected = start + i === selectedIndex;
    const text = `${CHOICE_MARK}${card.cardId || card.id || ''} ${card.status || ''} @${card.profile || card.assignee || ''} ${card.title || ''}`;
    return React.createElement(Text, {
      key: `delegated-${i}`, ...choiceProps(selected, t), wrap: 'truncate-end', width: listWidth,
    }, fitText(text, listWidth));
  });
  useClickArea(scrollbarRef, {
    key: 'delegated-list-scrollbar',
    kind: 'scrollbar',
    registerClickArea,
    build: (box) => ({
      onScrollTo: (row) => {
        const span = Math.max(1, box.height - 1);
        const fraction = Math.max(0, Math.min(1, (row - box.y) / span));
        const maxStart = Math.max(0, total - maxRows);
        onScrollTo?.(Math.round(fraction * maxStart));
      },
    }),
    deps: [total, maxRows, onScrollTo],
  });
  useClickArea(ref, {
    key: 'delegated-list',
    kind: 'panel',
    registerClickArea,
    build: () => ({
      rows: list.map((card, i) => ({ start: i + 3, rows: 1, index: start + i })),
      onSelect: (index) => onSelect?.(all[index]),
      onScroll: (delta) => onScroll?.(delta),
    }),
    deps: [list.length, start, total, onScroll],
  });
  const range = total ? `${start + 1}-${start + list.length} of ${total}` : '0 of 0';
  const trackRows = Math.max(1, list.length);
  const lines = showScrollbar ? scrollbarLines(start, total, trackRows) : [];
  const padded = showScrollbar ? Array.from({ length: trackRows }, (_, i) => lines[i] || ' ') : [];
  return React.createElement(Box, {
    ref, width, flexDirection: 'column', flexShrink: 0,
    borderStyle: 'round', borderColor: t.border, paddingX: 1,
  },
    React.createElement(Text, { color: t.primary, bold: true, wrap: 'truncate-end' },
      `↳ delegated · ${profile || 'profile'} · ${total} card${total === 1 ? '' : 's'}`),
    React.createElement(Text, { color: t.muted, dimColor: true, wrap: 'truncate-end' },
      `PgUp/PgDn or wheel · ${range}`),
    React.createElement(Box, { flexDirection: 'row', width: width - 2, flexShrink: 0 },
      React.createElement(Box, { flexDirection: 'column', flexGrow: 1, flexShrink: 1 },
        ...rows,
        list.length ? null : React.createElement(Text, { color: t.muted, dimColor: true }, 'no delegated cards')),
      showScrollbar ? React.createElement(Box, {
        ref: scrollbarRef, width: 3, flexDirection: 'column', flexShrink: 0,
      },
        ...padded.map((ch, i) => React.createElement(Text, {
          key: `scroll-${i}`, color: ch === '┃' ? '#ffffff' : t.muted,
        }, ch === '┃' ? '██ ' : ' │ '))) : null));
}

/**
 * Read-only worker panel for one bee-marked profile. The worker session is the
 * admission worker's execution, not a delegation leaf and not a board card.
 */
export function WorkerPanel({
  worker, messages, t, columns, maxRows = 12, scroll = 0,
  registerClickArea = null, onScroll = null, onScrollTo = null,
}) {
  if (!worker) return null;
  const width = Math.max(10, columns - 2);
  const rows = [];
  rows.push(React.createElement(Text, {
    color: t.primary, bold: true, wrap: 'truncate-end',
  }, `🐝 worker · ${worker.kind || 'compute'} · ${worker.status || ''}`));
  rows.push(React.createElement(Text, {
    color: t.muted, dimColor: true, wrap: 'truncate-end',
  }, `${worker.executionId || ''} · ${worker.sessionId || ''}`));
  rows.push(React.createElement(TranscriptBody, {
    messages, t, width, maxRows, scroll, registerClickArea, onScroll, onScrollTo,
    empty: 'no worker messages', areaKey: 'worker-trace',
  }));
  return React.createElement(Box, {
    width, flexDirection: 'column', flexShrink: 0, borderStyle: 'round', borderColor: t.border, paddingX: 1,
  }, ...rows);
}
