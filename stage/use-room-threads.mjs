/**
 * Thread model for the hosted room: group membership rebuilds, mention-driven
 * thread extension, quiet-group dissolution, and the rail thread list.
 * Extracted from hosted-room.mjs.
 */
import React from 'react';
import { buildTheme, displayName, profileIcon, skinPassAck, mergeGroupTranscript, isBubbleForMember } from './stage-model.mjs';
import { dialogueFromBubbles } from './room-dialogue.mjs';
import { skinForProfile, profileTimestamps } from './profile-settings.mjs';
import { writeGroup } from './group-write.mjs';
import { readRooms, roomDbPath, threadOwner, threadsModel } from './room-registry.mjs';
import { orderThreadsByRecency } from './rail.mjs';
import { DEFAULT_HOME, GROUP_CAP, GROUP_QUIET_MS } from './stage-config.mjs';

export function hasPendingTurn(bubbles) {
  return Array.isArray(bubbles) && bubbles.some((b) => b && b.done === false);
}

export function useRoomThreads({
  profilesRef,
  profileSkinsRef,
  skinRef,
  defaultAgentRef,
  profileSettingsRef,
  membersRef,
  rosterRef,
  botsRef,
  setRoster,
  setStatuses,
  setRuntimes,
  clientRef,
  threadIdRef,
  setRegistryRooms,
  setNotice,
  lastActivityRef,
  registryRooms,
  roomId,
  roster,
  skinRevision,
  bubbles,
  unread,
  threadMaps,
  notifiedAt,
  leavesByProfile,
  historyByProfile,
  workersByProfile,
  delegatedByProfile,
  workerMarks,
}) {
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
  }, [profilesRef, profileSkinsRef, skinRef, defaultAgentRef, profileSettingsRef, membersRef, rosterRef, botsRef, setRoster, setStatuses, setRuntimes]);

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
  }, [applyThreadMembers, clientRef, membersRef, profilesRef, profileSkinsRef, skinRef, defaultAgentRef, threadIdRef, setRegistryRooms, setNotice, lastActivityRef]);

  /** Quiet group: archive the thread and return the joined members to their own threads. */
  const dissolveThread = React.useCallback(async () => {
    const client = clientRef.current;
    const threadId = threadIdRef.current;
    const current = [...membersRef.current.values()].map((m) => m.profile);
    if (current.length <= 1) return;
    if (hasPendingTurn(bubbles)) return;
    const owner = threadOwner(threadId);
    const keep = owner && current.includes(owner) ? owner : current[0];
    const leaving = current.filter((profile) => profile !== keep);
    const groupDialogue = client && typeof client.exportDialogueState === 'function'
      ? client.exportDialogueState()
      : { dialogue: [], memberCursors: {} };
    const groupEntries = groupDialogue.dialogue || [];
    const members = [...membersRef.current.values()];
    for (const profile of leaving) {
      try {
        const cursor = (groupDialogue.memberCursors && groupDialogue.memberCursors[profile]) || 0;
        const atCursor = groupEntries.find((entry) => Number(entry.seq) === cursor);
        const joinAt = cursor > 0 ? (atCursor ? Number(atCursor.at) || 0 : 0) : 0;
        const member = membersRef.current.get(`m-${profile}`)
          || members.find((m) => m && m.profile === profile);
        const memberName = member ? member.name : profile;
        const memberBubbles = bubbles.filter((bubble) => isBubbleForMember(bubble, profile, memberName));
        const rebuilt = dialogueFromBubbles(memberBubbles, members);
        const dialogue = [...(groupDialogue.dialogue || []), ...rebuilt];
        mergeGroupTranscript({
          bubbles: memberBubbles, dialogue, profile, joinAt, memberName,
        });
      } catch (e) {
        setNotice(`merge: ${e.message}`);
      }
    }
    for (const profile of leaving) client?.removeMember(profile);
    void writeGroup(DEFAULT_HOME, 'archive', { id: threadId, updated_at: Date.now() })
      .then(() => setRegistryRooms(readRooms(roomDbPath(DEFAULT_HOME))))
      .catch((e) => setNotice(`group registry: ${e.message}`));
    applyThreadMembers([keep]);
    lastActivityRef.current = Date.now();
  }, [applyThreadMembers, clientRef, threadIdRef, membersRef, setRegistryRooms, setNotice, lastActivityRef, bubbles]);

  React.useEffect(() => {
    const timer = setInterval(() => {
      const current = [...membersRef.current.values()].map((m) => m.profile);
      if (current.length <= 1) return;
      if (Date.now() - lastActivityRef.current < GROUP_QUIET_MS) return;
      void dissolveThread();
    }, 30000);
    return () => clearInterval(timer);
  }, [dissolveThread, membersRef, lastActivityRef]);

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
  }, [registryRooms, roomId, roster, skinRevision, bubbles, unread, threadMaps, notifiedAt, leavesByProfile, historyByProfile, workersByProfile, delegatedByProfile, workerMarks, profilesRef, profileSkinsRef, skinRef, defaultAgentRef, threadIdRef]);

  return { applyThreadMembers, extendThread, dissolveThread, threadList };
}
