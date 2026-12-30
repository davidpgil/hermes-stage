/**
 * Background thread poller for Hermes Stage.
 *
 * A thread switch rebuilds the active room driver. Without this module the old
 * thread's in-flight turn keeps running in the gateway but its events are never
 * applied, so the reply is lost when the user returns. This poller keeps the
 * old client alive and projects its events into that thread's own log. Reopening
 * adopts this client and the live log. The saved file seals a pending bubble as
 * interrupted, so it is not the source of truth while the client is alive.
 * Member rows are indexed by member_id or memberId.
 */
import { loadRoomSnapshot, persistRoomState, applyTurnStream, finalizeTurnBubble, turnBubbleId } from './stage-model.mjs';
import { applyRoomEvents } from './room-events.mjs';

const POLL_MS = 500;

function memberKey(member) {
  if (!member) return '';
  return String(member.member_id || member.memberId || '');
}

function indexMembers(members, clientMembers) {
  const map = new Map();
  const add = (member) => {
    const key = memberKey(member);
    if (!key || map.has(key)) return;
    map.set(key, member);
  };
  for (const member of Array.isArray(members) ? members : []) add(member);
  if (!map.size) {
    for (const member of Array.isArray(clientMembers) ? clientMembers : []) add(member);
  }
  return map;
}

/**
 * The saved room seals a pending bubble as interrupted. The detached log is the
 * live transcript: a bubble it still has open stays open, and a reply it already
 * finalized wins over the sealed copy.
 */
export function mergeDetachedTranscript(snapshotBubbles, detachedLog) {
  const detached = (Array.isArray(detachedLog) ? detachedLog : []).filter(Boolean);
  if (!detached.length) return Array.isArray(snapshotBubbles) ? snapshotBubbles.slice() : [];
  const seen = new Set();
  const out = [];
  for (const bubble of detached) {
    if (bubble.id) seen.add(bubble.id);
    out.push({ ...bubble });
  }
  for (const bubble of Array.isArray(snapshotBubbles) ? snapshotBubbles : []) {
    if (!bubble || (bubble.id && seen.has(bubble.id))) continue;
    out.push(bubble);
  }
  out.sort((a, b) => (Number(a && a.at) || 0) - (Number(b && b.at) || 0));
  return out;
}

/** Reopen a detached thread on its own client and live log. */
export function claimDetachedRoom(parked, snapshotBubbles) {
  if (!parked || !parked.client) {
    return {
      client: null,
      bubbles: Array.isArray(snapshotBubbles) ? snapshotBubbles.slice() : [],
      seen: null,
      finalized: null,
    };
  }
  return {
    client: parked.client,
    bubbles: mergeDetachedTranscript(snapshotBubbles, parked.log),
    seen: parked.seen || null,
    finalized: parked.finalized || null,
  };
}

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
  const memberMap = indexMembers(members, client && client.members);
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

  const takeSnapshot = () => ({
    client,
    log: log.map((bubble) => ({ ...bubble })),
    unread: { ...unreadMap },
    members: [...memberMap.values()],
    seen: new Set(seen),
    finalized: new Set(finalized),
  });

  poll();
  if (!stopped) timer = setInterval(poll, POLL_MS);
  return { stop, flush: poll, snapshot: takeSnapshot };
}
