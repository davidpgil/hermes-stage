/** Panel bar and focused-profile data row for Hermes Stage. */
import React from 'react';
import { Box, Text } from 'ink';
import stringWidth from 'string-width';
import { fitText } from './text-utils.mjs';
import { activeToolLabel } from './tool-labels.mjs';

export function StagePanelBar({ focusedName, total, view, t, columns, version }) {
  const width = Math.max(10, Math.min(columns - 2, 100));
  const lens = view && view !== 'stage' ? `${String(view).split(' · ')[0]} lens` : 'room';
  const head = `Hermes Stage v${version} · ${lens} · ${total} profiles · focus `;
  return React.createElement(Box, { width, marginBottom: 0 },
    React.createElement(Text, { wrap: 'truncate-end', width },
      React.createElement(Text, { color: t.primary, bold: true }, head),
      React.createElement(Text, { color: 'yellow', bold: true }, focusedName)));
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

export function statusActivity(status, { hasApproval = false, unreadCount = 0, tick = 0, t = {} } = {}) {
  const spinner = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧'][tick % 8];
  const raw = String(status || '');
  if (hasApproval) return { glyph: '!', label: 'approval', color: '#2ecc71' };
  if (raw === 'error') return { glyph: '●', label: 'error', color: t.error || '#ff5555' };
  if (unreadCount > 0) return { glyph: '●', label: 'unread', color: '#5aa9ff' };
  if (raw.startsWith('queued')) return { glyph: spinner, label: 'queued', color: '#2ecc71' };
  if (raw === 'not-ready' || raw === 'offline') {
    return { glyph: '○', label: raw === 'offline' ? 'offline' : 'asleep', color: 'gray' };
  }
  if (raw === 'connecting') {
    const glyph = tick % 2 === 0 ? '●' : '';
    return { glyph, label: 'connecting', color: t.primary || '#FFD700' };
  }
  if (raw !== 'ready') {
    return { glyph: '●', label: raw.replace(/…$/, ''), color: t.primary || '#FFD700' };
  }
  return { glyph: '●', label: 'ready', color: t.muted };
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

function formatElapsed(ms) {
  const sec = Math.max(0, Math.floor(Number(ms) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${sec % 60}s`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m`;
}

function shortPath(path) {
  const value = String(path || '').trim();
  if (!value) return '';
  const parts = value.split('/').filter(Boolean);
  return parts.length > 1 ? `…/${parts[parts.length - 1]}` : value;
}

function compactNumber(n) {
  const v = Number(n) || 0;
  if (v >= 999950) return `${(v / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (v >= 999.5) return `${(v / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
  return String(Math.round(v));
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
  const contextLabel = max
    ? `${estimated}${compactNumber(used)}/${compactNumber(max)}`
    : total
      ? `${compactNumber(total)} tok`
      : '';
  const bar = max && pct !== null ? ctxBar(pct) : '';
  const pctText = pct !== null ? `${estimated}${pct}%` : '';
  const barColor = ctxBarColor(pct, t);
  const model = shortModelLabel((runtime && runtime.model) || modelHint || '');
  const effort = effortLabel(runtime && runtime.reasoning_effort, runtime && runtime.reasoning_effort_wire);
  const modelLabelText = [model || '—', effort, runtime && runtime.fast ? 'fast' : ''].filter(Boolean).join(' ');
  const activity = statusActivity(status, { hasApproval, unreadCount, tick, t });

  const chunks = [];
  chunks.push({ key: 'lead', prefix: '', text: '─ ', color: t.border });
  chunks.push({ key: 'state', prefix: '', text: `${activity.glyph} ${activity.label}`, color: activity.color });
  chunks.push({ key: 'model', prefix: ' │ ', text: modelLabelText, color: t.muted });
  if (contextLabel) chunks.push({ key: 'ctx', prefix: ' │ ', text: contextLabel, color: t.muted });

  const tail = [];
  const addTail = (key, text, color, dim = false) => tail.push({ key, prefix: ' │ ', text, color, dim });
  if (bar) addTail('bar', `[${bar}] ${pctText}`, barColor);
  const busy = status !== 'ready' && status !== 'not-ready' && status !== 'offline' && status !== 'error';
  let elapsedSince = 0;
  if (busy) {
    elapsedSince = live && live.startedAt
      ? Date.now() - live.startedAt
      : (runtime && runtime.started_at ? Date.now() - Number(runtime.started_at) * 1000 : 0);
  }
  if (elapsedSince > 0) addTail('duration', `◷ ${formatElapsed(elapsedSince)}`, t.muted);
  if (typeof u.compressions === 'number' && u.compressions > 0) {
    addTail('compressions', `cmp ${u.compressions}`, u.compressions >= 10 ? t.error : u.compressions >= 5 ? t.warn : t.muted);
  }
  if (typeof u.cache_hit_pct === 'number') {
    addTail('cache', `◎ ${u.cache_hit_pct}%`, u.cache_hit_pct >= 70 ? t.ok : u.cache_hit_pct >= 40 ? t.warn : t.muted);
  }
  if (typeof u.avg_latency_s === 'number') addTail('latency', `◷ ${u.avg_latency_s.toFixed(1)}s`, t.muted);
  const tpsValue = typeof u.avg_tps === 'number' && u.avg_tps > 0
    ? u.avg_tps
    : (live && typeof live.tps === 'number' ? live.tps : 0);
  if (tpsValue > 0) addTail('tps', `↑ ${Math.round(tpsValue)} t/s`, t.muted);
  if (typeof u.active_subagents === 'number' && u.active_subagents > 0) {
    addTail('subagents', `⛓ ${u.active_subagents}`, t.muted);
  }
  if (total > 0) addTail('total', `Σ ${compactNumber(total)} tok`, t.muted);
  if (capacityInfo && capacityInfo.max) {
    addTail('capacity', `cap ${capacityInfo.max}/${capacityInfo.slots}${capacityInfo.mode === 'serial' ? ' serial' : ''}`, t.muted);
  }
  if (typeof u.dev_credits_spent_micros === 'number') {
    addTail('credits', `Δ ${(u.dev_credits_spent_micros / 10000).toFixed(1)}¢`, t.accent);
  }
  if (thinking) addTail('thinking', '◇ Thinking…', t.muted);
  if (tool) addTail('tool', activeToolLabel(tool, Date.now()), t.tool || t.accent);
  if (queuedCount > 0) addTail('queued', `⏸ ${queuedCount} queued`, t.muted);
  if (focused) addTail('focus', '◉ focus', t.warn);

  const title = runtime && runtime.title && !String(runtime.title).startsWith('Group: ')
    ? String(runtime.title)
    : '';
  const rightLabel = title
    ? fitText(title, 24)
    : [shortPath(runtime && runtime.cwd), runtime && runtime.branch ? `⎇ ${runtime.branch}` : ''].filter(Boolean).join(' ');
  const rightWidth = rightLabel
    ? Math.max(0, Math.min(30, Math.max(0, columns - 20), stringWidth(rightLabel) + 2))
    : 0;
  const showRight = Boolean(rightLabel && rightWidth > 0);
  const leftWidth = Math.max(10, columns - (showRight ? rightWidth + 3 : 0));

  const essentialsWidth = chunks.reduce((sum, c) => sum + stringWidth(c.prefix) + stringWidth(c.text), 0);
  let budget = leftWidth - essentialsWidth;
  const fitted = [];
  for (const item of tail) {
    const w = stringWidth(' │ ') + stringWidth(item.text);
    if (budget < w) break;
    budget -= w;
    fitted.push(item);
  }

  const left = React.createElement(Box, { flexDirection: 'row', width: leftWidth, flexShrink: 1, overflow: 'hidden' },
    ...chunks.flatMap((c) => [
      c.prefix ? React.createElement(Text, { key: `${c.key}-sep`, color: t.border }, c.prefix) : null,
      React.createElement(Text, { key: c.key, color: c.color, wrap: 'truncate-end' }, c.text),
    ]),
    ...fitted.flatMap((c) => [
      React.createElement(Text, { key: `${c.key}-sep`, color: t.border }, c.prefix),
      React.createElement(Text, { key: c.key, color: c.color, dimColor: c.dim, wrap: 'truncate-end' }, c.text),
    ]));

  return React.createElement(Box, { height: 1, width: columns, flexShrink: 0, flexDirection: 'row' },
    left,
    showRight ? React.createElement(Text, { key: 'status-sep', color: t.border }, ' ─ ') : null,
    showRight ? React.createElement(Box, { width: rightWidth, flexShrink: 0 },
      React.createElement(Text, { color: title ? t.accent : t.label, bold: !!title, wrap: 'truncate-end' }, rightLabel)) : null);
}
