/** Stock Hermes composer commands Stage runs itself (slash.exec refuses them). */

import { splitSlashCommand } from './commands.mjs';
import { graphemes, sliceGraphemes } from './text-utils.mjs';
export { STAGE_GATEWAY_COMMANDS } from './commands.mjs';

const RPC_NAMES = new Set([
  'new', 'reset', 'clear', 'redraw', 'history', 'save', 'rollback',
  'agents', 'tasks', 'config', 'bg', 'btw', 'branch', 'fork',
  'model', 'timestamps', 'ts', 'reload', 'resume', 'cron',
]);

const ALIASES = {
  reset: 'new',
  clear: 'new',
  ts: 'timestamps',
  tasks: 'agents',
  fork: 'branch',
};

/** Parse a stock composer command that needs a Stage RPC, or null. */
export function parseStockComposerCommand(text) {
  const { name, arg } = splitSlashCommand(text);
  const key = String(name || '').toLowerCase();
  if (!key || !RPC_NAMES.has(key)) return null;
  return { name: ALIASES[key] || key, arg, raw: name };
}

export function historyText(content) {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content.map((part) => (
      typeof part === 'string' ? part : (part && (part.text || part.content)) || ''
    )).join('').trim();
  }
  if (content && typeof content === 'object') return String(content.text || content.content || '').trim();
  return '';
}

export function formatHistory(result, preview = 400, maxMessages = 50, maxChars = 8000) {
  const messages = Array.isArray(result && result.messages) ? result.messages : [];
  if (!messages.length) return 'no conversation';
  const slice = messages.slice(-maxMessages);
  const omitted = messages.length - slice.length;
  const body = slice.map((message, index) => {
    const role = message.role === 'user' ? 'You' : message.role === 'assistant' ? 'Hermes' : (message.role || 'row');
    const text = historyText(message.text != null ? message.text : message.content);
    const clipped = graphemes(text).length > preview ? `${sliceGraphemes(text, preview).trimEnd()}…` : (text || '(empty)');
    return `[${role} ${index + 1 + omitted}]\n${clipped}`;
  }).join('\n\n');
  const prefix = omitted > 0 ? `(${omitted} earlier messages omitted)\n\n` : '';
  const text = `${prefix}${body}`;
  return graphemes(text).length > maxChars ? `${sliceGraphemes(text, maxChars).trimEnd()}…` : text;
}

export function formatConfig(result) {
  const config = result && result.config && typeof result.config === 'object' ? result.config : result;
  if (!config || typeof config !== 'object') return '{}';
  const lines = [];
  const walk = (value, indent) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      lines.push(`${indent}${Array.isArray(value) ? JSON.stringify(value) : String(value)}`);
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if (child && typeof child === 'object' && !Array.isArray(child)) {
        lines.push(`${indent}${key}:`);
        walk(child, `${indent}  `);
      } else {
        lines.push(`${indent}${key}: ${Array.isArray(child) ? JSON.stringify(child) : String(child)}`);
      }
    }
  };
  walk(config, '');
  const text = lines.join('\n');
  return graphemes(text).length > 8000 ? `${sliceGraphemes(text, 8000).trimEnd()}…` : (text || '{}');
}

export function formatCheckpoints(result) {
  if (result && result.enabled === false) return 'checkpoints disabled';
  const rows = Array.isArray(result && result.checkpoints) ? result.checkpoints : [];
  if (!rows.length) return 'no checkpoints';
  return [
    'Checkpoints',
    ...rows.map((row, index) => {
      const hash = String(row.hash || '').slice(0, 8);
      return `${index + 1}. ${hash}  ${row.timestamp || ''}  ${row.message || ''}`.trimEnd();
    }),
    '',
    'Restore with /rollback <hash|n>',
  ].join('\n');
}

export function formatAgents(agents, processes, errors = []) {
  const agentRows = Array.isArray(agents && agents.processes) ? agents.processes : [];
  const procRows = Array.isArray(processes && processes.processes) ? processes.processes
    : (Array.isArray(processes) ? processes : []);
  const lines = [];
  if (agentRows.length) {
    lines.push('Agents');
    for (const row of agentRows) {
      lines.push(`- ${row.session_id || '?'} ${row.status || ''} ${row.command || ''}`.trim());
    }
  }
  if (procRows.length) {
    lines.push(agentRows.length ? '' : 'Processes');
    if (agentRows.length) lines.push('Processes');
    for (const row of procRows) {
      lines.push(`- ${row.session_id || row.pid || '?'} ${row.status || ''} ${row.command || ''}`.trim());
    }
  }
  if (!lines.length && errors.length) return errors.join('\n');
  return lines.length ? lines.join('\n') : 'no active agents';
}

export function parseTimestampArg(arg, current) {
  const mode = String(arg || '').trim().toLowerCase();
  if (!mode || mode === 'status') return { mode: 'status', value: !!current };
  if (mode === 'on' || mode === 'true' || mode === '1') return { mode: 'set', value: true };
  if (mode === 'off' || mode === 'false' || mode === '0') return { mode: 'set', value: false };
  if (mode === 'toggle') return { mode: 'set', value: !current };
  return { mode: 'usage' };
}

export function parseRollbackArg(arg) {
  const raw = String(arg || '').trim();
  if (!raw || raw.toLowerCase() === 'list') return { action: 'list' };
  const words = raw.split(/\s+/);
  const all = words.includes('--all');
  const tokens = words.filter((word) => word !== '--all');
  if (tokens[0] === 'diff' && tokens[1]) return { action: 'diff', hash: tokens[1] };
  if (tokens[0] === 'restore' && tokens[1]) {
    return { action: 'restore', hash: tokens[1], file: tokens[2] || '', all };
  }
  if (/^[0-9a-f]{6,}$/i.test(tokens[0]) || /^[1-9]\d*$/.test(tokens[0])) {
    return { action: 'restore', hash: tokens[0], file: tokens[1] || '', all };
  }
  return { action: 'usage' };
}

export function formatCronJobs(result) {
  if (result && result.error) return String(result.error);
  const jobs = Array.isArray(result && result.jobs) ? result.jobs : [];
  if (!jobs.length) return 'no cron jobs';
  const rows = jobs.slice(0, 40).map((job) => {
    const name = String(job.name || job.job_id || '?');
    const schedule = String(job.schedule || '');
    const paused = Boolean(job.paused_at) || job.state === 'paused';
    const enabled = job.enabled !== false;
    const state = paused ? 'paused' : (enabled ? 'on' : 'off');
    const next = String(job.next_run_at || '');
    return `- ${name}  ${schedule}  ${state}${next ? `  ${next}` : ''}`.trimEnd();
  });
  if (jobs.length > 40) rows.push(`… ${jobs.length - 40} more`);
  return rows.join('\n');
}
