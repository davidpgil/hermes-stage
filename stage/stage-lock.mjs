/**
 * One Stage process per Hermes home. A second launch exits instead of
 * opening another gateway socket.
 */
import { mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';

export function stageLockPath(home) {
  const base = String(home || '').replace(/\/+$/, '');
  return base ? `${base}/state/hermes-stage.lock` : '';
}

export function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isFinite(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch {
    return false;
  }
}

export function acquireStageLock(path, pid = process.pid) {
  if (!path || process.env.HERMES_STAGE_ALLOW_MULTI === '1') return () => {};
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  let existing = '';
  try { existing = readFileSync(path, 'utf8').trim(); } catch { existing = ''; }
  const prev = Number(existing);
  if (pidAlive(prev) && prev !== pid) {
    const err = new Error(`Hermes Stage is already running (pid ${prev}). One process only.`);
    err.code = 'STAGE_LOCKED';
    err.pid = prev;
    throw err;
  }
  writeFileSync(path, `${pid}\n`, { mode: 0o600 });
  let released = false;
  return () => {
    if (released) return;
    released = true;
    try {
      const cur = readFileSync(path, 'utf8').trim();
      if (Number(cur) === pid) unlinkSync(path);
    } catch { /* lock already gone */ }
  };
}
