/**
 * Room registry: explicit room membership stored in the plugin store
 * (plugin_db("hermes-stage") -> plugin-data/hermes-stage/data.db).
 *
 * The Python plugin host owns the tables (rooms, room_members); the Node room
 * driver reads them read-only, the same way the Kanban mirror reads the board.
 * A room is a small fixed-membership team: coordinator (5 to 8), work (2 to 6),
 * or bulletin (announce-only). Tombstones never enter a room.
 */
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const ROOM_KINDS = ['coordinator', 'work', 'bulletin', 'group'];
export const ROOM_CAP = { coordinator: 8, work: 6, bulletin: 8, group: 4 };
export const DEFAULT_ROOM_ID = 'stage';
export const THREAD_KIND = 'group';
export const SOLO_PREFIX = 'solo-';

/** The selected thread id wins over a stale launch thread id. */
export function activeThreadIdFor(roomId, threadId) {
  return roomId && roomId !== DEFAULT_ROOM_ID ? roomId : (threadId || roomId);
}

/** A profile's own thread id. A thread that gains members keeps this id. */
export function threadIdFor(profile) {
  const raw = String(profile || '').trim();
  const lower = raw.toLowerCase();
  const name = lower.replace(/[^a-z0-9_-]+/g, '-');
  if (lower === name) return `${SOLO_PREFIX}${name || 'default'}`;
  // A lossy normalization (spaces, punctuation) can collide (`Foo Bar` and
  // `foo-bar`). Encode the raw name so the id stays unique and threadOwner can
  // recover it. Case-only differences keep the normalized id.
  const encoded = Buffer.from(raw, 'utf8').toString('base64url');
  return `${SOLO_PREFIX}${name || 'default'}~${encoded}`;
}

export function threadOwner(threadId) {
  const id = String(threadId || '');
  if (!id.startsWith(SOLO_PREFIX)) return '';
  const rest = id.slice(SOLO_PREFIX.length);
  const sep = rest.indexOf('~');
  if (sep >= 0) {
    try {
      return Buffer.from(rest.slice(sep + 1), 'base64url').toString('utf8');
    } catch {
      return rest.slice(0, sep);
    }
  }
  return rest;
}

/**
 * The thread that owns a profile's public speech: the active group thread that
 * contains it, else its own solo thread. A feed bubble must be stored in this
 * thread, never in an unrelated active thread whose seat filter would drop it.
 */
export function feedThreadForProfile(profile, registry = []) {
  const name = String(profile || '').trim();
  if (!name) return '';
  const group = (Array.isArray(registry) ? registry : []).find((room) => (
    room && room.kind === THREAD_KIND && room.status !== 'archived'
    && Array.isArray(room.members) && room.members.includes(name)
  ));
  return group ? group.id : threadIdFor(name);
}

/**
 * A rail click on the current thread only changes the lens. Any other
 * profile button opens that profile's thread. The previous thread is
 * persisted on unmount, including an in-flight turn.
 */
export function resolveRailActivation(target, { activeThread } = {}) {
  if (!target) return null;
  if (target.leaf) return { action: 'leaf', roomId: target.roomId, leaf: target.leaf };
  if (target.history) return { action: 'history', roomId: target.roomId, profile: target.profile };
  if (target.worker) return { action: 'worker', roomId: target.roomId, profile: target.profile };
  if (target.delegated) {
    return {
      action: 'delegated', roomId: target.roomId,
      profile: target.profile, cardId: target.cardId, card: target.card,
    };
  }
  if (target.delegatedList) {
    return { action: 'delegated-list', roomId: target.roomId, profile: target.profile };
  }
  if (target.cron) {
    return { action: 'cron', roomId: target.roomId, profile: target.profile };
  }
  if (target.roomId === activeThread) return { action: 'lens', lens: target.lens };
  return { action: 'thread', roomId: target.roomId, lens: target.lens };
}

/**
 * Rail click targets. A solo profile button opens that profile's lens so its
 * unread marker clears; a group header opens the group's STAGE view.
 */
export function railTargetsFor(threads) {
  const map = new Map();
  for (const t of Array.isArray(threads) ? threads : []) {
    const soloLens = !t.group && t.members && t.members[0] ? t.members[0].name : 'stage';
    map.set(`thread:${t.id}`, { roomId: t.id, lens: soloLens });
    if (t.group) {
      for (const m of t.members || []) {
        map.set(`member:${t.id}:${m.name}`, { roomId: t.id, lens: m.name });
      }
    } else {
      for (const leaf of t.leaves || []) {
        map.set(`leaf:${t.id}:${leaf.delegationId}:${leaf.subagentId}`, {
          roomId: t.id, lens: 'leaf', leaf,
        });
      }
      if (Array.isArray(t.history) && t.history.length) {
        map.set(`history:${t.id}:${t.owner || t.members[0].profile}`, {
          roomId: t.id, lens: 'history', history: true,
          profile: t.owner || t.members[0].profile,
        });
      }
      if (Array.isArray(t.workers) && t.workers.length) {
        map.set(`worker:${t.id}:${t.owner || t.members[0].profile}`, {
          roomId: t.id, lens: 'worker', worker: true,
          profile: t.owner || t.members[0].profile,
        });
      }
      for (const child of t.delegated || []) {
        map.set(`delegated:${t.id}:${child.profile}:${child.cardId}`, {
          roomId: t.id, lens: 'delegated', delegated: true,
          profile: child.profile, cardId: child.cardId, card: child,
        });
      }
      if (Array.isArray(t.delegated) && t.delegated.length) {
        map.set(`delegated-list:${t.id}:${t.owner || t.members[0].profile}`, {
          roomId: t.id, lens: 'delegated-list', delegatedList: true,
          profile: t.owner || t.members[0].profile,
        });
      }
      if (Array.isArray(t.cron) && t.cron.length) {
        map.set(`cron:${t.id}:${t.owner || t.members[0].profile}`, {
          roomId: t.id, lens: 'cron', cron: true,
          profile: t.owner || t.members[0].profile,
        });
      }
    }
  }
  return map;
}

export function roomDbPath(home = '') {
  const base = String(home || '').trim().replace(/\/+$/, '');
  if (!base) return '';
  return `${base}/plugin-data/hermes-stage/data.db`;
}

/** Room ids become file-name segments, so keep them to a safe alphabet. */
export function shortIdHash(value) {
  let hash = 5381;
  for (const ch of String(value)) hash = ((hash << 5) + hash + ch.charCodeAt(0)) | 0;
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function safeRoomId(id) {
  const original = String(id || '').trim();
  if (!original) return DEFAULT_ROOM_ID;
  const raw = original.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  const base = raw || DEFAULT_ROOM_ID;
  if (base === original) return base;
  return `${base}-${shortIdHash(original)}`;
}

/**
 * Per-room state file. The default room keeps the historical path so an
 * existing install keeps its transcript; every other room gets a sibling file.
 */
export function roomStatePathFor(roomId, basePath) {
  if (!basePath) return '';
  if (!roomId || roomId === DEFAULT_ROOM_ID) return basePath;
  return join(dirname(basePath), `hermes-stage-room-${safeRoomId(roomId)}.json`);
}

export function roomLedgerPathFor(roomId, basePath) {
  if (!basePath) return '';
  if (!roomId || roomId === DEFAULT_ROOM_ID) return basePath;
  return join(dirname(basePath), `hermes-stage-prompt-ledger-${safeRoomId(roomId)}.jsonl`);
}

export function roomFoldPathFor(roomId, basePath) {
  if (!basePath) return '';
  if (!roomId || roomId === DEFAULT_ROOM_ID) return basePath;
  return join(dirname(basePath), `hermes-stage-fold-request-${safeRoomId(roomId)}.json`);
}

export function isTombstoneProfile(profile) {
  const name = String(profile || '').trim().toLowerCase();
  if (!name) return true;
  return name.startsWith('.') || name.includes('.deleted');
}

/** Read the rooms and their explicit membership; [] when the store is absent. */
export function readRooms(dbPath) {
  if (!dbPath || !existsSync(dbPath)) return [];
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 5000');
    const columns = new Set(db.prepare('PRAGMA table_info(rooms)').all().map((row) => String(row.name)));
    const statusCol = columns.has('status') ? ', status' : '';
    const updatedCol = columns.has('updated_at') ? ', updated_at' : '';
    const rooms = db.prepare(`SELECT id, name, kind, coordinator, board${statusCol}${updatedCol} FROM rooms ORDER BY id`).all();
    const members = db.prepare('SELECT room_id, profile FROM room_members ORDER BY profile').all();
    const byRoom = new Map();
    for (const row of members) {
      if (isTombstoneProfile(row.profile)) continue;
      if (!byRoom.has(row.room_id)) byRoom.set(row.room_id, []);
      byRoom.get(row.room_id).push(String(row.profile));
    }
    return rooms.map((row) => {
      const kind = ROOM_KINDS.includes(row.kind) ? row.kind : 'work';
      return {
        id: String(row.id),
        name: String(row.name || row.id),
        kind,
        coordinator: String(row.coordinator || 'default'),
        board: String(row.board || ''),
        status: String(row.status || 'active'),
        updated_at: Number(row.updated_at || 0),
        members: (byRoom.get(row.id) || []).slice(0, ROOM_CAP[kind]),
      };
    });
  } catch {
    return [];
  } finally {
    try { db?.close(); } catch { /* the next read retries */ }
  }
}

/** Active group threads (kind 'group', status 'active') with their members. */
export function readThreads(dbPath) {
  return readRooms(dbPath).filter((room) => room.kind === THREAD_KIND && room.status !== 'archived');
}

/**
 * Thread model: every profile is a thread; a registry group row turns its
 * owner's thread into a group thread (2 to 8 members) that shares one
 * transcript. The active thread's members come from the live roster (status and
 * unread apply); an inactive thread's members come from the registry.
 */
export function threadsModel({
  registry = [], profiles = [], activeThreadId = '', activeMembers = [], memberRow = () => null,
} = {}) {
  const groups = (Array.isArray(registry) ? registry : []).filter((room) => (
    room && room.kind === THREAD_KIND && room.status !== 'archived'
    && Array.isArray(room.members) && room.members.length >= 2
  ));
  const activeById = new Map((activeMembers || []).map((m) => [m.profile, m]));
  const grouped = new Set();
  const list = [];
  for (const group of groups) {
    const members = group.members
      .map((profile) => (activeThreadId === group.id ? activeById.get(profile) : null) || memberRow(profile))
      .filter(Boolean);
    if (members.length < 2) continue;
    for (const m of members) grouped.add(m.profile);
    list.push({
      id: group.id, owner: threadOwner(group.id), name: group.name,
      group: true, active: activeThreadId === group.id, members,
    });
  }
  for (const p of profiles) {
    const name = p && (p.name || p.profile);
    if (!name || grouped.has(name)) continue;
    const id = threadIdFor(name);
    const members = activeThreadId === id ? activeMembers : [memberRow(name)].filter(Boolean);
    list.push({
      id, owner: name, name: members[0] ? members[0].name : name,
      group: false, active: activeThreadId === id, members,
    });
  }
  return list;
}
