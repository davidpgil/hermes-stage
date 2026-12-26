/**
 * Room protocol: constants, event types, runtime field projections, mentions,
 * budgets, and member prompt assembly. Extracted verbatim from plugin-room.mjs
 * at v0.94.0.
 */
import { graphemes } from './text-utils.mjs';
import { MAX_ROOM_MEMBERS } from './stage-config.mjs';
import { isTombstoneProfile } from './room-registry.mjs';

export const ROOM_NAME = 'Hermes Stage Room';
export const MAX_ROUNDS = 3;
export const MAX_MESSAGES_FLOOR = 2;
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
  return !n || /^\(?\s*pass\s*\)?\.?$/i.test(n) || /^\s*\[?\s*(silent|no[_-]?reply)\s*\]?\s*$/i.test(n);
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

/**
 * Handle index for one roster: canonical profile name first, friendly display
 * name second. Tombstones (`.deleted`, dot-prefixed parked dirs) never resolve.
 */
function handleIndex(members) {
  const canonical = new Map();
  const friendly = new Map();
  for (const m of Array.isArray(members) ? members : []) {
    if (!m || !m.profile || isTombstoneProfile(m.profile)) continue;
    const handle = String(m.handle || m.profile).toLowerCase();
    if (!canonical.has(handle)) canonical.set(handle, m.profile);
    const short = String(m.display_name || '').split(' · ')[0].trim().toLowerCase();
    if (short && short !== handle) {
      if (!friendly.has(short)) friendly.set(short, []);
      friendly.get(short).push(m.profile);
    }
  }
  return { canonical, friendly };
}

/** Candidate profiles for one @token: canonical first, then friendly; a collision returns the roster. */
function resolveHandleToken(token, index) {
  const h = String(token || '').toLowerCase().replace(/[.:]+$/, '');
  if (!h) return [];
  if (index.canonical.has(h)) return [index.canonical.get(h)];
  if (index.friendly.has(h)) return index.friendly.get(h);
  return [];
}

/** Profiles named by any @handle in the text, deduped in first-seen order. There is no broadcast address. */
export function resolveMentions(text, members) {
  const raw = String(text || '');
  const index = handleIndex(members);
  const out = [];
  const seen = new Set();
  for (const match of raw.matchAll(/@([A-Za-z0-9][A-Za-z0-9._:-]*)/g)) {
    // A handle glued to sentence punctuation (`@name:` / `@name.`) must still resolve:
    // trim trailing separators that are not part of a profile name.
    for (const profile of resolveHandleToken(match[1], index)) {
      if (!seen.has(profile)) { seen.add(profile); out.push(profile); }
    }
  }
  return out;
}

/** Profiles named by a leading @handle only; member replies cite peers by opening with their handle. */
export function resolveLeadingMention(text, members) {
  const raw = String(text || '').trim();
  const first = raw.split(/\s+/)[0] || '';
  const match = /^@([A-Za-z0-9][A-Za-z0-9._:-]*)/.exec(first);
  if (!match) return [];
  return resolveHandleToken(match[1], handleIndex(members));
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
  return Math.max(MAX_MESSAGES_FLOOR, Math.floor(rosterSize / 2));
}

export const MAX_PROMPT_CHARS = 32000;
export const MAX_RECENT_MESSAGE_CHARS = 8000;
export const TRUNCATION_MARK = '… [truncated]';
// Addressed-delta budget for the flag-on path: about 2,000 tokens at four
// characters per token, matching the target table's delta row.
export const MAX_ADDRESSED_DELTA_CHARS = 8000;

function memberMessageLine(msg) {
  const full = String(msg && msg.text || '');
  const chars = graphemes(full);
  const text = chars.length > MAX_RECENT_MESSAGE_CHARS
    ? `${chars.slice(0, MAX_RECENT_MESSAGE_CHARS).join('')} ${TRUNCATION_MARK}`
    : full;
  return `  ${msg && msg.speaker}: ${text}`;
}

/** Sender attribution for the addressed-delta path: who, which round, what pulled them in. */
function addressedMessageLine(msg) {
  const full = String(msg && msg.text || '');
  const chars = graphemes(full);
  const text = chars.length > MAX_RECENT_MESSAGE_CHARS
    ? `${chars.slice(0, MAX_RECENT_MESSAGE_CHARS).join('')} ${TRUNCATION_MARK}`
    : full;
  const sender = String(msg && msg.speaker || '').trim();
  const from = sender.toLowerCase() === 'you' ? 'you' : sender;
  const round = Number.isFinite(Number(msg && msg.round)) ? Number(msg.round) + 1 : 1;
  const trigger = String(msg && msg.trigger || '').trim();
  const suffix = trigger && trigger.toLowerCase() !== from.toLowerCase()
    ? `, triggered by @${trigger}`
    : '';
  return `  Message from @${from} (round ${round}${suffix}): ${text}`;
}

/** Group excluded rounds into contiguous ranges so the note stays bounded. */
function excludedRoundLines(excludedRounds) {
  const notes = (Array.isArray(excludedRounds) ? excludedRounds : [])
    .map((note) => ({ round: Number(note && note.round), count: Number(note && note.count) || 0 }))
    .filter((note) => Number.isFinite(note.round) && note.round >= 0 && note.count > 0)
    .sort((a, b) => a.round - b.round);
  const lines = [];
  let i = 0;
  while (i < notes.length) {
    let j = i;
    let total = notes[i].count;
    while (j + 1 < notes.length && notes[j + 1].round === notes[j].round + 1) {
      j += 1;
      total += notes[j].count;
    }
    if (i === j) {
      lines.push(`  Round ${notes[i].round + 1}: ${total} messages, 0 addressed to you`);
    } else {
      lines.push(`  Rounds ${notes[i].round + 1}-${notes[j].round + 1}: ${total} messages, 0 addressed to you`);
    }
    i = j + 1;
  }
  return lines;
}

/**
 * Assemble the member prompt body and its prompt-ledger breakdown.
 *
 * `parts` carries character counts for the static role/room header (the role
 * line plus the reply instruction), the folded summary head (0 until the
 * summary chain exists), and the volatile delta (the round line, the dialogue
 * entries, and the truncation marker). The three counts sum to `text.length`.
 *
 * `addressedOnly` switches the delta to the addressed-delta format: only the
 * entries addressed to this member, with sender attribution, plus a mechanical
 * note for rounds that carried messages but none addressed to this member.
 */
function memberPromptBody({
  roomName, member, members, recent, roundIndex, omitted = false,
  addressedOnly = false, excludedRounds = [], summaryHead = '', coordinator = '', roomId = '',
}) {
  const seated = (Array.isArray(members) ? members : []).slice(0, MAX_ROOM_MEMBERS);
  const handles = seated.map((m) => `@${m.handle || m.profile}`).join(', ');
  const room = roomId || 'stage';
  const roleHint = coordinator && member.profile === coordinator
    ? ` You coordinate room ${room}: read the board with board_state, then create and link cards with the kanban tools; tag each card tenant=${room}. Assign dispatched workers to named profiles only, never default. You are the synthesizer: do that work in this session, do not dispatch yourself. Do not create a review-lane verifier card.`
    : '';
  const roleLine = `[Discussion: "${roomName}"] You are @${member.handle || member.profile}, one participant with ${handles} and the user.${roleHint}`;
  const roundLine = addressedOnly
    ? `Round ${roundIndex + 1}. Messages addressed to you since your last turn (oldest first):`
    : `Round ${roundIndex + 1}. New messages since your last turn (oldest first):`;
  const instruction = 'Reply with your answer, result, or concrete blocker. To pull a teammate into the next round, start your reply with their @handle. Do not repeat points already made. If you have nothing to add, reply [SILENT].';
  const head = String(summaryHead || '').trim();
  const lines = [roleLine, ''];
  if (head) lines.push(head, '');
  lines.push(roundLine);
  for (const msg of recent) lines.push(addressedOnly ? addressedMessageLine(msg) : memberMessageLine(msg));
  if (addressedOnly) lines.push(...excludedRoundLines(excludedRounds));
  lines.push('', instruction);
  if (omitted) lines.push(TRUNCATION_MARK);
  const text = lines.join('\n');
  const header = graphemes(roleLine).length + graphemes(instruction).length;
  const summary = graphemes(head).length;
  const delta = Math.max(0, graphemes(text).length - header - summary);
  return { text, parts: { header, summary, delta } };
}

/**
 * Fit the member prompt into the character cap by keeping the newest dialogue
 * entries that fit. Older entries are dropped behind the explicit truncation
 * marker, and `included` tells the caller which entries may advance the cursor.
 * `parts` is the prompt-ledger breakdown of the returned text.
 *
 * With `addressedOnly`, the cap is the static header plus the addressed-delta
 * budget (about 2,000 tokens); the excluded-round notes stay in the prompt.
 */
export function planMemberPrompt({
  roomName, member, members, recent, roundIndex,
  addressedOnly = false, excludedRounds = [], summaryHead = '', maxChars = null,
  coordinator = '', roomId = '',
}) {
  const list = Array.isArray(recent) ? recent : [];
  const notes = Array.isArray(excludedRounds) ? excludedRounds : [];
  const headerOnly = memberPromptBody({
    roomName, member, members, recent: [], roundIndex, addressedOnly, excludedRounds: [], summaryHead,
    coordinator, roomId,
  });
  const cap = Number.isFinite(Number(maxChars)) && Number(maxChars) > 0
    ? Number(maxChars)
    : (addressedOnly
      ? headerOnly.parts.header + (headerOnly.parts.summary || 0) + MAX_ADDRESSED_DELTA_CHARS
      : MAX_PROMPT_CHARS);
  const full = memberPromptBody({
    roomName, member, members, recent: list, roundIndex, addressedOnly, excludedRounds: notes, summaryHead,
    coordinator, roomId,
  });
  if (graphemes(full.text).length <= cap) {
    return { text: full.text, included: list, omitted: 0, parts: full.parts };
  }
  // The prompt shrinks monotonically as older entries are dropped, so binary
  // search for the smallest start that fits instead of rebuilding every slice.
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const body = memberPromptBody({
      roomName, member, members, recent: list.slice(mid), roundIndex, omitted: mid > 0,
      addressedOnly, excludedRounds: notes, summaryHead, coordinator, roomId,
    });
    if (graphemes(body.text).length <= cap) hi = mid;
    else lo = mid + 1;
  }
  const start = lo;
  if (start < list.length) {
    const included = list.slice(start);
    const body = memberPromptBody({
      roomName, member, members, recent: included, roundIndex, omitted: start > 0,
      addressedOnly, excludedRounds: notes, summaryHead, coordinator, roomId,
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
  const raw = memberPromptBody({
    roomName, member, members, recent: newest, roundIndex, addressedOnly, excludedRounds: notes, summaryHead,
    coordinator, roomId,
  });
  const budget = Math.max(0, cap - 1 - graphemes(TRUNCATION_MARK).length);
  const cut = graphemes(raw.text).slice(0, budget).join('');
  const text = `${cut} ${TRUNCATION_MARK}`;
  return {
    text,
    included: [],
    omitted: list.length,
    parts: { header: raw.parts.header, summary: raw.parts.summary, delta: Math.max(0, graphemes(text).length - raw.parts.header - raw.parts.summary) },
  };
}

export function buildMemberPrompt(args) {
  return planMemberPrompt(args).text;
}
