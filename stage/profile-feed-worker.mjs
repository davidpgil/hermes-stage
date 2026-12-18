/**
 * Profile-feed SQLite worker.
 * Keeps one read-only connection per state.db so a poll does not open and
 * close every database on the UI thread.
 */
import { parentPort } from 'node:worker_threads';
import { existsSync } from 'node:fs';
import { openFeedDb, latestPublicCursorOn, speechRowsOn } from './profile-feed.mjs';

const dbs = new Map();

function dbFor(dbPath) {
  const current = dbs.get(dbPath);
  if (current) return current;
  const db = openFeedDb(dbPath);
  dbs.set(dbPath, db);
  return db;
}

function closeAll() {
  for (const db of dbs.values()) {
    try { db.close(); } catch { /* a closed handle must not kill the worker */ }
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
      const db = dbs.get(job.dbPath);
      if (db) {
        try { db.close(); } catch { /* drop the bad handle */ }
        dbs.delete(job.dbPath);
      }
      results.push({ profile: job.profile, error: err && err.message ? err.message : String(err) });
    }
  }
  parentPort.postMessage({ id: msg.id, results });
});
