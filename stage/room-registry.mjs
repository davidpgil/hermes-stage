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

export const ROOM_KINDS = ['coordinator', 'work', 'bulletin'];
export const ROOM_CAP = { coordinator: 8, work: 6, bulletin: 8 };
export const DEFAULT_ROOM_ID = 'stage';
export const DEFAULT_ROOM_NAME = 'Hermes Stage Room';

export function roomDbPath(home = '') {
  const base = String(home || '').trim().replace(/\/+$/, '');
  if (!base) return '';
  return `${base}/plugin-data/hermes-stage/data.db`;
}

/** Room ids become file-name segments, so keep them to a safe alphabet. */
export function safeRoomId(id) {
  const raw = String(id || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return raw || DEFAULT_ROOM_ID;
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
    const rooms = db.prepare('SELECT id, name, kind, coordinator, board FROM rooms ORDER BY id').all();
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
        members: (byRoom.get(row.id) || []).slice(0, ROOM_CAP[kind]),
      };
    });
  } catch {
    return [];
  } finally {
    try { db?.close(); } catch { /* the next read retries */ }
  }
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
