/**
 * One Stage process per Hermes home. A second launch exits instead of
 * opening another gateway socket.
 */
import {
  mkdirSync, readFileSync, unlinkSync, openSync, closeSync, writeSync, statSync, constants,
} from 'node:fs';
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

function lockedError(pid) {
  const err = new Error(
    pid
      ? `Hermes Stage is already running (pid ${pid}). One process only.`
      : 'Hermes Stage is already running. One process only.',
  );
  err.code = 'STAGE_LOCKED';
  if (pid) err.pid = pid;
  return err;
}

function stealIfStale(path, pid) {
  let existing = '';
  let stat = null;
  try {
    existing = readFileSync(path, 'utf8').trim();
    stat = statSync(path);
  } catch { return true; }
  const prev = Number(existing);
  if (!existing) {
    if (stat && Date.now() - stat.mtimeMs < 5000) throw lockedError();
    try { unlinkSync(path); } catch { /* a peer already stole it */ }
    return true;
  }
  if (pidAlive(prev) && prev !== pid) throw lockedError(prev);
  try { unlinkSync(path); } catch { /* a peer already stole it */ }
  return true;
}

export function acquireStageLock(path, pid = process.pid) {
  if (!path || process.env.HERMES_STAGE_ALLOW_MULTI === '1') return () => {};
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  let fd;
  for (let i = 0; i < 4; i += 1) {
    try {
      fd = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      stealIfStale(path, pid);
    }
  }
  if (fd == null) throw lockedError();
  try {
    writeSync(fd, Buffer.from(`${pid}\n`));
  } finally {
    closeSync(fd);
  }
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
