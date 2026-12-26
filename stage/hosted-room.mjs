/**
 * Hosted-room React hook: gateway connection, member turns, presence, feed,
 * cron wakes, approvals, and the local room log.
 * Extracted verbatim from entry.mjs at v0.93.0.
 */
import React from 'react';
import { Worker } from 'node:worker_threads';
import { useStdout } from 'ink';
import { tryPaintStableStream } from './stream-paint.mjs';
import { normalizeEndpoint, makeGate, roomMode } from './capacity.mjs';
import { backoffDelay, isTerminalError, attemptAllowed } from './reconnect.mjs';
import { CronWatcher, DEFAULT_WATCH_HOLD_MS, DEFAULT_WATCH_LEAD_MS, DEFAULT_PENDING_GRACE_MS, pendingCronProfiles } from './cron-watch.mjs';
import { buildRoomMembers } from './room-members.mjs';
import { PluginRoom } from './plugin-room.mjs';
import { startProfileFeed, recoverRoomReply, readLeafMessages, readDelegationHistory, readWorkerMessages } from './profile-feed.mjs';
import { startKanbanMirror, kanbanDbPath, boardSummary, kanbanRoute, kanbanHistoryFor, KANBAN_MIRROR_MS } from './kanban-mirror.mjs';
import { stripPasteChips } from './paste.mjs';
import { initialPresence, wakeMember as wakePresence, isAwake, expireSleep, presenceStatus } from './presence.mjs';
import { probeProfileCapacities } from './profile-capacity.mjs';
import { connectRaw, abortSocket } from './gateway-client.mjs';
import { fetchProfileSettings, skinMapFromReady, skinForProfile, profileTimestamps } from './profile-settings.mjs';
import { loadRoomSnapshot, persistRoomState, appendRoomBubble, skinAgentName, skinPassAck, displayName, buildTheme, profileIcon, applyTurnStream, finalizeTurnBubble, turnBubbleId, resolveUserTargets, newId, escapeRe } from './stage-model.mjs';
import { dialogueFromBubbles } from './room-dialogue.mjs';
import { DEFAULT_HOME, MAX_STATE_MESSAGES, MAX_LIVE_MESSAGES, ROOM_ID, ROOM_STATE_PATH, PROMPT_LEDGER_LOG_PATH, FOLD_REQUEST_PATH, RESERVED_SLOTS, RECONNECT_MAX, STATUS_REFRESH_MS, PROFILE_FEED_STATE_PATH, PROFILE_FEED_MS, GROUP_CAP, GROUP_QUIET_MS } from './stage-config.mjs';
import { readRooms, roomDbPath, roomStatePathFor, roomLedgerPathFor, roomFoldPathFor, DEFAULT_ROOM_ID, threadIdFor, threadOwner, THREAD_KIND, threadsModel } from './room-registry.mjs';
import { resolveMentions } from './room-protocol.mjs';
import { writeGroup } from './group-write.mjs';
import { orderThreadsByRecency, bubbleSpeechAt, bubbleNotifyAt } from './rail.mjs';
import { needsAnimationTick } from './status.mjs';

// A cron report keeps its profile visible briefly after the report lands; the
// wake hold alone expires relative to the scheduler lead, not the report.
const CRON_REPORT_HOLD_MS = 120000;








































export function useTransientNotice(setNotice, defaultMs = 3000) {
  const timerRef = React.useRef(null);
  React.useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);
  return React.useCallback((text, ms = defaultMs) => {
    setNotice(text);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      setNotice((current) => (current === text ? '' : current));
    }, ms);
  }, [setNotice, defaultMs]);
}

/**
 * Read every thread's persisted unread counts and latest speech time so the
 * rail can float notifications from inactive threads in received order.
 */
function loadThreadMaps(profiles, basePath) {
  const unread = {};
  const lastAt = {};
  const unreadAt = {};
  for (const p of Array.isArray(profiles) ? profiles : []) {
    if (!p || !p.name) continue;
    const snap = loadRoomSnapshot(roomStatePathFor(threadIdFor(p.name), basePath));
    for (const [name, count] of Object.entries(snap.unread || {})) {
      if (count > 0) unread[name] = count;
    }
    for (const bubble of snap.bubbles || []) {
      const at = bubbleSpeechAt(bubble);
      if (at != null && (!lastAt[bubble.speaker] || at > lastAt[bubble.speaker])) lastAt[bubble.speaker] = at;
      const notify = bubbleNotifyAt(bubble);
      if (notify != null && (!unreadAt[bubble.speaker] || notify > unreadAt[bubble.speaker])) unreadAt[bubble.speaker] = notify;
    }
  }
  return { unread, lastAt, unreadAt };
}

export function useHostedRoom(viewRef, getActiveProfiles = null, roomId = ROOM_ID) {
  const resolvedThreadId = roomId && roomId !== DEFAULT_ROOM_ID ? roomId : threadIdFor('default');
  const statePath = roomStatePathFor(resolvedThreadId, ROOM_STATE_PATH);
  const initialSnapshotRef = React.useRef(null);
  if (initialSnapshotRef.current === null) initialSnapshotRef.current = loadRoomSnapshot(statePath);
  const [bubbles, setBubbles] = React.useState(() => initialSnapshotRef.current.bubbles);
  const bubblesRef = React.useRef(bubbles);
  const settledBubblesRef = React.useRef(bubbles);
  const { stdout } = useStdout();
  const stdoutRef = React.useRef(stdout);
  stdoutRef.current = stdout;
  const setLog = React.useCallback((updater, paint = false) => {
    const prev = bubblesRef.current;
    const next = typeof updater === 'function' ? updater(prev) : updater;
    const cap = MAX_STATE_MESSAGES > 0 ? MAX_STATE_MESSAGES : MAX_LIVE_MESSAGES;
    const trimmed = next.length > cap ? next.slice(-cap) : next;
    bubblesRef.current = trimmed;
    if (paint && tryPaintStableStream(stdoutRef.current, prev, trimmed)) return;
    settledBubblesRef.current = trimmed;
    setBubbles(trimmed);
  }, []);

  const [statuses, setStatuses] = React.useState({});
  const [notice, setNotice] = React.useState('');
  const [workerMarks, setWorkerMarks] = React.useState({});
  const [leavesByProfile, setLeavesByProfile] = React.useState({});
  const [historyByProfile, setHistoryByProfile] = React.useState({});
  const [workersByProfile, setWorkersByProfile] = React.useState({});
  const [delegatedByProfile, setDelegatedByProfile] = React.useState({});
  const flashNotice = useTransientNotice(setNotice);
  const [tick, setTick] = React.useState(0);
  const [online, setOnline] = React.useState(false);
  const [bootPhase, setBootPhase] = React.useState('ticket');
  const [approvals, setApprovals] = React.useState([]);
  const [runtimes, setRuntimes] = React.useState({});
  const [liveMetrics, setLiveMetrics] = React.useState({});
  const [unread, setUnread] = React.useState(() => initialSnapshotRef.current.unread || {});
  const [notifiedAt, setNotifiedAt] = React.useState({});
  const [threadMaps, setThreadMaps] = React.useState({ unread: {}, lastAt: {}, unreadAt: {} });
  const [queues, setQueues] = React.useState({});
  const [skillsRevision, setSkillsRevision] = React.useState(0);
  const [roster, setRoster] = React.useState([]);
  const [registryRooms, setRegistryRooms] = React.useState([]);
  const [theme, setTheme] = React.useState(null);
  const [tools, setTools] = React.useState({});
  const [thinking, setThinking] = React.useState({});
  const [focusName, setFocusName] = React.useState('');
  const [capacity, setCapacity] = React.useState({ mode: 'serial', slots: 1, ctx: 0 });
  const gatesRef = React.useRef(new Map());

  const membersRef = React.useRef(new Map());
  const profilesRef = React.useRef([]);
  const botsRef = React.useRef([]);
  const rosterRef = React.useRef([]);
  const clientRef = React.useRef(null);
  const wsRef = React.useRef(null);
  const timerRef = React.useRef(null);
  const skinRef = React.useRef({});
  const profileSkinsRef = React.useRef(new Map());
  const profileSettingsRef = React.useRef(new Map());
  const catalogPreloadRef = React.useRef(null);
  const [skinRevision, setSkinRevision] = React.useState(0);
  const defaultAgentRef = React.useRef('');
  const seenRef = React.useRef(new Set());
  const finalizedTurnsRef = React.useRef(new Set());
  const pruneSet = (set, limit = 2000) => {
    if (set.size <= limit) return;
    for (const value of set) {
      set.delete(value);
      if (set.size <= limit) break;
    }
  };
  const bootAtRef = React.useRef(Date.now());
  const boundedRef = React.useRef(null);
  const approvalsRef = React.useRef([]);
  approvalsRef.current = approvals;
  const statusesRef = React.useRef({});
  statusesRef.current = statuses;
  const focusNameRef = React.useRef('');
  focusNameRef.current = focusName;
  const unreadRef = React.useRef(unread);
  unreadRef.current = unread;
  const deadRef = React.useRef(false);
  const presenceRef = React.useRef({ awake: {}, holdUntil: {} });
  const cronSeenRef = React.useRef(new Set());
  const feedRef = React.useRef(null);
  const threadIdRef = React.useRef('');
  const swarmLoadWarnedRef = React.useRef(false);
  const lastActivityRef = React.useRef(Date.now());
  const extendThreadRef = React.useRef(null);
  const connRef = React.useRef(null);
  const builtThreadRef = React.useRef('');
  const [connEpoch, setConnEpoch] = React.useState(0);
  const [launchThreadId, setLaunchThreadId] = React.useState('');

  const normCron = React.useCallback((text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 400), []);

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
      return next;
    });
  }, []);

  const markAwake = React.useCallback((profile, { holdMs = 0 } = {}) => {
    if (!profile) return;
    const presence = presenceRef.current;
    const already = isAwake(presence, profile);
    const oldHold = presence.holdUntil[profile] || 0;
    if (already && holdMs === 0 && oldHold === 0) return;
    wakePresence(presence, profile, { holdMs });
    syncPresence();
  }, [syncPresence]);

  // A live skin.changed frame carries one profile's resolved skin. Recolour the
  // rail/bubble accent and member bubbles without rebuilding the room.
  const recolorProfiles = React.useCallback(() => {
    const skins = profileSkinsRef.current;
    const paletteFor = (profile) => buildTheme(skinForProfile(skins, profile, skinRef.current));
    botsRef.current = botsRef.current.map((bot) => {
      const p = paletteFor(bot.profile);
      return { ...bot, color: p.label, borderColor: p.bubbleBorder || p.border };
    });
    for (const [id, member] of membersRef.current) {
      const p = paletteFor(member.profile);
      membersRef.current.set(id, { ...member, color: p.label, borderColor: p.bubbleBorder || p.border });
    }
    setSkinRevision((n) => n + 1);
  }, []);

  // Warm the focused profile's slash catalog in the background so opening the
  // menu is instant. Debounced so cycling focus does not queue a catalog call
  // for every profile passed through.
  const preloadCatalog = React.useCallback((profile, delayMs = 300) => {
    if (!profile) return;
    if (catalogPreloadRef.current) clearTimeout(catalogPreloadRef.current);
    catalogPreloadRef.current = setTimeout(() => {
      catalogPreloadRef.current = null;
      void clientRef.current?.slashCatalog(profile).catch(() => {});
    }, Math.max(0, delayMs));
  }, []);

  // The 1 s tick drives spinners, streaming dots, the connecting blink, and
  // boot elapsed time. Run it only while one of those is visible; an idle room
  // re-renders on real state changes instead of once a second.
  const animateTick = needsAnimationTick({ online, bubbles, statuses, thinking });
  React.useEffect(() => {
    if (!animateTick) return undefined;
    const timer = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [animateTick]);

  // Persist when no turn is still streaming. A same-height token does not
  // change this state, and a mid-turn wrap must not rewrite the whole room.
  // Unread counts ride the same snapshot as the bubbles they refer to, so a
  // relaunch restores both together.
  React.useEffect(() => {
    if (Array.isArray(bubbles) && bubbles.some((b) => b && b.done === false)) return undefined;
    const t = setTimeout(() => {
      const client = clientRef.current;
      if (!client || typeof client.exportDialogueState !== 'function') return;
      if (client.roomId !== resolvedThreadId) return;
      persistRoomState(bubblesRef.current, { ...client.exportDialogueState(), unread: unreadRef.current }, statePath);
    }, 1000);
    return () => clearTimeout(t);
  }, [bubbles, unread, roomId, resolvedThreadId, statePath]);

  // A thread switch unmounts this room. Persist even if a turn is still
  // streaming, or the file keeps only later machine rows.
  React.useEffect(() => {
    return () => {
      const list = bubblesRef.current;
      if (!Array.isArray(list) || !list.length) return;
      const client = clientRef.current;
      const dialogue = client && typeof client.exportDialogueState === 'function'
        ? client.exportDialogueState()
        : {};
      persistRoomState(list, { ...dialogue, unread: unreadRef.current }, statePath);
    };
  }, [roomId, statePath]);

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
  }, [syncPresence]);

  React.useEffect(() => () => {
    deadRef.current = true;
    if (timerRef.current) clearInterval(timerRef.current);
    if (catalogPreloadRef.current) clearTimeout(catalogPreloadRef.current);
    abortSocket(wsRef.current);
  }, []);

  const memberFor = React.useCallback((memberId) => membersRef.current.get(memberId) || null, []);

  const machineBubble = React.useCallback((text, eventId, at) => ({
    id: `ev-${eventId}`,
    speaker: '',
    color: 'gray',
    text: String(text),
    done: true,
    at: at || Date.now(),
    role: 'bot',
    icon: '',
    auto: true,
    machine: true,
    parts: [{ kind: 'text', text: String(text) }],
    asksPeer: false,
  }), []);

  const mentionsAny = React.useCallback((text, selfName) => {
    const raw = String(text);
    for (const m of membersRef.current.values()) {
      if (m.name === selfName) continue;
      const short = m.name.split(' · ')[0];
      if (new RegExp(`@(${escapeRe(short)}|${escapeRe(m.profile)})\\b`, 'i').test(raw)) return true;
    }
    return false;
  }, []);

  const applyEvents = React.useCallback((events) => {
    const ops = [];
    const toolOps = [];
    const statusPatch = {};
    const thinkPatch = {};
    const appendBubble = (bubble) => ops.push({ kind: 'append', bubble });
    for (const ev of events) {
      if (!ev || !ev.event_id || seenRef.current.has(ev.event_id)) continue;
      seenRef.current.add(ev.event_id);
      pruneSet(seenRef.current);
      const at = ev.created_at ? ev.created_at * 1000 : Date.now();
      if (at > bootAtRef.current && (ev.kind === 'message.user' || ev.kind === 'message.member')) {
        lastActivityRef.current = Date.now();
      }
      const payload = ev.payload || {};
      if (ev.kind === 'message.user') {
        const text = String(payload.text || '');
        const display = String(payload.display_text || text);
        const pastes = Array.isArray(payload.pastes) && payload.pastes.length
          ? payload.pastes.map((p) => ({ label: String(p.label), text: String(p.text) }))
          : null;
        const actor = ev.actor || {};
        const actorId = String(actor.id || '');
        const scheduled = actor.kind === 'user'
          && (actorId.startsWith('cron:') || actorId.startsWith('cron-notice:'));
        if (scheduled) {
          // A gateway-delivered cron post: a scheduler-authored message.user.
          // Render it as a machine row with the job tag, and remember the text so
          // the state.db feed does not mirror the same report twice.
          const job = String(actor.display_name || actorId.replace(/^cron(-notice)?:/, ''));
          const key = normCron(text);
          if (!cronSeenRef.current.has(key)) {
            cronSeenRef.current.add(key);
            pruneSet(cronSeenRef.current);
            appendBubble(machineBubble(`⚙ cron · ${job} · ${text}`, ev.event_id, at));
          }
          continue;
        }
        const targets = Array.isArray(payload.targets)
          ? payload.targets.filter((p) => typeof p === 'string' && p)
          : resolveUserTargets(text, [...membersRef.current.values()]);
        // Only new messages wake cold members; replaying the log must not.
        if (at > bootAtRef.current) {
          for (const m of membersRef.current.values()) {
            if (targets.includes(m.name)) markAwake(m.profile);
          }
        }
        appendBubble({
          id: `ev-${ev.event_id}`, speaker: 'You', color: 'gray', text: display,
          done: true, at, role: 'user', targets, queued: false, pastes,
        });
        continue;
      }
      if (ev.kind === 'message.member') {
        const m = memberFor(payload.member_id);
        if (!m) continue;
        const text = String(payload.text || '');
        const parts = Array.isArray(payload.parts) ? payload.parts : null;
        const structured = parts && parts.length;
        if (!text.trim() && !structured && payload.passed !== true) continue;
        const finalPayload = {
          ...payload,
          text,
          parts: structured ? parts : (text ? [{ kind: 'text', text }] : []),
        };
        if (payload.turn_id) {
          if (finalizedTurnsRef.current.has(payload.turn_id)) continue;
          finalizedTurnsRef.current.add(payload.turn_id);
          pruneSet(finalizedTurnsRef.current);
          ops.push({ kind: 'finalize', turnId: payload.turn_id, member: m, at, payload: finalPayload });
        } else {
          appendBubble({
            id: `ev-${ev.event_id}`, speaker: m.name, color: m.color, borderColor: m.borderColor,
            text: payload.passed ? '(pass)' : text, done: true, at, role: 'bot', icon: '',
            timestamps: m.timestamps,
            parts: finalPayload.parts, asksPeer: payload.asks_peer === true || mentionsAny(text, m.name),
            peerTargets: Array.isArray(payload.peer_targets) ? payload.peer_targets : [],
            peerNames: Array.isArray(payload.peer_names) ? payload.peer_names : [],
            interrupted: payload.interrupted === true,
            passed: payload.passed === true,
            auto: false,
          });
        }
        statusPatch[m.name] = 'streaming…';
        thinkPatch[m.name] = true;
        toolOps.push({ kind: 'clear', memberName: m.name });
        // A member reply that cites a peer pulls the peer into the thread
        // (cap GROUP_CAP), so the peer answers in the same shared transcript.
        const cited = Array.isArray(payload.peer_targets)
          ? payload.peer_targets.filter((p) => typeof p === 'string' && p)
          : [];
        if (cited.length) void extendThreadRef.current?.(cited);
        if (at > bootAtRef.current) {
          markAwake(m.profile);
          if (viewRef.current !== m.name && payload.passed !== true) {
            setUnread((prev) => ({ ...prev, [m.name]: (prev[m.name] || 0) + 1 }));
            setNotifiedAt((prev) => ({ ...prev, [m.name]: at }));
          }
        }
        continue;
      }
      if (ev.kind === 'review.summary') {
        const m = memberFor(payload.member_id);
        const text = String(payload.text || '').trim();
        if (!text) continue;
        appendBubble({
          id: `ev-${ev.event_id}`,
          speaker: m ? m.name : '',
          color: 'gray',
          text,
          done: true,
          at,
          role: 'bot',
          icon: '',
          auto: true,
          machine: true,
          parts: [{ kind: 'text', text }],
          asksPeer: false,
          tag: 'review',
        });
        if (m) {
          if (at > bootAtRef.current) {
            markAwake(m.profile);
            if (viewRef.current !== m.name) {
              setUnread((prev) => ({ ...prev, [m.name]: (prev[m.name] || 0) + 1 }));
              setNotifiedAt((prev) => ({ ...prev, [m.name]: at }));
            }
          }
        }
        continue;
      }
      if (ev.kind === 'skills.changed') {
        setSkillsRevision((n) => n + 1);
        continue;
      }
      if (ev.kind === 'command.output') {
        const m = memberFor(payload.member_id);
        if (!m) continue;
        const text = String(payload.output || '').trim();
        const command = String(payload.command || '').trim();
        const tag = `⚡ /${command.split(/\s+/)[0] || 'command'}`;
        appendBubble({
          ...machineBubble(text || `✓ /${command} done`, ev.event_id, at),
          speaker: m.name,
          tag,
        });
        continue;
      }
      if (ev.kind === 'turn.stream') {
        const m = memberFor(payload.member_id);
        if (!m || payload.turn_id == null || !payload.type) continue;
        const streamPayload = payload.payload || payload;
        ops.push({
          kind: 'stream', turnId: payload.turn_id, member: m, at,
          type: payload.type, payload: streamPayload,
        });
        if (payload.type === 'tool.start') {
          toolOps.push({
            kind: 'start',
            memberName: m.name,
            tool: {
              name: streamPayload.name || 'tool',
              context: streamPayload.context || '',
              startedAt: at,
              started_at: at,
            },
          });
        } else if (payload.type === 'tool.complete') {
          toolOps.push({ kind: 'clear', memberName: m.name });
        }
        statusPatch[m.name] = 'streaming…';
        thinkPatch[m.name] = true;
        if (at > bootAtRef.current) markAwake(m.profile);
        continue;
      }
      if (ev.kind === 'turn.started') {
        const m = memberFor(payload.member_id);
        if (m) {
          statusPatch[m.name] = 'streaming…';
          thinkPatch[m.name] = true;
          if (at > bootAtRef.current) markAwake(m.profile);
          if (payload.turn_id != null) {
            ops.push({
              kind: 'stream', turnId: payload.turn_id, member: m, at,
              type: 'message.start', payload: {},
            });
          }
        }
        continue;
      }
      if (ev.kind === 'turn.settled') {
        const m = memberFor(payload.member_id);
        if (m) {
          statusPatch[m.name] = payload.status === 'queued' ? 'queued…' : 'ready';
          thinkPatch[m.name] = false;
          toolOps.push({ kind: 'clear', memberName: m.name });
        }
        continue;
      }
      if (ev.kind === 'turn.failed') {
        const m = memberFor(payload.member_id);
        if (payload.turn_id) { finalizedTurnsRef.current.add(payload.turn_id); pruneSet(finalizedTurnsRef.current); }
        if (payload.turn_id != null) ops.push({ kind: 'dropTurn', turnId: payload.turn_id });
        appendBubble({
          ...machineBubble(
            `⚠ ${m ? m.name : 'member'}: ${payload.error || 'turn failed'}${payload.retryable === true && m ? ' - click to retry' : ''}`,
            ev.event_id,
            at,
          ),
          retryProfile: payload.retryable === true && m ? m.profile : '',
        });
        if (m) { statusPatch[m.name] = 'error'; thinkPatch[m.name] = false; toolOps.push({ kind: 'clear', memberName: m.name }); }
        continue;
      }
      if (ev.kind === 'turn.cancelled') {
        const m = memberFor(payload.member_id);
        if (payload.turn_id) { finalizedTurnsRef.current.add(payload.turn_id); pruneSet(finalizedTurnsRef.current); }
        if (payload.turn_id != null) ops.push({ kind: 'dropTurn', turnId: payload.turn_id });
        appendBubble(machineBubble(`⏹ ${m ? m.name : 'member'}: cancelled — ${payload.reason || 'stopped'}`, ev.event_id, at));
        if (m) { statusPatch[m.name] = 'ready'; thinkPatch[m.name] = false; toolOps.push({ kind: 'clear', memberName: m.name }); }
        continue;
      }
      if (ev.kind === 'turn.deferred') {
        const m = memberFor(payload.member_id);
        appendBubble(machineBubble(`⏸ ${m ? m.name : 'member'}: deferred — ${payload.reason || 'waiting'}`, ev.event_id, at));
        if (m) { statusPatch[m.name] = 'ready'; thinkPatch[m.name] = false; toolOps.push({ kind: 'clear', memberName: m.name }); }
        continue;
      }
      if (ev.kind === 'room.activity') {
        const status = String(payload.status || '');
        if (status === 'bounded') {
          boundedRef.current = payload.discussion_event_id || null;
          appendBubble(machineBubble(`⏸ room paused after ${payload.reason_code || 'the reply budget'} — /continue to resume`, ev.event_id, at));
        }
        continue;
      }
      if (ev.kind === 'member.unavailable') {
        const detail = payload.error || 'members could not be woken';
        const code = payload.reason_code ? ` (${payload.reason_code})` : '';
        appendBubble(machineBubble(`⚠ ${detail}${code}`, ev.event_id, at));
        continue;
      }
      if (ev.kind === 'room.stop_requested') {
        appendBubble(machineBubble('⏹ stop requested', ev.event_id, at));
      }
    }
    if (ops.length) {
      const paint = ops.every((op) => op.kind === 'stream'
        && (op.type === 'message.delta' || op.type === 'message.interim'));
      setLog((prev) => ops.reduce((log, op) => {
        if (op.kind === 'append') {
          if (log.some((b) => b.id === op.bubble.id)) return log;
          return [...log, op.bubble];
        }
        if (op.kind === 'stream') return applyTurnStream(log, op);
        if (op.kind === 'finalize') return finalizeTurnBubble(log, op);
        if (op.kind === 'dropTurn') {
          const id = turnBubbleId(op.turnId);
          if (!log.some((b) => b.id === id)) return log;
          return log.filter((b) => b.id !== id);
        }
        return log;
      }, prev), paint);
    }
    if (Object.keys(statusPatch).length) {
      setStatuses((prev) => {
        const same = Object.keys(statusPatch).every((key) => prev[key] === statusPatch[key]);
        return same ? prev : { ...prev, ...statusPatch };
      });
    }
    if (Object.keys(thinkPatch).length) {
      setThinking((prev) => {
        const same = Object.keys(thinkPatch).every((key) => prev[key] === thinkPatch[key]);
        return same ? prev : { ...prev, ...thinkPatch };
      });
    }
    if (toolOps.length) {
      setTools((prev) => {
        const next = { ...prev };
        for (const op of toolOps) {
          if (op.kind === 'clear') {
            delete next[op.memberName];
            continue;
          }
          const current = next[op.memberName] && next[op.memberName].active
            ? next[op.memberName].active
            : {};
          next[op.memberName] = {
            active: { ...current, [op.tool.name]: op.tool },
          };
        }
        return next;
      });
    }
  }, [memberFor, machineBubble, mentionsAny, setLog, viewRef, markAwake, normCron]);

  const applyState = React.useCallback((state) => {
    if (!state || !state.driver_status) return;
    const driver = state.driver_status;
    const activity = Array.isArray(driver.member_activity) ? driver.member_activity : [];
    const nextStatuses = {};
    const nextThinking = {};
    const nextTools = {};
    const nextMetrics = {};
    const nextQueues = {};
    for (const row of activity) {
      const m = memberFor(row.member_id);
      if (!m) continue;
      const rowStatus = String(row.status || 'running');
      if (rowStatus === 'queued') {
        nextStatuses[m.name] = 'queued…';
        nextThinking[m.name] = false;
        nextQueues[m.name] = (nextQueues[m.name] || 0) + 1;
      } else if (rowStatus === 'stopping') {
        nextStatuses[m.name] = 'stopping…';
        nextThinking[m.name] = false;
      } else {
        nextStatuses[m.name] = 'streaming…';
        nextThinking[m.name] = true;
      }
      markAwake(m.profile);
      if (row.tool) nextTools[m.name] = { name: row.tool, started_at: (row.progress_at || Date.now() / 1000) * 1000 };
      nextMetrics[m.name] = { startedAt: (row.started_at || Date.now() / 1000) * 1000, chars: 0, tps: 0 };
    }
    for (const b of botsRef.current) {
      if (nextStatuses[b.name]) continue;
      nextStatuses[b.name] = isAwake(presenceRef.current, b.profile) ? 'ready' : 'not-ready';
    }
    setStatuses(nextStatuses);
    setThinking(nextThinking);
    setTools(nextTools);
    setQueues(nextQueues);
    setLiveMetrics(nextMetrics);

    if (state.runtime_by_profile && typeof state.runtime_by_profile === 'object') {
      setRuntimes((prev) => {
        const next = { ...prev };
        for (const b of botsRef.current) {
          const info = state.runtime_by_profile[b.profile];
          if (!info) continue;
          const current = next[b.name] || {};
          const merged = { ...current, ...info };
          if (info.usage && typeof info.usage === 'object') {
            merged.usage = { ...(current.usage || {}), ...info.usage };
          }
          next[b.name] = merged;
        }
        return next;
      });
    }

    const actions = Array.isArray(driver.pending_actions) ? driver.pending_actions : [];
    const cards = actions.filter((a) => a && a.kind === 'approval' && a.request_id).map((a) => {
      const m = memberFor(a.member_id);
      const info = a.approval || {};
      if (m) markAwake(m.profile);
      return {
        request_id: a.request_id,
        bot: { name: m ? m.name : String(a.member_id || 'member') },
        tool_name: info.tool_name || info.tool || '',
        command: info.command || info.description || '',
        choices: Array.isArray(info.choices) && info.choices.length ? info.choices : ['once', 'deny'],
        action: a,
      };
    });
    setApprovals(cards);
  }, [memberFor, markAwake]);

  const rosterKey = roster.map((r) => r.profile).join('|');

  // Keep the rail's cross-thread notification map current: the active thread's
  // live unread counts and speech times replace its persisted entries.
  React.useEffect(() => {
    const names = (roster || []).map((r) => r.name).filter(Boolean);
    setThreadMaps((prev) => {
      const nextUnread = { ...prev.unread };
      for (const name of names) delete nextUnread[name];
      for (const [name, count] of Object.entries(unread || {})) {
        if (count > 0) nextUnread[name] = count;
      }
      return { ...prev, unread: nextUnread };
    });
  }, [unread, roster]);

  React.useEffect(() => {
    const names = (roster || []).map((r) => r.name).filter(Boolean);
    setThreadMaps((prev) => {
      const nextLast = { ...prev.lastAt };
      const nextUnreadAt = { ...prev.unreadAt };
      for (const name of names) {
        delete nextLast[name];
        delete nextUnreadAt[name];
      }
      for (const bubble of bubbles || []) {
        const at = bubbleSpeechAt(bubble);
        if (at != null && (!nextLast[bubble.speaker] || at > nextLast[bubble.speaker])) nextLast[bubble.speaker] = at;
        const notify = bubbleNotifyAt(bubble);
        if (notify != null && (!nextUnreadAt[bubble.speaker] || notify > nextUnreadAt[bubble.speaker])) nextUnreadAt[bubble.speaker] = notify;
      }
      return { ...prev, lastAt: nextLast, unreadAt: nextUnreadAt };
    });
  }, [bubbles, roster]);

  const addFeedBubble = React.useCallback((bubble) => {
    const row = rosterRef.current.find((r) => r.name === bubble.speaker);
    const stamped = row
      ? { ...bubble, timestamps: profileTimestamps(profileSettingsRef.current.get(row.profile)) }
      : bubble;
    setLog((prev) => (prev.some((b) => b.id === stamped.id) ? prev : [...prev, stamped]));
  }, [setLog]);

  const markFeedUnread = React.useCallback((name) => {
    if (!name || viewRef.current === name) return;
    setUnread((prev) => ({ ...prev, [name]: (prev[name] || 0) + 1 }));
    setNotifiedAt((prev) => ({ ...prev, [name]: Date.now() }));
  }, [viewRef, setUnread]);

  // Restore the profile-side layers the hosted room does not carry: public Bot
  // Chat speech, cron reports, and background-process / delegation notifications.
  React.useEffect(() => {
    if (!rosterKey) return;
    const feed = startProfileFeed({
      roster,
      addBubble: addFeedBubble,
      markUnread: markFeedUnread,
      onError: (profile, err) => setNotice(`${profile}: profile feed — ${err.message}`),
      statePath: PROFILE_FEED_STATE_PATH,
      intervalMs: PROFILE_FEED_MS,
      activeProfiles: getActiveProfiles,
      shouldAdd: (bubble) => {
        if (!bubble.tag || !bubble.tag.startsWith('⚙ cron')) return true;
        const key = normCron(bubble.text);
        if (cronSeenRef.current.has(key)) return false;
        cronSeenRef.current.add(key);
        pruneSet(cronSeenRef.current);
        const row = rosterRef.current.find((r) => r.name === bubble.speaker);
        if (row) markAwake(row.profile, { holdMs: CRON_REPORT_HOLD_MS });
        return true;
      },
    });
    feedRef.current = feed;
    return () => { feed.stop(); feedRef.current = null; };
  }, [rosterKey, addFeedBubble, markFeedUnread, setNotice, markAwake, normCron, getActiveProfiles]);

  // Read-only Kanban board mirror: new task_events land as dim machine rows,
  // the same way cron reports are mirrored. The plugin never writes the board;
  // card creation and progress go through the kanban_* tools or the CLI.
  React.useEffect(() => {
    if (!rosterKey) return;
    const dbPath = kanbanDbPath(DEFAULT_HOME);
    if (!dbPath) return;
    const mirror = startKanbanMirror({
      dbPath,
      roster: rosterRef.current,
      addBubble: (bubble, event) => {
        const dests = kanbanRoute(event, { activeThread: threadIdRef.current });
        for (const dest of dests) {
          if (dest === threadIdRef.current) addFeedBubble(bubble);
          else appendRoomBubble(bubble, roomStatePathFor(dest, ROOM_STATE_PATH));
        }
      },
      intervalMs: KANBAN_MIRROR_MS,
      tenant: '',
      onError: (err) => setNotice(`kanban mirror: ${err.message}`),
    });
    return () => mirror.stop();
  }, [rosterKey, addFeedBubble, setNotice]);

  React.useEffect(() => {
    const dbPath = kanbanDbPath(DEFAULT_HOME);
    if (!dbPath) return undefined;
    const worker = new Worker(new URL('./feed-worker.mjs', import.meta.url));
    let cancelled = false;
    const poll = () => {
      if (cancelled) return;
      worker.postMessage({
        kanbanDb: dbPath,
        profiles: profilesRef.current.map((p) => ({ name: p.name, path: p.path })),
      });
    };
    worker.on('message', (result) => {
      if (cancelled) return;
      if (result && result.error) {
        setNotice(`feed: ${result.error}`);
        return;
      }
      const roster = rosterRef.current || [];
      const next = {};
      for (const [key, kind] of Object.entries(result.workerMarks || {})) {
        next[key] = kind;
        const row = roster.find((r) => (
          r.profile === key || String(r.profile || '').toLowerCase() === String(key).toLowerCase()
        ));
        if (row) {
          next[row.profile] = kind;
          next[row.name] = kind;
          markAwake(row.profile, { holdMs: 120000 });
        }
      }
      const delegatorMarks = {};
      for (const [name, leaves] of Object.entries(result.leaves || {})) {
        if (leaves.length) delegatorMarks[name] = 'delegator';
      }
      setWorkerMarks({ ...next, ...delegatorMarks });
      setLeavesByProfile(result.leaves || {});
      setHistoryByProfile(result.history || {});
      setWorkersByProfile(result.workers || {});
      setDelegatedByProfile(result.delegated || {});
      if (!swarmLoadWarnedRef.current && result.namedRunning > 0) {
        swarmLoadWarnedRef.current = true;
        setNotice('Kanban workers are running on this gateway. Keep one Stage process; do not edit their tree.');
      }
    });
    worker.on('error', (e) => {
      if (!cancelled) setNotice(`feed worker: ${e.message}`);
    });
    poll();
    const timer = setInterval(poll, KANBAN_MIRROR_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
      worker.terminate();
    };
  }, [markAwake]);

  // Due cron jobs wake their profile for the old hold window, then it sleeps again.
  React.useEffect(() => {
    if (!rosterKey) return;
    const profiles = rosterRef.current
      .filter((r) => !r.isDefault && r.home)
      .map((r) => ({ name: r.profile, home: r.home }));
    if (!profiles.length) return;
    const watcher = new CronWatcher({
      profiles,
      onWake: async (profile) => {
        // Hold through the scheduler lead plus the job window, then poll the
        // profile feed immediately so the wake and its report are not separated
        // by a feed interval.
        markAwake(profile.name, { holdMs: DEFAULT_WATCH_HOLD_MS + DEFAULT_WATCH_LEAD_MS });
        feedRef.current?.poll?.(profile.name);
      },
      onError: (err) => setNotice(`cron watch: ${err.message}`),
    });
    watcher.start();
    return () => watcher.stop();
  }, [rosterKey, markAwake, setNotice]);

  // Keep a cron-woken profile awake while its job is still outstanding. A long
  // job or a report that lands after the fixed hold would otherwise lose its
  // feed poll; the pending window extends the hold until the cron store advances
  // or the bounded late window expires.
  React.useEffect(() => {
    if (!rosterKey) return;
    const timer = setInterval(() => {
      const profiles = rosterRef.current
        .filter((r) => !r.isDefault && r.home)
        .map((r) => ({ name: r.profile, home: r.home }));
      for (const item of pendingCronProfiles(profiles, Date.now())) {
        markAwake(item.name, { holdMs: DEFAULT_PENDING_GRACE_MS });
      }
    }, 10000);
    return () => clearInterval(timer);
  }, [rosterKey, markAwake]);

  const normalizeMentions = React.useCallback((text) => {
    let body = String(text);
    for (const m of membersRef.current.values()) {
      const short = m.name.split(' · ')[0];
      const rx = new RegExp(`@(${escapeRe(short)}|${escapeRe(m.profile)})\\b`, 'gi');
      body = body.replace(rx, `@${m.profile}`);
    }
    return body;
  }, []);

  /**
   * Rebuild the active thread's roster, bots, and member map from a profile
   * list. Used when a mention pulls a profile into the thread or a group
   * dissolves and its members return to their own threads.
   */
  const applyThreadMembers = React.useCallback((profiles) => {
    const rows = profilesRef.current;
    const byName = new Map(rows.map((p) => [p.name, p]));
    const memberMap = new Map();
    const roster = [];
    const bots = [];
    const statuses = {};
    const runtimes = {};
    for (const profile of profiles) {
      const p = byName.get(profile);
      if (!p) continue;
      const skin = skinForProfile(profileSkinsRef.current, p.name, skinRef.current);
      const palette = buildTheme(skin);
      const name = displayName(p, skin, defaultAgentRef.current);
      const timestamps = profileTimestamps(profileSettingsRef.current.get(p.name));
      const icon = p.is_default ? profileIcon(p, skin) : '';
      memberMap.set(`m-${p.name}`, {
        memberId: `m-${p.name}`, profile: p.name, handle: p.name, name,
        color: palette.label, borderColor: palette.bubbleBorder || palette.border,
        icon, timestamps, passAck: skinPassAck(skin) || '*nods*',
      });
      roster.push({
        profile: p.name, name, isDefault: !!p.is_default, icon, connected: false,
        model: p.model || '', home: p.path || '', timestamps,
      });
      bots.push({
        name, profile: p.name, color: palette.label, borderColor: palette.bubbleBorder || palette.border,
        icon, primary: !!p.is_default, modelHint: p.model || '', timestamps,
        home: p.path || '', endpoint: '', offline: false, placeholder: false,
      });
      statuses[name] = 'not-ready';
      runtimes[name] = { model: p.model || '' };
    }
    membersRef.current = memberMap;
    rosterRef.current = roster;
    botsRef.current = bots;
    setRoster(roster);
    setStatuses((prev) => {
      const next = {};
      for (const row of roster) next[row.name] = prev[row.name] || statuses[row.name];
      return next;
    });
    setRuntimes((prev) => {
      const next = {};
      for (const row of roster) next[row.name] = prev[row.name] || runtimes[row.name];
      return next;
    });
  }, []);

  /**
   * A mention edge pulls profiles into the active thread (cap GROUP_CAP). The
   * thread id stays the owner's solo id, so the shared transcript and the
   * board tenant do not change; the registry row records the membership.
   */
  const extendThread = React.useCallback(async (profiles) => {
    const client = clientRef.current;
    if (!client) return [];
    const current = [...membersRef.current.values()].map((m) => m.profile);
    const wanted = [];
    for (const profile of profiles) {
      if (!profile || current.includes(profile) || wanted.includes(profile)) continue;
      wanted.push(profile);
    }
    const room = Math.max(0, GROUP_CAP - current.length);
    const added = wanted.slice(0, room);
    if (!added.length) return [];
    const next = [...current, ...added];
    const rows = profilesRef.current;
    const byName = new Map(rows.map((p) => [p.name, p]));
    const members = added.map((profile) => {
      const p = byName.get(profile);
      if (!p) return null;
      const skin = skinForProfile(profileSkinsRef.current, p.name, skinRef.current);
      return {
        member_id: `m-${p.name}`, profile: p.name, handle: p.name,
        display_name: displayName(p, skin, defaultAgentRef.current),
        passAck: skinPassAck(skin) || '*nods*',
      };
    }).filter(Boolean);
    for (const member of members) client.addMember(member);
    const threadId = threadIdRef.current;
    const names = next.map((profile) => {
      const p = byName.get(profile);
      return p ? displayName(p, skinForProfile(profileSkinsRef.current, p.name, skinRef.current), defaultAgentRef.current) : profile;
    });
    void writeGroup(DEFAULT_HOME, 'upsert', {
      id: threadId, name: names.join(', '), members: next, status: 'active', updated_at: Date.now(),
    }).then(() => setRegistryRooms(readRooms(roomDbPath(DEFAULT_HOME))))
      .catch((e) => setNotice(`group registry: ${e.message}`));
    applyThreadMembers(next);
    lastActivityRef.current = Date.now();
    return added;
  }, [applyThreadMembers]);

  extendThreadRef.current = extendThread;

  /** Quiet group: archive the thread and return the joined members to their own threads. */
  const dissolveThread = React.useCallback(async () => {
    const client = clientRef.current;
    const threadId = threadIdRef.current;
    const current = [...membersRef.current.values()].map((m) => m.profile);
    if (current.length <= 1) return;
    const owner = threadOwner(threadId);
    const keep = owner && current.includes(owner) ? owner : current[0];
    const leaving = current.filter((profile) => profile !== keep);
    for (const profile of leaving) client?.removeMember(profile);
    void writeGroup(DEFAULT_HOME, 'archive', { id: threadId, updated_at: Date.now() })
      .then(() => setRegistryRooms(readRooms(roomDbPath(DEFAULT_HOME))))
      .catch((e) => setNotice(`group registry: ${e.message}`));
    applyThreadMembers([keep]);
    lastActivityRef.current = Date.now();
  }, [applyThreadMembers]);

  React.useEffect(() => {
    const timer = setInterval(() => {
      const current = [...membersRef.current.values()].map((m) => m.profile);
      if (current.length <= 1) return;
      if (Date.now() - lastActivityRef.current < GROUP_QUIET_MS) return;
      void dissolveThread();
    }, 30000);
    return () => clearInterval(timer);
  }, [dissolveThread]);

  const submit = React.useCallback(async (text, defaultTarget, opts = {}) => {
    const client = clientRef.current;
    if (!client) { setNotice('hosted room: not connected'); return false; }
    const trimmed = String(text || '').trim();
    if (!trimmed) return false;
    if (trimmed === '/stop') {
      try {
        await client.stop(newId('stop'));
        setNotice('stop requested');
        return true;
      } catch (e) {
        setNotice(`stop: ${e.message}`);
        return false;
      }
    }
    if (trimmed === '/continue') {
      if (!boundedRef.current) { setNotice('room is not paused'); return false; }
      try {
        const result = await client.continueDiscussion(boundedRef.current);
        if (!result || !result.resumed) {
          setNotice('discussion is not paused');
          return false;
        }
        boundedRef.current = null;
        setNotice('continued');
        return true;
      } catch (e) {
        setNotice(`continue: ${e.message}`);
        return false;
      }
    }
    let body = normalizeMentions(trimmed);
    let display = opts.displayText != null
      ? String(opts.displayText).trim()
      : body;
    let routeText = opts.routeText != null
      ? stripPasteChips(String(opts.routeText))
      : stripPasteChips(display);
    routeText = normalizeMentions(routeText).replace(/\s+/g, ' ').trim();
    if (defaultTarget) {
      const target = [...membersRef.current.values()].find(
        (m) => m.name === defaultTarget || m.profile === defaultTarget);
      if (target && !new RegExp(`@${escapeRe(target.profile)}\\b`, 'i').test(body)) {
        body = `@${target.profile} ${body}`;
        display = `@${target.profile} ${display}`;
        routeText = `@${target.profile} ${routeText}`.trim();
      }
    }
    // A mention of a profile outside this thread pulls it into the thread
    // before the message lands, so the shared transcript carries the message
    // and the mentioned profile answers in it.
    const allMembers = profilesRef.current.map((p) => ({
      profile: p.name, handle: p.name, display_name: p.display_name || p.name,
    }));
    const mentioned = resolveMentions(routeText, allMembers);
    const currentProfiles = [...membersRef.current.values()].map((m) => m.profile);
    const outside = mentioned.filter((p) => !currentProfiles.includes(p));
    if (outside.length && currentProfiles.length + outside.length >= 2) {
      await extendThread(outside);
    }
    try {
      const result = await client.send(body, {
        threadId: newId('thread'),
        eventId: newId('u'),
        displayText: display,
        pastes: opts.pastes,
        routeText,
      });
      if (result && result.event) applyEvents([result.event]);
      lastActivityRef.current = Date.now();
      return true;
    } catch (e) {
      setNotice(`send: ${e.message}`);
      return false;
    }
  }, [applyEvents, normalizeMentions]);

  const loadSkillCatalog = React.useCallback(async (profile) => {
    const client = clientRef.current;
    if (!client) throw new Error('hosted room: not connected');
    return client.slashCatalog(profile);
  }, []);

  const peekSkillCatalog = React.useCallback((profile) => {
    const client = clientRef.current;
    if (!client || typeof client.peekSlashCatalog !== 'function') return null;
    return client.peekSlashCatalog(profile);
  }, []);

  const submitSkill = React.useCallback(async (profile, command, display) => {
    const client = clientRef.current;
    if (!client) { setNotice('hosted room: not connected'); return false; }
    try {
      const result = await client.submitSkill(profile, command, display);
      if (result && result.event) applyEvents([result.event]);
      if (result && result.prefill) return result;
      if (result && result.skill) {
        setNotice(`skill loaded: ${result.skill.name || command}`);
      } else if (result && result.output) {
        setNotice(String(result.output).split('\n')[0].slice(0, 200));
      }
      return result || true;
    } catch (e) {
      setNotice(`skill: ${e.message}`);
      return false;
    }
  }, [applyEvents]);

  const runStockCommand = React.useCallback(async (profile, stock) => {
    const client = clientRef.current;
    if (!client) { setNotice('hosted room: not connected'); return false; }
    try {
      const result = await client.runStockCommand(profile, stock);
      if (result && result.event) applyEvents([result.event]);
      if (result && result.timestamps !== undefined && result.profile) {
        const prev = profileSettingsRef.current.get(result.profile) || {};
        profileSettingsRef.current.set(result.profile, { ...prev, timestamps: result.timestamps });
        setLog((rows) => rows.map((bubble) => (
          bubble && bubble.profile === result.profile
            ? { ...bubble, timestamps: result.timestamps }
            : bubble
        )));
      }
      if (result && result.output) {
        setNotice(String(result.output).split('\n')[0].slice(0, 200));
      }
      return result || true;
    } catch (e) {
      setNotice(`command: ${e.message}`);
      return false;
    }
  }, [applyEvents]);

  const completePath = React.useCallback(async (profile, word) => {
    const client = clientRef.current;
    if (!client || typeof client.completePath !== 'function') return [];
    return client.completePath(profile, word);
  }, []);

  const hasFailedSubmit = React.useCallback((profile) => {
    const client = clientRef.current;
    return Boolean(client && typeof client.hasFailedSubmit === 'function' && client.hasFailedSubmit(profile));
  }, []);

  const retryFailedSubmit = React.useCallback(async (profile) => {
    const client = clientRef.current;
    if (!client || typeof client.retryFailedSubmit !== 'function') {
      return { ok: false, error: 'hosted room: not connected' };
    }
    try {
      return await client.retryFailedSubmit(profile);
    } catch (err) {
      setNotice(`retry: ${err.message}`);
      return { ok: false, error: err.message };
    }
  }, []);

  const attachClipboardImage = React.useCallback(async (profile) => {
    const client = clientRef.current;
    if (!client) throw new Error('hosted room: not connected');
    return client.attachClipboardImage(profile);
  }, []);

  const attachImage = React.useCallback(async (profile, path) => {
    const client = clientRef.current;
    if (!client) throw new Error('hosted room: not connected');
    return client.attachImage(profile, path);
  }, []);

  const redirectProfile = React.useCallback(async (profile, text, display, opts = {}) => {
    const client = clientRef.current;
    if (!client) { setNotice('hosted room: not connected'); return 'error'; }
    try {
      const result = await client.redirectMember(profile, text, display, opts);
      if (result && result.event) applyEvents([result.event]);
      if (result && result.redirected) {
        setNotice(`interrupted and resumed: ${result.status}`);
        return 'redirected';
      }
      if (result && result.retry) {
        setNotice('redirect rejected; sending as the next turn');
        return 'retry';
      }
      if (result && result.status !== 'inactive') {
        setNotice(`redirect rejected: ${result.status}`);
        return 'rejected';
      }
      return 'inactive';
    } catch (e) {
      setNotice(`redirect: ${e.message}`);
      return 'error';
    }
  }, [applyEvents]);

  const interruptProfile = React.useCallback(async (profile) => {
    const client = clientRef.current;
    if (!client) { setNotice('hosted room: not connected'); return false; }
    try {
      const done = await client.interruptMember(profile);
      if (done) setNotice(`interrupted: ${profile}`);
      return done;
    } catch (e) {
      setNotice(`interrupt: ${e.message}`);
      return false;
    }
  }, []);

  const respond = React.useCallback(async (choice, target) => {
    const approval = target || approvalsRef.current[0];
    if (!approval) return;
    try {
      await clientRef.current.approve(approval.action, choice);
      // Optimistically remove the answered card; the poll confirms the same
      // state from PluginRoom shortly afterwards.
      const remaining = approvalsRef.current.filter((a) => a.request_id !== approval.request_id);
      approvalsRef.current = remaining;
      setApprovals(remaining);
      flashNotice(`approval ${choice}`);
    } catch (e) {
      flashNotice(`approval: ${e.message}`);
    }
  }, [flashNotice]);

  const clearUnread = React.useCallback((name) => {
    setUnread((prev) => {
      if (!prev[name]) return prev;
      const next = { ...prev };
      delete next[name];
      return next;
    });
  }, []);

  const setFocus = React.useCallback((name, wake = false) => {
    setFocusName(name);
    if (!wake) return;
    const row = rosterRef.current.find((r) => r.name === name || r.profile === name);
    if (row) {
      markAwake(row.profile);
      void clientRef.current?.prewarmSessions([{ profile: row.profile }]);
      preloadCatalog(row.profile);
    }
    setNotice(`focus: ${name}`);
  }, [markAwake, preloadCatalog]);

  const cycleFocus = React.useCallback((direction = 1) => {
    const names = rosterRef.current.map((r) => r.name);
    if (!names.length) return null;
    const current = focusNameRef.current || names[0];
    const index = names.indexOf(current);
    const next = names[((index < 0 ? 0 : index) + direction + names.length) % names.length];
    setFocusName(next);
    return rosterRef.current.find((r) => r.name === next) || null;
  }, []);

  // One host-scoped gateway connection serves every thread. A thread switch
  // reuses the open socket and only rebuilds the room driver, so switching
  // threads never mints a new ticket or waits on the gateway ticket broker.
  React.useEffect(() => {
    let cancelled = false;
    let reconnectTimer = null;
    let reconnectAttempt = 0;
    const onEvent = (params) => {
      if (params && params.type === 'skin.changed' && params.payload && params.payload.profile) {
        profileSkinsRef.current.set(params.payload.profile, params.payload);
        recolorProfiles();
        return;
      }
      try { clientRef.current?.handleEvent(params); } catch { /* a frame must not break the room */ }
    };
    const handleClose = (err, ws) => {
      if (cancelled) return;
      if (ws && wsRef.current && ws !== wsRef.current) return;
      setOnline(false);
      if (connRef.current) connRef.current.online = false;
      setNotice(`gateway closed: ${err.message}; reconnecting…`);
      scheduleReconnect();
    };
    const connect = async () => {
      const raw = await connectRaw(DEFAULT_HOME, onEvent, undefined, handleClose, (phase) => {
        if (!cancelled) setBootPhase(phase);
      });
      if (cancelled) { abortSocket(raw.ws); return; }
      wsRef.current = raw.ws;
      try {
        setBootPhase('roster');
        skinRef.current = raw.skin || {};
        profileSkinsRef.current = skinMapFromReady(raw);
        const palette = buildTheme(skinRef.current);
        setTheme(palette);
        defaultAgentRef.current = skinAgentName(skinRef.current);
        const profs = await raw.rpc('profiles.list', { include_sessions: false });
        const rows = Array.isArray(profs.profiles) ? profs.profiles : [];
        profilesRef.current = rows;
        const maps = loadThreadMaps(rows, ROOM_STATE_PATH);
        setThreadMaps(maps);
        const seeded = {};
        for (const [name, count] of Object.entries(maps.unread || {})) {
          if (Number(count) > 0) seeded[name] = maps.unreadAt[name] ?? maps.lastAt[name] ?? Date.now();
        }
        setNotifiedAt(seeded);
        connRef.current = { rpc: raw.rpc, online: true };
        reconnectAttempt = 0;
        setOnline(true);
        setConnEpoch((n) => n + 1);
      } catch (err) {
        if (wsRef.current === raw.ws) wsRef.current = null;
        abortSocket(raw.ws);
        throw err;
      }
    };
    const scheduleReconnect = () => {
      if (cancelled || reconnectTimer) return;
      if (!attemptAllowed(reconnectAttempt, RECONNECT_MAX)) {
        setNotice('gateway offline; restart Stage after the gateway is back');
        return;
      }
      const delay = backoffDelay(reconnectAttempt);
      reconnectAttempt += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect().catch((err) => {
          if (cancelled) return;
          if (isTerminalError(err)) {
            setNotice(`gateway bootstrap failed: ${err.message}`);
            return;
          }
          setNotice(`reconnect: ${err.message}`);
          scheduleReconnect();
        });
      }, delay);
    };
    connect().catch((err) => {
      if (cancelled) return;
      setOnline(false);
      setNotice(isTerminalError(err)
        ? `gateway bootstrap failed: ${err.message}`
        : `hosted room: ${err.message}`);
      if (!isTerminalError(err)) scheduleReconnect();
    });
    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      abortSocket(wsRef.current);
    };
  }, [recolorProfiles]);

  // Room driver for the active thread. It reuses the open connection: a thread
  // switch resets the room state and builds a new PluginRoom; a reconnect on
  // the same thread rebinds the RPC and restarts the poll.
  React.useEffect(() => {
    if (!online || !connRef.current) return undefined;
    let cancelled = false;
    let unsubscribe = null;
    let pollTimer = null;
    const startPolling = (client) => {
      const poll = async () => {
        if (cancelled || deadRef.current) return;
        try {
          const { events, state } = await client.poll();
          if (cancelled) return;
          applyState(state);
          applyEvents(events);
        } catch (e) {
          if (!cancelled) setNotice(`room: ${e.message}`);
        }
      };
      void poll();
      // Event-driven: batch bursts of gateway frames into one poll per frame.
      // The slow poll is only a backstop.
      unsubscribe = client.subscribe(() => {
        if (pollTimer) return;
        pollTimer = setTimeout(() => {
          pollTimer = null;
          void poll();
        }, 16);
      });
      timerRef.current = setInterval(poll, 15000);
    };
    const stopPolling = () => {
      cancelled = true;
      deadRef.current = true;
      if (pollTimer) clearTimeout(pollTimer);
      if (timerRef.current) clearInterval(timerRef.current);
      try { unsubscribe?.(); } catch {}
    };
    if (builtThreadRef.current === roomId && clientRef.current) {
      deadRef.current = false;
      setLog((list) => (list || []).map((b) => (
        b && b.done === false ? { ...b, done: true, interrupted: true, streaming: false } : b
      )));
      setThinking({});
      setTools({});
      boundedRef.current = null;
      clientRef.current.resetForReconnect(connRef.current.rpc);
      startPolling(clientRef.current);
      return stopPolling;
    }
    builtThreadRef.current = roomId;
    deadRef.current = false;
    // Thread switch: load this thread's snapshot and drop the previous
    // thread's transcript, cursors, presence, and status before it boots.
    const snapshot = loadRoomSnapshot(statePath);
    if (snapshot.corrupt) setNotice('room state was corrupt; restored from backup');
    initialSnapshotRef.current = snapshot;
    seenRef.current = new Set();
    finalizedTurnsRef.current = new Set();
    cronSeenRef.current = new Set();
    membersRef.current = new Map();
    rosterRef.current = [];
    botsRef.current = [];
    presenceRef.current = { awake: {}, holdUntil: {} };
    boundedRef.current = null;
    bootAtRef.current = Date.now();
    const owner = threadOwner(String(roomId || ''));
    let loaded = (snapshot.bubbles || []).filter((b) => !b || b.kanbanKind !== 'heartbeat');
    if (owner && owner !== 'default') {
      const history = kanbanHistoryFor(
        kanbanDbPath(DEFAULT_HOME),
        owner,
        (profilesRef.current || []).map((p) => ({
          profile: p.name,
          name: displayName(p, skinForProfile(profileSkinsRef.current, p.name, skinRef.current), defaultAgentRef.current),
        })),
      );
      const have = new Set(loaded.map((b) => b && b.id));
      for (const row of history) {
        if (row && row.id && !have.has(row.id)) {
          loaded.push(row);
          have.add(row.id);
        }
      }
      loaded.sort((a, b) => (Number(a && a.at) || 0) - (Number(b && b.at) || 0));
    }
    setLog(loaded);
    const snapshotUnread = snapshot.unread || {};
    const currentView = viewRef.current;
    if (currentView && currentView !== 'stage') {
      const nextUnread = { ...snapshotUnread };
      delete nextUnread[currentView];
      setUnread(nextUnread);
      unreadRef.current = nextUnread;
    } else {
      setUnread(snapshotUnread);
      unreadRef.current = snapshotUnread;
    }
    setRoster([]);
    setStatuses({});
    setThinking({});
    setTools({});
    setQueues({});
    setRuntimes({});
    setLiveMetrics({});
    setApprovals([]);
    approvalsRef.current = [];
    setFocusName('');
    const rpc = connRef.current.rpc;
    (async () => {
      try {
        const rows = profilesRef.current;
        const defaultRow = rows.find((p) => p.is_default);
        const nameFor = (p) => displayName(p, skinForProfile(profileSkinsRef.current, p.name, skinRef.current), defaultAgentRef.current);
        const launchThread = threadIdFor(defaultRow ? defaultRow.name : (rows[0] ? rows[0].name : 'default'));
        setLaunchThreadId(launchThread);
        const registry = readRooms(roomDbPath(DEFAULT_HOME));
        setRegistryRooms(registry);
        const threadId = roomId && roomId !== DEFAULT_ROOM_ID ? roomId : launchThread;
        threadIdRef.current = threadId;
        const threadRow = registry.find((room) => room.id === threadId && room.kind === THREAD_KIND && room.status !== 'archived') || null;
        let selected;
        let roomName;
        if (threadRow && threadRow.members.length) {
          const wanted = new Set(threadRow.members);
          const owner = threadOwner(threadId);
          selected = rows.filter((p) => wanted.has(p.name));
          selected.sort((a, b) => (a.name === owner ? -1 : 0) - (b.name === owner ? -1 : 0));
          roomName = threadRow.name || selected.map(nameFor).join(', ');
        } else {
          // A thread id that is not a registry group: the owner's solo thread.
          const owner = threadOwner(threadId);
          selected = rows.filter((p) => p.name === owner);
          if (!selected.length) selected = defaultRow ? [defaultRow] : rows.slice(0, 1);
          roomName = selected.map(nameFor).join(', ');
        }
        const threadCoordinator = threadOwner(threadId) || (threadRow ? threadRow.coordinator : 'default');

        // Presentation config is not on the critical path. Defaults (stamps on,
        // reasoning shown) are safe until the fan-out finishes; blocking boot
        // on a config.get pair per seated profile made PRESS SPACE wait on the gateway.
        const settings = new Map();
        profileSettingsRef.current = settings;

        const rosterEntries = selected.map((p) => {
          const skin = skinForProfile(profileSkinsRef.current, p.name, skinRef.current);
          return {
            profile: p.name,
            name: displayName(p, skin, defaultAgentRef.current),
            isDefault: !!p.is_default,
            icon: p.is_default ? profileIcon(p, skin) : '',
            connected: !!p.is_default,
            model: p.model || '',
            home: p.path || '',
            timestamps: profileTimestamps(settings.get(p.name)),
          };
        });
        rosterRef.current = rosterEntries;
        setRoster(rosterEntries);

        const botEntries = rosterEntries.map((r) => {
          const p = buildTheme(skinForProfile(profileSkinsRef.current, r.profile, skinRef.current));
          return {
            name: r.name,
            profile: r.profile,
            color: p.label,
            borderColor: p.bubbleBorder || p.border,
            icon: r.icon,
            primary: r.isDefault,
            modelHint: r.model,
            timestamps: r.timestamps,
            endpoint: '',
            offline: false,
            placeholder: false,
          };
        });
        botsRef.current = botEntries;

        const runtimesNext = {};
        const statusesNext = {};
        for (const bot of botEntries) {
          runtimesNext[bot.name] = { model: bot.modelHint };
          statusesNext[bot.name] = bot.primary ? 'ready' : 'not-ready';
        }
        setRuntimes(runtimesNext);
        setStatuses(statusesNext);

        const members = buildRoomMembers(selected, (p) => displayName(
          p, skinForProfile(profileSkinsRef.current, p.name, skinRef.current), defaultAgentRef.current,
        ));
        for (const member of members) {
          const skin = skinForProfile(profileSkinsRef.current, member.profile, skinRef.current);
          member.passAck = skinPassAck(skin) || '*nods*';
        }
        const initial = initialSnapshotRef.current || {};
        const recovered = [];
        for (const bubble of loaded) {
          if (!bubble || bubble.interrupted !== true || bubble.done !== true) continue;
          if (String(bubble.text || '').trim()) continue;
          if (Array.isArray(bubble.parts) && bubble.parts.length) continue;
          const member = members.find((m) => m.name === bubble.speaker);
          if (!member) continue;
          const profileRow = profilesRef.current.find((p) => p.name === member.profile);
          const dbPath = profileRow && profileRow.path ? `${profileRow.path}/state.db` : '';
          const userEntry = (Array.isArray(initial.dialogue) ? initial.dialogue : [])
            .filter((e) => e && e.kind === 'user' && Number(e.at) * 1000 <= Number(bubble.at || 0))
            .pop();
          const userText = userEntry ? String(userEntry.text || '') : '';
          const reply = recoverRoomReply(dbPath, { roomId: threadId, userText });
          if (!reply) continue;
          bubble.text = reply.text;
          bubble.parts = [{ kind: 'text', text: reply.text }];
          bubble.done = true;
          bubble.streaming = false;
          bubble.interrupted = false;
          bubble.at = reply.at;
          recovered.push({ member, reply });
        }
        if (recovered.length) setLog([...loaded]);
        const history = Array.isArray(initial.dialogue) && initial.dialogue.length
          ? [...initial.dialogue]
          : dialogueFromBubbles(bubblesRef.current, members);
        let seq = history.reduce((max, e) => Math.max(max, Number(e && e.seq) || 0), 0);
        for (const { member, reply } of recovered) {
          seq += 1;
          history.push({
            seq,
            kind: 'member',
            speaker: member.name,
            profile: member.profile,
            text: reply.text,
            at: reply.at / 1000,
            addresses: [],
            round: 0,
            trigger: 'recovered',
          });
        }
        const client = new PluginRoom(rpc, members, {
          roomId: threadId,
          name: roomName,
          coordinator: threadCoordinator,
          history,
          memberCursors: initial.memberCursors || {},
          ledgerLogPath: roomLedgerPathFor(threadId, PROMPT_LEDGER_LOG_PATH),
          foldRequestPath: roomFoldPathFor(threadId, FOLD_REQUEST_PATH),
        });
        client.setProfileSettings(settings);
        const { room } = await client.ensureRoom(members);
        if (cancelled) return;
        clientRef.current = client;

        const roomMembers = Array.isArray(room.members) ? room.members : members;
        const memberMap = new Map();
        for (const member of roomMembers) {
          const profile = profilesRef.current.find((p) => p.name === member.profile) || { name: member.profile };
          const skin = skinForProfile(profileSkinsRef.current, member.profile, skinRef.current);
          const p = buildTheme(skin);
          const name = displayName(profile, skin, defaultAgentRef.current);
          memberMap.set(member.member_id, {
            memberId: member.member_id,
            profile: member.profile,
            handle: member.handle,
            name,
            color: p.label,
            borderColor: p.bubbleBorder || p.border,
            icon: profile.is_default ? profileIcon(profile, skin) : '',
            timestamps: profileTimestamps(settings.get(member.profile)),
            passAck: skinPassAck(skin) || '*nods*',
          });
        }
        membersRef.current = memberMap;

        // Roster/bots follow the room's frozen member order, not the profiles list.
        const ordered = roomMembers.map((m) => memberMap.get(m.member_id)).filter(Boolean);
        const roomRoster = ordered.map((m) => {
          const profileRow = profilesRef.current.find((p) => p.name === m.profile) || {};
          return {
            profile: m.profile,
            name: m.name,
            isDefault: m.profile === defaultRow?.name,
            icon: m.icon,
            connected: m.profile === defaultRow?.name,
            model: profileRow.model || '',
            home: profileRow.path || '',
            timestamps: m.timestamps,
          };
        });
        const presence = initialPresence(roomRoster);
        presenceRef.current = presence;
        for (const row of roomRoster) row.connected = isAwake(presence, row.profile);
        rosterRef.current = roomRoster;
        setRoster(roomRoster);
        const presenceStatuses = {};
        for (const row of roomRoster) {
          presenceStatuses[row.name] = isAwake(presence, row.profile) ? 'ready' : 'not-ready';
        }
        setStatuses(presenceStatuses);
        const roomBots = roomRoster.map((r) => {
          const p = buildTheme(skinForProfile(profileSkinsRef.current, r.profile, skinRef.current));
          return {
            name: r.name, profile: r.profile,
            color: p.label, borderColor: p.bubbleBorder || p.border,
            icon: r.icon, primary: r.isDefault, modelHint: r.model,
            timestamps: r.timestamps,
            home: r.home, endpoint: '',
            offline: false, placeholder: false,
          };
        });
        botsRef.current = roomBots;
        const runtimeNext = {};
        for (const b of roomBots) runtimeNext[b.name] = { model: b.modelHint };
        setRuntimes(runtimeNext);
        const primaryProfile = roomBots.find((b) => b.primary)?.profile || roomBots[0]?.profile || '';
        setFocusName(roomBots.find((b) => b.primary)?.name || roomBots[0]?.name || '');
        setNotice((n) => (String(n).startsWith('hosted room:') ? '' : n));
        const primaryMember = roomMembers.find((m) => m.profile === primaryProfile) || roomMembers[0];
        void client.prewarmSessions(primaryMember ? [primaryMember] : [], { priority: [primaryProfile] });
        preloadCatalog(primaryProfile, 0);
        void fetchProfileSettings(rpc, selected).then((next) => {
          if (cancelled) return;
          profileSettingsRef.current = next;
          client.setProfileSettings(next);
          setRoster((prev) => {
            const mapped = prev.map((r) => ({
              ...r,
              timestamps: profileTimestamps(next.get(r.profile)),
            }));
            rosterRef.current = mapped;
            return mapped;
          });
          botsRef.current = botsRef.current.map((b) => ({
            ...b,
            timestamps: profileTimestamps(next.get(b.profile)),
          }));
          for (const [id, member] of membersRef.current) {
            membersRef.current.set(id, {
              ...member,
              timestamps: profileTimestamps(next.get(member.profile)),
            });
          }
        }).catch(() => {});

        // Persisted transcript is local; drop bubbles from profiles that are not
        // seated in this room so an older room's speakers never leak into it.
        const seatedNames = new Set(roomRoster.map((r) => r.name));
        setLog((prev) => {
          const kept = prev.filter((b) =>
            b && (b.speaker === 'You' || b.speaker === '' || seatedNames.has(b.speaker)));
          return kept.length === prev.length ? prev : kept;
        });

        // Capacity: a plugin-local, profile-scoped broker probes each profile's own
        // endpoint inside that profile's home. Stage never reads config or credentials;
        // only slots/ctx and display metadata come back. The probes run with a bounded
        // pool and are cached for CAPACITY_TTL_MS.
        (async () => {
          const gates = new Map();
          const modelUpdates = new Map();
          let minSlots = Infinity;
          let maxCtx = 0;
          const caps = await probeProfileCapacities(roomBots.map((b) => b.home));
          for (const bot of roomBots) {
            const cap = caps.get(bot.home) || { available: false, slots: 1, ctx: 0, model: '', base_url: '', error: '' };
            const endpoint = normalizeEndpoint(cap.base_url || '');
            if (cap.model) modelUpdates.set(bot.profile, cap.model);
            if (!endpoint) {
              gates.set(`profile:${bot.profile}`, makeGate(1));
              minSlots = Math.min(minSlots, 1);
              continue;
            }
            bot.endpoint = endpoint;
            if (cap.model) bot.modelHint = cap.model;
            const slots = Math.max(1, Number(cap.slots) || 1);
            const gate = makeGate(slots, RESERVED_SLOTS);
            gate.endpoint = endpoint;
            gates.set(endpoint, gate);
            minSlots = Math.min(minSlots, slots);
            maxCtx = Math.max(maxCtx, Number(cap.ctx) || 0);
          }
          if (cancelled) return;
          gatesRef.current = gates;
          clientRef.current?.setCapacity(gates);
          setCapacity({
            mode: roomMode(gates),
            slots: Number.isFinite(minSlots) ? minSlots : 1,
            ctx: maxCtx,
          });
          if (modelUpdates.size) {
            setRoster((prev) => {
              const next = prev.map((r) =>
                modelUpdates.has(r.profile) ? { ...r, model: modelUpdates.get(r.profile) } : r);
              rosterRef.current = next;
              return next;
            });
            setRuntimes((prev) => {
              const next = { ...prev };
              for (const bot of roomBots) {
                next[bot.name] = { ...(next[bot.name] || {}), model: bot.modelHint };
              }
              return next;
            });
          }
        })();

        startPolling(client);

      } catch (e) {
        clientRef.current = null;
        builtThreadRef.current = '';
        if (!cancelled) {
          setNotice(isTerminalError(e)
            ? `gateway bootstrap failed: ${e.message}`
            : `hosted room: ${e.message}`);
          setTimeout(() => {
            if (!cancelled) setConnEpoch((n) => n + 1);
          }, 3000);
        }
      }
    })();
    return stopPolling;
  }, [online, roomId, statePath, connEpoch, applyEvents, applyState, preloadCatalog]);


  // Keep the focused profile's data row live. The gateway also streams
  // session.info / session.usage frames, which update the same map.
  React.useEffect(() => {
    if (!online) return;
    let cancelled = false;
    const refresh = async () => {
      if (cancelled) return;
      const bot = botsRef.current.find((b) => b.name === focusNameRef.current);
      if (!bot) return;
      try {
        await clientRef.current?.refreshRuntime(bot.profile);
      } catch { /* the next poll retries */ }
    };
    void refresh();
    const timer = setInterval(refresh, STATUS_REFRESH_MS);
    return () => { cancelled = true; clearInterval(timer); };
  }, [online, focusName]);

  // Thread model: every profile is a thread; a mention edge turns the owner's
  // thread into a group thread (2 to GROUP_CAP members) that shares one
  // transcript. The active thread's members come from the live roster so status
  // and unread apply; an inactive thread's members come from the registry.
  const threadList = React.useMemo(() => {
    const memberRow = (profile) => {
      const p = profilesRef.current.find((row) => row.name === profile);
      if (!p) return null;
      const skin = skinForProfile(profileSkinsRef.current, p.name, skinRef.current);
      return {
        profile: p.name,
        name: displayName(p, skin, defaultAgentRef.current),
        icon: p.is_default ? profileIcon(p, skin) : '',
        connected: false,
      };
    };
    const activeMembers = roster.map((r) => ({
      profile: r.profile, name: r.name, icon: r.icon || '', connected: !!r.connected,
    }));
    const activeThreadId = threadIdRef.current || roomId;
    const base = threadsModel({
      registry: registryRooms,
      profiles: profilesRef.current,
      activeThreadId,
      activeMembers,
      memberRow,
    });
    const withLeaves = base.map((thread) => {
      if (thread.group) return thread;
      const profile = thread.owner || (thread.members && thread.members[0] && thread.members[0].profile);
      const leaves = (leavesByProfile[profile] || []).map((leaf) => ({ ...leaf, profile }));
      const history = historyByProfile[profile] || [];
      const bee = workerMarks[profile] === 'swarm'
        || workerMarks[thread.members[0] && thread.members[0].name] === 'swarm';
      const workers = bee ? (workersByProfile[profile] || []) : [];
      const delegated = delegatedByProfile[profile] || [];
      if (!leaves.length && !history.length && !workers.length && !delegated.length) return thread;
      return { ...thread, leaves, history, workers, delegated };
    });
    return orderThreadsByRecency(withLeaves, bubbles, notifiedAt, threadMaps.lastAt);
  }, [registryRooms, roomId, roster, skinRevision, bubbles, unread, threadMaps, notifiedAt, leavesByProfile, historyByProfile, workersByProfile, delegatedByProfile, workerMarks]);

  const readLeaf = React.useCallback((profile, sessionId) => {
    const row = profilesRef.current.find((p) => p.name === profile);
    if (!row || !row.path) return [];
    return readLeafMessages(`${row.path}/state.db`, sessionId);
  }, []);

  const readWorker = React.useCallback((profile, sessionId) => {
    const row = profilesRef.current.find((p) => p.name === profile);
    if (!row || !row.path) return [];
    return readWorkerMessages(`${row.path}/state.db`, sessionId);
  }, []);

  const readHistory = React.useCallback((profile) => {
    const row = profilesRef.current.find((p) => p.name === profile);
    if (!row || !row.path) return [];
    return readDelegationHistory(`${row.path}/state.db`, 20);
  }, []);

  // Activity model for the all-profile panel: one row per install profile with
  // its status, current tool, and group thread (empty when solo).
  const activity = React.useMemo(() => {
    const rows = profilesRef.current;
    const grouped = new Map();
    for (const thread of threadList) {
      if (thread.group) for (const member of thread.members) grouped.set(member.profile, thread.id);
    }
    return rows.map((p) => {
      const skin = skinForProfile(profileSkinsRef.current, p.name, skinRef.current);
      const name = displayName(p, skin, defaultAgentRef.current);
      const member = membersRef.current.get(`m-${p.name}`);
      const status = member ? (statuses[name] || 'not-ready') : 'idle';
      const activeTool = member && tools[name] && tools[name].active
        ? Object.keys(tools[name].active)[0] || ''
        : '';
      return { profile: p.name, name, status, tool: activeTool, group: grouped.get(p.name) || '', work: workerMarks[p.name] || workerMarks[name] || '' };
    });
  }, [threadList, statuses, tools, skinRevision, workerMarks]);

  return {
    bubbles: settledBubblesRef.current, statuses, notice, setNotice, tick, online, submit, approvals, respond,
    loadSkillCatalog, peekSkillCatalog, submitSkill, runStockCommand, completePath, attachClipboardImage, attachImage,
    hasFailedSubmit, retryFailedSubmit, redirectProfile, interruptProfile, skillsRevision,
    bootPhase, bootAt: bootAtRef.current,
    bootElapsed: Math.max(0, Math.floor((Date.now() - bootAtRef.current) / 1000)),
    runtimes, liveMetrics, focusName, cycleFocus, setFocus, roster, theme,
    profileSkins: profileSkinsRef.current, skinRevision,
    bots: botsRef.current, tools, thinking, unread, clearUnread, notifiedAt, readLeaf, readWorker, readHistory,
    leavesByProfile, historyByProfile, workersByProfile, delegatedByProfile, rooms: registryRooms,
    threadUnread: threadMaps.unread, threadLastAt: threadMaps.lastAt,
    queues, gates: gatesRef.current, capacity, threads: threadList, activity, workerMarks,
    threadId: threadIdRef.current, launchThreadId,
    promptSize: () => clientRef.current?.promptLedger?.last() || null,
    boardState: () => boardSummary(kanbanDbPath(DEFAULT_HOME), threadIdRef.current || resolvedThreadId),
    compactNow: () => clientRef.current?.compactNow?.() || false,
    refreshFeed: (profile) => { feedRef.current?.poll?.(profile); },
  };
}
