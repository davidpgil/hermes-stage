/**
 * Feed and cron wiring for the hosted room: profile speech, cron reports,
 * background/delegation notices, the read-only board mirror, and cron wakes.
 * Extracted from hosted-room.mjs.
 */
import React from 'react';
import { Worker } from 'node:worker_threads';
import { CronWatcher, DEFAULT_WATCH_HOLD_MS, DEFAULT_WATCH_LEAD_MS, DEFAULT_PENDING_GRACE_MS, pendingCronProfiles } from './cron-watch.mjs';
import { startProfileFeed } from './profile-feed.mjs';
import { startKanbanMirror, kanbanDbPath, kanbanRoute, KANBAN_MIRROR_MS } from './kanban-mirror.mjs';
import { appendRoomBubble, displayName } from './stage-model.mjs';
import { skinForProfile } from './profile-settings.mjs';
import { DEFAULT_HOME, ROOM_STATE_PATH, PROFILE_FEED_STATE_PATH, PROFILE_FEED_MS } from './stage-config.mjs';
import { roomStatePathFor } from './room-registry.mjs';

// A cron report keeps its profile visible briefly after the report lands; the
// wake hold alone expires relative to the scheduler lead, not the report.
const CRON_REPORT_HOLD_MS = 120000;

export function useRoomFeed({
  rosterKey,
  rosterRef,
  profilesRef,
  profileSkinsRef,
  skinRef,
  defaultAgentRef,
  getActiveProfiles,
  addFeedBubble,
  markFeedUnread,
  setNotice,
  markAwake,
  normCron,
  pruneSet,
  cronSeenRef,
  threadIdRef,
  setWorkerMarks,
  setLeavesByProfile,
  setHistoryByProfile,
  setWorkersByProfile,
  setDelegatedByProfile,
  setCronByProfile,
  swarmLoadWarnedRef,
}) {
  const feedRef = React.useRef(null);

  // Restore the profile-side layers the hosted room does not carry: public Bot
  // Chat speech, cron reports, and background-process / delegation notifications.
  React.useEffect(() => {
    if (!rosterKey) return undefined;
    const feedRoster = (profilesRef.current || []).map((p) => {
      const skin = skinForProfile(profileSkinsRef.current, p.name, skinRef.current);
      return {
        profile: p.name,
        name: displayName(p, skin, defaultAgentRef.current),
        home: p.path || '',
        icon: '',
        isDefault: !!p.is_default,
      };
    });
    const feed = startProfileFeed({
      roster: feedRoster,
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
        const row = feedRoster.find((r) => r.name === bubble.speaker);
        if (row) markAwake(row.profile, { holdMs: CRON_REPORT_HOLD_MS });
        return true;
      },
    });
    feedRef.current = feed;
    return () => { feed.stop(); feedRef.current = null; };
  }, [rosterKey, addFeedBubble, markFeedUnread, setNotice, markAwake, normCron, getActiveProfiles, pruneSet, cronSeenRef, profilesRef, profileSkinsRef, skinRef, defaultAgentRef]);

  // Read-only Kanban board mirror: new task_events land as dim machine rows,
  // the same way cron reports are mirrored. The plugin never writes the board.
  React.useEffect(() => {
    if (!rosterKey) return undefined;
    const dbPath = kanbanDbPath(DEFAULT_HOME);
    if (!dbPath) return undefined;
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
  }, [rosterKey, addFeedBubble, setNotice, threadIdRef]);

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
      setCronByProfile(result.cron || {});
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
  }, [markAwake, profilesRef, rosterRef, setNotice, setWorkerMarks, setLeavesByProfile, setHistoryByProfile, setWorkersByProfile, setDelegatedByProfile, setCronByProfile, swarmLoadWarnedRef]);

  // Due cron jobs wake their profile for the old hold window, then it sleeps again.
  React.useEffect(() => {
    if (!rosterKey) return undefined;
    const profiles = rosterRef.current
      .filter((r) => r.home)
      .map((r) => ({ name: r.profile, home: r.home }));
    if (!profiles.length) return undefined;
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
  }, [rosterKey, markAwake, setNotice, rosterRef, feedRef]);

  // Keep a cron-woken profile awake while its job is still outstanding. A long
  // job or a report that lands after the fixed hold would otherwise lose its
  // feed poll; the pending window extends the hold until the cron store advances
  // or the bounded late window expires.
  React.useEffect(() => {
    if (!rosterKey) return undefined;
    const timer = setInterval(() => {
      const profiles = rosterRef.current
        .filter((r) => r.home)
        .map((r) => ({ name: r.profile, home: r.home }));
      for (const item of pendingCronProfiles(profiles, Date.now())) {
        markAwake(item.name, { holdMs: DEFAULT_PENDING_GRACE_MS });
      }
    }, 10000);
    return () => clearInterval(timer);
  }, [rosterKey, markAwake, rosterRef]);

  return { feedRef };
}
