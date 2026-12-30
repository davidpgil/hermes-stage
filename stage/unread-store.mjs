/**
 * Global unread store for Hermes Stage.
 *
 * Unread is a per-profile notification marker, not a per-thread property. A
 * profile can receive a notification while the user is in another thread, and
 * the marker must survive thread switches and a Stage restart until the
 * profile's lens is opened. Storing the counts in each thread snapshot made the
 * same notification reappear when the user switched back to the thread that
 * first received it.
 */
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';

export const UNREAD_STATE_VERSION = 1;

export function normalizeUnreadMap(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [name, value] of Object.entries(raw)) {
    const n = Number(value);
    if (name && Number.isFinite(n) && n > 0) out[name] = Math.floor(n);
  }
  return out;
}

export function clearUnreadName(unread, name) {
  if (!unread || !unread[name]) return unread;
  const next = { ...unread };
  delete next[name];
  return next;
}

/** Keep the higher count. A detached reply must raise a mark the open room does not already have. */
export function mergeUnreadUpdate(prev, incoming) {
  const base = prev && typeof prev === 'object' ? prev : {};
  const next = { ...base };
  let changed = false;
  for (const [name, value] of Object.entries(incoming || {})) {
    const n = Math.floor(Number(value) || 0);
    if (!name || n <= 0) continue;
    if ((next[name] || 0) >= n) continue;
    next[name] = n;
    changed = true;
  }
  return changed ? next : base;
}

export function loadUnreadState(path) {
  if (!path) return { version: UNREAD_STATE_VERSION, unread: {} };
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { version: UNREAD_STATE_VERSION, unread: {} };
    }
    if (value.version !== UNREAD_STATE_VERSION) {
      return { version: UNREAD_STATE_VERSION, unread: {} };
    }
    return { version: UNREAD_STATE_VERSION, unread: normalizeUnreadMap(value.unread) };
  } catch {
    return { version: UNREAD_STATE_VERSION, unread: {} };
  }
}

export function saveUnreadState(path, unread) {
  if (!path) return;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = `${path}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify({
      version: UNREAD_STATE_VERSION,
      unread: normalizeUnreadMap(unread),
    }, null, 2), { mode: 0o600 });
    renameSync(tmp, path);
  } catch {
    // The marker is best-effort; a failed write must not break the room.
  }
}
