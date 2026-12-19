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

export function loadRoomSnapshot(path = ROOM_STATE_PATH) {
  const empty = { bubbles: [], dialogue: [], memberCursors: {}, hasDialogue: false, unread: {} };
  if (!path) return empty;
  try {
    const raw = readFileSync(path, 'utf8');
    const data = JSON.parse(raw);
    const list = Array.isArray(data) ? data : (data && Array.isArray(data.bubbles) ? data.bubbles : []);
    const object = data && !Array.isArray(data) ? data : {};
    const hasDialogue = Array.isArray(object.dialogue) && object.dialogue.length > 0;
    return {
      bubbles: restoreRoomBubbles(list, MAX_STATE_MESSAGES),
      dialogue: hasDialogue ? normalizeDialogueEntries(object.dialogue) : [],
      memberCursors: normalizeMemberCursors(object.memberCursors),
      hasDialogue,
      unread: normalizeUnread(object.unread),
    };
  } catch {
    return empty;
  }
}

export function loadRoomState() {
  return loadRoomSnapshot().bubbles;
}

export function saveRoomState(bubbles, dialogueState = {}, path = ROOM_STATE_PATH) {
  if (!path) return;
  try {
    const savedAt = new Date().toISOString();
    const source = dialogueState && typeof dialogueState === 'object' ? dialogueState : {};
    const dialogue = normalizeDialogueEntries(source.dialogue);
    const memberCursors = normalizeMemberCursors(source.memberCursors);
    const unread = normalizeUnread(source.unread);
    const reservedBytes = Buffer.byteLength(JSON.stringify({
      version: 1, savedAt, bubbles: [], dialogue, memberCursors, unread,
    }), 'utf8');
    const clean = serializeRoomBubbles(bubbles, MAX_STATE_MESSAGES, reservedBytes);
    const dir = dirname(path);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify({
      version: 1,
      savedAt,
      bubbles: clean,
      dialogue,
      memberCursors,
      unread,
    }), { mode: 0o600 });
    renameSync(tmp, path);
  } catch {
    // Persistence is best-effort; a failed save must never break the room.
  }
}

export function skinAgentName(skin) {
  const b = (skin && skin.branding) || {};
  const n = String(b.agent_name || '').trim();
  return n ? n.replace(/\s+Agent$/i, '') : '';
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

export function lensBubbles(all, view) {
  if (view === 'stage') return all;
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

function formatPeerList(names) {
  const unique = [...new Set((Array.isArray(names) ? names : []).filter(Boolean))];
  if (!unique.length) return 'another profile';
  if (unique.length === 1) return unique[0];
  return `${unique.slice(0, -1).join(', ')} and ${unique[unique.length - 1]}`;
}

/**
 * A profile lens keeps only messages to the user. When the profile relays a
 * message by mentioning peers, its own lens shows a dim thought summary
 * ("messaged <peers>") instead of the full peer body. STAGE keeps the
 * actual relayed message.
 */
export function displayBubble(b, view) {
  if (view === 'stage') return b;
  const peerNames = Array.isArray(b && b.peerNames) ? b.peerNames.filter(Boolean) : [];
  const peerTargets = Array.isArray(b && b.peerTargets) ? b.peerTargets.filter(Boolean) : [];
  const asksPeer = (b && b.asksPeer === true) || peerNames.length > 0;
  if (b && b.role === 'bot' && b.speaker === view && asksPeer) {
    const summary = `💭 messaged ${formatPeerList(peerNames.length ? peerNames : peerTargets)}`;
    return {
      ...b,
      machine: true,
      speaker: '',
      text: summary,
      parts: [{ kind: 'text', text: summary }],
      asksPeer: false,
      peerTargets: [],
      peerNames: [],
      tag: 'thought',
    };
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
    icon: member.icon || '',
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
  const passed = data.passed === true;
  const finalText = passed && !text ? '(pass)' : text;
  const parts = ensureFinalText(baseParts, finalText);
  const next = {
    ...bubble,
    at,
    text: finalText,
    parts: parts.length ? parts : [{ kind: 'text', text: finalText }],
    done: true,
    streaming: false,
    passed,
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

/** Target profile display names from an @handle, tolerant of trailing ':' or '.'. */
export function resolveUserTargets(text, members) {
  const out = [];
  const raw = String(text || '');
  for (const match of raw.matchAll(/@([A-Za-z0-9][A-Za-z0-9._:-]*)/g)) {
    const handle = match[1].toLowerCase().replace(/[.:]+$/, '');
    for (const m of members) {
      const profile = String(m.profile || '').toLowerCase();
      const short = String(m.name || '').split(' · ')[0].toLowerCase();
      if (profile === handle || short === handle) {
        if (!out.includes(m.name)) out.push(m.name);
      }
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
