/**
 * Stage root component: fixed frame, rail, transcript window, composer, and input.
 * Extracted verbatim from entry.mjs at v0.93.0.
 */
import React from 'react';
import { Box, Text, useApp, useInput, usePaste, useBoxMetrics, useWindowSize, useStdin } from 'ink';
import { resolveStatusSource } from './status.mjs';
import { slashCatalogItems, parseStatusbarCommand, parseQueueCommand, parsePasteCommand, parseImageCommand, parseCopyCommand, parseStageCommand, parseBoardCommand, steerLeafPayload, looksLikeSwarmOffer, composerToken, isAtWord, isPathWord, mergeAtItems, replaceComposerToken, splitSlashCommand } from './commands.mjs';
import { parseStockComposerCommand } from './stock-commands.mjs';
import { bubbleLineBudget, virtualTranscriptWindow, bubbleOffset, timeBuckets, scrollbarLines, scrollbarSpeakers, transcriptOrder } from './transcript-model.mjs';
import { readableColor, fitText, fitTail } from './text-utils.mjs';
import { ProfileSidebar, sidebarWidthFor, sidebarItemAt, orderTabsByLastSpeech, nextTabCursor, railCursorKeys, nextRailCursor, threadCursorKeys, nextThreadCursor, profileColorMap, SCROLLBAR_WIDTH, RIGHT_GAP, TIMELINE_WIDTH } from './rail.mjs';
import { StagePanelBar, StatusDataRow, PromptSizePanel, BoardPanel, ActivityPanel, LeafPanel, LeafHistoryPanel, WorkerPanel } from './status-board.mjs';
import { wordLeft, wordRight, lineNav, killToLineStart, killToLineEnd, sanitizeComposerInput, COMPOSER_MAX_LINES } from './composer.mjs';
import { ComposerHost, createComposerStore, slashModel } from './composer-host.mjs';
import { expandTokens, stripPasteChips } from './paste.mjs';
import { initWheelAccelForHost, computeWheelStep, initPrecisionWheel, computePrecisionWheelStep, wheelDirection, WHEEL_SCROLL_STEP } from './wheel.mjs';
import { MemoBubble } from './bubble.mjs';
import { copyToClipboard } from './clipboard.mjs';
import { isEnterKey, approvalAction, approvalCardRows, approvalLayout, ApprovalCard } from './approval-card.mjs';
import { TranscriptScrollbar, BlankColumn, TimelineRail } from './scroll-columns.mjs';
import { buildTheme, displayBubble, lensBubbles, resolveUserTargets, approvalsForProfile } from './stage-model.mjs';
import { BootFrame, StageTitleScreen } from './stage-chrome.mjs';
import { useHostedRoom } from './hosted-room.mjs';
import { STAGE_VERSION, promptSizeEnabled, boardEnabled, activityEnabled, ROOM_ID } from './stage-config.mjs';
import { resolveRailActivation, railTargetsFor, threadIdFor } from './room-registry.mjs';

const h = React.createElement;







































/**
 * Widths for the Stage body. `bodyWidth` is the full row area to the right of
 * the profile rail, including the right rail itself, so the composer and data
 * row span the terminal; the transcript is the body minus the right rail.
 *
 * A narrow terminal drops the timeline and keeps only the gap plus scrollbar.
 */
export function stageWidths(columns, view = 'stage') {
  const sidebarWidth = sidebarWidthFor(columns);
  const fullWidth = Math.max(20, columns - 2 - sidebarWidth);
  let rightRailWidth = RIGHT_GAP + TIMELINE_WIDTH + RIGHT_GAP + SCROLLBAR_WIDTH;
  const bodyWidth = fullWidth;
  let reserveTimeline = true;
  let showTimeline = view === 'stage';
  if (bodyWidth - rightRailWidth < 60) {
    // A narrow terminal cannot hold the timeline; keep the same gap + scrollbar.
    rightRailWidth = RIGHT_GAP + SCROLLBAR_WIDTH;
    reserveTimeline = false;
    showTimeline = false;
  }
  const transcriptWidth = Math.max(20, bodyWidth - rightRailWidth);
  return {
    sidebarWidth,
    rightRailWidth,
    bodyWidth,
    reserveTimeline,
    showTimeline,
    transcriptWidth,
    bubbleWidth: Math.max(20, transcriptWidth - 6),
  };
}

/**
 * Keep one derived value across renders until a dependency changes. This is a
 * ref comparison, not a hook, so it is safe in the render body after the early
 * boot returns. Dependencies are compared with Object.is.
 */
function memoFrom(holder, deps, compute) {
  const prev = holder.current;
  if (prev && prev.deps.length === deps.length
    && prev.deps.every((value, index) => Object.is(value, deps[index]))) {
    return prev.value;
  }
  const value = compute();
  holder.current = { deps, value };
  return value;
}

function Stage({ redraw } = {}) {
  const app = useApp();
  const { stdin } = useStdin();
  const { columns, rows } = useWindowSize();
  const [view, setView] = React.useState('stage');
  const [leafTarget, setLeafTarget] = React.useState(null);
  const [historyTarget, setHistoryTarget] = React.useState(null);
  const [workerTarget, setWorkerTarget] = React.useState(null);
  const [activeRoomId, setActiveRoomId] = React.useState(ROOM_ID);
  const [titleScreenOpen, setTitleScreenOpen] = React.useState(true);
  const pendingTitleEnterRef = React.useRef(false);
  const {
    sidebarWidth, rightRailWidth, bodyWidth, reserveTimeline, showTimeline,
    transcriptWidth, bubbleWidth,
  } = stageWidths(columns, view);
  const viewRef = React.useRef('stage');
  const lastLensRef = React.useRef('');
  viewRef.current = view;
  const roomRef = React.useRef(null);
  const switchRoomRef = React.useRef(null);
  const leafMessagesRef = React.useRef(null);
  const historyLeavesRef = React.useRef(null);
  const workerMessagesRef = React.useRef(null);
  const visibleProfilesRef = React.useRef(new Set());
  const orderedRosterRef = React.useRef(null);
  const speakerColorsRef = React.useRef(null);
  const scrollbarSegmentsRef = React.useRef(null);
  const lensRef = React.useRef(null);
  const lastResponseRef = React.useRef(null);
  const activeRef = React.useRef(null);
  const getActiveProfiles = React.useCallback(() => {
    const r = roomRef.current;
    if (!r) return new Set();
    const active = new Set();
    for (const row of r.roster || []) {
      if (!row || !row.profile) continue;
      if (row.isDefault) active.add(row.profile);
      if (row.name === r.focusName || row.name === viewRef.current) active.add(row.profile);
      if (visibleProfilesRef.current.has(row.name)) active.add(row.profile);
      const status = r.statuses?.[row.name];
      if (status && status !== 'not-ready') active.add(row.profile);
    }
    return active;
  }, []);
  const room = useHostedRoom(viewRef, getActiveProfiles, activeRoomId);
  roomRef.current = room;
  React.useEffect(() => {
    if (!titleScreenOpen || !room.online || !pendingTitleEnterRef.current) return;
    pendingTitleEnterRef.current = false;
    setTitleScreenOpen(false);
  }, [room.online, titleScreenOpen]);
  const feedRefreshRef = React.useRef(null);
  feedRefreshRef.current = room.refreshFeed;
  const onVisibleProfiles = React.useCallback((keys) => {
    visibleProfilesRef.current = new Set(keys);
    setTimeout(() => feedRefreshRef.current?.(), 0);
  }, []);
  // Slash catalogs are profile-scoped: STAGE uses the focused profile, and a
  // lens uses that member. Never fall back to the launch profile's catalog.
  const activeProfileName = view === 'stage' ? room.focusName : view;
  const activeProfileRow = room.roster.find((r) => r.name === activeProfileName)
    || room.roster.find((r) => r.profile === activeProfileName);
  const skillsProfile = activeProfileRow ? activeProfileRow.profile : '';
  // Image queued on a profile session by /paste or /image; the gateway attaches
  // it to that profile's next turn and clears its queue.
  const [queuedImage, setQueuedImage] = React.useState(null);
  React.useEffect(() => {
    if (view === 'stage' || !activeProfileRow || !activeProfileRow.profile) return;
    const timer = setTimeout(() => {
      feedRefreshRef.current?.(activeProfileRow.profile);
    }, 0);
    return () => clearTimeout(timer);
  }, [view, activeProfileRow && activeProfileRow.profile]);
  // Tab order is a render-time projection: notified tabs float to the top in
  // notification time order, then the profile that spoke most recently.
  // Clearing a badge does not remove the notification rank, so a click does not
  // resort the rail. The frozen room roster itself is not reordered.
  const orderedRoster = memoFrom(orderedRosterRef, [room.roster, room.bubbles, room.notifiedAt], () =>
    orderTabsByLastSpeech(room.roster, room.bubbles, room.notifiedAt));
  // A profile's bubble edge uses the same accent color as its rail avatar block.
  const speakerColors = memoFrom(speakerColorsRef, [room.roster, room.profileSkins, room.skinRevision], () => profileColorMap(room.roster, room.profileSkins));
  // Every seated profile keeps a rail button, including a sleeping one, so its
  // lens and historical dialogue bubbles stay visible and reachable. A sleeping
  // button renders the dim empty-circle state; selecting it shows history
  // without waking the profile.
  const tabRoster = orderedRoster;
  const railThreads = room.threads || [];
  const railKeys = threadCursorKeys(railThreads);
  const railKeySignature = railKeys.join('|');
  const railTargets = React.useMemo(() => railTargetsFor(railThreads), [railThreads]);
  const [tabCursor, setTabCursor] = React.useState(`thread:${ROOM_ID}`);
  const tabCursorRef = React.useRef(`thread:${ROOM_ID}`);
  tabCursorRef.current = tabCursor;
  const pendingLensRef = React.useRef(null);
  const activeThread = room.threadId || activeRoomId;
  const copyBubble = React.useCallback((text) => {
    const ok = copyToClipboard(text);
    if (!ok) room.setNotice('copy failed');
    return ok;
  }, [room.setNotice]);
  const [approvalSel, setApprovalSel] = React.useState(0);
  const approvalSelRef = React.useRef(0);
  const approvalNames = new Set(room.approvals.map((a) => a && a.bot && a.bot.name).filter(Boolean));
  const approvalsForView = approvalsForProfile(room.approvals, view);
  const viewApproval = approvalsForView[0] || null;
  const approvalKey = viewApproval ? viewApproval.request_id : '';
  React.useEffect(() => {
    approvalSelRef.current = 0;
    setApprovalSel(0);
  }, [approvalKey, view]);
  const pickerOpenRef = React.useRef(false);
  const [statusBarMode, setStatusBarMode] = React.useState('bottom');
  // The draft lives outside Stage state. A glyph re-renders ComposerHost only.
  // Stage hears about it when the wrapped row count or the slash menu height changes.
  const draftDepsRef = React.useRef({});
  const draftStoreRef = React.useRef(null);
  if (draftStoreRef.current == null) draftStoreRef.current = createComposerStore(draftDepsRef);
  const draft = draftStoreRef.current;
  const [composerVisibleLines, setComposerVisibleLines] = React.useState(1);
  const [slashMenuRows, setSlashMenuRows] = React.useState(0);
  const onComposerLines = React.useCallback((n) => {
    setComposerVisibleLines((prev) => (prev === n ? prev : n));
  }, []);
  const onSlashRows = React.useCallback((n) => {
    setSlashMenuRows((prev) => (prev === n ? prev : n));
  }, []);

  const [pickerOpen, setPickerOpen] = React.useState(false);
  pickerOpenRef.current = pickerOpen;
  const [pickerMode, setPickerMode] = React.useState(null);
  const [pickerIndex, setPickerIndex] = React.useState(0);
  const [lastProfile, setLastProfile] = React.useState(null);
  const [slashOpen, setSlashOpen] = React.useState(false);
  const [slashIndex, setSlashIndex] = React.useState(0);
  const [skillCatalog, setSkillCatalog] = React.useState([]);
  const [skillCatalogState, setSkillCatalogState] = React.useState('idle');
  const [skillCatalogError, setSkillCatalogError] = React.useState('');
  const [atItems, setAtItems] = React.useState([]);
  const [composerRev, setComposerRev] = React.useState(0);
  const [scrollUp, setScrollUp] = React.useState(0);
  const slashIndexRef = React.useRef(0);
  slashIndexRef.current = slashIndex;
  draftDepsRef.current = {
    notify: (msg) => roomRef.current?.setNotice?.(msg),
    isBlocked: () => !!(roomRef.current && roomRef.current.approvals.length),
    onPasteDismiss: () => {
      setPickerOpen(false);
      setPickerMode(null);
      setSlashOpen(false);
    },
    getHistoryEntries: () => {
      const bubbles = roomRef.current ? roomRef.current.bubbles : [];
      const current = viewRef.current;
      return (current === 'stage' ? bubbles : lensBubbles(bubbles, current))
        .filter((b) => b && b.role === 'user' && String(b.text || '').trim())
        .map((b) => ({
          text: String(b.text),
          pastes: Array.isArray(b.pastes)
            ? b.pastes.map((item) => ({ label: String(item.label), text: String(item.text) }))
            : [],
        }));
    },
  };
  usePaste((value) => draft.paste(value));
  const resetComposerAfterSend = React.useCallback(() => {
    draft.reset();
    setSlashOpen(false);
    setScrollUp(0);
  }, [draft]);
  const viewportRef = React.useRef(null);
  const viewportHeightRef = React.useRef(0);
  const bannerRef = React.useRef(null);
  const scrollMaxRef = React.useRef(0);
  const heightCacheRef = React.useRef(new WeakMap());
  const transcriptRef = React.useRef(null);
  const viewportMetrics = useBoxMetrics(viewportRef);
  const scrollBy = React.useCallback((delta) => {
    setScrollUp((s) => Math.max(0, Math.min(scrollMaxRef.current, s + delta)));
  }, []);
  const wheelAccelRef = React.useRef(initWheelAccelForHost());
  const precisionWheelRef = React.useRef(initPrecisionWheel());
  const clickAreasRef = React.useRef(new Map());
  const clickHandlerRef = React.useRef(null);
  const registerClickArea = React.useCallback((key, area) => {
    if (key == null) return;
    if (area) clickAreasRef.current.set(key, area);
    else clickAreasRef.current.delete(key);
  }, []);

  React.useEffect(() => {
    const onData = (chunk) => {
      const text = String(chunk);
      for (const match of text.matchAll(/\u001b\[<(\d+);(\d+);(\d+)([Mm])/g)) {
        const button = Number(match[1]);
        const x = Number(match[2]) - 1;
        const y = Number(match[3]) - 1;
        const kind = match[4];
        if (kind === 'M' && (button === 32 || button === 33)) {
          const bar = clickAreasRef.current.get('transcript-scrollbar');
          if (bar && x >= bar.left && x < bar.left + bar.width
              && y >= bar.top && y < bar.top + bar.height) {
            bar.onScrollTo?.(y);
          }
          continue;
        }
        if (kind === 'm') {
          continue;
        }
        const dir = wheelDirection(button);
        if (dir !== 0) {
          const wheelUp = dir > 0;
          const sidebarArea = clickAreasRef.current.get('sidebar');
          const overSidebar = sidebarArea
            && x >= sidebarArea.left && x < sidebarArea.left + sidebarArea.width
            && y >= sidebarArea.top && y < sidebarArea.top + sidebarArea.height;
          if (overSidebar && typeof sidebarArea.onScroll === 'function') {
            // Wheel up moves toward the top of the rail; wheel down moves toward
            // the bottom. The rail scrolls one profile per notch.
            sidebarArea.onScroll(wheelUp ? -1 : 1);
            continue;
          }
          const timelineArea = clickAreasRef.current.get('timeline');
          const overTimeline = timelineArea
            && x >= timelineArea.left && x < timelineArea.left + timelineArea.width
            && y >= timelineArea.top && y < timelineArea.top + timelineArea.height;
          if (overTimeline && typeof timelineArea.onScroll === 'function') {
            timelineArea.onScroll(wheelUp ? -1 : 1);
            continue;
          }
          // Stock TUI parity: one row per wheel event at rest, with ramped
          // acceleration for sustained native wheels and decay for xterm.js.
          const now = Date.now();
          const hasModifier = (button & 8) !== 0 || (button & 16) !== 0;
          const precision = computePrecisionWheelStep(precisionWheelRef.current, dir, hasModifier, now);
          if (precision.active) {
            if (precision.entered) wheelAccelRef.current = initWheelAccelForHost();
            if (precision.rows) scrollBy(dir * WHEEL_SCROLL_STEP);
            continue;
          }
          const rows = computeWheelStep(wheelAccelRef.current, dir, now);
          if (rows) scrollBy(dir * rows * WHEEL_SCROLL_STEP);
          continue;
        }
        if (kind === 'M' && button === 0) clickHandlerRef.current?.(x, y);
      }
    };
    process.stdin.on('data', onData);
    return () => process.stdin.off('data', onData);
  }, [scrollBy]);

  const pickerOptions = room.roster;
  const pickerRows = [...pickerOptions, { name: 'Back', profile: '__back__', isBack: true }];

  const t = room.theme || buildTheme({});
  const composerMaxLines = Math.max(1, Math.min(COMPOSER_MAX_LINES, rows - 11));
  const composerRows = composerVisibleLines + 2;

  // Fixed chrome: version row, scroll-hint row, optional data row, the composer
  // (its two rules plus every visible wrapped row), bottom rule, and an optional
  // notice row. Menu rows are budgeted separately.
  const queuedImageVisible = !!(queuedImage && skillsProfile && queuedImage.profile === skillsProfile);
  // Debug-only prompt-size panel: its own row beside the data row, never a
  // stock data-row field. It reads the last per-turn ledger entry from the room
  // driver; the ledger is empty until a member turn has been submitted.
  const promptSizeEntry = promptSizeEnabled() ? room.promptSize() : null;
  const promptSizeVisible = !!promptSizeEntry;
  const boardEntry = boardEnabled() ? room.boardState() : null;
  const boardVisible = !!boardEntry;
  const activityRowsList = activityEnabled() ? (room.activity || []) : [];
  const activityMaxRows = 8;
  const activityVisible = activityRowsList.length > 0;
  const activityRows = activityVisible
    ? Math.min(activityRowsList.length, activityMaxRows) + (activityRowsList.length > activityMaxRows ? 1 : 0)
    : 0;
  const fixedChromeRows = 1 + 1 + (statusBarMode !== 'off' ? 1 : 0) + (promptSizeVisible ? 1 : 0) + (boardVisible ? 1 : 0) + activityRows + composerRows + 1 + (room.notice ? 1 : 0) + (queuedImageVisible ? 1 : 0);
  const menuBudget = Math.max(0, rows - 1 - fixedChromeRows - 3);
  const approval = viewApproval;
  const maxApprovalRows = approval
    ? Math.min(Math.max(10, rows - fixedChromeRows - 3), rows - fixedChromeRows - 1)
    : 0;
  const approvalChromeRows = approval
    ? approvalCardRows(approval, bodyWidth, 0)
    : 0;
  const maxApprovalCommandRows = approval
    ? Math.max(0, maxApprovalRows - approvalChromeRows)
    : 0;
  const approvalRows = approval
    ? approvalCardRows(approval, bodyWidth, maxApprovalCommandRows)
    : 0;
  const respondApproval = React.useCallback((choice, target = approval) => {
    if (target) room.respond(choice, target);
  }, [room, approval]);

  const pickerVisible = Math.max(0, Math.min(12, menuBudget - approvalRows));
  const pickerNameMax = Math.max(4, ...pickerRows.map((option) => option.name.length));
  const pickerHasScrollbar = true;
  const pickerMenuWidth = Math.min(bodyWidth, Math.max(24, pickerNameMax + 6 + 1));
  const pickerOffset = Math.max(0, Math.min(
    pickerIndex - Math.floor(pickerVisible / 2),
    Math.max(0, pickerRows.length - pickerVisible)
  ));
  const pickerItems = pickerRows.slice(pickerOffset, pickerOffset + pickerVisible);

  const token = composerToken(draft.text, draft.cursor);
  const leadingSlash = token.startsWith('/') && String(draft.text || '').trimStart().startsWith('/');
  const menuKind = slashOpen
    ? (isAtWord(token) ? 'at' : leadingSlash ? 'slash' : (isPathWord(token) ? 'path' : ''))
    : '';
  const slashChoices = () => slashModel(draft.text, {
    slashOpen: true,
    skillsProfile,
    skillCatalog,
    skillCatalogState,
    skillCatalogError,
    atItems,
  }).items;

  React.useEffect(() => {
    if (!slashOpen) return undefined;
    return draft.subscribe(() => setComposerRev((n) => n + 1));
  }, [slashOpen, draft]);

  React.useEffect(() => {
    if (!slashOpen) return undefined;
    const token = composerToken(draft.text, draft.cursor);
    if (!isAtWord(token) && !isPathWord(token)) {
      setAtItems([]);
      return undefined;
    }
    if (isAtWord(token)) setAtItems(mergeAtItems(token, []));
    let cancelled = false;
    const timer = setTimeout(() => {
      const complete = typeof room.completePath === 'function' ? room.completePath : null;
      if (!complete) return;
      complete(skillsProfile, token).then((items) => {
        if (cancelled) return;
        setAtItems(isAtWord(token) ? mergeAtItems(token, items) : (items || []).map((item) => ({
          display: String(item.display || item.text || ''),
          text: String(item.text || item.display || ''),
          meta: String(item.meta || ''),
          kind: 'at',
        })));
      }).catch(() => {
        if (!cancelled && isAtWord(token)) setAtItems(mergeAtItems(token, []));
      });
    }, 50);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [slashOpen, composerRev, skillsProfile, room.completePath]);

  React.useEffect(() => {
    if (menuKind !== 'slash') return;
    if (!skillsProfile) {
      setSkillCatalog(slashCatalogItems(null));
      setSkillCatalogState('ready');
      setSkillCatalogError('');
      return;
    }
    let cancelled = false;
    const peek = typeof room.peekSkillCatalog === 'function' ? room.peekSkillCatalog(skillsProfile) : null;
    if (peek) {
      setSkillCatalog(slashCatalogItems(peek));
      setSkillCatalogState('ready');
      setSkillCatalogError('');
    } else {
      setSkillCatalog(slashCatalogItems(null));
      setSkillCatalogState('ready');
      setSkillCatalogError('');
    }
    room.loadSkillCatalog(skillsProfile).then((cat) => {
      if (cancelled) return;
      setSkillCatalog(slashCatalogItems(cat));
      setSkillCatalogState('ready');
      if (cat && cat.warning) room.setNotice(cat.warning);
    }).catch((e) => {
      if (cancelled) return;
      if (peek) return;
      setSkillCatalog(slashCatalogItems(null));
      setSkillCatalogState('error');
      setSkillCatalogError(e.message);
    });
    return () => { cancelled = true; };
  }, [menuKind, skillsProfile, room.loadSkillCatalog, room.peekSkillCatalog, room.setNotice, room.skillsRevision]);

  const slashVisible = Math.max(0, Math.min(12, menuBudget));

  const defaultPickerIndex = React.useCallback(() => {
    const wanted = lastProfile || room.focusName;
    let idx = pickerOptions.findIndex((o) => o.profile === wanted || o.name === wanted);
    if (idx < 0) idx = pickerOptions.findIndex((o) => o.isDefault);
    return Math.max(0, idx);
  }, [lastProfile, room.focusName, pickerOptions]);

  const openPicker = React.useCallback((mode = 'mention') => {
    if (!pickerOptions.length) return false;
    setPickerMode(mode);
    setPickerIndex(defaultPickerIndex());
    setPickerOpen(true);
    setSlashOpen(false);
    return true;
  }, [pickerOptions.length, defaultPickerIndex]);

  React.useEffect(() => {
    if (room.approvals.length) {
      setPickerOpen(false);
      setSlashOpen(false);
    }
  }, [room.approvals.length]);

  const queueImage = React.useCallback((profile, reply) => {
    const path = String((reply && reply.path) || '');
    const name = path.split(/[\\/]/).pop() || 'clipboard image';
    const count = Number(reply && reply.count) || 1;
    setQueuedImage({ profile, count, name });
    room.setNotice(`image queued for ${profile}: ${name}${count > 1 ? ` (+${count - 1} more)` : ''}`);
  }, [room]);

  const submit = React.useCallback(async () => {
    const prepared = draft.prepareSubmit();
    if (!prepared) return;
    const { displayRaw, tokens } = prepared;
    const displayText = displayRaw.trim();
    const expandedText = expandTokens(displayRaw, tokens).trim();
    const commandText = stripPasteChips(displayText).replace(/\s+/g, ' ').trim();
    setSlashOpen(false);
    if (commandText === '/quit' || commandText === '/exit') {
      app.exit();
      return;
    }
    const statusbar = parseStatusbarCommand(commandText);
    if (statusbar) {
      const { arg } = statusbar;
      if (!arg) {
        setStatusBarMode(statusBarMode === 'off' ? 'bottom' : 'off');
        room.setNotice(statusBarMode === 'off' ? 'data row on' : 'data row off');
      } else if (arg === 'off') {
        setStatusBarMode('off');
        room.setNotice('data row off');
      } else if (arg === 'on') {
        setStatusBarMode('bottom');
        room.setNotice('data row on (bottom)');
      } else if (arg === 'top' || arg === 'bottom') {
        setStatusBarMode(arg);
        room.setNotice(`data row ${arg}`);
      } else {
        room.setNotice('usage: /statusbar [on|off|top|bottom]');
      }
      resetComposerAfterSend();
      return;
    }
    const stageCommand = parseStageCommand(commandText);
    if (stageCommand) {
      if (stageCommand.arg === 'rooms') {
        const rooms = room.rooms || [];
        if (stageCommand.rest) {
          const target = rooms.find((r) => r.id === stageCommand.rest);
          if (!target) {
            room.setNotice(`unknown room: ${stageCommand.rest}`);
            return;
          }
          switchRoomRef.current?.(target.id, 'stage');
          room.setNotice(`switched to room ${target.id}`);
          resetComposerAfterSend();
          return;
        }
        const summary = rooms.map((r) => `${r.id} (${(r.members || []).length})`).join(' · ');
        room.setNotice(summary ? `rooms: ${summary}` : 'no rooms');
        resetComposerAfterSend();
        return;
      }
      if (stageCommand.arg === 'compact') {
        const started = room.compactNow();
        room.setNotice(started ? 'compacting room state…' : 'compaction unavailable');
        if (started) resetComposerAfterSend();
        return;
      }
      if (stageCommand.arg === 'swarm') {
        room.setNotice('Swarm: named workers only, one in-flight card per assignee, no --verifier, synthesize here. Do not edit their tree while cards run.');
        resetComposerAfterSend();
        return;
      }
      room.setNotice('usage: /stage rooms | /stage compact | /stage swarm');
      return;
    }
    const boardCommand = parseBoardCommand(commandText);
    if (boardCommand) {
      if (boardCommand.action !== 'comment' || !boardCommand.rest) {
        room.setNotice('usage: /board comment <task_id> <text>');
        resetComposerAfterSend();
        return;
      }
      const match = boardCommand.rest.match(/^(\S+)\s+([\s\S]+)$/);
      if (!match) {
        room.setNotice('usage: /board comment <task_id> <text>');
        resetComposerAfterSend();
        return;
      }
      const taskId = match[1];
      const body = match[2].trim();
      const coordinator = room.roster.find((r) => r.isDefault) || room.roster[0];
      const payload = `Comment on card ${taskId}: ${body}`;
      const ok = await room.submit(
        payload,
        coordinator ? coordinator.name : null,
        { displayText: payload, routeText: payload },
      );
      if (ok) {
        resetComposerAfterSend();
        room.setNotice(`asked ${coordinator ? coordinator.name : 'the coordinator'} to comment on ${taskId}`);
      }
      return;
    }
    if (view === 'leaf' && leafTarget) {
      const payload = steerLeafPayload(leafTarget, expandedText);
      const ok = await room.submit(
        payload,
        leafTarget.profile,
        { displayText: payload, routeText: payload },
      );
      if (ok) {
        resetComposerAfterSend();
        room.setNotice('asked parent to steer the leaf');
      }
      return;
    }
    if (commandText === '/stop') {
      if (view !== 'stage' && skillsProfile) {
        const stopped = await room.interruptProfile(skillsProfile);
        if (!stopped) {
          room.setNotice('no active turn for this profile');
          resetComposerAfterSend();
          return;
        }
      } else {
        const ok = await room.submit(commandText, null);
        if (!ok) return;
      }
      resetComposerAfterSend();
      return;
    }
    // /queue is a gateway session command that the gateway's viewer verdict
    // refuses on slash.exec. Stage handles the prompt form locally: the payload
    // is submitted as the member's next turn, which queues behind a live turn.
    const queueCommand = parseQueueCommand(displayText);
    if (queueCommand) {
      if (!queueCommand.payload) {
        room.setNotice('usage: /queue <prompt>');
        return;
      }
      if (queueCommand.control) {
        room.setNotice('queue list/edit/rm/move/clear are not available in Stage; use the profile chat.');
        return;
      }
      const queueDisplay = queueCommand.payload;
      const queuePayload = expandTokens(queueDisplay, tokens).trim();
      if (!queuePayload) {
        room.setNotice('usage: /queue <prompt>');
        return;
      }
      const ok = await room.submit(
        queuePayload,
        view === 'stage' ? null : view,
        {
          displayText: queueDisplay,
          pastes: tokens,
          routeText: stripPasteChips(queueDisplay),
        },
      );
      if (ok) {
        resetComposerAfterSend();
        room.setNotice(view === 'stage' ? 'queued for the room' : 'queued for this profile');
      } else if (typeof prepared.restore === 'function') {
        prepared.restore();
      }
      return;
    }
    const pasteCommand = parsePasteCommand(commandText);
    if (pasteCommand) {
      if (!skillsProfile) {
        room.setNotice('Commands load from a profile tab.');
        return;
      }
      try {
        const reply = await room.attachClipboardImage(skillsProfile);
        if (reply && reply.attached) {
          queueImage(skillsProfile, reply);
          resetComposerAfterSend();
        } else {
          room.setNotice((reply && reply.message) || 'no image found in clipboard');
        }
      } catch (err) {
        room.setNotice(`/paste failed: ${err.message}`);
      }
      return;
    }
    const imageCommand = parseImageCommand(stripPasteChips(displayText));
    if (imageCommand) {
      if (!skillsProfile) {
        room.setNotice('Commands load from a profile tab.');
        return;
      }
      if (!imageCommand.path) {
        room.setNotice('usage: /image <path>');
        return;
      }
      try {
        const reply = await room.attachImage(skillsProfile, imageCommand.path);
        if (reply && reply.attached) {
          queueImage(skillsProfile, reply);
          resetComposerAfterSend();
        } else {
          room.setNotice((reply && reply.message) || 'image not attached');
        }
      } catch (err) {
        room.setNotice(`/image failed: ${err.message}`);
      }
      return;
    }
    const copyCommand = parseCopyCommand(commandText);
    if (copyCommand) {
      if (!skillsProfile) {
        room.setNotice('Commands load from a profile tab.');
        return;
      }
      if (copyCommand.arg && !/^[1-9]\d*$/.test(copyCommand.arg)) {
        room.setNotice('usage: /copy [N]');
        return;
      }
      const replies = lensBubbles(room.bubbles, skillsProfile)
        .map((b) => displayBubble(b, skillsProfile))
        .filter((b) => b.role === 'bot' && !b.machine && String(b.text || '').trim());
      if (!replies.length) {
        room.setNotice('no response to copy');
        return;
      }
      const index = copyCommand.arg ? Number(copyCommand.arg) : 1;
      if (index > replies.length) {
        room.setNotice(`no response ${index} (${replies.length} available)`);
        return;
      }
      const text = String(replies[replies.length - index].text || '');
      const ok = copyToClipboard(text);
      room.setNotice(ok ? `copied response ${index} (${text.length} chars)` : 'copy failed');
      if (ok) resetComposerAfterSend();
      return;
    }
    const stockCommand = (() => {
      const fromDisplay = parseStockComposerCommand(commandText);
      if (fromDisplay && (fromDisplay.name === 'bg' || fromDisplay.name === 'btw') && !fromDisplay.arg) {
        return parseStockComposerCommand(expandedText.replace(/\s+/g, ' ').trim()) || fromDisplay;
      }
      return fromDisplay;
    })();
    const retryName = splitSlashCommand(commandText).name;
    if (retryName === 'retry' && skillsProfile && typeof room.hasFailedSubmit === 'function' && room.hasFailedSubmit(skillsProfile)) {
      const result = await room.retryFailedSubmit(skillsProfile);
      if (!result || result.ok === false) {
        room.setNotice((result && result.error) || 'retry failed');
        return;
      }
      resetComposerAfterSend();
      room.setNotice('retrying failed submit');
      return;
    }
    if (stockCommand) {
      if (!skillsProfile) {
        room.setNotice('Commands load from a profile tab.');
        return;
      }
      if (stockCommand.name === 'redraw') {
        if (typeof redraw === 'function') redraw();
        room.setNotice('redraw');
        resetComposerAfterSend();
        return;
      }
      const result = await room.runStockCommand(skillsProfile, stockCommand);
      if (!result) return;
      resetComposerAfterSend();
      return;
    }
    if (commandText.startsWith('/') && commandText !== '/continue') {
      if (!skillsProfile) {
        room.setNotice('Commands load from a profile tab.');
        return;
      }
      const result = await room.submitSkill(skillsProfile, commandText.slice(1), commandText);
      if (!result) return;
      if (result.prefill) {
        draft.setText(String(result.prefill));
        if (result.notice) room.setNotice(result.notice);
        return;
      }
      resetComposerAfterSend();
      return;
    }
    const mentionCmd = commandText.match(/^@mention(?:\s+(.+))?$/i);
    if (mentionCmd) {
      const arg = (mentionCmd[1] || '').trim();
      if (!arg) {
        openPicker('mention');
        return;
      }
      const hit = room.roster.find((o) =>
        o.name.toLowerCase() === arg.toLowerCase() ||
        o.name.toLowerCase().split(' · ')[0].toLowerCase() === arg.toLowerCase() ||
        String(o.profile || '').toLowerCase() === arg.toLowerCase());
      if (!hit) {
        room.setNotice(`Unknown room member: ${arg}`);
        return;
      }
      setLastProfile(hit.profile);
      draft.setText(`@${hit.name.split(' · ')[0]} `);
      return;
    }
    const focusCmd = commandText.match(/^@focus(?:\s+(.+))?$/i);
    if (focusCmd) {
      const arg = (focusCmd[1] || '').trim();
      if (!arg) {
        openPicker('focus');
        return;
      }
      if (arg === 'next' || arg === 'prev') {
        const next = room.cycleFocus(arg === 'prev' ? -1 : 1);
        if (next) {
          setLastProfile(next.profile);
          room.setFocus(next.name, true);
        }
        resetComposerAfterSend();
        return;
      }
      const hit = room.roster.find((o) =>
        o.name.toLowerCase() === arg.toLowerCase() ||
        o.name.toLowerCase().split(' · ')[0].toLowerCase() === arg.toLowerCase() ||
        String(o.profile || '').toLowerCase() === arg.toLowerCase());
      if (!hit) {
        room.setNotice(`Unknown room member: ${arg}`);
        return;
      }
      room.setFocus(hit.name, true);
      setLastProfile(hit.profile);
      resetComposerAfterSend();
      return;
    }
    const routeText = stripPasteChips(displayText).replace(/\s+/g, ' ').trim();
    const mentioned = resolveUserTargets(routeText, room.roster);
    const targetsCurrent = !mentioned.length || mentioned.includes(activeProfileRow?.name);
    if (view !== 'stage' && skillsProfile && targetsCurrent && !commandText.startsWith('/')) {
      const redirected = await room.redirectProfile(
        skillsProfile,
        expandedText,
        displayText,
        { pastes: tokens, routeText },
      );
      if (redirected === 'redirected') {
        if (queuedImage && queuedImage.profile === skillsProfile) setQueuedImage(null);
        resetComposerAfterSend();
        return;
      }
      if (redirected === 'rejected' || redirected === 'error') return;
    }
    const ok = await room.submit(
      expandedText,
      view === 'stage' ? null : view,
      { displayText, pastes: tokens, routeText },
    );
    if (ok) {
      if (queuedImage) {
        const hit = view === 'stage'
          ? mentioned.some((name) => {
            const row = room.roster.find((r) => r.name === name || r.profile === name);
            return row && row.profile === queuedImage.profile;
          })
          : queuedImage.profile === skillsProfile;
        if (hit) setQueuedImage(null);
      }
      resetComposerAfterSend();
      if (view === 'stage' && !commandText.startsWith('/') && looksLikeSwarmOffer(expandedText)) {
        room.setNotice('Offer: /stage swarm — named workers on the board; the coordinator synthesizes. Mentions only open a booth.');
      }
    } else if (typeof prepared.restore === 'function') {
      prepared.restore();
    }
  }, [room, openPicker, view, skillsProfile, activeProfileRow, resetComposerAfterSend, statusBarMode, queuedImage, queueImage, redraw, leafTarget]);

  const commitPicker = React.useCallback((option) => {
    if (!option) return;
    if (option.isBack) {
      setPickerOpen(false);
      setPickerMode(null);
      draft.setText('@', 1);
      setSlashOpen(true);
      setSlashIndex(0);
      return;
    }
    setLastProfile(option.profile);
    if (pickerMode === 'mention') {
      const handle = option.name.split(' · ')[0];
      draft.setText(`@${handle} `);
    } else {
      room.setFocus(option.name, true);
      draft.setText('', 0);
    }
    setPickerOpen(false);
    setPickerMode(null);
    setSlashOpen(false);
  }, [pickerMode, room]);

  const lensKey = React.useCallback((lens) => (
    lens === 'stage' ? `thread:${activeThread}` : `member:${activeThread}:${lens}`
  ), [activeThread]);

  const switchView = React.useCallback((next) => {
    const key = lensKey(next);
    setTabCursor(key);
    tabCursorRef.current = key;
    const defaultBot = room.bots.find((b) => b.primary);
    const target = next;
    if (target === 'stage') {
      if (viewRef.current !== 'stage') lastLensRef.current = viewRef.current;
      const visible = new Set(tabRoster.map((r) => r.name));
      const restore = (lastLensRef.current && visible.has(lastLensRef.current))
        ? lastLensRef.current
        : (defaultBot ? defaultBot.name : '');
      if (restore) {
        lastLensRef.current = restore;
        room.setFocus(restore);
      }
    } else {
      lastLensRef.current = target;
      room.clearUnread(target);
      room.setFocus(target);
    }
    if (target === view) return;
    // Fixed-frame layout: switching a lens is an ordinary re-render, not a
    // terminal clear — no screen jump.
    setScrollUp(0);
    setView(target);
  }, [view, room.bots, room.clearUnread, room.setFocus, tabRoster, lensKey]);

  const switchRoom = React.useCallback((nextRoomId, lens = 'stage') => {
    const target = lens || 'stage';
    if (nextRoomId === activeThread) {
      switchView(target);
      return;
    }
    const key = target === 'stage' ? `thread:${nextRoomId}` : `member:${nextRoomId}:${target}`;
    pendingLensRef.current = target === 'stage' ? null : target;
    lastLensRef.current = target === 'stage' ? '' : target;
    setActiveRoomId(nextRoomId);
    setScrollUp(0);
    setView(target);
    setTabCursor(key);
    tabCursorRef.current = key;
  }, [activeThread, switchView]);
  switchRoomRef.current = switchRoom;

  const openLeaf = React.useCallback((leaf, key) => {
    setLeafTarget(leaf);
    setView('leaf');
    setScrollUp(0);
    setTabCursor(key);
    tabCursorRef.current = key;
  }, []);

  const openHistory = React.useCallback((profile, key) => {
    setHistoryTarget(profile);
    setView('history');
    setScrollUp(0);
    setTabCursor(key);
    tabCursorRef.current = key;
  }, []);

  const openWorker = React.useCallback((profile, key) => {
    setWorkerTarget(profile);
    setView('worker');
    setScrollUp(0);
    setTabCursor(key);
    tabCursorRef.current = key;
  }, []);

  const activateRailKey = React.useCallback((key) => {
    const target = railTargets.get(key);
    if (!target) return;
    const next = resolveRailActivation(target, { activeThread, roster: room.roster });
    if (!next) return;
    if (next.action === 'leaf') {
      openLeaf(next.leaf, key);
      return;
    }
    if (next.action === 'history') {
      openHistory(next.profile, key);
      return;
    }
    if (next.action === 'worker') {
      openWorker(next.profile, key);
      return;
    }
    if (next.action === 'delegated') {
      switchRoom(threadIdFor(next.profile), next.profile);
      return;
    }
    if (next.action === 'lens') {
      switchView(next.lens);
      return;
    }
    switchRoom(next.roomId, next.lens);
  }, [railTargets, activeThread, room.roster, switchRoom, switchView, openLeaf, openHistory, openWorker]);

  React.useEffect(() => {
    if (pendingLensRef.current) return;
    if (view === 'stage' || view === 'leaf' || view === 'history' || view === 'worker') return;
    if (!room.focusName || room.focusName === view) return;
    if (!room.bots.some((b) => b.name === room.focusName)) return;
    switchView(room.focusName);
  }, [view, room.focusName, room.bots, switchView]);

  // A room switch to a member lens focuses that member once the new room's
  // roster arrives, so the focus-follow effect does not pull the view back to
  // the primary bot.
  React.useEffect(() => {
    const pending = pendingLensRef.current;
    if (!pending || !room.online) return;
    if (!room.roster.some((r) => r.name === pending)) return;
    pendingLensRef.current = null;
    if (room.focusName !== pending) room.setFocus(pending);
  }, [room.online, room.roster, room.focusName, room.setFocus]);

  const cycleView = React.useCallback((dir = 1) => {
    const profiles = tabRoster.map((r) => r.name);
    if (!profiles.length) return;
    if (view === 'stage') {
      const target = profiles.includes(lastLensRef.current) ? lastLensRef.current : profiles[0];
      if (target) switchView(target);
      return;
    }
    const list = [...profiles, 'stage'];
    const idx = list.indexOf(view);
    const next = list[(idx + dir + list.length) % list.length];
    switchView(next);
  }, [view, tabRoster, switchView]);

  const moveView = React.useCallback((dir) => {
    if (!railKeys.length) return false;
    const next = nextThreadCursor(railKeys, tabCursorRef.current, dir);
    if (next === tabCursorRef.current) return false;
    // Arrow keys move only the rail cursor. The active lens and transcript stay
    // put until Enter (or a click) activates the cursor.
    tabCursorRef.current = next;
    setTabCursor(next);
    return true;
  }, [railKeys]);

  React.useEffect(() => {
    if (!railKeys.length) return;
    if (railKeys.includes(tabCursor)) return;
    const fallback = lensKey(view);
    const next = railKeys.includes(fallback) ? fallback : railKeys[0];
    tabCursorRef.current = next;
    setTabCursor(next);
  }, [railKeySignature, tabCursor, view, railKeys, lensKey]);

  const acceptSlashItem = React.useCallback((item) => {
    if (!item || item.busy) return false;
    if (item.isBack) {
      const next = replaceComposerToken(draft.text, draft.cursor, '');
      draft.setText(next.text, next.cursor);
      setSlashOpen(false);
      setSlashIndex(0);
      return true;
    }
    if (menuKind === 'at' || menuKind === 'path') {
      if (item.text === '@mention') { openPicker('mention'); return true; }
      if (item.text === '@focus') { openPicker('focus'); return true; }
      if (!item.text) return false;
      const next = replaceComposerToken(draft.text, draft.cursor, item.text);
      draft.setText(next.text, next.cursor);
      const keep = item.text.endsWith(':') || item.text.endsWith('/');
      setSlashOpen(keep);
      setSlashIndex(0);
      return true;
    }
    if (menuKind === 'slash') {
      const next = `${item.text} `;
      draft.setText(next, next.length);
      setSlashOpen(false);
      setSlashIndex(0);
      return true;
    }
    return false;
  }, [menuKind, openPicker]);

  // Click hit-testing. Each clickable row registers its measured layout box;
  // SGR mouse coordinates are converted from 1-based screen cells to the
  // zero-based layout coordinates that useBoxMetrics reports.
  clickHandlerRef.current = (column, row) => {
    for (const area of clickAreasRef.current.values()) {
      if (!area) continue;
      if (column < area.left || column >= area.left + area.width) continue;
      if (row < area.top || row >= area.top + area.height) continue;
      if (area.kind === 'sidebar') {
        const item = sidebarItemAt(area, row);
        if (item) activateRailKey(item);
        return;
      }
      if (area.kind === 'copy') {
        area.onCopy?.();
        return;
      }
      if (area.kind === 'retry') {
        const profile = area.retryProfile;
        if (profile && typeof room.retryFailedSubmit === 'function') {
          void room.retryFailedSubmit(profile).then((result) => {
            if (!result || result.ok === false) {
              room.setNotice((result && result.error) || 'retry failed');
              return;
            }
            room.setNotice('retrying failed submit');
          });
        }
        return;
      }
      if (area.kind === 'scrollbar') {
        area.onScrollTo?.(row);
        return;
      }
      if (area.kind === 'timeline') {
        const offset = row - area.top;
        const hit = area.rows.find((entry) => offset >= entry.start && offset < entry.start + entry.rows);
        if (hit && hit.bucket != null && area.buckets[hit.bucket]) {
          area.onJump?.(hit.bucket);
        }
        return;
      }
      if (area.kind === 'panel') {
        const offset = row - area.top;
        const hit = (area.rows || []).find((entry) => offset >= entry.start && offset < entry.start + entry.rows);
        if (hit && hit.index != null) area.onSelect?.(hit.index);
        return;
      }
      if (area.kind === 'approval') {
        const index = row - area.top;
        if (index >= 0 && index < area.choices.length && area.onChoose) {
          area.onChoose(area.choices[index]);
        }
        return;
      }
    }
  };

  useInput((input, key) => {
    const ctrl = key.ctrl === true;
    const mod = ctrl || key.meta === true;
    const lower = String(input || '').toLowerCase();

    if (ctrl && lower === 'r') {
      if (redraw) redraw();
      return;
    }
    if (ctrl && input === 'c') {
      if (viewApproval) return;
      if (draft.text) {
        draft.clearPastes();
        draft.setText('', 0);
        return;
      }
      const busy = view !== 'stage'
        && /^(streaming|waiting|queued|stopping|connecting)/.test(String(room.statuses[view] || ''));
      if (busy && skillsProfile) {
        void room.interruptProfile(skillsProfile);
        return;
      }
      app.exit();
      return;
    }
    if (titleScreenOpen) {
      if (key.space || input === ' ') {
        if (room.online) setTitleScreenOpen(false);
        else pendingTitleEnterRef.current = true;
        return;
      }
      return;
    }
    if (ctrl && (input === 'j' || input === '\n')) { draft.insertText('\n'); return; }

    if (viewApproval) {
      const choices = viewApproval.choices && viewApproval.choices.length
        ? viewApproval.choices
        : ['once', 'deny'];
      const action = approvalAction(input, key, approvalSelRef.current, choices);
      if (action.kind === 'choose') {
        respondApproval(action.choice, viewApproval);
        return;
      }
      if (action.kind === 'move') {
        const next = Math.max(0, Math.min(choices.length - 1, approvalSelRef.current + action.delta));
        approvalSelRef.current = next;
        setApprovalSel(next);
        return;
      }
      return;
    }

    // Stock readline editing chords. Checked before the menus so they still work
    // while a completion menu is open.
    if (ctrl && lower === 'a') { draft.moveCursor(0); return; }
    if (ctrl && lower === 'e') { draft.moveCursor(draft.text.length); return; }
    if (ctrl && lower === 'u') {
      const result = killToLineStart(draft.text, draft.cursor);
      draft.setText(result.value, result.cursor, true);
      return;
    }
    if (ctrl && lower === 'k') {
      const result = killToLineEnd(draft.text, draft.cursor);
      draft.setText(result.value, result.cursor, true);
      return;
    }
    if (ctrl && lower === 'w') { draft.deleteBackward(true); return; }
    if (ctrl && lower === 'z') { draft.undo(); return; }
    if (ctrl && (lower === 'y' || (key.shift && lower === 'z'))) { draft.redo(); return; }
    if (ctrl && lower === 'p') { draft.togglePaste(); return; }
    if (ctrl && lower === 'd' && !draft.text) { app.exit(); return; }
    if (key.meta && lower === 'b') { draft.moveCursor(wordLeft(draft.text, draft.cursor)); return; }
    if (key.meta && lower === 'f') { draft.moveCursor(wordRight(draft.text, draft.cursor)); return; }
    if (key.meta && lower === 'd') { draft.deleteForward(true); return; }
    if (key.home) { draft.moveCursor(0); return; }
    if (key.end) { draft.moveCursor(draft.text.length); return; }

    if (pickerOpen) {
      if (key.upArrow) {
        setPickerIndex((i) => (i - 1 + pickerRows.length) % pickerRows.length);
        return;
      }
      if (key.downArrow) {
        setPickerIndex((i) => (i + 1) % pickerRows.length);
        return;
      }
      if (key.escape) { setPickerOpen(false); setPickerMode(null); return; }
      if (key.return || key.tab) {
        commitPicker(pickerRows[pickerIndex]);
        return;
      }
      if (key.space || input === ' ') {
        commitPicker(pickerRows[pickerIndex]);
        return;
      }
      return;
    }

    if (slashOpen) {
      const choices = slashChoices();
      const count = choices.length;
      if (key.upArrow && count) {
        setSlashIndex((i) => (i - 1 + count) % count);
        return;
      }
      if (key.downArrow && count) {
        setSlashIndex((i) => (i + 1) % count);
        return;
      }
      if (key.escape) { setSlashOpen(false); return; }
      if (key.return || key.tab) {
        acceptSlashItem(choices[slashIndexRef.current]);
        return;
      }
      if (key.backspace || key.delete) {
        if (key.backspace) draft.deleteBackward();
        else draft.deleteForward();
        const next = draft.text;
        if (slashIndexRef.current !== 0) setSlashIndex(0);
        const nextToken = composerToken(next, draft.cursor);
        const kind = isAtWord(nextToken) ? 'at' : nextToken.startsWith('/') ? 'slash' : (isPathWord(nextToken) ? 'path' : '');
        if (kind !== 'at' && kind !== 'slash' && kind !== 'path') setSlashOpen(false);
        return;
      }
      if (input === ' ') {
        setSlashOpen(false);
        draft.insertText(' ');
        return;
      }
      if (!input || ctrl || key.meta || input.startsWith('\u001b')) return;
      const inserted = sanitizeComposerInput(input);
      if (!inserted) return;
      const base = draft.text;
      const cursor = draft.cursor;
      const nextText = base.slice(0, cursor) + inserted + base.slice(cursor);
      draft.insertText(inserted);
      if (slashIndexRef.current !== 0) setSlashIndex(0);
      if (menuKind === 'at' || menuKind === 'path') {
        const nextQuery = composerToken(nextText, cursor + inserted.length);
        if (!isAtWord(nextQuery) && !isPathWord(nextQuery)) setSlashOpen(false);
      } else if (!composerToken(nextText, cursor + inserted.length).startsWith('/')) {
        setSlashOpen(false);
      }
      return;
    }

    if (!draft.text.trim() && tabCursor !== lensKey(view) && isEnterKey(input, key)) {
      activateRailKey(tabCursor);
      return;
    }
    if (key.pageUp) {
      const viewport = viewportHeightRef.current || Math.max(6, rows - 8);
      const step = Math.max(4, Math.floor(viewport / 2));
      scrollBy(step);
      return;
    }
    if (key.pageDown) {
      const viewport = viewportHeightRef.current || Math.max(6, rows - 8);
      const step = Math.max(4, Math.floor(viewport / 2));
      scrollBy(-step);
      return;
    }
    if (key.tab) { cycleView(key.shift ? -1 : 1); return; }
    if (key.escape) {
      if (view !== 'stage') { switchView('stage'); return; }
      app.exit();
      return;
    }

    if (key.shift && key.upArrow) { scrollBy(1); return; }
    if (key.shift && key.downArrow) { scrollBy(-1); return; }

    if (key.leftArrow || key.rightArrow) {
      if (!draft.text) {
        moveView(key.leftArrow ? 'left' : 'right');
        return;
      }
      const base = draft.text;
      const cursor = draft.cursor;
      draft.moveCursor(key.leftArrow
        ? (mod ? wordLeft(base, cursor) : Math.max(0, cursor - 1))
        : (mod ? wordRight(base, cursor) : Math.min(base.length, cursor + 1)));
      return;
    }
    if (key.upArrow || key.downArrow) {
      if (!draft.text) {
        moveView(key.upArrow ? 'up' : 'down');
        return;
      }
      const next = lineNav(draft.text, draft.cursor, key.upArrow ? -1 : 1);
      if (next !== null) draft.moveCursor(next);
      else draft.recallHistory(key.upArrow ? -1 : 1);
      return;
    }
    if (String(input).startsWith('\u001b')) return;

    if (key.return) {
      if (ctrl || key.meta || key.shift) { draft.insertText('\n'); return; }
      if (/\\$/.test(draft.text)) {
        const next = draft.text.slice(0, -1) + '\n';
        draft.setText(next, next.length, true);
        return;
      }
      submit();
      return;
    }
    if (key.backspace) { draft.deleteBackward(ctrl || key.meta); return; }
    if (key.delete) { draft.deleteForward(ctrl || key.meta); return; }
    if (!input || ctrl || key.meta) return;

    const value = sanitizeComposerInput(input);
    if (!value) return;
    const base = draft.text;
    const cursor = draft.cursor;
    const tokenStart = cursor === 0 || /\s/.test(base[cursor - 1]);
    const q = value.split(/\s+/)[0] || '';
    const hasSpace = /\s/.test(value);

    if (value.startsWith('@') && tokenStart) {
      draft.setText(base.slice(0, cursor) + value + base.slice(cursor), cursor + value.length, true);
      setSlashOpen(!hasSpace);
      setSlashIndex(0);
      return;
    }

    const nextToken = composerToken(base.slice(0, cursor) + value, cursor + value.length);
    if (isPathWord(nextToken)) {
      draft.setText(base.slice(0, cursor) + value + base.slice(cursor), cursor + value.length, true);
      setSlashOpen(!hasSpace);
      setSlashIndex(0);
      return;
    }

    if (value.startsWith('/') && tokenStart && !base) {
      draft.setText(base.slice(0, cursor) + value + base.slice(cursor), cursor + value.length, true);
      setSlashOpen(!hasSpace && !/^\/(stop|continue)$/i.test(q));
      setSlashIndex(0);
      return;
    }

    draft.insertText(value);
  });

  // F5 and Ctrl+R force a one-off full repaint. Ink's incremental renderer
  // keeps its last frame; clear() drops it so the next render writes every row.
  React.useEffect(() => {
    if (!redraw || !stdin || typeof stdin.on !== 'function') return undefined;
    let tail = '';
    const onData = (chunk) => {
      const text = String(chunk);
      const combined = tail + text;
      if (combined.includes('\u001b[15~') || combined.includes('\u001b[[E')) redraw();
      tail = combined.slice(-8);
    };
    stdin.on('data', onData);
    return () => { stdin.off('data', onData); };
  }, [redraw, stdin]);

  const all = room.bubbles;
  const lens = memoFrom(lensRef, [all, view, activeThread], () => lensBubbles(all, view, { threadId: activeThread }));
  const lastResponse = memoFrom(lastResponseRef, [lens, view], () => (view === 'stage'
    ? null
    : lens.filter((b) => b.speaker === view && b.text && b.text.trim()).slice(-1)[0]));
  const lastLine = lastResponse
    ? fitText(String(lastResponse.text).replace(/\s+/g, ' ').trim(), Math.max(20, columns - 8))
    : '';

  const bots = room.bots;
  const tabs = tabRoster.map((r) => ({
    name: r.name,
    profile: r.profile,
    icon: r.icon || '',
    primary: !!r.isDefault,
    connected: !!r.connected,
  }));
  if (columns < 41 || rows < 10) {
    return h(Box, { flexDirection: 'column', paddingX: 1, paddingY: 1 },
      h(Text, { color: t.warn || '#ffcc00', bold: true }, 'Hermes Stage needs at least 41 columns and 10 rows.'),
      h(Text, { color: t.muted }, `Current terminal: ${columns} columns by ${rows} rows. Resize to continue.`));
  }
  if (titleScreenOpen) {
    return h(StageTitleScreen, {
      columns, t, rows, ref: bannerRef, connecting: !room.online,
    });
  }
  if (!room.online) {
    // The default profile is the only profile the first paint waits for; show the banner instead of a blank page.
    return h(BootFrame, {
      columns,
      t,
      notice: room.notice,
      focusedName: room.focusName || 'default profile',
      total: room.roster.length || 1,
      view: 'stage',
      rows,
      phase: room.bootPhase,
      elapsed: room.bootElapsed,
      tick: room.tick,
    });
  }
  const primary = bots.find((b) => b.primary) || bots[0];
  const primaryName = primary ? primary.name : 'primary bot';
  const focused = bots.find((b) => b.name === room.focusName) || null;
  const focusedName = focused ? focused.name : (room.focusName || primaryName);
  const focusShort = String(focusedName).split(' · ')[0];
  const composerHint = view === 'leaf'
    ? 'ask parent to steer · type the steer text and press Enter'
    : view === 'history' || view === 'worker'
      ? 'read-only panel · Escape returns to the room'
      : view === 'stage'
        ? 'Type your message to the room here. Directional Key or Tab to switch'
        : `Type your message to ${focusShort} here. Directional Key or Tab to switch`;

  const statusSource = resolveStatusSource(bots, room.roster, room.focusName);
  const statusBot = statusSource || null;
  const statusGate = statusBot && room.gates && statusBot.endpoint ? room.gates.get(statusBot.endpoint) : null;
  const statusCapacity = statusGate
    ? { max: statusGate.max, slots: statusGate.slots, mode: statusGate.max <= 1 ? 'serial' : 'parallel' }
    : null;
  const statusQueued = statusBot ? (room.queues[statusBot.name] || 0) : 0;
  const statusRuntime = statusBot
    ? (statusBot.placeholder
      ? { model: statusBot.modelHint }
      : (room.runtimes[statusBot.name] || (statusBot.modelHint ? { model: statusBot.modelHint } : {})))
    : {};
  const statusValue = statusBot ? (statusBot.placeholder ? 'not-ready' : (room.statuses[statusBot.name] || 'ready')) : 'not-ready';
  const statusBarVisible = statusBarMode !== 'off';
  const statusBar = statusBarVisible ? h(StatusDataRow, {
    runtime: statusRuntime,
    status: statusValue,
    live: statusBot ? room.liveMetrics[statusBot.name] : null,
    t,
    columns: bodyWidth,
    tool: statusBot ? room.tools[statusBot.name] : null,
    unreadCount: statusBot ? (room.unread[statusBot.name] || 0) : 0,
    thinking: statusBot ? !!room.thinking[statusBot.name] : false,
    queuedCount: statusQueued,
    capacityInfo: statusCapacity,
    modelHint: statusBot ? (statusBot.modelHint || '') : '',
    hasApproval: statusBot ? approvalNames.has(statusBot.name) : false,
    focused: view !== 'stage',
    tick: room.tick,
  }) : null;

  const bubbleTail = (b) => {
    const parts = Array.isArray(b.parts) ? b.parts : [];
    const texts = parts.filter((part) => part.kind === 'text');
    return texts.length ? texts[texts.length - 1].text : b.text;
  };

  const active = memoFrom(activeRef, [lens], () => lens.filter((b) => !b.done));

  // Fixed chrome: one version row, one scroll-hint row, the status board,
  // three composer rows, and three bottom rows. Menu rows are budgeted separately.
  const pickerRowsVisible = pickerOpen ? pickerItems.length : 0;
  const slashRowsVisible = slashOpen ? slashMenuRows : 0;
  const menuRowsVisible = pickerRowsVisible + slashRowsVisible;
  // Center the approval card's visible box in the terminal; the transcript
  // viewport absorbs the freed rows and a spacer keeps the bottom chrome at the
  // last rows. See approvalLayout() for the budget.
  const approvalBudget = approvalLayout({
    rows,
    approvalRows,
    fixedChromeRows,
    menuRows: menuRowsVisible,
  });
  const viewportHeight = approvalBudget.viewportHeight;
  viewportHeightRef.current = viewportHeight;
  const approvalBottomSpacer = approvalBudget.bottomSpacer;

  const activePerBubble = active.length
    ? Math.max(1, Math.min(8, Math.floor(viewportHeight / active.length) - 4))
    : 0;
  const streamDisplay = (b) => fitTail(bubbleTail(b), activePerBubble, bubbleWidth);
  const displayTextFor = (b) => (b.done ? displayBubble(b, view).text : streamDisplay(b));
  const bubbleCopyText = (b) => {
    if (Array.isArray(b.pastes) && b.pastes.length) {
      return expandTokens(String(b.text || ''), b.pastes);
    }
    return b.text;
  };
  const bubbleProps = (b, displayText, tick, copyText, hitOffset = 0) => ({
    key: b.id,
    b,
    displayText,
    t,
    borderColor: speakerColors.get(b.speaker) || '',
    bubbleWidth,
    bodyWidth: transcriptWidth,
    bots,
    cwd: (room.runtimes[b.speaker] && room.runtimes[b.speaker].cwd) || '',
    tick,
    registerClickArea,
    onCopy: copyBubble,
    copyText,
    hitOffset,
  });
  const contentViewportHeight = viewportHeight;
  const bannerHeight = 0;
  const leafMessages = view === 'leaf' && leafTarget
    ? memoFrom(leafMessagesRef, [leafTarget.profile, leafTarget.sessionId], () =>
      room.readLeaf(leafTarget.profile, leafTarget.sessionId))
    : [];
  const historyLeaves = view === 'history' && historyTarget
    ? memoFrom(historyLeavesRef, [historyTarget, room.historyByProfile], () =>
      room.readHistory(historyTarget))
    : [];
  const workerRow = view === 'worker' && workerTarget
    ? (room.workersByProfile[workerTarget] || [])[0] || null
    : null;
  const workerMessages = view === 'worker' && workerRow
    ? memoFrom(workerMessagesRef, [workerTarget, workerRow.sessionId], () =>
      room.readWorker(workerTarget, workerRow.sessionId))
    : [];
  const leafPanel = view === 'leaf' && leafTarget
    ? h(LeafPanel, {
      leaf: leafTarget,
      messages: leafMessages,
      t,
      columns: bodyWidth,
      maxRows: Math.max(4, contentViewportHeight - 6),
    })
    : null;
  const historyPanel = view === 'history' && historyTarget
    ? h(LeafHistoryPanel, {
      leaves: historyLeaves,
      t,
      columns: bodyWidth,
      maxRows: Math.max(4, contentViewportHeight - 4),
      registerClickArea,
      onSelect: (leaf) => openLeaf(leaf, `leaf:${activeThread}:${leaf.delegationId}:${leaf.subagentId}`),
    })
    : null;
  const workerPanel = view === 'worker' && workerRow
    ? h(WorkerPanel, {
      worker: workerRow,
      messages: workerMessages,
      t,
      columns: bodyWidth,
      maxRows: Math.max(4, contentViewportHeight - 4),
    })
    : null;

  // Bubble heights are cached per bubble object and re-derived only when the
  // layout inputs change. The virtual window limits drawing; this keeps the
  // height pass from re-wrapping a warm transcript on every tick or keystroke.
  // The stamp omits the view, so a STAGE/lens switch reuses every unchanged
  // bubble's height; only a peer-DM summary rewrite pays for a new wrap.
  const heightFor = (b) => {
    const shown = b.done ? displayBubble(b, view) : b;
    const display = b.done ? shown.text : displayTextFor(b);
    const partsKey = (Array.isArray(shown.parts) ? shown.parts : []).map((part) => [
      part.kind,
      String(part.text || '').length,
      String(part.name || ''),
      String(part.tool_id || part.id || ''),
      String(part.status || ''),
      String(part.diff || '').length,
      String(part.summary || part.result_text || '').length,
    ].join(':')).join('|');
    const stamp = `${bubbleWidth}\u001f${transcriptWidth}\u001f${activePerBubble}\u001f${b.done ? 1 : 0}\u001f${shown.machine ? 1 : 0}\u001f${shown.tag || ''}\u001f${partsKey}\u001f${String(display).length}`;
    let byStamp = heightCacheRef.current.get(b);
    const cached = byStamp && byStamp.get(stamp);
    if (cached != null) return cached;
    const value = bubbleLineBudget(shown, bubbleWidth, display, transcriptWidth);
    if (!byStamp) {
      byStamp = new Map();
      heightCacheRef.current.set(b, byStamp);
    }
    if (byStamp.size > 24) byStamp.clear();
    byStamp.set(stamp, value);
    return value;
  };
  const transcriptLayout = memoFrom(
    transcriptRef,
    [lens, view, bubbleWidth, transcriptWidth, viewportHeight, activePerBubble],
    () => {
      const ordered = transcriptOrder(lens);
      const heights = ordered.map((b) => heightFor(b));
      return {
        orderedTranscript: ordered,
        heights,
        totalHeight: bannerHeight + heights.reduce((sum, h) => sum + h, 0),
        buckets: view === 'stage' ? timeBuckets(ordered) : [],
      };
    },
  );
  const orderedTranscript = transcriptLayout.orderedTranscript;
  const heights = transcriptLayout.heights;
  const totalHeight = transcriptLayout.totalHeight;
  const scrollbarSegments = memoFrom(
    scrollbarSegmentsRef,
    [orderedTranscript, heights, bannerHeight, viewportHeight, speakerColors],
    () => scrollbarSpeakers(orderedTranscript, heights, bannerHeight, viewportHeight)
      .map((speaker) => ({ speaker, color: speaker ? (speakerColors.get(speaker) || '') : '' })),
  );
  const maxScroll = Math.max(0, totalHeight - viewportHeight);
  scrollMaxRef.current = maxScroll;
  const scrollLine = Math.min(scrollUp, maxScroll);
  const topOffset = Math.max(0, maxScroll - scrollLine);
  const hiddenNewer = scrollLine;
  const win = virtualTranscriptWindow(orderedTranscript, heights, bannerHeight, topOffset, viewportHeight);
  const contentOffsetY = win.localOffset;
  const copyHitOffset = (viewportMetrics.top || 0) - contentOffsetY;

  const visible = [];
  for (let i = win.startBubble; i <= win.endBubble; i += 1) visible.push(orderedTranscript[i]);

  const transcriptBubbles = visible.map((b) => {
    if (b.done) {
      const shown = displayBubble(b, view);
      return h(MemoBubble, bubbleProps(shown, null, 0, bubbleCopyText(shown), copyHitOffset));
    }
    const shown = displayTextFor(b);
    return h(MemoBubble, bubbleProps(b, shown, room.tick, shown, copyHitOffset));
  });
  // Fill the empty rows below a short transcript with non-breaking spaces so
  // Ink's incremental renderer overwrites stale cells above the composer.
  const visibleContentHeight = visible.reduce(
    (sum, b, i) => sum + (Number(heights[win.startBubble + i]) || 0),
    0,
  );
  const emptyRows = Math.max(0, contentViewportHeight - Math.max(0, visibleContentHeight - contentOffsetY));
  const transcriptFiller = emptyRows > 0
    ? h(Box, { key: 'transcript-filler', flexDirection: 'column', flexShrink: 0 },
      ...Array.from({ length: emptyRows }, (_, i) =>
        h(Text, { key: i, wrap: 'truncate-end' }, '\u00A0'.repeat(Math.max(1, transcriptWidth)))))
    : null;

  const buckets = transcriptLayout.buckets;
  let activeBucket = 0;
  if (buckets.length) {
    for (let i = 0; i < buckets.length; i += 1) {
      if (buckets[i].index <= win.startBubble) activeBucket = i;
      else break;
    }
  }

  const jumpToBucket = (bucketIndex) => {
    const target = Math.max(0, Math.min(orderedTranscript.length - 1, Number(bucketIndex) || 0));
    const offset = bubbleOffset(heights, bannerHeight, target);
    const targetTop = Math.max(0, Math.min(maxScroll, offset));
    setScrollUp(Math.max(0, maxScroll - targetTop));
  };
  const jumpToSpeaker = (speaker) => {
    let target = -1;
    for (let i = 0; i < orderedTranscript.length; i += 1) {
      if (orderedTranscript[i] && orderedTranscript[i].speaker === speaker) target = i;
    }
    if (target >= 0) jumpToBucket(target);
  };
  const scrollToFraction = (fraction) => {
    const top = Math.max(0, Math.min(maxScroll, Math.round(Number(fraction) * maxScroll)));
    setScrollUp(Math.max(0, maxScroll - top));
  };

  const statusBarTop = statusBarMode === 'top' ? statusBar : null;
  const statusBarBottom = statusBarMode === 'bottom' ? statusBar : null;
  const promptSizePanel = promptSizeVisible
    ? h(PromptSizePanel, { entry: promptSizeEntry, t, columns: bodyWidth })
    : null;
  const boardPanel = boardVisible
    ? h(BoardPanel, { board: boardEntry, t, columns: bodyWidth })
    : null;
  const activityPanel = activityVisible
    ? h(ActivityPanel, { activity: activityRowsList, t, columns: bodyWidth, maxRows: activityMaxRows })
    : null;
  const bottomRule = h(Text, {
    key: 'bottom-rule',
    color: t.border,
    dimColor: true,
    wrap: 'truncate-end',
  }, '═'.repeat(Math.max(20, bodyWidth)));

  const content = h(Box, {
    flexDirection: 'column',
    flexGrow: 1,
    flexShrink: 1,
    width: bodyWidth,
    justifyContent: 'flex-start',
  },
    statusBarTop,
    scrollLine > 0
      ? h(Text, { key: 'scroll-hint', color: t.muted, dimColor: true, wrap: 'truncate-end' },
        `↓ ${hiddenNewer} newer · PgDn${'\u00A0'.repeat(Math.max(1, bodyWidth))}`)
      : h(Box, { key: 'scroll-space', height: 1, flexShrink: 0 },
        h(Text, { wrap: 'truncate-end' }, '\u00A0'.repeat(Math.max(1, bodyWidth)))),
    view === 'leaf' ? leafPanel
      : view === 'history' ? historyPanel
        : view === 'worker' ? workerPanel
          : h(Box, {
      key: 'transcript-row',
      height: contentViewportHeight,
      flexShrink: 0,
      flexDirection: 'row',
      width: '100%',
    },
      h(Box, {
        key: 'transcript-viewport',
        ref: viewportRef,
        height: contentViewportHeight,
        flexGrow: 1,
        flexShrink: 1,
        flexDirection: 'column',
        overflowY: 'hidden',
        overflowX: 'hidden',
        contentOffsetY,
        justifyContent: 'flex-start',
      },
        h(Box, { flexDirection: 'column', flexShrink: 0, width: transcriptWidth },
          ...transcriptBubbles,
          transcriptFiller)),
      h(BlankColumn, { key: 'right-gap-left', width: RIGHT_GAP, height: contentViewportHeight }),
      view === 'stage' && showTimeline ? h(TimelineRail, {
        buckets,
        height: contentViewportHeight,
        activeBucket,
        registerClickArea,
        onJump: jumpToBucket,
        t,
      }) : reserveTimeline ? h(BlankColumn, {
        key: 'timeline-placeholder',
        width: TIMELINE_WIDTH,
        height: contentViewportHeight,
      }) : null,
      h(BlankColumn, { key: 'right-gap-right', width: RIGHT_GAP, height: contentViewportHeight }),
      h(TranscriptScrollbar, {
        height: contentViewportHeight,
        total: totalHeight,
        visible: contentViewportHeight,
        top: topOffset,
        registerClickArea,
        onScrollTo: scrollToFraction,
        segments: scrollbarSegments,
        onJumpToProfile: jumpToSpeaker,
        t,
      })),
    approval ? h(ApprovalCard, {
      approval,
      selected: approvalSel,
      t,
      columns: bodyWidth,
      maxCommandRows: maxApprovalCommandRows,
      registerClickArea,
      onChoose: (choice) => respondApproval(choice, approval),
    }) : null,
    approvalBottomSpacer > 0
      ? h(Box, { key: 'approval-center-spacer', height: approvalBottomSpacer, flexShrink: 0, flexDirection: 'column' },
        ...Array.from({ length: approvalBottomSpacer }, (_, i) =>
          h(Text, { key: i }, '\u00A0'.repeat(Math.max(1, bodyWidth)))))
      : null,
    pickerOpen && pickerVisible > 0 ? h(Box, {
      alignSelf: 'flex-start',
      backgroundColor: t.completionBg,
      flexDirection: 'row',
      width: pickerMenuWidth,
    },
      h(Box, { flexDirection: 'column', flexGrow: 1 },
        ...pickerItems.map((option, i) => {
          const idx = pickerOffset + i;
          const selected = idx === pickerIndex;
          if (option.isBack) {
            return h(Box, {
              key: option.profile,
              backgroundColor: selected ? t.completionCurrentBg : undefined,
              width: '100%',
            },
              h(Text, {
                color: selected ? t.primary : t.muted,
                bold: selected,
                wrap: 'truncate-end',
              }, `${selected ? '▸ ' : '  '}‹ Back`));
          }
          const current = option.name === room.focusName;
          const sleeping = !option.isBack && !option.connected;
          const prefix = selected ? '▸ ' : current ? '• ' : '  ';
          return h(Box, {
            key: option.profile,
            backgroundColor: selected ? t.completionCurrentBg : undefined,
            width: '100%',
          },
            h(Text, {
              color: sleeping ? readableColor(t.text, selected ? t.completionCurrentBg : t.completionBg) : selected ? t.primary : current ? t.accent : t.text,
              bold: selected && !sleeping,
              dimColor: false,
              wrap: 'truncate-end',
            }, `${prefix}${idx + 1}. ${option.name}`));
        })),
      pickerHasScrollbar ? h(Box, {
        backgroundColor: t.completionBg,
        flexDirection: 'column',
        width: 1,
      },
        ...scrollbarLines(pickerOffset, pickerRows.length, pickerItems.length).map((ch, i) =>
          h(Text, { key: i, color: ch === '┃' ? t.primary : t.muted }, ch))) : null) : null,
    room.notice ? h(Box, {}, h(Text, { color: t.muted, dimColor: true, wrap: 'truncate-end' }, `${room.notice}${'\u00A0'.repeat(Math.max(1, bodyWidth))}`)) : null,
    queuedImageVisible ? h(Box, {}, h(Text, { color: t.accent, wrap: 'truncate-end' }, `\u{1F4CE} ${queuedImage.name} queued (${queuedImage.count}) - sends with next message${'\u00A0'.repeat(Math.max(1, bodyWidth))}`)) : null,
    view === 'history' || view === 'worker' ? null : h(ComposerHost, {
      store: draft,
      bodyWidth,
      maxLines: composerMaxLines,
      promptSymbol: t.promptSymbol,
      t,
      view,
      lastLine,
      composerHint,
      slashOpen,
      slashIndex,
      slashVisible,
      skillsProfile,
      skillCatalog,
      skillCatalogState,
      skillCatalogError,
      atItems,
      onVisibleLines: onComposerLines,
      onSlashRows,
    }),
    statusBarBottom,
    promptSizePanel,
    boardPanel,
    activityPanel,
    bottomRule);

  return h(Box, { flexDirection: 'column', paddingX: 1, height: rows },
    h(Box, { flexDirection: 'column', flexShrink: 0 },
      h(StagePanelBar, { focusedName, total: room.roster.length, view, t, columns, version: STAGE_VERSION })),
    h(Box, { flexDirection: 'row', width: '100%', height: Math.max(6, rows - 1), flexShrink: 0 },
      h(ProfileSidebar, {
        tabs,
        threads: railThreads,
        activeThreadId: activeThread,
        view,
        cursor: tabCursor,
        unread: room.threadUnread,
        statuses: room.statuses,
        t,
        columns,
        tick: room.tick,
        registerClickArea,
        approvalNames,
        onVisibleProfiles,
        skinMap: room.profileSkins,
        workerMarks: room.workerMarks || {},
        height: Math.max(6, rows - 1),
      }),
      content));
}

export default Stage;
