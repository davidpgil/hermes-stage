/** Profile rail and tab indicators for Hermes Stage. */
import React from 'react';
import { Box, Text } from 'ink';
import { useClickArea } from './click-area.mjs';
import { fitText } from './text-utils.mjs';


import {
  profileAvatarColor,
  tabAvatarColor,
  profileColorMap,
  nextTabCursor,
  nextTabScroll,
  bubbleSpeechAt,
  bubbleNotifyAt,
  orderTabsByLastSpeech,
  connectingOrbGlyph,
  tabIndicator,
  RAIL_MEMBER_INSET,
  RAIL_BUTTON_ROWS,
  railMetrics,
  sidebarWidthFor,
  SIDEBAR_ROW_STRIDE,
  RAIL_STAGE_GAP_ROWS,
  SCROLLBAR_WIDTH,
  RIGHT_GAP,
  TIMELINE_WIDTH,
  sidebarItemAt,
} from './rail-cursors.mjs';
export {
  profileAvatarColor,
  tabAvatarColor,
  profileColorMap,
  nextTabCursor,
  nextTabScroll,
  bubbleSpeechAt,
  bubbleNotifyAt,
  orderTabsByLastSpeech,
  connectingOrbGlyph,
  tabIndicator,
  RAIL_MEMBER_INSET,
  RAIL_BUTTON_ROWS,
  railMetrics,
  sidebarWidthFor,
  SIDEBAR_ROW_STRIDE,
  RAIL_STAGE_GAP_ROWS,
  SCROLLBAR_WIDTH,
  RIGHT_GAP,
  TIMELINE_WIDTH,
  sidebarItemAt,
};

export function ProfileSidebar(props) {
  if (Array.isArray(props.threads) && props.threads.length) return React.createElement(ThreadSidebar, props);
  if (Array.isArray(props.rooms) && props.rooms.length) return React.createElement(MultiRoomSidebar, props);
  return React.createElement(SingleRoomSidebar, props);
}

function SingleRoomSidebar({
  tabs, view, cursor, unread, statuses, t, columns, tick,
  registerClickArea, approvalNames = new Set(), height = 20, onVisibleProfiles = null,
  skinMap = null,
}) {
  const metrics = railMetrics(columns);
  const width = metrics.width;
  const [scroll, setScroll] = React.useState(0);
  const items = [];
  for (const item of tabs) {
    const st = statuses[item.name] || (item.connected ? 'ready' : 'connecting');
    const count = unread[item.name] || 0;
    const indicator = tabIndicator({ status: st, count, needsApproval: approvalNames.has(item.name), tick, t });
    items.push({
      key: item.name,
      kind: 'profile',
      label: item.name.split(' · ')[0],
      color: tabAvatarColor(item, skinMap),
      active: view === item.name,
      pending: view !== item.name && cursor === item.name,
      asleep: st === 'not-ready',
      indicator,
    });
  }
  const stageItem = {
    key: 'stage',
    kind: 'room',
    label: 'STAGE',
    active: view === 'stage',
    pending: view !== 'stage' && cursor === 'stage',
    indicator: { glyph: view === 'stage' ? '▣' : '', color: t.muted, dim: true },
  };

  const available = Math.max(
    SIDEBAR_ROW_STRIDE,
    height - RAIL_BUTTON_ROWS - RAIL_STAGE_GAP_ROWS - 2,
  );
  const windowHeight = Math.max(1, Math.floor(available / SIDEBAR_ROW_STRIDE));
  const scrollMode = tabs.length > windowHeight;
  const actualWindow = scrollMode ? windowHeight : tabs.length;
  const maxScroll = Math.max(0, tabs.length - actualWindow);
  const selectedIndex = tabs.findIndex((item) => item.name === cursor);
  const manualScrollRef = React.useRef(false);

  React.useEffect(() => {
    manualScrollRef.current = false;
  }, [cursor, view]);

  React.useEffect(() => {
    if (!scrollMode) {
      manualScrollRef.current = false;
      if (scroll !== 0) setScroll(0);
      return;
    }
    if (manualScrollRef.current) {
      if (scroll > maxScroll) setScroll(maxScroll);
      return;
    }
    const idx = selectedIndex < 0 ? 0 : selectedIndex;
    if (idx < scroll) setScroll(idx);
    else if (idx >= scroll + actualWindow) setScroll(Math.min(maxScroll, idx - actualWindow + 1));
  }, [scrollMode, actualWindow, selectedIndex, scroll, maxScroll]);

  const windowItems = items.slice(scroll, scroll + actualWindow);
  const windowKeyList = windowItems.map((item) => item.key);
  const windowKeySignature = windowKeyList.join('\u001f');
  const hasAbove = scrollMode && scroll > 0;
  const hasBelow = scrollMode && scroll + actualWindow < tabs.length;
  const rowRef = React.useRef(null);
  const clickRows = [{ key: 'stage', start: 0, rows: RAIL_BUTTON_ROWS }];
  let clickY = RAIL_BUTTON_ROWS + RAIL_STAGE_GAP_ROWS;
  if (hasAbove) clickY += 1;
  for (const item of windowItems) {
    clickRows.push({ key: item.key, start: clickY, rows: RAIL_BUTTON_ROWS });
    clickY += RAIL_BUTTON_ROWS;
  }

  React.useEffect(() => {
    if (onVisibleProfiles) onVisibleProfiles(windowKeyList);
  }, [onVisibleProfiles, windowKeySignature]);

  useClickArea(rowRef, {
    key: 'sidebar',
    kind: 'sidebar',
    registerClickArea,
    build: () => ({
      rows: clickRows,
      onScroll: (delta) => {
        manualScrollRef.current = true;
        setScroll((current) => nextTabScroll(current, delta, maxScroll + 1));
      },
    }),
    deps: [scroll, actualWindow, tabs.length, windowKeySignature],
  });

  const markerRow = (glyph, count, key) => React.createElement(Text, {
    key, width: metrics.roomWidth, color: t.muted, dimColor: true, wrap: 'truncate-end',
  }, `${glyph} ${count} more`);

  // The room tab is a true tab: a solid fill with black text that starts at the
  // screen's left edge and ends where the old room button ended. No border, no
  // rounded button frame.
  const renderRoomTab = (item) => {
    const tabColor = t.primary || '#FFD700';
    const tabWidth = metrics.roomWidth + 1;
    const labelWidth = Math.max(3, tabWidth - 4);
    const label = fitText(item.label, labelWidth).padEnd(labelWidth, ' ');
    const indicator = item.indicator || { glyph: '', color: t.muted, dim: false };
    const glyph = fitText(indicator.glyph || '', 3).padEnd(3, ' ');
    return React.createElement(Box, {
      key: 'sidebar-room-tab',
      width: tabWidth,
      marginLeft: -1,
      flexShrink: 0,
      height: RAIL_BUTTON_ROWS,
      flexDirection: 'row',
      backgroundColor: tabColor,
    },
      React.createElement(Text, { color: '#000000', bold: true }, glyph),
      React.createElement(Text, { color: '#000000', bold: true }, ` ${label}`));
  };

  const renderButton = (item, index) => {
    const isRoom = item.kind === 'room';
    const buttonWidth = isRoom ? metrics.roomWidth : metrics.memberWidth;
    const labelWidth = Math.max(3, buttonWidth - (isRoom ? 6 : 8));
    const label = fitText(item.label, labelWidth).padEnd(labelWidth, ' ');
    const indicator = item.indicator || { glyph: '', color: t.muted, dim: false };
    const glyph = fitText(indicator.glyph || '', 3).padEnd(3, ' ');
    const activeBg = item.active ? '#262626' : undefined;
    const borderColor = item.active
      ? (t.primary || '#FFD700')
      : item.pending ? (t.accent || '#f22c3b') : item.asleep ? '#4a4a4a' : '#3f3f3f';
    const fg = item.active ? t.text : item.pending ? (t.primary || '#FFD700') : item.asleep ? t.muted : t.text;
    return React.createElement(Box, {
      key: `sidebar-${index}`,
      width: buttonWidth,
      marginLeft: isRoom ? 0 : metrics.inset,
      flexShrink: 0,
      height: RAIL_BUTTON_ROWS,
      flexDirection: 'row',
      borderStyle: 'round',
      borderColor,
      backgroundColor: activeBg,
      borderBackgroundColor: activeBg,
    },
      React.createElement(Text, { color: indicator.color, backgroundColor: activeBg, dimColor: indicator.dim }, glyph),
      isRoom ? null : React.createElement(Text, { color: item.color, backgroundColor: activeBg }, '██'),
      React.createElement(Text, { color: indicator.nameColor || fg, backgroundColor: activeBg, bold: item.active || item.pending, underline: item.pending }, ` ${label}`));
  };

  return React.createElement(Box, {
    ref: rowRef,
    flexDirection: 'column',
    alignItems: 'flex-start',
    width,
    flexShrink: 0,
    paddingRight: metrics.gap,
  },
    renderRoomTab(stageItem),
    tabs.length ? React.createElement(Box, { key: 'sidebar-stage-gap', height: RAIL_STAGE_GAP_ROWS, flexShrink: 0 }) : null,
    hasAbove ? markerRow('▲', scroll, 'sidebar-above') : null,
    ...windowItems.map((item, i) => renderButton(item, i + 1)),
    hasBelow ? markerRow('▼', tabs.length - scroll - actualWindow, 'sidebar-below') : null);
}

/** Flat rail cursor keys in top-to-bottom order: each room tab, then its members. */
export function railCursorKeys(rooms) {
  const keys = [];
  for (const room of Array.isArray(rooms) ? rooms : []) {
    if (!room || !room.id) continue;
    keys.push(`room:${room.id}`);
    for (const member of Array.isArray(room.members) ? room.members : []) {
      if (member && member.name) keys.push(`member:${room.id}:${member.name}`);
    }
  }
  return keys;
}

/**
 * Move the rail cursor. With one room the room tab is the anchor (up/down jumps
 * to it, left/right walks the members); with several rooms the whole list moves
 * one button per press and wraps.
 */
export function nextRailCursor(keys, current, dir, linear = false) {
  if (!keys.length) return current;
  if (linear) {
    const idx = keys.indexOf(current);
    if (idx < 0) return dir === 'up' || dir === 'left' ? keys[keys.length - 1] : keys[0];
    if (dir === 'up' || dir === 'left') return keys[(idx - 1 + keys.length) % keys.length];
    if (dir === 'down' || dir === 'right') return keys[(idx + 1) % keys.length];
    return current;
  }
  const roomKey = keys[0];
  const members = keys.slice(1);
  if (current === roomKey) {
    if (dir === 'left' || dir === 'up') return members[members.length - 1] || current;
    return members[0] || current;
  }
  const idx = members.indexOf(current);
  if (idx < 0) return current;
  if (dir === 'up' || dir === 'down') return roomKey;
  if (dir === 'left') return idx > 0 ? members[idx - 1] : current;
  if (dir === 'right') return idx < members.length - 1 ? members[idx + 1] : current;
  return current;
}

/**
 * Multi-room rail: every room tab followed by its member buttons, top to
 * bottom. One room keeps the fixed-tab layout; several rooms scroll the whole
 * list in whole buttons. Inactive rooms render their members asleep because
 * only the active room has a live driver.
 */
export function MultiRoomSidebar({
  rooms, activeRoomId, view, cursor, unread, statuses, t, columns, tick,
  registerClickArea, approvalNames = new Set(), height = 20, onVisibleProfiles = null,
  skinMap = null,
}) {
  const metrics = railMetrics(columns);
  const width = metrics.width;
  const [scroll, setScroll] = React.useState(0);
  const single = rooms.length <= 1;
  const items = [];
  for (const room of rooms) {
    const isActiveRoom = room.id === activeRoomId;
    const roomKey = `room:${room.id}`;
    items.push({
      key: roomKey,
      kind: 'room',
      roomId: room.id,
      label: room.name || room.id,
      active: isActiveRoom && view === 'stage',
      pending: cursor === roomKey,
      indicator: { glyph: isActiveRoom && view === 'stage' ? '▣' : '', color: t.muted, dim: true },
    });
    for (const member of room.members || []) {
      const key = `member:${room.id}:${member.name}`;
      const st = isActiveRoom ? (statuses[member.name] || (member.connected ? 'ready' : 'connecting')) : 'not-ready';
      const count = isActiveRoom ? (unread[member.name] || 0) : 0;
      items.push({
        key,
        kind: 'profile',
        roomId: room.id,
        name: member.name,
        label: member.name.split(' · ')[0],
        color: tabAvatarColor(member, skinMap),
        active: isActiveRoom && view === member.name,
        pending: cursor === key,
        asleep: st === 'not-ready',
        indicator: tabIndicator({
          status: st, count, needsApproval: approvalNames.has(member.name), tick, t,
        }),
      });
    }
  }
  const fixedTab = single ? items[0] : null;
  const list = single ? items.slice(1) : items;
  const available = Math.max(
    SIDEBAR_ROW_STRIDE,
    single ? height - RAIL_BUTTON_ROWS - RAIL_STAGE_GAP_ROWS - 2 : height - 2,
  );
  const windowHeight = Math.max(1, Math.floor(available / SIDEBAR_ROW_STRIDE));
  const scrollMode = list.length > windowHeight;
  const actualWindow = scrollMode ? windowHeight : list.length;
  const maxScroll = Math.max(0, list.length - actualWindow);
  const selectedIndex = list.findIndex((item) => item.key === cursor);
  const manualScrollRef = React.useRef(false);

  React.useEffect(() => {
    manualScrollRef.current = false;
  }, [cursor, view, activeRoomId]);

  React.useEffect(() => {
    if (!scrollMode) {
      manualScrollRef.current = false;
      if (scroll !== 0) setScroll(0);
      return;
    }
    if (manualScrollRef.current) {
      if (scroll > maxScroll) setScroll(maxScroll);
      return;
    }
    const idx = selectedIndex < 0 ? 0 : selectedIndex;
    if (idx < scroll) setScroll(idx);
    else if (idx >= scroll + actualWindow) setScroll(Math.min(maxScroll, idx - actualWindow + 1));
  }, [scrollMode, actualWindow, selectedIndex, scroll, maxScroll]);

  const windowItems = list.slice(scroll, scroll + actualWindow);
  const windowKeyList = windowItems.map((item) => item.key);
  const windowKeySignature = windowKeyList.join('\u001f');
  const hasAbove = scrollMode && scroll > 0;
  const hasBelow = scrollMode && scroll + actualWindow < list.length;
  const rowRef = React.useRef(null);
  const clickRows = [];
  let clickY = 0;
  if (single) {
    clickRows.push({ key: fixedTab.key, start: 0, rows: RAIL_BUTTON_ROWS });
    clickY = RAIL_BUTTON_ROWS + RAIL_STAGE_GAP_ROWS;
  }
  if (hasAbove) clickY += 1;
  for (const item of windowItems) {
    clickRows.push({ key: item.key, start: clickY, rows: RAIL_BUTTON_ROWS });
    clickY += RAIL_BUTTON_ROWS;
  }

  React.useEffect(() => {
    if (!onVisibleProfiles) return;
    const names = windowItems
      .filter((item) => item.kind === 'profile' && item.roomId === activeRoomId)
      .map((item) => item.name);
    onVisibleProfiles(names);
  }, [onVisibleProfiles, windowKeySignature, activeRoomId]);

  useClickArea(rowRef, {
    key: 'sidebar',
    kind: 'sidebar',
    registerClickArea,
    build: () => ({
      rows: clickRows,
      onScroll: (delta) => {
        manualScrollRef.current = true;
        setScroll((current) => nextTabScroll(current, delta, maxScroll + 1));
      },
    }),
    deps: [scroll, actualWindow, list.length, windowKeySignature, activeRoomId],
  });

  const markerRow = (glyph, count, key) => React.createElement(Text, {
    key, width: metrics.roomWidth, color: t.muted, dimColor: true, wrap: 'truncate-end',
  }, `${glyph} ${count} more`);

  const renderRoomTab = (item) => {
    const fill = item.active
      ? (t.primary || '#FFD700')
      : item.pending ? (t.accent || '#f22c3b') : (t.muted || '#6b7280');
    const tabWidth = metrics.roomWidth + 1;
    const labelWidth = Math.max(3, tabWidth - 4);
    const label = fitText(item.label, labelWidth).padEnd(labelWidth, ' ');
    const indicator = item.indicator || { glyph: '', color: t.muted, dim: false };
    const glyph = fitText(indicator.glyph || '', 3).padEnd(3, ' ');
    return React.createElement(Box, {
      key: `sidebar-room-tab-${item.roomId}`,
      width: tabWidth,
      marginLeft: -1,
      flexShrink: 0,
      height: RAIL_BUTTON_ROWS,
      flexDirection: 'row',
      backgroundColor: fill,
    },
      React.createElement(Text, { color: '#000000', bold: true }, glyph),
      React.createElement(Text, { color: '#000000', bold: true }, ` ${label}`));
  };

  const renderButton = (item) => {
    const buttonWidth = metrics.memberWidth;
    const labelWidth = Math.max(3, buttonWidth - 8);
    const label = fitText(item.label, labelWidth).padEnd(labelWidth, ' ');
    const indicator = item.indicator || { glyph: '', color: t.muted, dim: false };
    const glyph = fitText(indicator.glyph || '', 3).padEnd(3, ' ');
    const activeBg = item.active ? '#262626' : undefined;
    const borderColor = item.active
      ? (t.primary || '#FFD700')
      : item.pending ? (t.accent || '#f22c3b') : item.asleep ? '#4a4a4a' : '#3f3f3f';
    const fg = item.active ? t.text : item.pending ? (t.primary || '#FFD700') : item.asleep ? t.muted : t.text;
    return React.createElement(Box, {
      key: `sidebar-${item.key}`,
      width: buttonWidth,
      marginLeft: metrics.inset,
      flexShrink: 0,
      height: RAIL_BUTTON_ROWS,
      flexDirection: 'row',
      borderStyle: 'round',
      borderColor,
      backgroundColor: activeBg,
      borderBackgroundColor: activeBg,
    },
      React.createElement(Text, { color: indicator.color, backgroundColor: activeBg, dimColor: indicator.dim }, glyph),
      React.createElement(Text, { color: item.color, backgroundColor: activeBg }, '██'),
      React.createElement(Text, { color: indicator.nameColor || fg, backgroundColor: activeBg, bold: item.active || item.pending, underline: item.pending }, ` ${label}`));
  };

  return React.createElement(Box, {
    ref: rowRef,
    flexDirection: 'column',
    alignItems: 'flex-start',
    width,
    flexShrink: 0,
    paddingRight: metrics.gap,
  },
    single ? renderRoomTab(fixedTab) : null,
    single && list.length ? React.createElement(Box, { key: 'sidebar-stage-gap', height: RAIL_STAGE_GAP_ROWS, flexShrink: 0 }) : null,
    hasAbove ? markerRow('▲', scroll, 'sidebar-above') : null,
    ...windowItems.map((item) => (item.kind === 'room' ? renderRoomTab(item) : renderButton(item))),
    hasBelow ? markerRow('▼', list.length - scroll - actualWindow, 'sidebar-below') : null);
}

/** Flat thread cursor keys: a solo profile or a group header, then a group's members. */
export function threadCursorKeys(threads, activeThreadId = null) {
  const keys = [];
  for (const thread of Array.isArray(threads) ? threads : []) {
    if (!thread || !thread.id) continue;
    keys.push(`thread:${thread.id}`);
    if (thread.group) {
      for (const member of thread.members || []) {
        if (member && member.name) keys.push(`member:${thread.id}:${member.name}`);
      }
    } else {
      if (activeThreadId != null && thread.id !== activeThreadId) continue;
      for (const leaf of thread.leaves || []) {
        keys.push(`leaf:${thread.id}:${leaf.delegationId}:${leaf.subagentId}`);
      }
      if (Array.isArray(thread.history) && thread.history.length) {
        keys.push(`history:${thread.id}:${thread.owner || thread.members[0].profile}`);
      }
      if (Array.isArray(thread.workers) && thread.workers.length) {
        keys.push(`worker:${thread.id}:${thread.owner || thread.members[0].profile}`);
      }
      if (Array.isArray(thread.delegated) && thread.delegated.length) {
        keys.push(`delegated-list:${thread.id}:${thread.owner || thread.members[0].profile}`);
      }
      if (Array.isArray(thread.cron) && thread.cron.length) {
        keys.push(`cron:${thread.id}:${thread.owner || thread.members[0].profile}`);
      }
    }
  }
  return keys;
}

/**
 * The rail key that carries the active lens. A solo thread's profile button is
 * its thread key; a group thread's member button is the member key. The cursor
 * must use the same key the rail renders, or the fallback lands on another
 * profile and two buttons look selected.
 */
export function railKeyForThread(threads, activeThreadId, lens) {
  const list = Array.isArray(threads) ? threads : [];
  const thread = list.find((t) => t && t.id === activeThreadId);
  if (!thread) return `thread:${activeThreadId}`;
  if (thread.group && lens !== 'stage') {
    const member = (thread.members || []).find((m) => m && m.name === lens);
    if (member) return `member:${thread.id}:${member.name}`;
  }
  return `thread:${thread.id}`;
}

export function nextThreadCursor(keys, current, dir) {
  if (!keys.length) return current;
  const idx = keys.indexOf(current);
  if (idx < 0) return dir === 'up' || dir === 'left' ? keys[keys.length - 1] : keys[0];
  if (dir === 'up' || dir === 'left') return keys[(idx - 1 + keys.length) % keys.length];
  if (dir === 'down' || dir === 'right') return keys[(idx + 1) % keys.length];
  return current;
}

/**
 * Thread rail: every profile is a thread; a group thread renders a group header
 * followed by its member buttons. The active thread's members come from the
 * live roster (status and unread apply); an inactive thread's members render
 * asleep. The whole list scrolls in whole buttons.
 */
/**
 * Order the thread rail by notification arrival: a thread with a landed
 * notification sorts above threads without one, and inside a group thread the
 * member with the most recent notification sorts to the top. Clearing a badge
 * does not remove the notification rank, so a click does not resort the rail.
 */
export function orderThreadsByRecency(threads, bubbles = [], notifiedAt = null, lastAt = null) {
  const last = new Map();
  if (lastAt && typeof lastAt === 'object') {
    for (const [name, value] of Object.entries(lastAt)) {
      const at = Number(value);
      if (Number.isFinite(at)) last.set(name, at);
    }
  } else {
    for (const bubble of Array.isArray(bubbles) ? bubbles : []) {
      const at = bubbleSpeechAt(bubble);
      if (at == null) continue;
      if (!last.has(bubble.speaker) || at > last.get(bubble.speaker)) last.set(bubble.speaker, at);
    }
  }
  const notifiedTime = (name) => {
    if (!notifiedAt || typeof notifiedAt !== 'object') return null;
    const at = Number(notifiedAt[name]);
    return Number.isFinite(at) ? at : null;
  };
  const ordered = (Array.isArray(threads) ? threads : []).map((thread, index) => {
    const members = thread.group ? orderTabsByLastSpeech(thread.members, bubbles, notifiedAt) : thread.members;
    let best = null;
    let notifiedBest = null;
    for (const member of members || []) {
      const at = last.get(member.name);
      if (at != null && (best === null || at > best)) best = at;
      const nt = notifiedTime(member.name);
      if (nt != null && (notifiedBest === null || nt > notifiedBest)) notifiedBest = nt;
    }
    return { thread: { ...thread, members }, index, notified: notifiedBest, at: best };
  });
  ordered.sort((a, b) => {
    const an = a.notified === null ? -Infinity : a.notified;
    const bn = b.notified === null ? -Infinity : b.notified;
    if (an !== bn) return bn - an;
    if (a.at === b.at) return a.index - b.index;
    if (a.at === null) return 1;
    if (b.at === null) return -1;
    return b.at - a.at;
  });
  return ordered.map((entry) => entry.thread);
}

const THREAD_BUTTON_ROWS = 3;
const GROUP_HEADER_ROWS = 1;

/**
 * Thread rail: every profile is a thread; a group thread renders a one-row
 * group header followed by its member buttons joined into one box. Solo
 * profile buttons touch vertically. The active thread's members come from the
 * live roster (status and unread apply); an inactive thread's members render
 * asleep. The list scrolls in whole blocks.
 */
export function ThreadSidebar({
  threads, activeThreadId, view, cursor, unread, statuses, t, columns, tick,
  registerClickArea, approvalNames = new Set(), height = 20, onVisibleProfiles = null,
  skinMap = null, workerMarks = {},
}) {
  const metrics = railMetrics(columns);
  const width = metrics.width;
  const [scroll, setScroll] = React.useState(0);
  const available = Math.max(THREAD_BUTTON_ROWS, height - 2);
  const blocks = [];
  for (const thread of threads) {
    const isActive = thread.active;
    const threadKey = `thread:${thread.id}`;
    if (thread.group) {
      const members = thread.members.map((member) => {
        const key = `member:${thread.id}:${member.name}`;
        const st = statuses[member.name] || (member.connected ? 'ready' : 'not-ready');
        const count = unread[member.name] || 0;
        const work = workerMarks[member.profile] || workerMarks[member.name] || '';
        return {
          key,
          kind: 'profile',
          threadId: thread.id,
          name: member.name,
          label: member.name.split(' · ')[0],
          color: tabAvatarColor(member, skinMap),
          active: isActive && view === member.name,
          pending: cursor === key,
          asleep: !work && st === 'not-ready',
          indicator: tabIndicator({
            status: st, count, needsApproval: approvalNames.has(member.name), tick, t,
            work,
          }),
        };
      });
      blocks.push({
        kind: 'group',
        key: threadKey,
        threadId: thread.id,
        label: `group · ${members.length}`,
        active: isActive && view === 'stage',
        pending: cursor === threadKey,
        members,
        rows: GROUP_HEADER_ROWS + members.length + 2,
      });
    } else {
      const member = thread.members[0];
      if (!member) continue;
      const st = statuses[member.name] || (member.connected ? 'ready' : 'not-ready');
      const count = unread[member.name] || 0;
      const work = workerMarks[member.profile] || workerMarks[member.name] || '';
      const leaves = Array.isArray(thread.leaves) ? thread.leaves : [];
      const history = Array.isArray(thread.history) ? thread.history : [];
      const workers = Array.isArray(thread.workers) ? thread.workers : [];
      const delegated = Array.isArray(thread.delegated) ? thread.delegated : [];
      const cron = Array.isArray(thread.cron) ? thread.cron : [];
      const fixedSubRows = (history.length ? 1 : 0) + (workers.length ? 1 : 0)
        + (delegated.length ? 1 : 0) + (cron.length ? 1 : 0);
      const subRowBudget = Math.max(0, available - THREAD_BUTTON_ROWS);
      const leafBudget = Math.max(0, subRowBudget - fixedSubRows - 1);
      const visibleLeaves = isActive ? leaves.slice(0, leafBudget) : [];
      const moreLeaves = isActive ? Math.max(0, leaves.length - visibleLeaves.length) : 0;
      const subRows = isActive
        ? visibleLeaves.length + fixedSubRows + (moreLeaves ? 1 : 0)
        : 0;
      blocks.push({
        kind: 'solo',
        key: threadKey,
        threadId: thread.id,
        owner: thread.owner || member.profile,
        name: member.name,
        label: member.name.split(' · ')[0],
        color: tabAvatarColor(member, skinMap),
        active: isActive,
        pending: cursor === threadKey,
        asleep: !work && st === 'not-ready',
        indicator: tabIndicator({
          status: st, count, needsApproval: approvalNames.has(member.name), tick, t,
          work,
        }),
        rows: THREAD_BUTTON_ROWS + subRows,
        leaves, visibleLeaves, moreLeaves, history, workers, delegated, cron,
      });
    }
  }
  const windowBlocks = (start) => {
    const out = [];
    let used = 0;
    for (let i = start; i < blocks.length; i += 1) {
      const block = blocks[i];
      if (out.length && used + block.rows > available) break;
      out.push(block);
      used += block.rows;
    }
    return out;
  };
  const maxScroll = Math.max(0, blocks.length - 1);
  const selectedBlock = blocks.findIndex((block) => (
    block.key === cursor || (block.members || []).some((m) => m.key === cursor)
  ));
  // A notification orb must stay visible: the rail sorts unread threads first,
  // so scroll to the first unread block instead of hiding it below the active
  // thread's sub rows.
  const unreadSignature = Object.keys(unread || {})
    .filter((name) => Number(unread[name]) > 0)
    .sort()
    .join('|');
  const firstUnreadIdx = blocks.findIndex((block) => {
    if (block.kind === 'group') {
      return (block.members || []).some((m) => (
        m.indicator && m.indicator.glyph === '●' && m.indicator.color === '#5aa9ff'
      ));
    }
    return block.indicator && block.indicator.glyph === '●' && block.indicator.color === '#5aa9ff';
  });
  const manualScrollRef = React.useRef(false);
  React.useEffect(() => {
    manualScrollRef.current = false;
  }, [cursor, view, activeThreadId, unreadSignature]);
  React.useEffect(() => {
    if (blocks.length <= 1) {
      manualScrollRef.current = false;
      if (scroll !== 0) setScroll(0);
      return;
    }
    if (manualScrollRef.current) {
      if (scroll > maxScroll) setScroll(maxScroll);
      return;
    }
    const idx = firstUnreadIdx >= 0 ? firstUnreadIdx : (selectedBlock < 0 ? 0 : selectedBlock);
    const visibleNow = windowBlocks(scroll);
    const firstIdx = visibleNow.length ? blocks.indexOf(visibleNow[0]) : 0;
    const lastIdx = visibleNow.length ? blocks.indexOf(visibleNow[visibleNow.length - 1]) : 0;
    if (idx < firstIdx) {
      setScroll(idx);
    } else if (idx > lastIdx) {
      let start = idx;
      let used = blocks[idx].rows;
      while (start > 0 && used + blocks[start - 1].rows <= available) {
        start -= 1;
        used += blocks[start].rows;
      }
      setScroll(start);
    }
  }, [selectedBlock, scroll, blocks.length, available, firstUnreadIdx]);
  const visible = windowBlocks(scroll);
  const visibleSignature = visible.map((block) => {
    const members = (block.members || []).map((member) => member.key).join(',');
    const leaves = block.active ? (block.visibleLeaves || []).map((leaf) => `${leaf.delegationId}:${leaf.subagentId}`).join(',') : '';
    const history = block.active ? (block.history || []).length : 0;
    const workers = block.active ? (block.workers || []).map((w) => `${w.kind}:${w.status}`).join(',') : '';
    const delegated = block.active ? (block.delegated || []).map((c) => `${c.profile}:${c.cardId}`).join(',') : '';
    const cron = block.active ? (block.cron || []).map((c) => `${c.id}:${c.next_run_at}`).join(',') : '';
    return members
      ? `${block.key}:${members}`
      : `${block.key}:${leaves}|${history}|${workers}|${delegated}|${cron}|${block.moreLeaves || 0}`;
  }).join('\u001f');
  const hasAbove = scroll > 0;
  const lastVisibleIdx = visible.length ? blocks.indexOf(visible[visible.length - 1]) : 0;
  const hasBelow = visible.length > 0 && lastVisibleIdx < blocks.length - 1;
  const rowRef = React.useRef(null);
  const clickRows = [];
  let clickY = hasAbove ? 1 : 0;
  for (const block of visible) {
    if (block.kind === 'solo') {
      clickRows.push({ key: block.key, start: clickY, rows: THREAD_BUTTON_ROWS });
      clickY += THREAD_BUTTON_ROWS;
      if (block.active) {
        for (const leaf of block.visibleLeaves || []) {
          clickRows.push({
            key: `leaf:${block.threadId}:${leaf.delegationId}:${leaf.subagentId}`,
            start: clickY,
            rows: 1,
          });
          clickY += 1;
        }
        if (block.moreLeaves > 0) {
          clickRows.push({ key: null, start: clickY, rows: 1 });
          clickY += 1;
        }
        if ((block.history || []).length) {
          clickRows.push({
            key: `history:${block.threadId}:${block.owner || block.name}`,
            start: clickY,
            rows: 1,
          });
          clickY += 1;
        }
        if ((block.workers || []).length) {
          clickRows.push({
            key: `worker:${block.threadId}:${block.owner || block.name}`,
            start: clickY,
            rows: 1,
          });
          clickY += 1;
        }
        if ((block.delegated || []).length) {
          clickRows.push({
            key: `delegated-list:${block.threadId}:${block.owner || block.name}`,
            start: clickY,
            rows: 1,
          });
          clickY += 1;
        }
        if ((block.cron || []).length) {
          clickRows.push({
            key: `cron:${block.threadId}:${block.owner || block.name}`,
            start: clickY,
            rows: 1,
          });
          clickY += 1;
        }
      }
    } else {
      clickRows.push({ key: block.key, start: clickY, rows: GROUP_HEADER_ROWS });
      clickY += GROUP_HEADER_ROWS;
      const members = block.members;
      clickRows.push({ key: members[0].key, start: clickY, rows: 1 });
      clickY += 1;
      for (const member of members) {
        clickRows.push({ key: member.key, start: clickY, rows: 1 });
        clickY += 1;
      }
      clickRows.push({ key: members[members.length - 1].key, start: clickY, rows: 1 });
      clickY += 1;
    }
  }
  React.useEffect(() => {
    if (!onVisibleProfiles) return;
    const names = [];
    for (const block of visible) {
      if (block.kind === 'solo' && block.threadId === activeThreadId) names.push(block.name);
      if (block.kind === 'group' && block.threadId === activeThreadId) {
        for (const member of block.members) names.push(member.name);
      }
    }
    onVisibleProfiles(names);
  }, [onVisibleProfiles, visibleSignature, activeThreadId]);
  useClickArea(rowRef, {
    key: 'sidebar',
    kind: 'sidebar',
    registerClickArea,
    build: () => ({
      rows: clickRows,
      onScroll: (delta) => {
        manualScrollRef.current = true;
        setScroll((current) => Math.max(0, Math.min(maxScroll, current + delta)));
      },
    }),
    deps: [scroll, visibleSignature, activeThreadId],
  });
  const markerRow = (glyph, count, key) => React.createElement(Text, {
    key, width: metrics.roomWidth, color: t.muted, dimColor: true, wrap: 'truncate-end',
  }, `${glyph} ${count} more`);
  const renderGroupHeader = (block) => {
    const labelWidth = Math.max(3, metrics.roomWidth - 4);
    const label = fitText(block.label, labelWidth).padEnd(labelWidth, ' ');
    const glyph = fitText(block.active ? '▾' : '▸', 3).padEnd(3, ' ');
    const color = block.active ? (t.primary || '#FFD700') : t.muted;
    return React.createElement(Box, {
      key: `sidebar-${block.key}`,
      width: metrics.roomWidth,
      flexShrink: 0,
      height: GROUP_HEADER_ROWS,
      flexDirection: 'row',
    },
      React.createElement(Text, { color, bold: block.active || block.pending }, glyph),
      React.createElement(Text, { color, bold: block.active || block.pending, underline: block.pending, wrap: 'truncate-end' }, label));
  };
  const renderSolo = (block) => {
    const buttonWidth = metrics.memberWidth;
    const labelWidth = Math.max(3, buttonWidth - 8);
    const label = fitText(block.label, labelWidth).padEnd(labelWidth, ' ');
    const indicator = block.indicator || { glyph: '', color: t.muted, dim: false };
    const glyph = fitText(indicator.glyph || '', 3).padEnd(3, ' ');
    const activeBg = block.active ? '#262626' : undefined;
    const borderColor = block.active
      ? (t.primary || '#FFD700')
      : block.pending ? (t.accent || '#f22c3b') : block.asleep ? '#4a4a4a' : '#3f3f3f';
    const fg = block.active ? t.text : block.pending ? (t.primary || '#FFD700') : block.asleep ? t.muted : t.text;
    const button = React.createElement(Box, {
      key: `sidebar-${block.key}`,
      width: buttonWidth,
      marginLeft: metrics.inset,
      flexShrink: 0,
      height: THREAD_BUTTON_ROWS,
      flexDirection: 'row',
      borderStyle: 'round',
      borderColor,
      backgroundColor: activeBg,
      borderBackgroundColor: activeBg,
    },
      React.createElement(Text, { color: indicator.color, backgroundColor: activeBg, dimColor: indicator.dim }, glyph),
      React.createElement(Text, { color: block.color, backgroundColor: activeBg }, '██'),
      React.createElement(Text, { color: indicator.nameColor || fg, backgroundColor: activeBg, bold: block.active || block.pending, underline: block.pending }, ` ${label}`));
    const leafWidth = Math.max(3, buttonWidth - 5);
    const leafRows = (block.visibleLeaves || []).map((leaf, i) => {
      const leafKey = `leaf:${block.threadId}:${leaf.delegationId}:${leaf.subagentId}`;
      const pending = cursor === leafKey;
      const indent = leaf.nested ? '    ' : '  ';
      const leafLabel = fitText(leaf.goal || leaf.subagentId || 'leaf', leafWidth - (leaf.nested ? 2 : 0)).padEnd(leafWidth, ' ');
      return React.createElement(Box, {
        key: `leaf-${block.key}-${i}`,
        width: buttonWidth,
        marginLeft: metrics.inset,
        flexShrink: 0,
        height: 1,
        flexDirection: 'row',
      },
        React.createElement(Text, {
          color: pending ? (t.primary || '#FFD700') : t.muted,
          backgroundColor: pending ? '#3a3000' : undefined,
          bold: pending,
          dimColor: false,
        }, `${indent}${pending ? '▸' : ' '}🍃 `),
        React.createElement(Text, {
          color: pending ? (t.primary || '#FFD700') : t.text,
          backgroundColor: pending ? '#3a3000' : undefined,
          bold: pending,
          wrap: 'truncate-end',
        }, leafLabel));
    });
    const subRow = (key, glyph, label, pending) => React.createElement(Box, {
      key,
      width: buttonWidth,
      marginLeft: metrics.inset,
      flexShrink: 0,
      height: 1,
      flexDirection: 'row',
    },
      React.createElement(Text, {
        color: pending ? (t.primary || '#FFD700') : t.muted,
        backgroundColor: pending ? '#3a3000' : undefined,
        bold: pending,
        dimColor: false,
      }, pending ? '▸ ' : '  '),
      React.createElement(Text, { color: pending ? (t.primary || '#FFD700') : t.muted, dimColor: false }, `${glyph} `),
      React.createElement(Text, {
        color: pending ? (t.primary || '#FFD700') : t.text,
        backgroundColor: pending ? '#3a3000' : undefined,
        bold: pending,
        wrap: 'truncate-end',
      },
        fitText(label, leafWidth).padEnd(leafWidth, ' ')));
    const moreRows = block.moreLeaves > 0
      ? [subRow(`more-${block.key}`, '▼', `${block.moreLeaves} more`, false)]
      : [];
    const historyRows = (block.history || []).length
      ? [subRow(`history-${block.key}`, '⧗', 'leaves',
        cursor === `history:${block.threadId}:${block.owner}`)]
      : [];
    const workerRows = (block.workers || []).length
      ? [subRow(`worker-${block.key}`, '🐝', `worker · ${block.workers[0].kind || 'compute'}`,
        cursor === `worker:${block.threadId}:${block.owner}`)]
      : [];
    const delegatedRows = (block.delegated || []).length
      ? [subRow(`delegated-list-${block.key}`, '↳', `delegated · ${block.delegated.length}`,
        cursor === `delegated-list:${block.threadId}:${block.owner || block.name}`)]
      : [];
    const cronRows = (block.cron || []).length
      ? [subRow(`cron-${block.key}`, '⏰', 'cron',
        cursor === `cron:${block.threadId}:${block.owner || block.name}`)]
      : [];
    return block.active
      ? [button, ...leafRows, ...moreRows, ...historyRows, ...workerRows, ...delegatedRows, ...cronRows]
      : [button];
  };
  const renderGroupBox = (block) => {
    const buttonWidth = metrics.memberWidth;
    const labelWidth = Math.max(3, buttonWidth - 8);
    const borderColor = '#3f3f3f';
    const rows = block.members.map((member) => {
      const label = fitText(member.label, labelWidth).padEnd(labelWidth, ' ');
      const indicator = member.indicator || { glyph: '', color: t.muted, dim: false };
      const glyph = fitText(indicator.glyph || '', 3).padEnd(3, ' ');
      const fg = member.active ? t.text : member.pending ? (t.primary || '#FFD700') : member.asleep ? t.muted : t.text;
      return React.createElement(Box, {
        key: `sidebar-${member.key}`,
        width: buttonWidth - 2,
        flexShrink: 0,
        height: 1,
        flexDirection: 'row',
        backgroundColor: member.active ? '#262626' : undefined,
      },
        React.createElement(Text, { color: indicator.color, backgroundColor: member.active ? '#262626' : undefined, dimColor: indicator.dim }, glyph),
        React.createElement(Text, { color: member.color, backgroundColor: member.active ? '#262626' : undefined }, '██'),
        React.createElement(Text, { color: indicator.nameColor || fg, backgroundColor: member.active ? '#262626' : undefined, bold: member.active || member.pending, underline: member.pending }, ` ${label}`));
    });
    return React.createElement(Box, {
      key: `sidebar-box-${block.key}`,
      width: buttonWidth,
      marginLeft: metrics.inset,
      flexShrink: 0,
      flexDirection: 'column',
      borderStyle: 'round',
      borderColor,
    }, ...rows);
  };
  return React.createElement(Box, {
    ref: rowRef,
    flexDirection: 'column',
    alignItems: 'flex-start',
    width,
    flexShrink: 0,
    paddingRight: metrics.gap,
  },
    hasAbove ? markerRow('▲', scroll, 'sidebar-above') : null,
    ...visible.flatMap((block) => (block.kind === 'group' ? [renderGroupHeader(block), renderGroupBox(block)] : renderSolo(block))),
    hasBelow ? markerRow('▼', blocks.length - 1 - lastVisibleIdx, 'sidebar-below') : null);
}
