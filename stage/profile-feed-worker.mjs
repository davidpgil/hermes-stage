/**
 * Profile-feed SQLite worker.
 * Keeps one read-only connection per state.db so a poll does not open and
 * close every database on the UI thread.
 */
import { parentPort } from 'node:worker_threads';
import { existsSync, statSync } from 'node:fs';
import { openFeedDb, latestPublicCursorOn, speechRowsOn } from './profile-feed.mjs';

const dbs = new Map();

function stampOf(dbPath) {
  try {
    const st = statSync(dbPath);
    return `${st.dev}:${st.ino}:${st.mtimeMs}`;
  } catch {
    return '';
  }
}

function dbFor(dbPath) {
  const current = dbs.get(dbPath);
  const stamp = stampOf(dbPath);
  if (current && current.stamp === stamp) return current.db;
  if (current) {
    try { current.db.close(); } catch { /* drop the stale handle */ }
  }
  const db = openFeedDb(dbPath);
  dbs.set(dbPath, { db, stamp });
  return db;
}

function closeAll() {
  for (const entry of dbs.values()) {
    try { entry.db.close(); } catch { /* a closed handle must not kill the worker */ }
  }
  dbs.clear();
}

parentPort.on('message', (msg) => {
  if (!msg || msg.type === 'close') {
    closeAll();
    return;
  }
  const results = [];
  for (const job of msg.jobs || []) {
    try {
      if (!job.dbPath || !existsSync(job.dbPath)) {
        results.push({ profile: job.profile, missing: true });
        continue;
      }
      const db = dbFor(job.dbPath);
      const seeded = !job.cursor;
      const cursor = seeded ? latestPublicCursorOn(db) : job.cursor;
      const rows = speechRowsOn(db, cursor);
      results.push({ profile: job.profile, seeded, cursor, rows });
    } catch (err) {
      const entry = dbs.get(job.dbPath);
      if (entry) {
        try { entry.db.close(); } catch { /* drop the bad handle */ }
        dbs.delete(job.dbPath);
      }
      results.push({ profile: job.profile, error: err && err.message ? err.message : String(err) });
    }
  }
  parentPort.postMessage({ id: msg.id, results });
});
