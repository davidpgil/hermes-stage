/**
 * Profile presence for Hermes Stage's hosted-room mode.
 *
 * The gateway owns the room: members are seated on a frozen roster and a member
 * only runs when a discussion admits it. There is no per-profile session to open,
 * so "awake" and "sleeping" are UI state the plugin keeps, not gateway state.
 *
 * Semantics carried over from the session-per-profile build:
 *   - the default profile is always awake;
 *   - every other member starts asleep (dim tab, `not-ready`);
 *   - a mention, a focused lens, a member turn, or a due cron job wakes it;
 *   - a cron-woken member falls back asleep after the hold window once it is idle.
 *
 * Pure: no timers, no React, no I/O.
 */

export const DEFAULT_SLEEP_MS = 300000; // 5 min hold after a cron wake

export function initialPresence(roster) {
  const awake = {};
  const holdUntil = {};
  for (const row of roster || []) {
    const profile = row && (row.profile || row.name);
    if (!profile) continue;
    awake[profile] = Boolean(row.isDefault);
    holdUntil[profile] = 0;
  }
  return { awake, holdUntil };
}

/** Wake one member. `holdMs` > 0 schedules a sleep after that hold (cron wake). */
export function wakeMember(presence, profile, { now = Date.now(), holdMs = 0 } = {}) {
  if (!presence || !profile) return false;
  if (!Object.prototype.hasOwnProperty.call(presence.awake, profile)) return false;
  presence.awake[profile] = true;
  if (holdMs > 0) {
    presence.holdUntil[profile] = Math.max(presence.holdUntil[profile] || 0, now + holdMs);
  } else {
    presence.holdUntil[profile] = 0;
  }
  return true;
}

/** True while the member should render as awake (including a live cron hold). */
export function isAwake(presence, profile) {
  return Boolean(presence && profile && presence.awake[profile]);
}

/**
 * Expire holds whose member is idle. `lockedProfiles` are profiles that must stay
 * awake (focused lens, pending approval, or a live turn). Returns the profiles that
 * went to sleep.
 */
export function expireSleep(presence, { now = Date.now(), lockedProfiles = [] } = {}) {
  if (!presence) return [];
  const locked = new Set(lockedProfiles);
  const slept = [];
  for (const [profile, awake] of Object.entries(presence.awake)) {
    if (!awake) continue;
    if (locked.has(profile)) continue;
    const hold = presence.holdUntil[profile] || 0;
    if (!hold || now < hold) continue;
    presence.awake[profile] = false;
    presence.holdUntil[profile] = 0;
    slept.push(profile);
  }
  return slept;
}

/** Status text a sleeping member shows on the tabs and status board. */
export function presenceStatus(awake, fallback = 'ready') {
  return awake ? fallback : 'not-ready';
}
