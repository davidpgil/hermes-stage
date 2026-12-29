/**
 * Presence state for the hosted room: awake/sleep holds, the roster/status
 * projection, and the hold-expiry sweep. Extracted from hosted-room.mjs.
 */
import React from 'react';
import { wakeMember as wakePresence, isAwake, expireSleep, presenceStatus } from './presence.mjs';

export function useRoomPresence({
  rosterRef,
  botsRef,
  statusesRef,
  approvalsRef,
  focusNameRef,
  setRoster,
  setStatuses,
  setAllStatuses = null,
}) {
  const presenceRef = React.useRef({ awake: {}, holdUntil: {} });

  const syncPresence = React.useCallback(() => {
    const presence = presenceRef.current;
    const rows = rosterRef.current;
    setRoster((prev) => {
      const next = prev.map((r) => ({ ...r, connected: isAwake(presence, r.profile) }));
      rosterRef.current = next;
      return next;
    });
    setStatuses((prev) => {
      const next = { ...prev };
      for (const row of rows) {
        const awake = isAwake(presence, row.profile);
        if (!awake) {
          next[row.name] = presenceStatus(false);
        } else if (!next[row.name] || next[row.name] === 'not-ready') {
          next[row.name] = presenceStatus(true);
        }
      }
      if (setAllStatuses) setAllStatuses((all) => ({ ...all, ...next }));
      return next;
    });
  }, [rosterRef, setRoster, setStatuses, setAllStatuses]);

  const markAwake = React.useCallback((profile, { holdMs = 0 } = {}) => {
    if (!profile) return;
    const presence = presenceRef.current;
    const already = isAwake(presence, profile);
    const oldHold = presence.holdUntil[profile] || 0;
    if (already && holdMs === 0 && oldHold === 0) return;
    wakePresence(presence, profile, { holdMs });
    syncPresence();
  }, [syncPresence]);

  // Hold-expiry sweep: a cron-woken member goes back to sleep once its hold
  // elapses and it is not focused, busy, or holding an approval.
  React.useEffect(() => {
    const timer = setInterval(() => {
      const locked = new Set();
      const focused = rosterRef.current.find((r) => r.name === focusNameRef.current);
      if (focused) locked.add(focused.profile);
      for (const bot of botsRef.current) {
        if (bot.primary) locked.add(bot.profile);
        if (approvalsRef.current.some((a) => a && a.bot && a.bot.name === bot.name)) locked.add(bot.profile);
        const st = String(statusesRef.current[bot.name] || '');
        if (st.startsWith('streaming') || st.startsWith('waiting') || st.startsWith('queued')) locked.add(bot.profile);
      }
      const slept = expireSleep(presenceRef.current, { lockedProfiles: [...locked] });
      if (slept.length) syncPresence();
    }, 15000);
    return () => clearInterval(timer);
  }, [syncPresence, rosterRef, botsRef, statusesRef, approvalsRef, focusNameRef]);

  return { presenceRef, syncPresence, markAwake };
}
