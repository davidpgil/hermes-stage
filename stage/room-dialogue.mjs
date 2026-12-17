/**
 * Per-member room dialogue catch-up log.
 *
 * The hidden gateway member session keeps prior prompts while it lives, so a
 * later turn only needs the dialogue appended since that member's last turn.
 * The log is persisted with the room state so the first prompt after a restart
 * is seeded from the restored dialogue instead of starting blind. Only
 * message.user and message.member dialogue enters the log; machine rows,
 * command output, reviews, cron reports, and approval rows never do.
 */
import { MAX_RECENT_MESSAGE_CHARS, TRUNCATION_MARK } from './room-protocol.mjs';
import { graphemes } from './text-utils.mjs';
import { expandTokens } from './paste.mjs';

export const MAX_DIALOGUE_ENTRIES = 2000;
export const MAX_DIALOGUE_CHARS = 128000;

function capMessageText(value) {
  const text = String(value ?? '');
  const chars = graphemes(text);
  if (chars.length <= MAX_RECENT_MESSAGE_CHARS) return text;
  return `${chars.slice(0, MAX_RECENT_MESSAGE_CHARS).join('')} ${TRUNCATION_MARK}`;
}

/** Keep the newest bounded window: one newest entry survives, older ones trim. */
export function trimDialogueEntries(entries, maxEntries = MAX_DIALOGUE_ENTRIES, maxChars = MAX_DIALOGUE_CHARS) {
  const list = Array.isArray(entries) ? entries : [];
  let total = 0;
  let keep = 0;
  let start = list.length;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const entry = list[i];
    const size = String(entry && entry.text || '').length
      + String(entry && entry.speaker || '').length + 64;
    if (keep > 0 && (total + size > maxChars || keep >= maxEntries)) break;
    total += size;
    keep += 1;
    start = i;
  }
  return list.slice(start);
}

export function normalizeDialogueEntries(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const list = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const seq = Number(item.seq);
    if (!Number.isFinite(seq) || seq <= 0 || seen.has(seq)) continue;
    if (item.kind !== 'user' && item.kind !== 'member') continue;
    const speaker = String(item.speaker || '').trim();
    const text = capMessageText(item.text);
    if (!speaker || !text.trim()) continue;
    const profile = item.kind === 'member' ? String(item.profile || '').trim() : '';
    if (item.kind === 'member' && !profile) continue;
    const at = Number.isFinite(Number(item.at)) ? Number(item.at) : 0;
    seen.add(seq);
    const entry = { seq: Math.floor(seq), kind: item.kind, speaker, text, at };
    if (profile) entry.profile = profile;
    list.push(entry);
  }
  list.sort((a, b) => a.seq - b.seq);
  return trimDialogueEntries(list);
}

export function normalizeMemberCursors(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [profile, value] of Object.entries(raw)) {
    const n = Number(value);
    if (profile && Number.isFinite(n) && n >= 0) out[profile] = Math.floor(n);
  }
  return out;
}

/**
 * Rebuild a dialogue log from a 0.99.11 room state that predates the persisted
 * dialogue field. Feed, cron, machine, and pass rows are excluded.
 */
export function dialogueFromBubbles(bubbles, members = []) {
  const ordered = [];
  for (const b of Array.isArray(bubbles) ? bubbles : []) {
    if (!b || typeof b !== 'object') continue;
    if (b.role === 'user' && b.speaker === 'You' && !b.machine) {
      const text = Array.isArray(b.pastes) && b.pastes.length
        ? expandTokens(b.text, b.pastes)
        : String(b.text || '');
      if (!text.trim()) continue;
      ordered.push({
        kind: 'user', speaker: 'You', text,
        at: Number(b.at) || 0, order: ordered.length,
      });
      continue;
    }
    if (b.role === 'bot' && b.auto !== true && !b.machine && b.speaker) {
      if (b.passed === true) continue;
      const member = (members || []).find((m) => (
        m.display_name === b.speaker || m.handle === b.speaker
        || m.profile === b.speaker || m.name === b.speaker
      ));
      if (!member || !member.profile) continue;
      const text = String(b.text || '');
      if (!text.trim()) continue;
      ordered.push({
        kind: 'member', speaker: member.handle || member.profile, profile: member.profile,
        text, at: Number(b.at) || 0, order: ordered.length,
      });
    }
  }
  ordered.sort((a, b) => (a.at - b.at) || (a.order - b.order));
  return normalizeDialogueEntries(ordered.map((entry, index) => ({
    seq: index + 1,
    kind: entry.kind,
    speaker: entry.speaker,
    ...(entry.profile ? { profile: entry.profile } : {}),
    text: entry.text,
    at: entry.at,
  })));
}

export class RoomDialogueLog {
  constructor({ entries = [], memberCursors = {}, members = [] } = {}) {
    const allowed = new Set((Array.isArray(members) ? members : [])
      .map((member) => member && member.profile).filter(Boolean));
    const filtered = allowed.size
      ? (Array.isArray(entries) ? entries : []).filter((entry) => (
        entry && (entry.kind === 'user' || allowed.has(entry.profile))
      ))
      : entries;
    this.entries = normalizeDialogueEntries(filtered);
    this.seq = this.entries.length ? this.entries[this.entries.length - 1].seq : 0;
    this.cursors = new Map(Object.entries(normalizeMemberCursors(memberCursors)));
    const maxSeq = this.seq;
    for (const [profile, cursor] of this.cursors) {
      if (cursor > maxSeq) this.cursors.set(profile, maxSeq);
    }
  }

  /** Record one room event when it is dialogue; all other event kinds are ignored. */
  record(event, members = []) {
    if (!event || typeof event !== 'object') return null;
    let entry = null;
    if (event.kind === 'message.user') {
      const actor = event.actor || {};
      const actorId = String(actor.id || '');
      if (actor.kind === 'user' && (actorId.startsWith('cron:') || actorId.startsWith('cron-notice:'))) {
        return null;
      }
      const text = capMessageText(event.payload && event.payload.text);
      if (!text.trim()) return null;
      entry = {
        seq: this.seq + 1, kind: 'user', speaker: 'You', text,
        at: Number(event.created_at) || 0,
      };
    } else if (event.kind === 'message.member') {
      const payload = event.payload || {};
      if (payload.passed === true) return null;
      const text = capMessageText(payload.text);
      if (!text.trim()) return null;
      const member = (Array.isArray(members) ? members : []).find(
        (m) => m && m.member_id === payload.member_id,
      ) || (Number.isInteger(payload.member_index) ? members[payload.member_index] : null);
      if (!member || !member.profile) return null;
      entry = {
        seq: this.seq + 1, kind: 'member', speaker: member.handle || member.profile,
        profile: member.profile, text, at: Number(event.created_at) || 0,
      };
    } else {
      return null;
    }
    this.seq += 1;
    this.entries.push(entry);
    this.entries = trimDialogueEntries(this.entries);
    return entry;
  }

  /** Dialogue after the member's cursor, oldest first, excluding its own replies. */
  catchupFor(profile) {
    const cursor = this.cursors.get(profile) || 0;
    const entries = this.entries.filter((entry) => (
      entry.seq > cursor
      && (entry.kind === 'user' || (entry.kind === 'member' && entry.profile !== profile))
    ));
    const toSeq = entries.length ? entries[entries.length - 1].seq : 0;
    return { entries: entries.map(({ speaker, text }) => ({ speaker, text })), toSeq };
  }

  advance(profile, seq) {
    if (!profile || !Number.isFinite(seq) || seq <= 0) return;
    const prev = this.cursors.get(profile) || 0;
    if (seq > prev) this.cursors.set(profile, Math.floor(seq));
  }

  /** A reconnected gateway creates new sessions; let the next prompt re-seed. */
  resetForReconnect() {
    this.cursors.clear();
  }

  export() {
    const memberCursors = {};
    for (const [profile, seq] of this.cursors) memberCursors[profile] = seq;
    return {
      dialogue: this.entries.map((entry) => ({ ...entry })),
      memberCursors,
    };
  }
}
