/**
 * Background thread poller for Hermes Stage.
 *
 * A thread switch rebuilds the active room driver. Without this module the old
 * thread's in-flight turn keeps running in the gateway but its events are never
 * applied, so the reply is lost when the user returns. This poller keeps the
 * old client alive, projects its events into that thread's own log, and
 * persists the log to the thread state file. The reply is then present when the
 * thread is reopened.
 */
import { loadRoomSnapshot, persistRoomState, applyTurnStream, finalizeTurnBubble, turnBubbleId } from './stage-model.mjs';
import { applyRoomEvents } from './room-events.mjs';

const POLL_MS = 500;

function machineBubble(text, eventId, at) {
  const value = String(text);
  return {
    id: `ev-${eventId}`,
    speaker: '',
    color: 'gray',
    text: value,
    done: true,
    at: at || Date.now(),
    role: 'bot',
    icon: '',
    auto: true,
    machine: true,
    parts: [{ kind: 'text', text: value }],
    asksPeer: false,
  };
}

/**
 * Start polling one detached thread. `onUpdate` receives the projected unread
 * map and the driver's member activity so the rail can show live status.
 */
export function startBackgroundThread({
  client,
  threadId,
  statePath,
  bubbles,
  unread,
  members,
  onUpdate = null,
}) {
  const snapshot = loadRoomSnapshot(statePath);
  let log = Array.isArray(bubbles) && bubbles.length ? bubbles.slice() : snapshot.bubbles.slice();
  let unreadMap = unread && typeof unread === 'object' ? { ...unread } : { ...(snapshot.unread || {}) };
  const memberMap = new Map((Array.isArray(members) ? members : []).map((m) => [m.member_id, m]));
  if (!memberMap.size && Array.isArray(client.members)) {
    for (const m of client.members) memberMap.set(m.member_id, m);
  }
  const seen = new Set();
  for (const bubble of log) {
    if (bubble && typeof bubble.id === 'string' && bubble.id.startsWith('ev-')) {
      seen.add(bubble.id.slice(3));
    }
  }
  const finalized = new Set();
  for (const bubble of log) {
    if (bubble && bubble.done && bubble.turnId) finalized.add(String(bubble.turnId));
  }
  const cronSeen = new Set();
  let stopped = false;
  let timer = null;

  const stop = () => {
    stopped = true;
    if (timer) clearInterval(timer);
    timer = null;
  };

  const poll = () => {
    if (stopped) return;
    let events = [];
    let state = null;
    try {
      const result = client.poll();
      events = result.events || [];
      state = result.state || null;
    } catch {
      return;
    }
    if (events.length) {
      applyRoomEvents(events, {
        seenRef: { current: seen },
        bootAtRef: { current: 0 },
        lastActivityRef: { current: Date.now() },
        cronSeenRef: { current: cronSeen },
        memberFor: (id) => memberMap.get(id) || null,
        machineBubble,
        mentionsAny: () => false,
        markAwake: () => {},
        viewRef: { current: '__background__' },
        setUnread: (fn) => { unreadMap = fn(unreadMap); },
        setNotifiedAt: () => {},
        setSkillsRevision: () => {},
        setLog: (fn) => { log = fn(log); },
        applyTurnStream,
        finalizeTurnBubble,
        turnBubbleId,
        extendThreadRef: { current: null },
        normCron: (text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 400),
        pruneSet: () => {},
        setStatuses: () => {},
        setAllStatuses: () => {},
        setThinking: () => {},
        setTools: () => {},
        boundedRef: { current: null },
        resolveUserTargets: () => [],
        membersRef: { current: memberMap },
        finalizedTurnsRef: { current: finalized },
      });
      persistRoomState(log, {
        unread: unreadMap,
        members: [...memberMap.values()].map((m) => ({ profile: m.profile, name: m.name })),
      }, statePath);
    }
    if (onUpdate) {
      const activity = state && state.driver_status && Array.isArray(state.driver_status.member_activity)
        ? state.driver_status.member_activity
        : [];
      const statusPatch = {};
      for (const row of activity) {
        const member = memberMap.get(row.member_id);
        if (!member) continue;
        statusPatch[member.name] = String(row.status || 'running') === 'queued' ? 'queued…' : 'streaming…';
      }
      if (!activity.length) {
        for (const member of memberMap.values()) statusPatch[member.name] = 'ready';
      }
      onUpdate({ threadId, unread: unreadMap, statuses: statusPatch });
    }
    const hasPending = log.some((bubble) => bubble && bubble.done === false);
    const activity = state && state.driver_status && Array.isArray(state.driver_status.member_activity)
      ? state.driver_status.member_activity
      : [];
    if (!hasPending && activity.length === 0 && client.active && client.active.size === 0) stop();
  };

  poll();
  timer = setInterval(poll, POLL_MS);
  return { stop, flush: poll };
}
