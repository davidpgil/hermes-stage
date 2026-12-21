/**
 * Room protocol: constants, event types, runtime field projections, mentions,
 * budgets, and member prompt assembly. Extracted verbatim from plugin-room.mjs
 * at v0.94.0.
 */
import { graphemes } from './text-utils.mjs';

export const ROOM_NAME = 'Hermes Stage Room';
export const MAX_ROUNDS = 3;
export const MAX_MESSAGES_FLOOR = 10;
const DEFAULT_TIMEOUT_MS = 1800000;
export const TURN_TIMEOUT_MS = (() => {
  const raw = Number(process.env.HERMES_STAGE_TURN_TIMEOUT_MS);
  return Number.isFinite(raw) && raw >= 60000 ? raw : DEFAULT_TIMEOUT_MS;
})();
export const POLL_MS = 1500;
export const TICK_MS = 200;
export const MAX_EVENTS = 2000;





export const now = () => Date.now() / 1000;
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const norm = (s) => String(s || '').trim();
export const isPass = (s) => {
  const n = norm(s);
  return !n || /^\(?\s*pass\s*\)?\.?$/i.test(n) || /^\s*\[silent\]\s*$/i.test(n);
};

/** Dim stand-by line for a pass or [SILENT] reply. */
export function passFlavor({ parts, passAck } = {}) {
  const tools = (Array.isArray(parts) ? parts : [])
    .filter((part) => part && part.kind === 'tool' && part.name)
    .map((part) => String(part.name));
  const unique = [...new Set(tools)];
  if (unique.length) return `used ${unique.slice(0, 3).join(', ')}`;
  const phrase = String(passAck || '').trim();
  return phrase || '*nods*';
}

/** Fields Stage's data row needs from session.info / session.usage; never store prompts or secrets. */
const RUNTIME_INFO_FIELDS = [
  'model', 'provider', 'reasoning_effort', 'reasoning_effort_wire', 'fast',
  'cwd', 'branch', 'title', 'started_at', 'last_active_at', 'running',
  'turn_started_at', 'execution_generation', 'project',
];
const RUNTIME_USAGE_FIELDS = [
  'model', 'input', 'output', 'prompt', 'completion', 'reasoning', 'total',
  'calls', 'compressions', 'context_used', 'context_max', 'context_percent',
  'context_source', 'context_estimated', 'cache_hit_pct', 'cache_read',
  'cache_write', 'avg_latency_s', 'avg_tps', 'active_subagents',
  'dev_credits_spent_micros', 'cache_warm_until', 'plan_gauge',
];

export function pickRuntimeFields(info) {
  const out = {};
  for (const key of RUNTIME_INFO_FIELDS) {
    if (info && info[key] !== undefined) out[key] = info[key];
  }
  if (info && info.usage && typeof info.usage === 'object') {
    const usage = {};
    for (const key of RUNTIME_USAGE_FIELDS) {
      if (info.usage[key] !== undefined) usage[key] = info.usage[key];
    }
    out.usage = usage;
  }
  return out;
}

export function pickUsageFields(usage) {
  const out = {};
  for (const key of RUNTIME_USAGE_FIELDS) {
    if (usage && usage[key] !== undefined) out[key] = usage[key];
  }
  return out;
}

/** Numeric strings are accepted; missing, empty or non-numeric stays invalid. */
export const generationOf = (value) => {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/** Profiles named by any @handle in the text, deduped in first-seen order. There is no broadcast address. */
export function resolveMentions(text, members) {
  const raw = String(text || '');
  const handles = new Map(members.map((m) => [String(m.handle || m.profile).toLowerCase(), m.profile]));
  const out = [];
  const seen = new Set();
  for (const match of raw.matchAll(/@([A-Za-z0-9][A-Za-z0-9._:-]*)/g)) {
    // A handle glued to sentence punctuation (`@name:` / `@name.`) must still resolve:
    // trim trailing separators that are not part of a profile name.
    const h = match[1].toLowerCase().replace(/[.:]+$/, '');
    const profile = handles.get(h);
    if (profile && !seen.has(profile)) { seen.add(profile); out.push(profile); }
  }
  return out;
}

/** Profiles named by a leading @handle only; member replies cite peers by opening with their handle. */
export function resolveLeadingMention(text, members) {
  const raw = String(text || '').trim();
  const first = raw.split(/\s+/)[0] || '';
  const match = /^@([A-Za-z0-9][A-Za-z0-9._:-]*)/.exec(first);
  if (!match) return [];
  const h = match[1].toLowerCase().replace(/[.:]+$/, '');
  const handles = new Map(members.map((m) => [String(m.handle || m.profile).toLowerCase(), m.profile]));
  const profile = handles.get(h);
  return profile ? [profile] : [];
}

/**
 * Profiles a user message addresses. Every resolved @handle in the message
 * wins over the last speaker; a message with no resolved mention goes to the
 * member who spoke last, or to the default profile before anyone has spoken
 * (the first seated member), so the first bubble is visible in that profile's
 * lens and STAGE, not every lens. A member reply cites peers with a leading
 * @handle only (resolveLeadingMention).
 */
export function resolveResponders({ mentioned = [], members = [], lastSpeaker = null }) {
  const list = (Array.isArray(members) ? members : []).filter((m) => m && m.profile);
  if (Array.isArray(mentioned) && mentioned.length) return mentioned;
  if (lastSpeaker && list.some((m) => m.profile === lastSpeaker)) return [lastSpeaker];
  const fallback = list.find((m) => m.profile === 'default') || list[0];
  return fallback ? [fallback.profile] : [];
}

/** Peers cited by a member reply, excluding the speaker and already-heard members. */
export function citedPeers(text, members, heard, speaker) {
  return resolveLeadingMention(text, members).filter((p) => p !== speaker && !heard.has(p));
}

export function budgetFor(rosterSize) {
  return Math.max(MAX_MESSAGES_FLOOR, rosterSize * MAX_ROUNDS);
}

export const MAX_PROMPT_CHARS = 32000;
export const MAX_RECENT_MESSAGE_CHARS = 8000;
export const TRUNCATION_MARK = '… [truncated]';

function memberMessageLine(msg) {
  const full = String(msg && msg.text || '');
  const chars = graphemes(full);
  const text = chars.length > MAX_RECENT_MESSAGE_CHARS
    ? `${chars.slice(0, MAX_RECENT_MESSAGE_CHARS).join('')} ${TRUNCATION_MARK}`
    : full;
  return `  ${msg && msg.speaker}: ${text}`;
}

/**
 * Assemble the member prompt body and its prompt-ledger breakdown.
 *
 * `parts` carries character counts for the static role/room header (the role
 * line plus the reply instruction), the folded summary head (0 until the
 * summary chain exists), and the volatile delta (the round line, the dialogue
 * entries, and the truncation marker). The three counts sum to `text.length`.
 */
function memberPromptBody({ roomName, member, members, recent, roundIndex, omitted = false }) {
  const handles = members.map((m) => `@${m.handle || m.profile}`).join(', ');
  const roleLine = `[Discussion: "${roomName}"] You are @${member.handle || member.profile}, one participant with ${handles} and the user.`;
  const roundLine = `Round ${roundIndex + 1}. New messages since your last turn (oldest first):`;
  const instruction = 'Reply with your answer, result, or concrete blocker. To pull a teammate into the next round, start your reply with their @handle. Do not repeat points already made.';
  const lines = [roleLine, '', roundLine];
  for (const msg of recent) lines.push(memberMessageLine(msg));
  lines.push('', instruction);
  if (omitted) lines.push(TRUNCATION_MARK);
  const text = lines.join('\n');
  const header = roleLine.length + instruction.length;
  const summary = 0;
  const delta = Math.max(0, text.length - header - summary);
  return { text, parts: { header, summary, delta } };
}

/**
 * Fit the member prompt into MAX_PROMPT_CHARS by keeping the newest dialogue
 * entries that fit. Older entries are dropped behind the explicit truncation
 * marker, and `included` tells the caller which entries may advance the cursor.
 * `parts` is the prompt-ledger breakdown of the returned text.
 */
export function planMemberPrompt({ roomName, member, members, recent, roundIndex }) {
  const list = Array.isArray(recent) ? recent : [];
  const full = memberPromptBody({ roomName, member, members, recent: list, roundIndex });
  if (graphemes(full.text).length <= MAX_PROMPT_CHARS) {
    return { text: full.text, included: list, omitted: 0, parts: full.parts };
  }
  let start = list.length;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const candidate = list.slice(i);
    const body = memberPromptBody({
      roomName, member, members, recent: candidate, roundIndex, omitted: i > 0,
    });
    if (graphemes(body.text).length > MAX_PROMPT_CHARS) break;
    start = i;
  }
  if (start < list.length) {
    const included = list.slice(start);
    const body = memberPromptBody({
      roomName, member, members, recent: included, roundIndex, omitted: start > 0,
    });
    return {
      text: body.text,
      included,
      omitted: start,
      parts: body.parts,
    };
  }
  // A single entry plus the marker should fit well under the cap; keep a safe
  // hard truncation fallback for malformed oversize input.
  const newest = list.slice(-1);
  const raw = memberPromptBody({ roomName, member, members, recent: newest, roundIndex });
  const budget = Math.max(0, MAX_PROMPT_CHARS - 1 - graphemes(TRUNCATION_MARK).length);
  const cut = graphemes(raw.text).slice(0, budget).join('');
  const text = `${cut} ${TRUNCATION_MARK}`;
  return {
    text,
    included: newest,
    omitted: Math.max(0, list.length - newest.length),
    parts: { header: raw.parts.header, summary: 0, delta: Math.max(0, text.length - raw.parts.header) },
  };
}

export function buildMemberPrompt(args) {
  return planMemberPrompt(args).text;
}
