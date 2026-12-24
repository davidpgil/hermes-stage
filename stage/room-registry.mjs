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
export const DEFAULT_ROOM_NAME = 'Hermes Stage Room';
export const THREAD_KIND = 'group';
export const SOLO_PREFIX = 'solo-';

/** A profile's own thread id. A thread that gains members keeps this id. */
export function threadIdFor(profile) {
  const name = String(profile || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
  return `${SOLO_PREFIX}${name || 'default'}`;
}

export function threadOwner(threadId) {
  const id = String(threadId || '');
  return id.startsWith(SOLO_PREFIX) ? id.slice(SOLO_PREFIX.length) : '';
}

/**
 * A rail click on the current thread only changes the lens. Any other
 * profile button opens that profile's thread. The previous thread is
 * persisted on unmount, including an in-flight turn.
 */
export function resolveRailActivation(target, { activeThread } = {}) {
  if (!target) return null;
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
        const roomId = t.swarm && m.profile ? threadIdFor(m.profile) : t.id;
        map.set(`member:${t.id}:${m.name}`, { roomId, lens: t.swarm ? 'stage' : m.name });
      }
      if (t.swarm && t.members && t.members[0] && t.members[0].profile) {
        map.set(`thread:${t.id}`, { roomId: threadIdFor(t.members[0].profile), lens: 'stage' });
      }
    }
  }
  return map;
}

export function isThreadId(threadId) {
  return String(threadId || '').startsWith(SOLO_PREFIX);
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

/**
 * Fold named workers who share a board tenant into a rail swarm group.
 * Each member keeps their own thread id; the group is visual only.
 */
export function applySwarmClusters(threads, clusters = [], {
  memberRow, activeThreadId = '', activeMembers = [], cap = ROOM_CAP.group,
} = {}) {
  const list = Array.isArray(threads) ? threads : [];
  if (!Array.isArray(clusters) || !clusters.length) return list;
  const activeById = new Map((activeMembers || []).map((m) => [m.profile, m]));
  const taken = new Set();
  const groups = [];
  const limit = Math.max(2, Number(cap) || ROOM_CAP.group);
  for (const cluster of clusters) {
    const members = [];
    for (const profile of cluster.assignees || []) {
      if (members.length >= limit) break;
      const row = activeById.get(profile) || (typeof memberRow === 'function' ? memberRow(profile) : null);
      if (!row || !row.profile) continue;
      members.push(row);
      taken.add(row.profile);
    }
    if (members.length < 2) {
      for (const m of members) taken.delete(m.profile);
      continue;
    }
    const key = String(cluster.key || 'board');
    const slug = key.replace(/[^a-z0-9_-]+/gi, '-') || 'board';
    const id = slug === key ? `swarm:${slug}` : `swarm:${slug}-${shortIdHash(key)}`;
    groups.push({
      id,
      owner: members[0].profile,
      name: `swarm · ${members.length}`,
      group: true,
      swarm: true,
      active: members.some((m) => threadIdFor(m.profile) === activeThreadId),
      members,
    });
  }
  if (!groups.length) return list;
  const head = [];
  const tail = [];
  for (const thread of list) {
    if (thread.group && !thread.swarm) {
      const members = (thread.members || []).filter((m) => m && !taken.has(m.profile));
      if (members.length >= 2) {
        tail.push({ ...thread, members, name: `group · ${members.length}` });
      }
      continue;
    }
    const profile = thread.owner || (thread.members && thread.members[0] && thread.members[0].profile);
    if (taken.has(profile)) continue;
    if (!thread.group && (profile === 'default' || String(thread.id || '').endsWith('-default'))) head.push(thread);
    else tail.push(thread);
  }
  return [...head, ...groups, ...tail];
}

export function defaultRoom() {
  return {
    id: DEFAULT_ROOM_ID,
    name: DEFAULT_ROOM_NAME,
    kind: 'coordinator',
    coordinator: 'default',
    board: '',
    members: [],
  };
}

/**
 * Rail model: the launch room when it is not in the registry, then every
 * registered room in registry order. The active room's members come from the
 * live roster; an inactive room's members come from the registry.
 */
export function railRoomsModel({
  registry = [], activeRoomId = DEFAULT_ROOM_ID, launchRoomId = DEFAULT_ROOM_ID,
  launchMembers = [], activeMembers = [], memberRow = () => null,
} = {}) {
  const list = Array.isArray(registry) ? registry : [];
  const rooms = [];
  const activeInList = list.some((room) => room.id === activeRoomId);
  if (!activeInList) {
    rooms.push({
      id: launchRoomId,
      name: launchRoomId === DEFAULT_ROOM_ID ? 'STAGE' : launchRoomId,
      kind: 'coordinator',
      members: activeRoomId === launchRoomId
        ? activeMembers
        : launchMembers.map(memberRow).filter(Boolean),
    });
  }
  for (const room of list) {
    rooms.push({
      id: room.id,
      name: room.id === DEFAULT_ROOM_ID ? 'STAGE' : room.name,
      kind: room.kind,
      members: room.id === activeRoomId ? activeMembers : room.members.map(memberRow).filter(Boolean),
    });
  }
  return rooms;
}

/** The room by id, else the first registered room, else the default room. */
export function roomById(rooms, id) {
  const list = Array.isArray(rooms) ? rooms : [];
  if (id) {
    const found = list.find((room) => room.id === id);
    if (found) return found;
  }
  return list[0] || defaultRoom();
}
