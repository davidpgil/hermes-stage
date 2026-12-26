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
import { MAX_RECENT_MESSAGE_CHARS, TRUNCATION_MARK, resolveMentions } from './room-protocol.mjs';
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

function entrySize(entry) {
  return graphemes(String(entry && entry.text || '')).length
    + graphemes(String(entry && entry.speaker || '')).length + 64;
}

/** Keep the newest bounded window: one newest entry survives, older ones trim. */
export function trimDialogueEntries(entries, maxEntries = MAX_DIALOGUE_ENTRIES, maxChars = MAX_DIALOGUE_CHARS) {
  const list = Array.isArray(entries) ? entries : [];
  let total = 0;
  let keep = 0;
  let start = list.length;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const entry = list[i];
    const size = entrySize(entry);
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
    // Address metadata (Phase 1): which profiles this entry was addressed to,
    // the round it was posted in, and what pulled the reader in. Older entries
    // carry no `addresses` field and stay addressed to everyone (no blind window).
    if (Array.isArray(item.addresses)) {
      entry.addresses = [...new Set(item.addresses.filter((p) => typeof p === 'string' && p))];
    }
    const round = Number(item.round);
    if (Number.isFinite(round) && round >= 0) entry.round = Math.floor(round);
    if (typeof item.trigger === 'string' && item.trigger.trim()) entry.trigger = item.trigger.trim();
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
      const targets = Array.isArray(b.targets) ? b.targets : [];
      const addresses = targets
        .map((t) => (members || []).find((m) => m && (
          m.display_name === t || m.profile === t || m.handle === t || m.name === t
        )))
        .map((m) => m && m.profile)
        .filter(Boolean);
      ordered.push({
        kind: 'user', speaker: 'You', text,
        at: Number(b.at) || 0, order: ordered.length,
        ...(addresses.length ? { addresses } : {}),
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
      const peerTargets = Array.isArray(b.peerTargets)
        ? b.peerTargets.filter((p) => typeof p === 'string' && p)
        : [];
      ordered.push({
        kind: 'member', speaker: member.handle || member.profile, profile: member.profile,
        text, at: Number(b.at) || 0, order: ordered.length,
        ...(peerTargets.length ? { addresses: peerTargets } : {}),
      });
    }
  }
  ordered.sort((a, b) => (a.at - b.at) || (a.order - b.order));
  return normalizeDialogueEntries(ordered.map((entry, index) => ({
    seq: index + 1,
    kind: entry.kind,
    speaker: entry.speaker,
    ...(entry.profile ? { profile: entry.profile } : {}),
    ...(entry.addresses ? { addresses: entry.addresses } : {}),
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
    this._entries = normalizeDialogueEntries(filtered);
    this._head = 0;
    this._totalChars = this._entries.reduce((sum, entry) => sum + entrySize(entry), 0);
    this.seq = this._entries.length ? this._entries[this._entries.length - 1].seq : 0;
    this.cursors = new Map(Object.entries(normalizeMemberCursors(memberCursors)));
    const maxSeq = this.seq;
    for (const [profile, cursor] of this.cursors) {
      if (cursor > maxSeq) this.cursors.set(profile, maxSeq);
    }
  }

  /** Live view of the ring, oldest first. */
  get entries() {
    return this._entries.slice(this._head);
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
      const payload = event.payload || {};
      let addresses;
      if (Array.isArray(payload.addresses)) {
        addresses = payload.addresses.filter((p) => typeof p === 'string' && p);
      } else {
        const resolved = Array.isArray(members) ? resolveMentions(text, members) : [];
        if (resolved.length) addresses = resolved;
      }
      entry = {
        seq: this.seq + 1, kind: 'user', speaker: 'You', text,
        at: Number(event.created_at) || 0,
        ...(addresses !== undefined ? { addresses } : {}),
        round: 0, trigger: 'you',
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
      const round = Number.isInteger(payload.round_index) ? payload.round_index : 0;
      // An explicit peer_targets list (even empty) is the address set; a missing
      // list predates Phase 1 and stays addressed to everyone.
      const addresses = Array.isArray(payload.peer_targets)
        ? payload.peer_targets.filter((p) => typeof p === 'string' && p)
        : undefined;
      const handle = member.handle || member.profile;
      entry = {
        seq: this.seq + 1, kind: 'member', speaker: handle,
        profile: member.profile, text, at: Number(event.created_at) || 0,
        ...(addresses !== undefined ? { addresses } : {}),
        round, trigger: round === 0 ? 'you' : handle,
      };
    } else {
      return null;
    }
    this.seq += 1;
    this._entries.push(entry);
    this._totalChars += entrySize(entry);
    while (this._entries.length - this._head > 1
      && (this._totalChars > MAX_DIALOGUE_CHARS || this._entries.length - this._head > MAX_DIALOGUE_ENTRIES)) {
      this._totalChars -= entrySize(this._entries[this._head]);
      this._head += 1;
    }
    if (this._head > MAX_DIALOGUE_ENTRIES) {
      this._entries = this._entries.slice(this._head);
      this._head = 0;
    }
    return entry;
  }

  /**
   * Dialogue after the member's cursor, oldest first, excluding its own replies.
   *
   * With `addressedOnly`, only entries addressed to this member are returned:
   * a direct @mention, or a peer reply that cited them. The window ends at the
   * last addressed entry, so the cursor advances only through delivered entries.
   * Rounds inside the window that carried messages but none addressed to this
   * member come back as `excludedRounds` for the mechanical note.
   */
  catchupFor(profile, { addressedOnly = false } = {}) {
    const cursor = this.cursors.get(profile) || 0;
    const since = this.entries.filter((entry) => (
      entry.seq > cursor
      && (entry.kind === 'user' || (entry.kind === 'member' && entry.profile !== profile))
    ));
    if (!addressedOnly) {
      const toSeq = since.length ? since[since.length - 1].seq : 0;
      return { entries: since.map((entry) => ({ ...entry })), toSeq };
    }
    // An entry with no `addresses` field predates Phase 1 and stays addressed
    // to everyone, so flipping the flag never blinds a member to old history.
    const isAddressed = (entry) => !Array.isArray(entry.addresses) || entry.addresses.includes(profile);
    let lastIdx = -1;
    for (let i = since.length - 1; i >= 0; i -= 1) {
      if (isAddressed(since[i])) { lastIdx = i; break; }
    }
    if (lastIdx < 0) return { entries: [], toSeq: cursor, excludedRounds: [], skipped: 0 };
    const window = since.slice(0, lastIdx + 1);
    const addressed = window.filter(isAddressed);
    const skipped = window.length - addressed.length;
    const byRound = new Map();
    for (const entry of window) {
      const round = Number.isFinite(Number(entry.round)) ? Number(entry.round) : 0;
      if (!byRound.has(round)) byRound.set(round, { count: 0, addressed: 0 });
      const bucket = byRound.get(round);
      bucket.count += 1;
      if (isAddressed(entry)) bucket.addressed += 1;
    }
    const excludedRounds = [];
    for (const [round, bucket] of byRound) {
      if (bucket.count > 0 && bucket.addressed === 0) excludedRounds.push({ round, count: bucket.count });
    }
    excludedRounds.sort((a, b) => a.round - b.round);
    return {
      entries: addressed.map((entry) => ({ ...entry })),
      toSeq: addressed[addressed.length - 1].seq,
      excludedRounds,
      skipped,
    };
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
