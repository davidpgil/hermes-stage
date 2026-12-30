/**
 * Public profile speech feed for Hermes Stage.
 *
 * Stage already owns the shared room transcript. This module makes each
 * profile's public Bot Chat speech, cron reports, and background-process /
 * delegation notifications visible in that room without importing tool calls,
 * reasoning, or private session machinery.
 *
 * In hosted-room mode a member's turn lands in a hidden `Group: <room>` session;
 * that reply is already in the gateway room log, so bot_room assistant rows are
 * excluded here and only their notification rows are mirrored.
 *
 * It reads profile state.db files directly with node:sqlite. No gateway or
 * core changes are involved.
 */

import { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { Worker } from 'node:worker_threads';

export const DEFAULT_FEED_MS = 15000;
export const FEED_STATE_VERSION = 2;
// Polling every profile store is cheap for a crew-sized roster. Above this
// size, only the default, focused, visible, and awake profiles are polled.
export const FEED_ALL_PROFILES_MAX = 32;
// A persisted cursor older than this window is reseeded to the profile's
// current tail instead of replaying weeks of notifications into the room.
export const FEED_BACKLOG_SECONDS = Math.max(
  0,
  Number(process.env.HERMES_STAGE_FEED_BACKLOG_SECONDS) || 86400,
);

const CRON_PREFIX = /^\[Cronjob\s+[\s\S]*?\s+output\s+—\s+scheduled job, not the user\. Review it, act on anything that needs action, and summarize for the chat\.\]\s*/;

// Job name from the same transport header, used for the report tag.
const CRON_JOB_NAME = /^\[Cronjob\s+"?([^"\]]*?)"?\s+output\s+—/;

const PUBLIC_FEED_FILTER = `
  s.title NOT LIKE 'Hermes Stage Room%'
  AND (s.title = 'Bot Chat' OR s.source = 'cron' OR s.source = 'bot_room')
  AND m.role IN ('assistant', 'user')
  AND (m.display_kind IS NULL OR m.display_kind NOT IN ('hidden', 'failed_turn'))
  AND m.content IS NOT NULL AND TRIM(m.content) <> ''
  AND NOT (m.role = 'assistant' AND TRIM(m.content) = '(pass)')
  AND (
    -- Public speech: Bot Chat and cron-session replies. A hosted room's hidden
    -- Group session replies are already in the room log, so they are excluded.
    (m.role = 'assistant' AND s.source <> 'bot_room' AND s.title NOT LIKE 'Group:%'
      AND (m.display_kind IS NULL OR m.display_kind <> 'internal_notification'))
    -- Cron reports and ambient automation notifications (background process /
    -- delegation completions), which the gateway room log does not carry.
    OR (m.role = 'user' AND (
        (m.display_kind = 'internal_notification' AND SUBSTR(m.content, 1, 8) = '[Cronjob')
        OR m.display_kind IN ('process_complete', 'async_delegation_complete')
    ))
  )
`;

export const AUTOMATION_KINDS = new Set(['process_complete', 'async_delegation_complete']);

// A local bot-to-bot DM is delivered by Hermes' message_agent runner. The runner
// records its completion in the sender's Bot Chat as a process_complete row, so
// Stage otherwise paints the raw "Background Process Finished: …" line. The
// command is stable enough to recover the recipient without importing core code.
const DM_DELIVERY_RE = /bots\/dm_delivery\.py\b[^\n]*--run-delivery/;

/** Short Profile Name from a Stage display name ("Profile Name · epithet" -> "Profile Name"). */
export function shortProfileName(name) {
  return String(name || '').split(' · ')[0].trim();
}

/** Recipient profile id for a bot-to-bot DM completion row, or null. */
export function dmPeerTarget(text) {
  const raw = String(text || '');
  if (!DM_DELIVERY_RE.test(raw)) return null;
  const home = /--profile-home\s+["']?([^"'\s]+)["']?/.exec(raw);
  if (home) {
    const parts = home[1].split('/').filter(Boolean);
    if (parts.length >= 2 && parts[parts.length - 2] === 'profiles') {
      return parts[parts.length - 1];
    }
  }
  const peer = /\bpeer\s+dm\s+([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)/.exec(raw);
  if (peer) return peer[2];
  const outcome = /"outcome"\s*:\s*"@?([A-Za-z0-9][A-Za-z0-9._:-]*)\s+(?:answered|finished)/.exec(raw);
  if (outcome) return outcome[1];
  return null;
}

/** A dim "<sender> messages <recipient>" line for a DM row, or null when the target is unknown. */
export function peerDmLine(senderName, targetProfile, roster = []) {
  const sender = shortProfileName(senderName);
  const targetRow = roster.find((r) => r && r.profile === targetProfile);
  const target = shortProfileName(targetRow ? targetRow.name : targetProfile);
  if (!sender || !target || sender === target) return null;
  return `${sender} messages ${target}`;
}

/** Automation marks at once. Assistant and cron replies wait until the text stops growing. */
export function feedUnreadDecision(pending, profile, message) {
  if (!feedNotifies(message)) return 'skip';
  if (feedKind(message) === 'automation') return 'mark';
  const id = Number(message && message.id) || 0;
  const length = String((message && message.content) || '').length;
  const prev = pending[profile];
  if (prev && prev.id === id && prev.length === length) {
    delete pending[profile];
    return 'mark';
  }
  pending[profile] = { id, length };
  return 'wait';
}
export function feedNotifies(message) {
  const kind = feedKind(message);
  if (kind === 'automation') return true;
  if (kind === 'cron' && message && message.role === 'user') return false;
  return kind === 'speech' || kind === 'cron';
}
export function feedKind(row) {
  if (!row) return null;
  // A cron session's assistant row is the job's report, not ordinary speech:
  // it must carry the cron tag instead of appearing as untagged bot chatter.
  if (row.role === 'assistant' && row.source === 'cron') return 'cron';
  if (row.role === 'assistant') return 'speech';
  if (row.role !== 'user') return null;
  if (row.display_kind === 'internal_notification'
      && String(row.content || '').trim().startsWith('[Cronjob')) return 'cron';
  if (AUTOMATION_KINDS.has(row.display_kind)) return 'automation';
  return null;
}

/** A short, single-machine-row description for an automation notification. */
export function automationDisplayText(row) {
  let meta = null;
  try {
    meta = row && row.display_metadata ? JSON.parse(row.display_metadata) : null;
  } catch {
    meta = null;
  }
  if (meta && typeof meta.display_text === 'string' && meta.display_text.trim()) {
    return meta.display_text.trim();
  }
  const body = String((row && row.content) || '')
    .replace(/^\[IMPORTANT:\s*([\s\S]*?)\]\s*/, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return body;
}

export function cleanCronNotification(text) {
  return String(text || '').replace(CRON_PREFIX, '').trim();
}

export function cronJobNameFromText(text) {
  const match = CRON_JOB_NAME.exec(String(text || '').trim());
  return match ? String(match[1] || '').trim() : null;
}

export function loadFeedState(path) {
  if (!path) return { version: FEED_STATE_VERSION, cursors: {} };
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { version: FEED_STATE_VERSION, cursors: {} };
    }
    if (value.version !== FEED_STATE_VERSION) {
      return { version: FEED_STATE_VERSION, cursors: {} };
    }
    const cursors = value.cursors && typeof value.cursors === 'object' && !Array.isArray(value.cursors)
      ? value.cursors
      : {};
    return { version: FEED_STATE_VERSION, cursors };
  } catch {
    return { version: FEED_STATE_VERSION, cursors: {} };
  }
}

export function saveFeedState(path, state) {
  if (!path) return;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = `${path}.tmp-${process.pid}`;
    state.version = FEED_STATE_VERSION;
    writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    renameSync(tmp, path);
  } catch {
    // Feed state is an optimization, not a correctness requirement.
  }
}

export function openFeedDb(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  db.exec('PRAGMA busy_timeout = 5000');
  return db;
}

export function latestPublicCursorOn(db, { includeLatest = true } = {}) {
  const row = db.prepare(`
    SELECT m.id, m.timestamp
    FROM messages AS m
    JOIN sessions AS s ON s.id = m.session_id
    WHERE ${PUBLIC_FEED_FILTER}
    ORDER BY m.timestamp DESC, m.id DESC
    LIMIT 1
  `).get();
  if (!row) return { ts: Date.now() / 1000, id: 0 };
  return {
    ts: Number(row.timestamp || 0),
    id: Number(row.id || 0) - (includeLatest ? 1 : 0),
  };
}

/** A cursor more than the backlog window behind the profile's latest public
 * row is reseeded to that row's tail instead of replaying the gap. */
export function cursorIsStale(cursor, tail, backlog = FEED_BACKLOG_SECONDS) {
  if (!cursor || !tail) return false;
  const ts = Number(cursor.ts);
  const tailTs = Number(tail.ts);
  return Number.isFinite(ts) && Number.isFinite(tailTs) && tailTs - ts > backlog;
}

/** Resolve the cursor a poll should start from. A fresh profile starts just
 * before its latest public row; a stale cursor starts at the tail. */
export function resolveFeedCursor(db, cursor) {
  const tail = latestPublicCursorOn(db, { includeLatest: false });
  if (!cursor) {
    return { cursor: latestPublicCursorOn(db, { includeLatest: true }), seeded: true };
  }
  if (cursorIsStale(cursor, tail)) {
    return { cursor: tail, seeded: true };
  }
  return { cursor, seeded: false };
}

export function speechRowsOn(db, cursor = { ts: 0, id: 0 }) {
  return db.prepare(`
    SELECT m.id, m.session_id, m.role, m.display_kind, m.content, m.display_metadata, m.timestamp,
           s.title, s.source
    FROM messages AS m
    JOIN sessions AS s ON s.id = m.session_id
    WHERE (m.timestamp > ? OR (m.timestamp = ? AND m.id > ?))
      AND ${PUBLIC_FEED_FILTER}
    ORDER BY m.timestamp ASC, m.id ASC
    LIMIT 50
  `).all(cursor.ts, cursor.ts, cursor.id);
}

/**
 * Start a profile from its most recent feed-eligible public row, not from the
 * newest row of any kind. A newer tool row or Stage Room row must not push the
 * cursor past an unseen notification or speech item.
 */
function latestPublicCursor(dbPath) {
  const db = openFeedDb(dbPath);
  try {
    return latestPublicCursorOn(db);
  } finally {
    db.close();
  }
}

/**
 * New public speech rows for one profile.
 * Assistant final text from the canonical Bot Chat and cron sessions, plus
 * cron notification rows. Tool rows and failed turns are excluded.
 */
export function speechRows(dbPath, cursor = { ts: 0, id: 0 }) {
  const db = openFeedDb(dbPath);
  try {
    return speechRowsOn(db, cursor);
  } finally {
    db.close();
  }
}

/**
 * Recover a member reply that finished after Stage closed. The hidden
 * `Group: <room> · <launch>` session keeps the final assistant message in the
 * profile's state.db. Match the user message text and return the last
 * non-empty assistant message after it.
 */
function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function recoverRoomReply(dbPath, { roomId, userText }) {
  if (!dbPath || !roomId || !userText) return null;
  let db = null;
  try {
    db = openFeedDb(dbPath);
    const pattern = `Group: ${escapeLike(roomId)} · %`;
    const rows = db.prepare(`
      SELECT m.role, m.content, m.timestamp
      FROM messages AS m
      JOIN sessions AS s ON s.id = m.session_id
      WHERE s.title LIKE ? ESCAPE '\\'
        AND m.role IN ('user', 'assistant')
        AND m.content IS NOT NULL AND TRIM(m.content) <> ''
        AND (m.display_kind IS NULL OR m.display_kind NOT IN ('hidden', 'failed_turn'))
      ORDER BY m.timestamp ASC, m.id ASC
    `).all(pattern);
    let start = -1;
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      if (rows[i].role === 'user' && String(rows[i].content || '').includes(userText)) {
        start = i;
        break;
      }
    }
    if (start < 0) return null;
    let reply = null;
    for (let i = start + 1; i < rows.length; i += 1) {
      if (rows[i].role !== 'assistant') continue;
      const text = String(rows[i].content || '').trim();
      if (text) reply = { text, at: Number(rows[i].timestamp || 0) * 1000 };
    }
    return reply;
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch { /* the next read retries */ }
  }
}

/**
 * Live `delegate_task` leaves for one profile. The parent profile's state.db
 * keeps the durable delegation ledger and the subagent records. The leaf's
 * reasoning is in the subagent session messages, not in the board.
 */
export function readDelegations(dbPath) {
  if (!dbPath || !existsSync(dbPath)) return { active: false, leaves: [] };
  let db = null;
  try {
    db = openFeedDb(dbPath);
    const delegations = db.prepare(`
      SELECT delegation_id, parent_session_id, state, task_json
      FROM async_delegations
      WHERE state IN ('running','stalling','finalizing')
    `).all();
    if (!delegations.length) return { active: false, leaves: [] };
    const ids = delegations.map((d) => d.delegation_id);
    const placeholders = ids.map(() => '?').join(',');
    const subagents = db.prepare(`
      SELECT subagent_id, state, record_json
      FROM resumable_subagents
      WHERE json_extract(record_json, '$.delegation_id') IN (${placeholders})
    `).all(...ids);
    const byDelegation = new Map();
    for (const row of subagents) {
      let rec = null;
      try { rec = JSON.parse(row.record_json || '{}'); } catch { continue; }
      const id = rec.delegation_id || '';
      if (!id) continue;
      if (!byDelegation.has(id)) byDelegation.set(id, []);
      byDelegation.get(id).push({
        subagentId: row.subagent_id || rec.subagent_id || '',
        sessionId: rec.session_id || '',
        goal: rec.goal || '',
        outcome: rec.outcome || '',
      });
    }
    const leaves = [];
    for (const d of delegations) {
      const rows = byDelegation.get(d.delegation_id) || [];
      if (!rows.length) {
        let task = {};
        try { task = JSON.parse(d.task_json || '{}'); } catch { /* ignore */ }
        leaves.push({
          delegationId: d.delegation_id,
          parentSessionId: d.parent_session_id || '',
          state: d.state,
          subagentId: '',
          sessionId: '',
          goal: task.goal || '',
          outcome: '',
        });
        continue;
      }
      for (const row of rows) {
        leaves.push({
          delegationId: d.delegation_id,
          parentSessionId: d.parent_session_id || '',
          state: d.state,
          subagentId: row.subagentId,
          sessionId: row.sessionId,
          goal: row.goal,
          outcome: row.outcome,
        });
      }
    }
    markNestedLeaves(leaves);
    return { active: leaves.length > 0, leaves };
  } catch {
    return { active: false, leaves: [] };
  } finally {
    try { db?.close(); } catch { /* the next read retries */ }
  }
}

/** Read-only messages for one subagent session, including reasoning. */
export function readLeafMessages(dbPath, sessionId, limit = 80) {
  if (!dbPath || !sessionId) return [];
  let db = null;
  try {
    db = openFeedDb(dbPath);
    return db.prepare(`
      SELECT role, content, reasoning_content, tool_name, tool_calls, timestamp, display_kind
      FROM messages
      WHERE session_id = ?
        AND (display_kind IS NULL OR display_kind NOT IN ('hidden','failed_turn'))
      ORDER BY timestamp ASC, id ASC
      LIMIT ?
    `).all(sessionId, limit);
  } catch {
    return [];
  } finally {
    try { db?.close(); } catch { /* the next read retries */ }
  }
}

/** A leaf is nested when its parent session is another leaf's session. */
function markNestedLeaves(leaves) {
  const sessionIds = new Set(leaves.map((leaf) => leaf.sessionId).filter(Boolean));
  for (const leaf of leaves) {
    leaf.nested = Boolean(
      leaf.parentSessionId && sessionIds.has(leaf.parentSessionId)
      && leaf.parentSessionId !== leaf.sessionId,
    );
  }
  return leaves;
}

/**
 * Recent delegation rows, including completed and failed ones. The live leaf
 * rows come from readDelegations; this history keeps the durable ledger so a
 * finished leaf stays reachable after its live state clears.
 */
export function readDelegationHistory(dbPath, limit = 20) {
  if (!dbPath || !existsSync(dbPath)) return [];
  let db = null;
  try {
    db = openFeedDb(dbPath);
    const cap = Math.max(1, Math.min(100, Number(limit) || 20));
    const delegations = db.prepare(`
      SELECT delegation_id, parent_session_id, state, task_json, result_json,
             dispatched_at, completed_at, updated_at
      FROM async_delegations
      ORDER BY COALESCE(completed_at, updated_at, dispatched_at) DESC
      LIMIT ?
    `).all(cap);
    if (!delegations.length) return [];
    const ids = delegations.map((d) => d.delegation_id).filter(Boolean);
    const placeholders = ids.map(() => '?').join(',');
    const subagents = ids.length ? db.prepare(`
      SELECT subagent_id, state, record_json, created_at, updated_at
      FROM resumable_subagents
      WHERE json_extract(record_json, '$.delegation_id') IN (${placeholders})
    `).all(...ids) : [];
    const byDelegation = new Map();
    for (const row of subagents) {
      let rec = null;
      try { rec = JSON.parse(row.record_json || '{}'); } catch { continue; }
      const id = rec.delegation_id || '';
      if (!id) continue;
      if (!byDelegation.has(id)) byDelegation.set(id, []);
      byDelegation.get(id).push({
        subagentId: row.subagent_id || rec.subagent_id || '',
        sessionId: rec.session_id || '',
        goal: rec.goal || '',
        outcome: rec.outcome || '',
        state: row.state || '',
      });
    }
    const leaves = [];
    for (const d of delegations) {
      let task = {};
      try { task = JSON.parse(d.task_json || '{}'); } catch { /* ignore */ }
      const rows = byDelegation.get(d.delegation_id) || [];
      const at = Number(d.completed_at || d.updated_at || d.dispatched_at || 0);
      if (!rows.length) {
        leaves.push({
          delegationId: d.delegation_id,
          parentSessionId: d.parent_session_id || '',
          state: d.state,
          subagentId: '',
          sessionId: '',
          goal: task.goal || '',
          outcome: '',
          at,
        });
        continue;
      }
      for (const row of rows) {
        leaves.push({
          delegationId: d.delegation_id,
          parentSessionId: d.parent_session_id || '',
          state: row.state || d.state,
          subagentId: row.subagentId,
          sessionId: row.sessionId,
          goal: row.goal || task.goal || '',
          outcome: row.outcome,
          at,
        });
      }
    }
    return markNestedLeaves(leaves);
  } catch {
    return [];
  } finally {
    try { db?.close(); } catch { /* the next read retries */ }
  }
}

/** Worker executions recorded by the profile's admission worker. */
export function readWorkerExecutions(dbPath, limit = 20) {
  if (!dbPath || !existsSync(dbPath)) return [];
  let db = null;
  try {
    db = openFeedDb(dbPath);
    const cap = Math.max(1, Math.min(100, Number(limit) || 20));
    return db.prepare(`
      SELECT execution_id, session_id, kind, status
      FROM worker_executions
      ORDER BY (
        SELECT COUNT(*) FROM messages AS m
        WHERE m.session_id = worker_executions.session_id
          AND (m.display_kind IS NULL OR m.display_kind NOT IN ('hidden', 'failed_turn'))
          AND (
            (m.reasoning_content IS NOT NULL AND length(m.reasoning_content) > 0)
            OR (m.content IS NOT NULL AND length(m.content) > 0)
          )
      ) DESC, rowid DESC
      LIMIT ?
    `).all(cap).map((row) => ({
      executionId: String(row.execution_id || ''),
      sessionId: String(row.session_id || ''),
      kind: String(row.kind || ''),
      status: String(row.status || ''),
    }));
  } catch {
    return [];
  } finally {
    try { db?.close(); } catch { /* the next read retries */ }
  }
}

/** Read-only messages for one worker session, including reasoning. */
export function readWorkerMessages(dbPath, sessionId, limit = 80) {
  return readLeafMessages(dbPath, sessionId, limit);
}

export function makeFeedBubble({ speaker, icon, text, machine, tag = null, at, id, profile = '' }) {
  return {
    id,
    speaker,
    profile,
    color: machine ? 'gray' : undefined,
    borderColor: machine ? 'gray' : undefined,
    text,
    done: true,
    at,
    role: 'bot',
    icon: icon || '',
    auto: true,
    machine: Boolean(machine),
    tag,
    parts: [{ kind: 'text', text }],
    asksPeer: false,
  };
}

/**
 * Poll all non-default roster profiles for new public speech.
 * addBubble(bubble) inserts a bubble; markUnread(profileName) is invoked by the
 * caller. The feed itself does not know the current view.
 */
let feedWorker = null;
let feedUsers = 0;
let feedSeq = 0;
const feedPending = new Map();

function failPending(err) {
  for (const wait of feedPending.values()) wait.reject(err);
  feedPending.clear();
}

function feedWorkerHandle() {
  if (feedWorker) return feedWorker;
  const worker = new Worker(new URL('./profile-feed-worker.mjs', import.meta.url));
  feedWorker = worker;
  worker.on('message', (msg) => {
    const wait = feedPending.get(msg && msg.id);
    if (!wait) return;
    feedPending.delete(msg.id);
    wait.resolve(msg.results || []);
  });
  worker.on('error', (err) => {
    if (feedWorker === worker) feedWorker = null;
    failPending(err);
  });
  worker.on('exit', () => {
    if (feedWorker === worker) feedWorker = null;
    failPending(new Error('feed worker exited'));
  });
  return worker;
}

function acquireFeedWorker() {
  feedUsers += 1;
  return feedWorkerHandle();
}

function releaseFeedWorker() {
  feedUsers = Math.max(0, feedUsers - 1);
  if (feedUsers > 0 || !feedWorker) return;
  failPending(new Error('feed worker closed'));
  const worker = feedWorker;
  feedWorker = null;
  try { worker.postMessage({ type: 'close' }); } catch { /* already gone */ }
  void worker.terminate();
}

function queryFeed(jobs, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const id = feedSeq + 1;
    feedSeq = id;
    const timer = setTimeout(() => {
      if (!feedPending.has(id)) return;
      feedPending.delete(id);
      reject(new Error('feed worker timeout'));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    feedPending.set(id, {
      resolve: (value) => { clearTimeout(timer); resolve(value); },
      reject: (err) => { clearTimeout(timer); reject(err); },
    });
    try {
      feedWorkerHandle().postMessage({ id, jobs });
    } catch (err) {
      feedPending.delete(id);
      clearTimeout(timer);
      reject(err);
    }
  });
}

export function selectFeedProfiles(roster, allowed, extra = null, max = FEED_ALL_PROFILES_MAX) {
  const pollAll = roster.length <= max;
  return roster.filter(
    (r) => r && r.profile && r.home
      && (pollAll || !allowed || allowed.has(r.profile) || (extra && extra.has(r.profile))),
  );
}

export function startProfileFeed({
  roster,
  addBubble,
  markUnread,
  onError,
  statePath,
  intervalMs = DEFAULT_FEED_MS,
  shouldAdd = null,
  activeProfiles = null,
}) {
  const state = loadFeedState(statePath);
  const cursors = state.cursors && typeof state.cursors === 'object' && !Array.isArray(state.cursors)
    ? state.cursors
    : {};
  const pendingStable = {};
  const shownFeed = new Set();
  let stopped = false;
  let timer = null;
  const reported = new Set();

  const report = (profile, err) => {
    if (reported.has(profile)) return;
    reported.add(profile);
    onError?.(profile, err);
  };

  acquireFeedWorker();
  let chain = Promise.resolve();

  const applyRows = (row, rows) => {
    const profile = row.profile;
    for (const message of rows) {
      const kind = feedKind(message);
      if (kind && !(kind === 'speech' && row.isDefault)) {
        const rawText = String(message.content || '').trim();
        let text = '';
        let machine = false;
        let tag = null;
        if (kind === 'cron') {
          text = cleanCronNotification(rawText);
          tag = `⚙ cron · ${cronJobNameFromText(rawText) || message.title || 'scheduled'}`;
        } else if (kind === 'automation') {
          const peerTarget = dmPeerTarget(rawText);
          const peerLine = peerTarget ? peerDmLine(row.name, peerTarget, roster) : null;
          text = peerLine || automationDisplayText(message);
          machine = true;
        } else if (rawText !== '(pass)') {
          text = rawText;
        }
        if (text) {
          const bubble = makeFeedBubble({
            speaker: row.name,
            icon: row.icon,
            text,
            machine,
            tag,
            at: Number(message.timestamp || 0) * 1000,
            id: `feed:${profile}:${message.id}`,
            profile,
          });
          const add = shouldAdd ? shouldAdd(bubble) : true;
          const tailId = rows.length ? rows[rows.length - 1].id : null;
          const openTail = message.id === tailId
            && (kind === 'speech' || (kind === 'cron' && message.role === 'assistant'));
          const decision = openTail
            ? feedUnreadDecision(pendingStable, profile, message)
            : (feedNotifies(message) ? 'mark' : 'skip');
          const key = `${profile}:${message.id}`;
          let stored = false;
          if (!shownFeed.has(key)) {
            stored = add ? addBubble(bubble) : false;
            if (stored !== false) shownFeed.add(key);
          } else {
            stored = true;
          }
          const confirmed = decision === 'mark' && feedKind(message) !== 'automation';
          if (decision === 'mark' && (stored !== false || confirmed) && shownFeed.has(key)) {
            markUnread?.(row.name, bubble.at);
          }
          if (decision === 'wait' && stored === false) delete pendingStable[profile];
          if (decision === 'wait' && pendingStable[profile]) return;
        }
      }
      cursors[profile] = { ts: Number(message.timestamp || 0), id: Number(message.id || 0) };
    }
  };

  const execute = async (extraProfiles = null) => {
    if (stopped) return;
    const allowed = typeof activeProfiles === 'function' ? activeProfiles() : activeProfiles;
    const extra = extraProfiles == null
      ? null
      : (typeof extraProfiles === 'string' ? new Set([extraProfiles]) : new Set(extraProfiles));
    const profiles = selectFeedProfiles(roster, allowed, extra);
    const jobs = [];
    const byProfile = new Map();
    for (const row of profiles) {
      const dbPath = `${row.home}/state.db`;
      if (!existsSync(dbPath)) continue;
      byProfile.set(row.profile, row);
      const cursor = cursors[row.profile] || null;
      jobs.push({ profile: row.profile, dbPath, cursor });
    }
    let results = [];
    if (jobs.length) {
      try {
        results = await queryFeed(jobs);
      } catch (err) {
        for (const job of jobs) {
          const row = byProfile.get(job.profile);
          try {
            const db = openFeedDb(job.dbPath);
            try {
              const resolved = resolveFeedCursor(db, cursors[job.profile] || null);
              cursors[job.profile] = resolved.cursor;
              applyRows(row, speechRowsOn(db, resolved.cursor));
            } finally {
              db.close();
            }
            reported.delete(job.profile);
          } catch (inner) {
            report(job.profile, inner || err);
          }
        }
        state.cursors = cursors;
        state.version = FEED_STATE_VERSION;
        saveFeedState(statePath, state);
        return;
      }
    }
    if (stopped) return;
    for (const result of results) {
      const row = byProfile.get(result.profile);
      if (!row) continue;
      if (result.error) {
        report(result.profile, new Error(result.error));
        continue;
      }
      reported.delete(result.profile);
      if (result.seeded && result.cursor) cursors[result.profile] = result.cursor;
      applyRows(row, Array.isArray(result.rows) ? result.rows : []);
    }
    state.cursors = cursors;
    state.version = FEED_STATE_VERSION;
    saveFeedState(statePath, state);
  };

  const poll = (extraProfiles = null) => {
    const run = chain.then(() => execute(extraProfiles), () => execute(extraProfiles));
    chain = run.then(() => {}, () => {});
    return run;
  };

  void poll();
  timer = setInterval(() => { void poll(); }, Math.max(1000, Number(intervalMs) || DEFAULT_FEED_MS));
  return {
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      releaseFeedWorker();
    },
    poll,
  };
}
