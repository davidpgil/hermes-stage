/**
 * Room model: local transcript persistence, skin theme, turn bubbles, lens
 * projection, mention targets, and approval filtering.
 * Extracted verbatim from entry.mjs at v0.93.0.
 */
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { serializeRoomBubbles, restoreRoomBubbles } from './persistence.mjs';
import {
  appendTextPart, appendReasoningPart, upsertToolPartInArray, finalBubbleText, ensureFinalText,
} from './turn-parts.mjs';
import { cleanInlineDiff } from './text-utils.mjs';
import { normalizeDialogueEntries, normalizeMemberCursors } from './room-dialogue.mjs';
import { MAX_STATE_MESSAGES, ROOM_STATE_PATH, showReasoning } from './stage-config.mjs';
import { isPass, passFlavor } from './room-protocol.mjs';
import { threadOwner, roomStatePathFor, threadIdFor } from './room-registry.mjs';


export const newId = (prefix) => `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;

export function normalizeUnread(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [name, value] of Object.entries(raw)) {
    const n = Number(value);
    if (name && Number.isFinite(n) && n > 0) out[name] = Math.floor(n);
  }
  return out;
}

/** Snapshot membership: profile id plus the display name used as the unread key. */
export function normalizeMembers(raw) {
  const out = [];
  if (!Array.isArray(raw)) return out;
  for (const entry of raw) {
    if (typeof entry === 'string' && entry) {
      out.push({ profile: entry, name: entry });
    } else if (entry && typeof entry === 'object' && entry.profile) {
      out.push({ profile: String(entry.profile), name: String(entry.name || entry.profile) });
    }
  }
  return out;
}

function pruneUnread(unread, bubbles, dialogue, members) {
  const allowed = new Set();
  for (const member of members) if (member && member.name) allowed.add(member.name);
  if (!allowed.size) {
    for (const bubble of bubbles) if (bubble && bubble.speaker) allowed.add(bubble.speaker);
    for (const entry of dialogue) if (entry && entry.speaker) allowed.add(entry.speaker);
  }
  const out = {};
  if (!allowed.size) {
    for (const [name, count] of Object.entries(unread)) {
      if (count > 0) out[name] = count;
    }
    return out;
  }
  for (const [name, count] of Object.entries(unread)) {
    if (count > 0 && allowed.has(name)) out[name] = count;
  }
  return out;
}

function parseSnapshot(raw) {
  const data = JSON.parse(raw);
  const list = Array.isArray(data) ? data : (data && Array.isArray(data.bubbles) ? data.bubbles : []);
  const object = data && !Array.isArray(data) ? data : {};
  const hasDialogue = Array.isArray(object.dialogue) && object.dialogue.length > 0;
  const bubbles = restoreRoomBubbles(list, MAX_STATE_MESSAGES);
  const dialogue = hasDialogue ? normalizeDialogueEntries(object.dialogue) : [];
  const members = normalizeMembers(object.members);
  return {
    bubbles,
    dialogue,
    memberCursors: normalizeMemberCursors(object.memberCursors),
    hasDialogue,
    members,
    unread: pruneUnread(normalizeUnread(object.unread), bubbles, dialogue, members),
  };
}

export function loadRoomSnapshot(path = ROOM_STATE_PATH) {
  const empty = { bubbles: [], dialogue: [], memberCursors: {}, hasDialogue: false, unread: {}, corrupt: false };
  if (!path) return empty;
  let raw;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    try {
      raw = readFileSync(`${path}.bak`, 'utf8');
    } catch {
      return empty;
    }
    try {
      return { ...parseSnapshot(raw), corrupt: true };
    } catch {
      return { ...empty, corrupt: true };
    }
  }
  try {
    return { ...parseSnapshot(raw), corrupt: false };
  } catch {
    try {
      const backup = readFileSync(`${path}.bak`, 'utf8');
      return { ...parseSnapshot(backup), corrupt: true };
    } catch {
      return { ...empty, corrupt: true };
    }
  }
}

export function loadRoomState() {
  return loadRoomSnapshot().bubbles;
}

export function persistRoomState(bubbles, dialogueState = {}, path = ROOM_STATE_PATH) {
  flushThreadSaves(path);
  const list = Array.isArray(bubbles) ? bubbles : [];
  if (!list.length) {
    const snap = loadRoomSnapshot(path);
    if (snap.bubbles.length) return false;
  }
  saveRoomState(list, dialogueState, path);
  return true;
}

export function saveRoomState(bubbles, dialogueState = {}, path = ROOM_STATE_PATH) {
  if (!path) return;
  try {
    const savedAt = new Date().toISOString();
    const source = dialogueState && typeof dialogueState === 'object' ? dialogueState : {};
    const dialogue = normalizeDialogueEntries(source.dialogue);
    const memberCursors = normalizeMemberCursors(source.memberCursors);
    const members = normalizeMembers(source.members);
    const unread = pruneUnread(normalizeUnread(source.unread), bubbles, dialogue, members);
    const reservedBytes = Buffer.byteLength(JSON.stringify({
      version: 1, savedAt, bubbles: [], dialogue, memberCursors, unread, members,
    }), 'utf8');
    const clean = serializeRoomBubbles(bubbles, MAX_STATE_MESSAGES, reservedBytes);
    const dir = dirname(path);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${path}.tmp`;
    try { renameSync(path, `${path}.bak`); } catch { /* no previous snapshot */ }
    writeFileSync(tmp, JSON.stringify({
      version: 1,
      savedAt,
      bubbles: clean,
      dialogue,
      memberCursors,
      unread,
      members,
    }), { mode: 0o600 });
    renameSync(tmp, path);
    cancelThreadSave(path);
    cacheThread(path, {
      bubbles: clean,
      dialogue,
      memberCursors,
      unread,
      members,
      hasDialogue: dialogue.length > 0,
    });
  } catch {
    // Persistence is best-effort; a failed save must never break the room.
  }
}

/**
 * Merge a group transcript and its dialogue into one member's solo thread.
 *
 * The group thread is the owner's solo thread. When a group dissolves, the
 * leaving member returns to its own thread. The visible bubbles and the
 * dialogue recap are copied into that solo thread so the member's next prompt
 * includes the conversation it participated in. The member's cursor is reset to
 * zero so the merged dialogue is delivered on the next turn; the prompt planner
 * still applies the bounded 32K/8K caps.
 */
export function isBubbleForMember(bubble, profile, memberName = '') {
  if (!bubble) return false;
  if (bubble.speaker === memberName || bubble.profile === profile) return true;
  if (Array.isArray(bubble.targets) && (bubble.targets.includes(memberName) || bubble.targets.includes(profile))) return true;
  return false;
}

export function mergeGroupTranscript({ bubbles = [], dialogue = [], profile, memberName = '', basePath = ROOM_STATE_PATH, joinAt = 0 } = {}) {
  if (!profile) return null;
  const path = roomStatePathFor(threadIdFor(profile), basePath);
  if (!path) return null;
  const snap = loadRoomSnapshot(path);
  const atSeconds = (value) => {
    const n = Number(value) || 0;
    return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
  };
  const isForMember = (entry) => {
    if (!entry) return false;
    if (entry.kind === 'member' && entry.profile === profile) return true;
    if (Array.isArray(entry.addresses)) return entry.addresses.includes(profile);
    return true;
  };
  const filteredDialogue = (Array.isArray(dialogue) ? dialogue : [])
    .filter((entry) => entry && entry.text && isForMember(entry) && atSeconds(entry.at) >= joinAt);
  const memberTexts = new Set(filteredDialogue.map((entry) => entry.text));
  const filteredBubbles = (Array.isArray(bubbles) ? bubbles : []).filter((bubble) => (
    isBubbleForMember(bubble, profile, memberName) || memberTexts.has(bubble && bubble.text)
  ));
  const byId = new Map();
  for (const bubble of snap.bubbles) {
    if (bubble && bubble.id) byId.set(bubble.id, bubble);
  }
  for (const bubble of filteredBubbles) {
    if (bubble && bubble.id && !byId.has(bubble.id)) byId.set(bubble.id, bubble);
  }
  const mergedBubbles = [...byId.values()].sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));
  const keyOf = (entry) => [
    entry && entry.kind, entry && entry.speaker, entry && entry.profile,
    atSeconds(entry && entry.at), entry && entry.text,
  ].join('|');
  const byKey = new Map();
  for (const entry of snap.dialogue) {
    if (entry && entry.text) byKey.set(keyOf(entry), entry);
  }
  for (const entry of filteredDialogue) {
    if (!byKey.has(keyOf(entry))) byKey.set(keyOf(entry), entry);
  }
  const mergedDialogue = [...byKey.values()]
    .sort((a, b) => atSeconds(a.at) - atSeconds(b.at))
    .map((entry, index) => ({ ...entry, seq: index + 1 }));
  const memberCursors = { ...snap.memberCursors, [profile]: 0 };
  const members = [{ profile, name: memberName || profile }];
  saveRoomState(mergedBubbles, {
    dialogue: mergedDialogue,
    memberCursors,
    unread: pruneUnread(snap.unread, mergedBubbles, mergedDialogue, members),
    members,
  }, path);
  return { bubbles: mergedBubbles.length, dialogue: mergedDialogue.length };
}

const threadCache = new Map();
const threadSaves = new Map();
const MAX_THREAD_CACHE = 64;

function cacheThread(path, snap) {
  threadCache.set(path, snap);
  while (threadCache.size > MAX_THREAD_CACHE) {
    threadCache.delete(threadCache.keys().next().value);
  }
}

function cancelThreadSave(path) {
  const entry = threadSaves.get(path);
  if (!entry) return;
  clearTimeout(entry.timer);
  threadSaves.delete(path);
}

function saveThreadSnapshot(path, snap) {
  saveRoomState(
    snap.bubbles,
    { dialogue: snap.dialogue, memberCursors: snap.memberCursors, unread: snap.unread },
    path,
  );
}

/** Flush a coalesced thread-file write. Empty path flushes every pending path. */
export function flushThreadSaves(path = '') {
  const paths = path ? [path] : [...threadSaves.keys()];
  for (const target of paths) {
    const entry = threadSaves.get(target);
    if (!entry) continue;
    cancelThreadSave(target);
    saveThreadSnapshot(target, entry.snap);
  }
}

function scheduleThreadSave(path, snap) {
  const existing = threadSaves.get(path);
  if (existing) {
    existing.snap = snap;
    return;
  }
  const entry = { snap, timer: null };
  entry.timer = setTimeout(() => {
    cancelThreadSave(path);
    saveThreadSnapshot(path, entry.snap);
  }, 50);
  threadSaves.set(path, entry);
}

/** Append one bubble to a thread file without touching the live room log. */
export function appendRoomBubble(bubble, path = ROOM_STATE_PATH) {
  if (!path || !bubble || !bubble.id) return false;
  let snap = threadCache.get(path);
  if (!snap) {
    snap = loadRoomSnapshot(path);
    cacheThread(path, snap);
  }
  if (snap.bubbles.some((row) => row && row.id === bubble.id)) return false;
  snap.bubbles = [...snap.bubbles, bubble];
  scheduleThreadSave(path, snap);
  return true;
}

export function skinAgentName(skin) {
  const b = (skin && skin.branding) || {};
  const n = String(b.agent_name || '').trim();
  return n ? n.replace(/\s+Agent$/i, '') : '';
}

export function skinPassAck(skin) {
  const b = (skin && skin.branding) || {};
  return String(b.pass_ack || '').trim();
}

function skinIcon(skin) {
  const b = (skin && skin.branding) || {};
  return String(b.icon || b.glyph || '').trim();
}

export function profileIcon(p, skin) {
  const meta = (p && p.ui_meta && p.ui_meta['hermes-bots']) || {};
  return String(meta.icon || skinIcon(skin) || '').trim();
}

export function displayName(p, skin, defaultAgent = '') {
  const d = String(p.display_name || '').trim();
  const t = String((p.ui_meta?.['hermes-bots'] || {}).title || '').trim();
  const agent = skinAgentName(skin);
  // The default profile is branded by its skin, not by the Bot Mode title.
  if (p.is_default && agent) return agent;
  // A custom per-profile skin may name a bot even without display_name; do not let the
  // install-wide default skin branding rename every profile.
  if (agent && agent !== defaultAgent && !d) return agent;
  return d || t || p.name;
}

export function buildTheme(skin) {
  const b = (skin && skin.branding) || {};
  const c = (skin && skin.colors) || {};
  const pick = (...keys) => {
    for (const k of keys) {
      const v = c[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '';
  };
  return {
    primary: pick('ui_primary', 'banner_title', 'ui_accent', 'banner_accent') || '#FFD700',
    accent: pick('ui_accent', 'banner_accent', 'ui_primary') || '#FFBF00',
    border: pick('ui_border', 'banner_border', 'input_rule', 'response_border') || '#CD7F32',
    bubbleBorder: pick('bubble_border') || '',
    text: pick('ui_text', 'banner_text', 'prompt') || '#FFF8DC',
    label: pick('ui_label', 'session_label', 'banner_dim') || '#DAA520',
    muted: pick('banner_dim', 'status_bar_dim', 'session_border') || '#B8860B',
    ok: pick('ui_ok', 'status_bar_good') || '#4caf50',
    warn: pick('ui_warn', 'status_bar_warn') || '#ffa726',
    error: pick('ui_error', 'status_bar_bad') || '#ef5350',
    tool: pick('ui_tool', 'ui_accent', 'banner_accent') || '#FFBF00',
    completionBg: pick('completion_menu_bg', 'background') || '#1b1b1b',
    completionCurrentBg: pick('completion_menu_current_bg', 'completion_menu_bg', 'background') || '#3a3a3a',
    promptSymbol: String(b.prompt_symbol || '❯').trim() || '❯',
    toolPrefix: String(skin && skin.tool_prefix || '┊').trim() || '┊',
  };
}

export function admitDelta(cursor, payload, text) {
  const turnId = payload && typeof payload.turn_id === 'string' ? payload.turn_id : '';
  const segment = payload && Number.isInteger(payload.segment) ? payload.segment : null;
  if (!turnId || segment === null) return { cursor, text };
  const offset = Number.isInteger(payload.offset) ? payload.offset : 0;
  const end = offset + text.length;
  if (!cursor || cursor.turnId !== turnId || segment > cursor.segment) {
    return { cursor: { turnId, segment, end }, text };
  }
  if (segment < cursor.segment || end <= cursor.end) return { cursor, text: '' };
  return { cursor: { ...cursor, end }, text: text.slice(Math.max(0, cursor.end - offset)) };
}


/** Member speech that can be the last speaker for bare-message routing. */
function isLensMemberSpeech(b) {
  return Boolean(b && b.role === 'bot' && b.speaker && b.speaker !== 'You'
    && b.machine !== true && b.auto !== true && b.passed !== true);
}

/**
 * Display name of the member who spoke most recently before `index`, or null
 * before anyone has spoken. Timestamps order the log, with array order as the
 * tie-break for equal or missing timestamps.
 */
function lastSpeakerBefore(all, index) {
  const at = Number(all[index] && all[index].at);
  const hasAt = Number.isFinite(at) && at > 0;
  let best = null;
  let bestAt = -Infinity;
  let bestIndex = -1;
  for (let i = 0; i < all.length; i += 1) {
    if (i === index) continue;
    const b = all[i];
    if (!isLensMemberSpeech(b)) continue;
    const t = Number(b.at);
    if (hasAt && Number.isFinite(t)) {
      if (t > at || (t === at && i >= index)) continue;
    } else if (i >= index) continue;
    const order = hasAt && Number.isFinite(t) ? t : -Infinity;
    if (bestIndex < 0 || order > bestAt || (order === bestAt && i > bestIndex)) {
      best = b;
      bestAt = order;
      bestIndex = i;
    }
  }
  return best ? best.speaker : null;
}

export function lensBubbles(all, view, { threadId } = {}) {
  if (view === 'stage') {
    const owner = threadOwner(threadId);
    return all.filter((b) => {
      if (!b) return false;
      if (b.kanbanKind !== 'heartbeat') return true;
      return owner && owner !== 'default' && String(b.profile || '').toLowerCase() === owner;
    });
  }
  return all.filter((b, index) => {
    if (b.role === 'user') {
      const targets = Array.isArray(b.targets) ? b.targets.filter(Boolean) : [];
      if (targets.length) return targets.includes(view);
      // Older persisted bare STAGE messages carry no targets. Attribute them
      // by the same rule bare routing uses: the member who spoke before them.
      const speaker = lastSpeakerBefore(all, index);
      return speaker ? speaker === view : true;
    }
    return b.role === 'bot' && b.speaker === view;
  });
}

/**
 * A profile lens keeps that member's replies in full, including replies that
 * mention peers to pull them into the next round. Hiding those bodies behind a
 * thought summary made user-facing answers vanish from the sender's lens.
 * STAGE already shows the same body. Bot-to-bot DMs stay a feed rewrite, not
 * this projection.
 */
const standByCache = new WeakMap();

export function displayBubble(b, _view) {
  if (!b) return b;
  const n = String(b.text || '').trim();
  const standBy = b.passed === true
    || /^\(?\s*pass\s*\)?\.?$/i.test(n)
    || /^\s*\[silent\]\s*$/i.test(n);
  if (standBy) {
    const flavor = passFlavor({ parts: b.parts, passAck: b.passAck });
    if (b.text === flavor && b.machine === true) return b;
    const cached = standByCache.get(b);
    if (cached && cached.text === flavor) return cached;
    const next = {
      ...b,
      text: flavor,
      machine: true,
      parts: [{ kind: 'text', text: flavor }],
    };
    standByCache.set(b, next);
    return next;
  }
  return b;
}

export function turnBubbleId(turnId) {
  return `turn:${String(turnId)}`;
}

export function makeTurnBubble(turnId, member, at = Date.now()) {
  return {
    id: turnBubbleId(turnId),
    turnId: String(turnId),
    speaker: member.name,
    color: member.color,
    borderColor: member.borderColor,
    text: '',
    done: false,
    at,
    role: 'bot',
    icon: '',
    timestamps: member.timestamps,
    parts: [],
    asksPeer: false,
    peerTargets: [],
    peerNames: [],
    auto: false,
    streaming: true,
  };
}

/**
 * Apply one gateway frame to the in-progress turn bubble.
 *
 * Frames are the gateway's own wire contract: reasoning.delta / message.delta /
 * message.interim / tool.start / tool.complete. A turn with several tool loops
 * keeps every reasoning block and every tool card in order, and a completed
 * bubble ignores late frames so a replay cannot repaint it.
 */
export function applyTurnStream(log, { turnId, member, type, payload, at = Date.now() }) {
  const list = Array.isArray(log) ? log.slice() : [];
  const id = turnBubbleId(turnId);
  let index = list.findIndex((b) => b.id === id);
  if (index >= 0 && list[index].done) return list;
  if (index < 0) {
    if (!member) return list;
    list.push(makeTurnBubble(turnId, member, at));
    index = list.length - 1;
  }
  const bubble = list[index];
  let parts = Array.isArray(bubble.parts) ? bubble.parts : [];
  const data = payload || {};
  if (type === 'message.start') {
    // The bubble already exists; keep it empty until the first part lands.
  } else if (type === 'reasoning.delta') {
    if (showReasoning()) parts = appendReasoningPart(parts, data.text);
  } else if (type === 'message.delta' || type === 'message.interim') {
    if (data.text != null) parts = appendTextPart(parts, data.text);
  } else if (type === 'tool.start') {
    parts = upsertToolPartInArray(parts, {
      tool_id: data.tool_id || data.tool_call_id || data.id || '',
      name: data.name || 'tool',
      context: data.context || '',
      labels: Array.isArray(data.labels) ? data.labels : undefined,
      started_at: Date.now(),
      status: 'active',
    });
  } else if (type === 'tool.complete') {
    parts = upsertToolPartInArray(parts, {
      tool_id: data.tool_id || data.tool_call_id || data.id || '',
      name: data.name || 'tool',
      context: data.context || '',
      labels: Array.isArray(data.labels) ? data.labels : undefined,
      duration_s: Number.isFinite(Number(data.duration_s)) ? Number(data.duration_s) : undefined,
      summary: data.result_text || data.result || data.summary || '',
      status: data.is_error ? 'error' : 'done',
      diff: data.inline_diff ? cleanInlineDiff(data.inline_diff) || undefined : undefined,
    });
  } else {
    return list;
  }
  list[index] = { ...bubble, parts, done: false };
  return list;
}

/** Merge the final member reply into the streamed bubble, keeping its parts. */
export function finalizeTurnBubble(log, { turnId, member, payload, at = Date.now() }) {
  const list = Array.isArray(log) ? log.slice() : [];
  const data = payload || {};
  const incoming = Array.isArray(data.parts) ? data.parts : null;
  const id = turnBubbleId(turnId);
  const index = list.findIndex((b) => b.id === id);
  let bubble = index >= 0 ? list[index] : (member ? makeTurnBubble(turnId, member, at) : null);
  if (!bubble) return list;
  const rawParts = incoming && incoming.length
    ? incoming
    : (Array.isArray(bubble.parts) ? bubble.parts : []);
  const baseParts = showReasoning()
    ? rawParts
    : rawParts.filter((part) => part.kind !== 'reasoning');
  const text = finalBubbleText(baseParts, data.text);
  const passed = data.passed === true || isPass(text);
  const flavor = passed ? passFlavor({ parts: baseParts, passAck: member && member.passAck }) : '';
  const finalText = passed ? flavor : text;
  const parts = ensureFinalText(baseParts, finalText);
  const next = {
    ...bubble,
    at,
    text: finalText,
    parts: parts.length ? parts : [{ kind: 'text', text: finalText }],
    done: true,
    streaming: false,
    passed,
    machine: passed ? true : bubble.machine,
    passAck: (member && member.passAck) || bubble.passAck,
    interrupted: data.interrupted === true,
    peerTargets: Array.isArray(data.peer_targets) ? data.peer_targets : [],
    peerNames: Array.isArray(data.peer_names) ? data.peer_names : [],
    asksPeer: data.asks_peer === true || (Array.isArray(data.peer_targets) && data.peer_targets.length > 0),
    auto: false,
  };
  if (index >= 0) list[index] = next;
  else list.push(next);
  return list;
}

/** Target profile display names from every resolved @handle, tolerant of trailing ':' or '.'. */
export function resolveUserTargets(text, members) {
  const raw = String(text || '');
  const out = [];
  for (const match of raw.matchAll(/@([A-Za-z0-9][A-Za-z0-9._:-]*)/g)) {
    const handle = match[1].toLowerCase().replace(/[.:]+$/, '');
    for (const m of members) {
      const profile = String(m.profile || '').toLowerCase();
      const short = String(m.name || '').split(' · ')[0].toLowerCase();
      if ((profile === handle || short === handle) && !out.includes(m.name)) out.push(m.name);
    }
  }
  return out;
}


export function escapeRe(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function approvalsForProfile(approvals, view) {
  if (!view || view === 'stage') return [];
  return (Array.isArray(approvals) ? approvals : []).filter((a) => a && a.bot && a.bot.name === view);
}
