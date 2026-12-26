/**
 * Read-only Kanban board mirror for Hermes Stage.
 *
 * The board DB is the shared board at the default Hermes root (or
 * HERMES_KANBAN_DB when pinned). The plugin never writes it: card creation and
 * progress go through the documented kanban_* tools or the `hermes kanban` CLI.
 * This module polls task_events and turns new rows into dim machine rows, the
 * same way cron reports are mirrored into the room.
 */
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { threadIdFor } from './room-registry.mjs';

export const KANBAN_MIRROR_MS = 15000;
export const KANBAN_EVENT_LIMIT = 200;

/**
 * Shared board DB: HERMES_KANBAN_DB when pinned, else `<root>/kanban.db` for
 * the default board. The active profile home is `<root>/profiles/<name>` for a
 * named profile and `<root>` for the default profile.
 */
export function kanbanDbPath(home = '') {
  const pinned = String(process.env.HERMES_KANBAN_DB || '').trim();
  if (pinned) return pinned;
  const base = String(home || '').trim().replace(/\/+$/, '');
  if (!base) return '';
  const parts = base.split('/');
  const idx = parts.lastIndexOf('profiles');
  if (idx > 0 && idx === parts.length - 2) {
    return `${parts.slice(0, idx).join('/')}/kanban.db`;
  }
  return `${base}/kanban.db`;
}

export function openKanbanDb(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  db.exec('PRAGMA busy_timeout = 5000');
  return db;
}

export function latestKanbanEventId(db) {
  const row = db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM task_events').get();
  return Number(row && row.m) || 0;
}

export function kanbanEventsOn(db, afterId = 0, tenant = '') {
  const room = String(tenant || '').trim();
  const sql = `
    SELECT e.id, e.task_id, e.kind, e.payload, e.created_at,
           t.title, t.assignee, t.status, t.tenant
    FROM task_events AS e
    LEFT JOIN tasks AS t ON t.id = e.task_id
    WHERE e.id > ?${room ? ' AND t.tenant = ?' : ''}
    ORDER BY e.id ASC
    LIMIT ?
  `;
  const params = room ? [afterId, room, KANBAN_EVENT_LIMIT] : [afterId, KANBAN_EVENT_LIMIT];
  return db.prepare(sql).all(...params);
}

export function kanbanCountsOn(db, tenant = '') {
  const room = String(tenant || '').trim();
  const rows = room
    ? db.prepare('SELECT status, COUNT(*) AS n FROM tasks WHERE tenant = ? GROUP BY status').all(room)
    : db.prepare('SELECT status, COUNT(*) AS n FROM tasks GROUP BY status').all();
  const counts = {};
  for (const row of rows) counts[row.status] = Number(row.n) || 0;
  return counts;
}

/**
 * Bounded board summary for the `--board` panel: counts by status plus the
 * first few open cards for the room's tenant. Read-only; null when the board
 * is absent.
 */
export function boardSummary(dbPath, tenant = '', limit = 5) {
  if (!dbPath || !existsSync(dbPath)) return null;
  let db;
  try {
    db = openKanbanDb(dbPath);
    const room = String(tenant || '').trim();
    const counts = kanbanCountsOn(db, room);
    const sql = `SELECT id, title, assignee, status FROM tasks WHERE 1=1${room ? ' AND tenant = ?' : ''}`
      + " ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'ready' THEN 1 WHEN 'todo' THEN 2"
      + " WHEN 'blocked' THEN 3 WHEN 'review' THEN 4 ELSE 5 END, created_at DESC LIMIT ?";
    const rows = room ? db.prepare(sql).all(room, limit) : db.prepare(sql).all(limit);
    return {
      counts,
      cards: rows.map((row) => ({
        id: String(row.id || ''),
        title: String(row.title || ''),
        assignee: String(row.assignee || ''),
        status: String(row.status || ''),
      })),
    };
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch { /* the next poll retries */ }
  }
}

function payloadSummary(raw) {
  let payload = null;
  try {
    payload = raw ? JSON.parse(raw) : null;
  } catch {
    payload = null;
  }
  if (!payload || typeof payload !== 'object') return '';
  const bits = [];
  if (payload.reason) bits.push(String(payload.reason));
  if (payload.status) bits.push(`-> ${payload.status}`);
  if (payload.assignee) bits.push(`@${payload.assignee}`);
  const note = payload.comment || payload.text || payload.body || payload.message || payload.output;
  if (typeof note === 'string' && note.trim()) bits.push(note.replace(/\s+/g, ' ').trim().slice(0, 120));
  return bits.join(' ');
}

/** One readable line for a board event: task id, kind, payload summary, title. */
export function kanbanEventText(event) {
  const id = String(event && event.task_id || '');
  const kind = String(event && event.kind || 'event');
  const title = String(event && event.title || '').trim();
  const summary = payloadSummary(event && event.payload);
  const parts = [`task ${id}`, kind];
  if (summary) parts.push(summary);
  if (title) parts.push(`— ${title}`);
  return parts.join(' ');
}

/**
 * Running/ready assignees: 'swarm' when the card has sibling workers or a
 * swarm tenant/title, else 'delegate' when it has a parent card.
 */
export function readWorkerMarks(dbPath) {
  const marks = {};
  if (!dbPath || !existsSync(dbPath)) return marks;
  let db;
  try {
    db = openKanbanDb(dbPath);
    const rows = db.prepare(`
      SELECT t.assignee AS assignee, t.tenant AS tenant, t.title AS title, t.status AS status,
        (SELECT COUNT(*) FROM task_links WHERE parent_id IN
          (SELECT parent_id FROM task_links WHERE child_id = t.id)) AS siblings
      FROM tasks t
      WHERE t.status IN ('running', 'ready')
        AND t.assignee IS NOT NULL AND t.assignee != '' AND lower(t.assignee) != 'default'
    `).all();
    for (const row of rows) {
      const assignee = String(row.assignee || '').trim();
      if (!assignee) continue;
      const tenant = String(row.tenant || '');
      const title = String(row.title || '');
      const status = String(row.status || '');
      const swarm = status === 'running'
        && (Number(row.siblings || 0) >= 2 || /swarm/i.test(tenant) || /swarm/i.test(title));
      const kind = swarm ? 'swarm' : '';
      if (!kind) continue;
      if (marks[assignee] !== 'swarm') marks[assignee] = kind;
      const lower = assignee.toLowerCase();
      if (marks[lower] !== 'swarm') marks[lower] = kind;
    }
  } catch {
    return marks;
  } finally {
    try { db?.close(); } catch { /* next poll retries */ }
  }
  return marks;
}


/** Named-profile cards in `running`. Used to warn that Stage shares the owner loop. */
export function countNamedRunning(dbPath) {
  if (!dbPath || !existsSync(dbPath)) return 0;
  let db;
  try {
    db = openKanbanDb(dbPath);
    const row = db.prepare(`
      SELECT COUNT(*) AS n FROM tasks
      WHERE status = 'running'
        AND assignee IS NOT NULL AND assignee != '' AND lower(assignee) != 'default'
    `).get();
    return Number(row && row.n) || 0;
  } catch {
    return 0;
  } finally {
    try { db?.close(); } catch { /* next poll retries */ }
  }
}

/**
 * Delegated profiles: parent card assignee -> child cards from task_links.
 * The board's parent link is the truth; a child card is a delegated profile,
 * not a delegation leaf.
 */
export function readDelegatedProfiles(dbPath) {
  const map = {};
  if (!dbPath || !existsSync(dbPath)) return map;
  let db;
  try {
    db = openKanbanDb(dbPath);
    const rows = db.prepare(`
      SELECT p.assignee AS parent, c.id AS child_id, c.assignee AS child,
             c.title AS title, c.status AS status, c.session_id AS session_id,
             c.tenant AS tenant
      FROM task_links AS l
      JOIN tasks AS p ON p.id = l.parent_id
      JOIN tasks AS c ON c.id = l.child_id
      WHERE p.assignee IS NOT NULL AND p.assignee != ''
        AND c.assignee IS NOT NULL AND c.assignee != ''
        AND lower(p.assignee) != lower(c.assignee)
      ORDER BY p.assignee, c.id
    `).all();
    for (const row of rows) {
      const parent = String(row.parent || '').trim();
      if (!parent) continue;
      if (!map[parent]) map[parent] = [];
      map[parent].push({
        cardId: String(row.child_id || ''),
        profile: String(row.child || '').trim(),
        title: String(row.title || ''),
        status: String(row.status || ''),
        parent,
        sessionId: String(row.session_id || ''),
        tenant: String(row.tenant || ''),
      });
    }
  } catch {
    return map;
  } finally {
    try { db?.close(); } catch { /* next poll retries */ }
  }
  return map;
}

/**
 * Threads that should receive this board event. The assignee's own thread
 * always gets the row. The active thread also gets it so a profile lens in
 * the current room can show that worker's feed. Heartbeats never become
 * transcript rows.
 */
export function isKanbanTranscriptKind(kind) {
  return String(kind || '') !== 'heartbeat';
}

export function kanbanRoute(event, { activeThread = '' } = {}) {
  const assignee = String(event && event.assignee || '').trim();
  const workerThread = assignee && assignee.toLowerCase() !== 'default'
    ? threadIdFor(assignee)
    : '';
  const current = String(activeThread || '');
  const dest = [];
  if (workerThread) dest.push(workerThread);
  if (current && current !== workerThread) dest.push(current);
  return dest;
}

/** A dim machine bubble for one board event, attributed to the task's assignee. */
export function makeKanbanBubble(event, roster = []) {
  const assignee = String(event && event.assignee || '').trim();
  const row = (Array.isArray(roster) ? roster : []).find((r) => (
    r && (r.profile === assignee || String(r.profile || '').toLowerCase() === assignee.toLowerCase())
  ));
  const speaker = row ? row.name : (assignee || 'Kanban');
  const text = kanbanEventText(event);
  const kind = String(event && event.kind || '');
  return {
    id: `kanban:${event && event.id}`,
    speaker,
    color: 'gray',
    borderColor: 'gray',
    text,
    done: true,
    at: Number(event && event.created_at || 0) * 1000,
    role: 'bot',
    icon: '',
    auto: true,
    machine: true,
    tag: '⚙ kanban',
    kanbanKind: kind,
    profile: assignee,
    parts: [{ kind: 'text', text }],
    asksPeer: false,
  };
}

/** Recent board events for one assignee, oldest first. Used to hydrate a worker thread. */
export function kanbanHistoryFor(dbPath, assignee, roster = [], limit = 80) {
  const who = String(assignee || '').trim();
  if (!dbPath || !who || !existsSync(dbPath)) return [];
  let db;
  try {
    db = openKanbanDb(dbPath);
    const rows = db.prepare(`
      SELECT e.id, e.task_id, e.kind, e.payload, e.created_at, t.title, t.assignee
      FROM task_events AS e
      JOIN tasks AS t ON t.id = e.task_id
      WHERE lower(t.assignee) = lower(?)
        AND e.kind != 'heartbeat'
      ORDER BY e.id DESC
      LIMIT ?
    `).all(who, Math.max(1, Number(limit) || 80));
    return rows.reverse().map((event) => makeKanbanBubble(event, roster));
  } catch {
    return [];
  } finally {
    try { db?.close(); } catch { /* next poll retries */ }
  }
}

/**
 * Poll the board DB and emit one bubble per new task_events row. The cursor
 * seeds at the latest event id on the first poll, so a restart does not replay
 * the board history. The mirror never writes the DB.
 */
export function startKanbanMirror({ dbPath, roster = [], addBubble, intervalMs = KANBAN_MIRROR_MS, onError, tenant = '' } = {}) {
  let cursor = 0;
  let seeded = false;
  let timer = null;
  let stopped = false;
  const room = String(tenant || '').trim();
  const poll = () => {
    if (stopped || !dbPath || !existsSync(dbPath)) return;
    let db;
    try {
      db = openKanbanDb(dbPath);
      const latest = latestKanbanEventId(db);
      if (!seeded) {
        cursor = latest;
        seeded = true;
      } else if (latest < cursor) {
        cursor = latest;
      }
      const events = kanbanEventsOn(db, cursor, room);
      for (const event of events) {
        cursor = Math.max(cursor, Number(event.id) || 0);
        if (!isKanbanTranscriptKind(event.kind)) continue;
        if (typeof addBubble === 'function') addBubble(makeKanbanBubble(event, roster), event);
      }
    } catch (err) {
      if (typeof onError === 'function') onError(err);
    } finally {
      try { db?.close(); } catch { /* the next poll retries */ }
    }
  };
  poll();
  timer = setInterval(poll, Math.max(1000, Number(intervalMs) || KANBAN_MIRROR_MS));
  return {
    poll,
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
