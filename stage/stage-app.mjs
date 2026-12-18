/**
 * Stage root component: fixed frame, rail, transcript window, composer, and input.
 * Extracted verbatim from entry.mjs at v0.93.0.
 */
import React from 'react';
import { Box, Text, useApp, useInput, usePaste, useBoxMetrics, useWindowSize } from 'ink';
import { resolveStatusSource } from './status.mjs';
import { AT_COMMANDS, AT_BACK, slashCatalogItems, parseStatusbarCommand, parseQueueCommand, parsePasteCommand, parseImageCommand, parseCopyCommand } from './commands.mjs';
import { bubbleLineBudget, virtualTranscriptWindow, bubbleOffset, timeBuckets, scrollbarLines, transcriptOrder } from './transcript-model.mjs';
import { readableColor, fitText, fitTail } from './text-utils.mjs';
import { ProfileSidebar, sidebarWidthFor, sidebarItemAt, orderTabsByLastSpeech, nextTabCursor, profileColorMap, SCROLLBAR_WIDTH, RIGHT_GAP, TIMELINE_WIDTH } from './rail.mjs';
import { StagePanelBar, StatusDataRow } from './status-board.mjs';
import { ComposerView, wordLeft, wordRight, lineNav, killToLineStart, killToLineEnd, sanitizeComposerInput, layoutComposer, COMPOSER_MAX_LINES } from './composer.mjs';
import { shouldCollapsePaste, pasteTokenLabel, pasteChips, shiftSpan, expandPasteChip, collapsePasteSpan, expandTokens, capPasteBody, graphemeLength, sliceGraphemes, stripTrailingPasteNewlines, stripPasteChips, MAX_PASTE_CHARS, MAX_PASTE_TOKENS } from './paste.mjs';
import { initWheelAccelForHost, computeWheelStep, initPrecisionWheel, computePrecisionWheelStep, wheelDirection, WHEEL_SCROLL_STEP } from './wheel.mjs';
import { MemoBubble } from './bubble.mjs';
import { copyToClipboard } from './clipboard.mjs';
import { isEnterKey, approvalAction, approvalCardRows, approvalLayout, ApprovalCard } from './approval-card.mjs';
import { TranscriptScrollbar, BlankColumn, TimelineRail } from './scroll-columns.mjs';
import { buildTheme, displayBubble, lensBubbles, resolveUserTargets, approvalsForProfile } from './stage-model.mjs';
import { BootFrame, StageTitleScreen } from './stage-chrome.mjs';
import { useHostedRoom } from './hosted-room.mjs';
import { STAGE_VERSION } from './stage-config.mjs';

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

function Stage() {
  const app = useApp();
  const { columns, rows } = useWindowSize();
  const [view, setView] = React.useState('stage');
  const [titleScreenOpen, setTitleScreenOpen] = React.useState(true);
  const {
    sidebarWidth, rightRailWidth, bodyWidth, reserveTimeline, showTimeline,
    transcriptWidth, bubbleWidth,
  } = stageWidths(columns, view);
  const viewRef = React.useRef('stage');
  const lastLensRef = React.useRef('');
  viewRef.current = view;
  const roomRef = React.useRef(null);
  const visibleProfilesRef = React.useRef(new Set());
  const orderedRosterRef = React.useRef(null);
  const speakerColorsRef = React.useRef(null);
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
  const room = useHostedRoom(viewRef, getActiveProfiles);
  roomRef.current = room;
  const feedRefreshRef = React.useRef(null);
  feedRefreshRef.current = room.refreshFeed;
  const onVisibleProfiles = React.useCallback((keys) => {
    visibleProfilesRef.current = new Set(keys);
    setTimeout(() => feedRefreshRef.current?.(), 0);
  }, []);
  // Skills are profile-scoped: each profile tab reads its own skill catalog from
  // the gateway, never the launch profile's catalog.
  const activeProfileName = view === 'stage' ? room.focusName : view;
  const activeProfileRow = room.roster.find((r) => r.name === activeProfileName)
    || room.roster.find((r) => r.profile === activeProfileName);
  const skillsProfile = view === 'stage' ? '' : (activeProfileRow ? activeProfileRow.profile : '');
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
  // Tab order is a render-time projection: the profile that spoke most recently
  // moves to the far left. The frozen room roster itself is not reordered.
  const orderedRoster = memoFrom(orderedRosterRef, [room.roster, room.bubbles], () =>
    orderTabsByLastSpeech(room.roster, room.bubbles));
  // A profile's bubble edge uses the same accent color as its rail avatar block.
  const speakerColors = memoFrom(speakerColorsRef, [room.roster], () => profileColorMap(room.roster));
  // Every seated profile keeps a rail button, including a sleeping one, so its
  // lens and historical dialogue bubbles stay visible and reachable. A sleeping
  // button renders the dim empty-circle state; selecting it shows history
  // without waking the profile.
  const tabRoster = orderedRoster;
  const tabKeySignature = tabRoster.map((r) => r.name).join('|');
  const [tabCursor, setTabCursor] = React.useState('stage');
  const tabCursorRef = React.useRef('stage');
  tabCursorRef.current = tabCursor;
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
  const [composer, setComposer] = React.useState('');
  const [composerCursor, setComposerCursor] = React.useState(0);
  const composerRef = React.useRef('');
  const composerCursorRef = React.useRef(0);
  const pasteTokensRef = React.useRef([]);
  const pasteSpanRef = React.useRef(null);
  const undoRef = React.useRef([]);
  const redoRef = React.useRef([]);
  const historyIndexRef = React.useRef(null);
  const historyDraftRef = React.useRef('');
  const historyDraftTokensRef = React.useRef([]);
  const historyDraftSpanRef = React.useRef(null);
  const pickerOpenRef = React.useRef(false);
  const [statusBarMode, setStatusBarMode] = React.useState('bottom');

  // State-only commit. Does not touch the undo stack, so undo/redo and history
  // restoration can move the composer without recording themselves.
  const commitComposer = React.useCallback((text, caret) => {
    const next = String(text ?? '');
    const nextCaret = caret == null ? next.length : Math.max(0, Math.min(caret, next.length));
    composerRef.current = next;
    composerCursorRef.current = nextCaret;
    setComposer(next);
    setComposerCursor(nextCaret);
  }, []);

  const snapshotComposer = React.useCallback(() => ({
    text: composerRef.current,
    cursor: composerCursorRef.current,
    tokens: pasteTokensRef.current.map((token) => ({ ...token })),
    span: pasteSpanRef.current ? { ...pasteSpanRef.current } : null,
  }), []);

  const pushUndoSnapshot = React.useCallback(() => {
    undoRef.current.push(snapshotComposer());
    if (undoRef.current.length > 100) undoRef.current.shift();
    redoRef.current = [];
    historyIndexRef.current = null;
  }, [snapshotComposer]);

  const setComposerText = React.useCallback((next, caret, record = false) => {
    const before = composerRef.current;
    const beforeCursor = composerCursorRef.current;
    const text = typeof next === 'function' ? next(before) : String(next ?? '');
    const nextCaret = caret == null ? text.length : Math.max(0, Math.min(caret, text.length));
    if (record && (text !== before || nextCaret !== beforeCursor)) {
      pushUndoSnapshot();
      // A typed edit inside an expanded paste grows or shifts its span, so a
      // later Ctrl+P folds the edited body, not the original paste.
      if (pasteSpanRef.current) {
        pasteSpanRef.current = shiftSpan(before, text, pasteSpanRef.current);
      }
    }
    if (text === '' && before !== '') {
      pasteTokensRef.current = [];
      pasteSpanRef.current = null;
    }
    commitComposer(text, nextCaret);
  }, [commitComposer, pushUndoSnapshot]);

  const clearPastes = React.useCallback(() => {
    pasteTokensRef.current = [];
    pasteSpanRef.current = null;
  }, []);

  const insertText = React.useCallback((text, record = true) => {
    const value = sanitizeComposerInput(text);
    if (!value) return;
    const base = composerRef.current;
    const cursor = composerCursorRef.current;
    if (!pasteSpanRef.current) {
      const chip = pasteChips(base, pasteTokensRef.current)
        .find((entry) => cursor > entry.at && cursor < entry.at + entry.token.label.length);
      if (chip) {
        const expanded = expandPasteChip(base, chip.at, pasteTokensRef.current);
        if (expanded) {
          pushUndoSnapshot();
          pasteTokensRef.current = expanded.tokens;
          pasteSpanRef.current = expanded.span;
          const next = expanded.value.slice(0, expanded.cursor) + value + expanded.value.slice(expanded.cursor);
          setComposerText(next, expanded.cursor + value.length, false);
          return;
        }
      }
    }
    setComposerText(base.slice(0, cursor) + value + base.slice(cursor), cursor + value.length, record);
  }, [pushUndoSnapshot, setComposerText]);

  // Stock TUI parity: a large paste lands as one `[[ … N lines ]]` chip, with
  // the body kept for the model payload. Editing inside an expanded chip stays
  // ordinary text until Ctrl+P folds it back.
  const pasteIntoComposer = React.useCallback((raw) => {
    let text = stripTrailingPasteNewlines(sanitizeComposerInput(raw));
    if (!text) return;
    if (roomRef.current && roomRef.current.approvals.length) return;
    if (pickerOpenRef.current) {
      setPickerOpen(false);
      setPickerMode(null);
    }
    setSlashOpen(false);
    setSlashIndex(0);
    const base = composerRef.current;
    const cursor = composerCursorRef.current;
    if (pasteSpanRef.current) {
      const span = pasteSpanRef.current;
      const spanText = base.slice(span.start, span.end);
      const remaining = MAX_PASTE_CHARS - graphemeLength(spanText);
      if (remaining <= 0) {
        roomRef.current?.setNotice?.(`paste limit reached (${MAX_PASTE_CHARS} characters)`);
        return;
      }
      if (graphemeLength(text) > remaining) {
        text = sliceGraphemes(text, remaining);
        roomRef.current?.setNotice?.(`paste truncated to ${MAX_PASTE_CHARS} characters`);
      }
      setComposerText(
        base.slice(0, cursor) + text + base.slice(cursor),
        cursor + text.length,
        true,
      );
      return;
    }
    const lineCount = text.split('\n').length;
    if (shouldCollapsePaste(text, lineCount)) {
      if (pasteTokensRef.current.length >= MAX_PASTE_TOKENS) {
        roomRef.current?.setNotice?.(`paste chip limit reached (${MAX_PASTE_TOKENS})`);
        return;
      }
      const body = capPasteBody(text);
      if (graphemeLength(text) > MAX_PASTE_CHARS) {
        roomRef.current?.setNotice?.(`paste truncated to ${MAX_PASTE_CHARS} characters`);
      }
      const label = pasteTokenLabel(body, body.split('\n').length);
      const token = { kind: 'paste', label, text: body };
      const before = pasteChips(base, pasteTokensRef.current).filter((chip) => chip.at < cursor).length;
      pushUndoSnapshot();
      pasteTokensRef.current = [
        ...pasteTokensRef.current.slice(0, before),
        token,
        ...pasteTokensRef.current.slice(before),
      ];
      setComposerText(
        base.slice(0, cursor) + label + base.slice(cursor),
        cursor + label.length,
        false,
      );
      return;
    }
    insertText(text);
  }, [insertText, pushUndoSnapshot, setComposerText]);

  const togglePaste = React.useCallback(() => {
    const value = composerRef.current;
    const cursor = composerCursorRef.current;
    if (pasteSpanRef.current) {
      const span = shiftSpan(value, value, pasteSpanRef.current);
      if (!span) {
        pasteSpanRef.current = null;
        return true;
      }
      const collapsed = collapsePasteSpan(value, span, pasteTokensRef.current);
      if (!collapsed) {
        pasteSpanRef.current = null;
        return true;
      }
      if (collapsed.tokens.length > MAX_PASTE_TOKENS) {
        roomRef.current?.setNotice?.(`paste chip limit reached (${MAX_PASTE_TOKENS})`);
        return true;
      }
      pushUndoSnapshot();
      pasteTokensRef.current = collapsed.tokens;
      pasteSpanRef.current = null;
      setComposerText(collapsed.value, collapsed.cursor, false);
      return true;
    }
    const expanded = expandPasteChip(value, cursor, pasteTokensRef.current);
    if (!expanded) return false;
    pushUndoSnapshot();
    pasteTokensRef.current = expanded.tokens;
    pasteSpanRef.current = expanded.span;
    setComposerText(expanded.value, expanded.cursor, false);
    return true;
  }, [pushUndoSnapshot, setComposerText]);

  usePaste((text) => pasteIntoComposer(text));

  const resetComposerAfterSend = React.useCallback(() => {
    clearPastes();
    undoRef.current = [];
    redoRef.current = [];
    historyIndexRef.current = null;
    historyDraftRef.current = '';
    historyDraftTokensRef.current = [];
    historyDraftSpanRef.current = null;
    setSlashOpen(false);
    setComposerText('', 0);
    setScrollUp(0);
  }, [clearPastes, setComposerText]);

  const deleteBackward = React.useCallback((word = false) => {
    const base = composerRef.current;
    const cursor = composerCursorRef.current;
    if (cursor <= 0) return;
    if (!pasteSpanRef.current && !word) {
      const chip = pasteChips(base, pasteTokensRef.current)
        .find((entry) => cursor - 1 >= entry.at && cursor - 1 < entry.at + entry.token.label.length);
      if (chip) {
        pushUndoSnapshot();
        pasteTokensRef.current = pasteTokensRef.current.filter((token) => token !== chip.token);
        setComposerText(base.slice(0, chip.at) + base.slice(chip.at + chip.token.label.length), chip.at, false);
        return;
      }
    }
    const from = word ? wordLeft(base, cursor) : cursor - 1;
    setComposerText(base.slice(0, from) + base.slice(cursor), from, true);
  }, [pushUndoSnapshot, setComposerText]);

  const deleteForward = React.useCallback((word = false) => {
    const base = composerRef.current;
    const cursor = composerCursorRef.current;
    if (cursor >= base.length) return;
    if (!pasteSpanRef.current && !word) {
      const chip = pasteChips(base, pasteTokensRef.current)
        .find((entry) => cursor >= entry.at && cursor < entry.at + entry.token.label.length);
      if (chip) {
        pushUndoSnapshot();
        pasteTokensRef.current = pasteTokensRef.current.filter((token) => token !== chip.token);
        setComposerText(base.slice(0, chip.at) + base.slice(chip.at + chip.token.label.length), chip.at, false);
        return;
      }
    }
    const to = word ? wordRight(base, cursor) : cursor + 1;
    setComposerText(base.slice(0, cursor) + base.slice(to), cursor, true);
  }, [pushUndoSnapshot, setComposerText]);

  const undoComposer = React.useCallback(() => {
    const prev = undoRef.current.pop();
    if (!prev) return;
    redoRef.current.push(snapshotComposer());
    pasteTokensRef.current = prev.tokens.map((token) => ({ ...token }));
    pasteSpanRef.current = prev.span ? { ...prev.span } : null;
    commitComposer(prev.text, prev.cursor);
    historyIndexRef.current = null;
  }, [commitComposer, snapshotComposer]);

  const redoComposer = React.useCallback(() => {
    const next = redoRef.current.pop();
    if (!next) return;
    undoRef.current.push(snapshotComposer());
    pasteTokensRef.current = next.tokens.map((token) => ({ ...token }));
    pasteSpanRef.current = next.span ? { ...next.span } : null;
    commitComposer(next.text, next.cursor);
    historyIndexRef.current = null;
  }, [commitComposer, snapshotComposer]);

  const recallHistory = React.useCallback((dir) => {
    const entries = (viewRef.current === 'stage' ? room.bubbles : lensBubbles(room.bubbles, viewRef.current))
      .filter((b) => b && b.role === 'user' && String(b.text || '').trim())
      .map((b) => ({
        text: String(b.text),
        pastes: Array.isArray(b.pastes)
          ? b.pastes.map((p) => ({ label: String(p.label), text: String(p.text) }))
          : [],
      }));
    if (!entries.length) return;
    if (historyIndexRef.current == null) {
      historyDraftRef.current = composerRef.current;
      historyDraftTokensRef.current = pasteTokensRef.current.map((token) => ({ ...token }));
      historyDraftSpanRef.current = pasteSpanRef.current ? { ...pasteSpanRef.current } : null;
      historyIndexRef.current = entries.length - 1;
    } else {
      historyIndexRef.current += dir;
    }
    if (historyIndexRef.current >= entries.length) {
      historyIndexRef.current = null;
      pasteTokensRef.current = historyDraftTokensRef.current.map((token) => ({ ...token }));
      pasteSpanRef.current = historyDraftSpanRef.current ? { ...historyDraftSpanRef.current } : null;
      commitComposer(historyDraftRef.current, historyDraftRef.current.length);
      return;
    }
    if (historyIndexRef.current < 0) historyIndexRef.current = 0;
    const entry = entries[historyIndexRef.current];
    pasteTokensRef.current = entry.pastes.map((p) => ({ kind: 'paste', label: p.label, text: p.text }));
    pasteSpanRef.current = null;
    commitComposer(entry.text, entry.text.length);
  }, [commitComposer, room.bubbles]);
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
  const [scrollUp, setScrollUp] = React.useState(0);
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
  const composerLayout = composer
    ? layoutComposer(composer, composerCursor, bodyWidth, t.promptSymbol, composerMaxLines)
    : null;
  const composerVisibleLines = composerLayout ? composerLayout.lines.length : 1;
  const composerRows = composerVisibleLines + 2;

  // Fixed chrome: version row, scroll-hint row, optional data row, the composer
  // (its two rules plus every visible wrapped row), bottom rule, and an optional
  // notice row. Menu rows are budgeted separately.
  const queuedImageVisible = !!(queuedImage && skillsProfile && queuedImage.profile === skillsProfile);
  const fixedChromeRows = 1 + 1 + (statusBarMode !== 'off' ? 1 : 0) + composerRows + 1 + (room.notice ? 1 : 0) + (queuedImageVisible ? 1 : 0);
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

  const menuKind = slashOpen
    ? (composer.startsWith('@') ? 'at' : composer.startsWith('/') ? 'slash' : '')
    : '';
  const slashQuery = composer.startsWith('@') ? (composer.split(/\s+/)[0] || '@') : '';
  const commandQuery = (composer.split(/\s+/)[0] || '/').toLowerCase();
  const matchedSlash = menuKind === 'slash' && skillsProfile && skillCatalogState === 'ready'
    ? skillCatalog.filter((item) => item.text.toLowerCase().startsWith(commandQuery))
    : [];
  const slashMenuItems = menuKind === 'slash'
    ? (skillCatalogState === 'idle' || skillCatalogState === 'loading'
        ? [{ display: '⚡ loading commands…', text: '', meta: 'Reading this profile catalog', busy: true }]
        : skillCatalogState === 'error'
          ? [{ display: '⚠ commands unavailable', text: '', meta: skillCatalogError || 'Catalog fetch failed', busy: true }]
          : !skillsProfile
            ? [{ display: '⚡ commands', text: '', meta: 'Switch to a profile tab to load commands', busy: true }]
            : matchedSlash.length
              ? matchedSlash.map((item) => ({
                  display: `${item.kind === 'skill' ? '⚡' : '›'} ${item.text}`,
                  text: item.text,
                  meta: item.meta,
                  kind: item.kind,
                }))
              : [{ display: '› no matching commands', text: '', meta: 'Esc closes', busy: true }])
    : [];
  const slashItems = menuKind === 'at'
    ? [...AT_COMMANDS.filter((item) => item.display.startsWith(slashQuery)), AT_BACK]
    : menuKind === 'slash' ? slashMenuItems : [];

  React.useEffect(() => {
    if (menuKind !== 'slash') return;
    if (!skillsProfile) {
      setSkillCatalog([]);
      setSkillCatalogState('ready');
      setSkillCatalogError('');
      return;
    }
    let cancelled = false;
    setSkillCatalogState('loading');
    setSkillCatalogError('');
    room.loadSkillCatalog(skillsProfile).then((cat) => {
      if (cancelled) return;
      setSkillCatalog(slashCatalogItems(cat));
      setSkillCatalogState('ready');
      if (cat && cat.warning) room.setNotice(cat.warning);
    }).catch((e) => {
      if (cancelled) return;
      setSkillCatalog([]);
      setSkillCatalogState('error');
      setSkillCatalogError(e.message);
    });
    return () => { cancelled = true; };
  }, [menuKind, skillsProfile, room.loadSkillCatalog, room.setNotice, room.skillsRevision]);

  const slashVisible = Math.max(0, Math.min(12, menuBudget));
  const slashOffset = Math.max(0, Math.min(
    slashIndex - Math.floor(slashVisible / 2),
    Math.max(0, slashItems.length - slashVisible)
  ));
  const slashWindow = slashItems.slice(slashOffset, slashOffset + slashVisible);
  const slashNameWidth = Math.max(8, ...slashWindow.map((item) => item.display.length)) + 2;
  const slashMetaMax = Math.max(8, ...slashWindow.map((item) => item.meta.length));
  const slashHasScrollbar = true;
  const slashMenuWidth = Math.min(
    bodyWidth,
    Math.max(24, slashNameWidth + slashMetaMax + 2 + 1)
  );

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
    setComposerText('', 0);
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
    let displayRaw = composerRef.current;
    if (!displayRaw.trim()) return;
    if (pasteSpanRef.current) {
      const span = shiftSpan(displayRaw, displayRaw, pasteSpanRef.current);
      const collapsed = span ? collapsePasteSpan(displayRaw, span, pasteTokensRef.current) : null;
      if (collapsed) {
        displayRaw = collapsed.value;
        pasteTokensRef.current = collapsed.tokens;
      }
      pasteSpanRef.current = null;
    }
    const tokens = pasteTokensRef.current.filter((token) => displayRaw.includes(token.label));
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
    if (commandText === '/stop') {
      if (view !== 'stage' && skillsProfile) {
        const stopped = await room.interruptProfile(skillsProfile);
        if (!stopped) {
          room.setNotice('no active turn for this profile');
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
    if (commandText.startsWith('/') && commandText !== '/continue') {
      if (!skillsProfile) {
        room.setNotice('Commands load from a profile tab.');
        return;
      }
      const ok = await room.submitSkill(skillsProfile, commandText.slice(1), commandText);
      if (ok) resetComposerAfterSend();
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
      setComposerText(`@${hit.name.split(' · ')[0]} `);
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
          ? (!mentioned.length || mentioned.some((name) => {
            const row = room.roster.find((r) => r.name === name || r.profile === name);
            return row && row.profile === queuedImage.profile;
          }))
          : queuedImage.profile === skillsProfile;
        if (hit) setQueuedImage(null);
      }
      resetComposerAfterSend();
    }
  }, [room, openPicker, view, skillsProfile, activeProfileRow, resetComposerAfterSend, statusBarMode, queuedImage, queueImage]);

  const commitPicker = React.useCallback((option) => {
    if (!option) return;
    if (option.isBack) {
      setPickerOpen(false);
      setPickerMode(null);
      setComposerText('@', 1);
      setSlashOpen(true);
      setSlashIndex(0);
      return;
    }
    setLastProfile(option.profile);
    if (pickerMode === 'mention') {
      const handle = option.name.split(' · ')[0];
      setComposerText(`@${handle} `);
    } else {
      room.setFocus(option.name, true);
      setComposerText('', 0);
    }
    setPickerOpen(false);
    setPickerMode(null);
    setSlashOpen(false);
  }, [pickerMode, room]);

  const switchView = React.useCallback((next) => {
    setTabCursor(next);
    tabCursorRef.current = next;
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
  }, [view, room.bots, room.clearUnread, room.setFocus, tabRoster]);

  React.useEffect(() => {
    if (view === 'stage') return;
    if (!room.focusName || room.focusName === view) return;
    if (!room.bots.some((b) => b.name === room.focusName)) return;
    switchView(room.focusName);
  }, [view, room.focusName, room.bots, switchView]);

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
    const profiles = tabRoster.map((r) => r.name);
    if (!profiles.length) return false;
    const next = nextTabCursor(profiles, tabCursorRef.current, dir);
    if (next === tabCursorRef.current) return false;
    // Arrow keys move only the rail cursor. The active lens and transcript stay
    // put until Enter (or a click) activates the cursor.
    tabCursorRef.current = next;
    setTabCursor(next);
    return true;
  }, [tabRoster]);

  React.useEffect(() => {
    if (tabCursor === 'stage') return;
    if (tabRoster.some((r) => r.name === tabCursor)) return;
    const fallback = tabRoster.some((r) => r.name === view) ? view : 'stage';
    tabCursorRef.current = fallback;
    setTabCursor(fallback);
  }, [tabKeySignature, tabCursor, view, tabRoster]);

  const moveComposerCursor = React.useCallback((next) => {
    const cursor = Math.max(0, Math.min(Number(next) || 0, composerRef.current.length));
    composerCursorRef.current = cursor;
    setComposerCursor(cursor);
  }, []);

  const acceptSlashItem = React.useCallback((item) => {
    if (!item || item.busy) return false;
    if (item.isBack) {
      setComposerText('', 0);
      setSlashOpen(false);
      setSlashIndex(0);
      return true;
    }
    if (menuKind === 'at') {
      if (item.text === '@mention') { openPicker('mention'); return true; }
      if (item.text === '@focus') { openPicker('focus'); return true; }
      if (item.text.startsWith('@')) {
        setComposerText(item.text, item.text.length);
        setSlashOpen(false);
        setSlashIndex(0);
        return true;
      }
      return false;
    }
    if (menuKind === 'slash') {
      const next = `${item.text} `;
      setComposerText(next, next.length);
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
        if (item) switchView(item);
        return;
      }
      if (area.kind === 'copy') {
        area.onCopy?.();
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

    if (ctrl && input === 'c') {
      if (viewApproval) return;
      if (composerRef.current) {
        clearPastes();
        setComposerText('', 0);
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
        setTitleScreenOpen(false);
        return;
      }
      return;
    }
    if (ctrl && (input === 'j' || input === '\n')) { insertText('\n'); return; }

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
    if (ctrl && lower === 'a') { moveComposerCursor(0); return; }
    if (ctrl && lower === 'e') { moveComposerCursor(composerRef.current.length); return; }
    if (ctrl && lower === 'u') {
      const result = killToLineStart(composerRef.current, composerCursorRef.current);
      setComposerText(result.value, result.cursor, true);
      return;
    }
    if (ctrl && lower === 'k') {
      const result = killToLineEnd(composerRef.current, composerCursorRef.current);
      setComposerText(result.value, result.cursor, true);
      return;
    }
    if (ctrl && lower === 'w') { deleteBackward(true); return; }
    if (ctrl && lower === 'z') { undoComposer(); return; }
    if (ctrl && (lower === 'y' || (key.shift && lower === 'z'))) { redoComposer(); return; }
    if (ctrl && lower === 'p') { togglePaste(); return; }
    if (ctrl && lower === 'd' && !composerRef.current) { app.exit(); return; }
    if (key.meta && lower === 'b') { moveComposerCursor(wordLeft(composerRef.current, composerCursorRef.current)); return; }
    if (key.meta && lower === 'f') { moveComposerCursor(wordRight(composerRef.current, composerCursorRef.current)); return; }
    if (key.meta && lower === 'd') { deleteForward(true); return; }
    if (key.home) { moveComposerCursor(0); return; }
    if (key.end) { moveComposerCursor(composerRef.current.length); return; }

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
      const count = slashItems.length;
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
        acceptSlashItem(slashItems[slashIndex]);
        return;
      }
      if (key.backspace || key.delete) {
        if (key.backspace) deleteBackward();
        else deleteForward();
        const next = composerRef.current;
        setSlashIndex(0);
        if (menuKind === 'at' && (!next || !next.startsWith('@'))) setSlashOpen(false);
        if (menuKind === 'slash' && (!next || !next.startsWith('/'))) setSlashOpen(false);
        return;
      }
      if (input === ' ') {
        setSlashOpen(false);
        insertText(' ');
        return;
      }
      if (!input || ctrl || key.meta || input.startsWith('\u001b')) return;
      const inserted = sanitizeComposerInput(input);
      if (!inserted) return;
      const base = composerRef.current;
      const cursor = composerCursorRef.current;
      const nextText = base.slice(0, cursor) + inserted + base.slice(cursor);
      insertText(inserted);
      setSlashIndex(0);
      if (menuKind === 'at') {
        const nextQuery = nextText.split(/\s+/)[0] || '@';
        if (!AT_COMMANDS.some((item) => item.display.startsWith(nextQuery))) setSlashOpen(false);
      } else if (menuKind === 'slash' && !nextText.startsWith('/')) {
        setSlashOpen(false);
      }
      return;
    }

    if (!composerRef.current.trim() && tabCursor !== view && isEnterKey(input, key)) {
      switchView(tabCursor);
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
      if (!composerRef.current) {
        moveView(key.leftArrow ? 'left' : 'right');
        return;
      }
      const base = composerRef.current;
      const cursor = composerCursorRef.current;
      moveComposerCursor(key.leftArrow
        ? (mod ? wordLeft(base, cursor) : Math.max(0, cursor - 1))
        : (mod ? wordRight(base, cursor) : Math.min(base.length, cursor + 1)));
      return;
    }
    if (key.upArrow || key.downArrow) {
      if (!composerRef.current) {
        moveView(key.upArrow ? 'up' : 'down');
        return;
      }
      const next = lineNav(composerRef.current, composerCursorRef.current, key.upArrow ? -1 : 1);
      if (next !== null) moveComposerCursor(next);
      else recallHistory(key.upArrow ? -1 : 1);
      return;
    }
    if (String(input).startsWith('\u001b')) return;

    if (key.return) {
      if (ctrl || key.meta || key.shift) { insertText('\n'); return; }
      if (/\\$/.test(composerRef.current)) {
        const next = composerRef.current.slice(0, -1) + '\n';
        setComposerText(next, next.length, true);
        return;
      }
      submit();
      return;
    }
    if (key.backspace) { deleteBackward(ctrl || key.meta); return; }
    if (key.delete) { deleteForward(ctrl || key.meta); return; }
    if (!input || ctrl || key.meta) return;

    const value = sanitizeComposerInput(input);
    if (!value) return;
    const base = composerRef.current;
    const cursor = composerCursorRef.current;
    const tokenStart = cursor === 0 || /\s/.test(base[cursor - 1]);
    const q = value.split(/\s+/)[0] || '';
    const hasSpace = /\s/.test(value);

    if (value.startsWith('@') && tokenStart) {
      setComposerText(base.slice(0, cursor) + value + base.slice(cursor), cursor + value.length, true);
      setSlashOpen(!hasSpace && AT_COMMANDS.some((item) => item.display.startsWith(q)));
      setSlashIndex(0);
      return;
    }

    if (value.startsWith('/') && tokenStart && !base) {
      setComposerText(base.slice(0, cursor) + value + base.slice(cursor), cursor + value.length, true);
      setSlashOpen(!hasSpace && !/^\/(stop|continue)$/i.test(q));
      setSlashIndex(0);
      return;
    }

    insertText(value);
  });

  const all = room.bubbles;
  const lens = memoFrom(lensRef, [all, view], () => lensBubbles(all, view));
  const lastResponse = memoFrom(lastResponseRef, [lens, view], () => (view === 'stage'
    ? null
    : lens.filter((b) => b.speaker === view && b.text && b.text.trim()).slice(-1)[0]));
  const lastLine = lastResponse
    ? fitText(String(lastResponse.text).replace(/\s+/g, ' ').trim(), Math.max(20, columns - 8))
    : '';

  const bots = room.bots;
  // Profile tabs follow the render-time speech order: the profile that spoke
  // most recently is leftmost. Profiles that have not spoken stay behind the
  // spoken ones in roster order; each tab un-dims as its profile connects.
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
  if (titleScreenOpen) {
    return h(StageTitleScreen, { columns, t, rows, ref: bannerRef });
  }
  const primary = bots.find((b) => b.primary) || bots[0];
  const primaryName = primary ? primary.name : 'primary bot';
  const focused = bots.find((b) => b.name === room.focusName) || null;
  const focusedName = focused ? focused.name : (room.focusName || primaryName);
  const focusShort = String(focusedName).split(' · ')[0];
  const composerHint = view === 'stage'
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

  const composerRule = '─'.repeat(Math.max(20, bodyWidth));
  const bubbleTail = (b) => {
    const parts = Array.isArray(b.parts) ? b.parts : [];
    const texts = parts.filter((part) => part.kind === 'text');
    return texts.length ? texts[texts.length - 1].text : b.text;
  };

  const active = memoFrom(activeRef, [lens], () => lens.filter((b) => !b.done));

  // Fixed chrome: one version row, one scroll-hint row, the status board,
  // three composer rows, and three bottom rows. Menu rows are budgeted separately.
  const pickerRowsVisible = pickerOpen ? pickerItems.length : 0;
  const slashRowsVisible = slashOpen && slashItems.length && slashVisible > 0 ? slashWindow.length : 0;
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
  const scrollToFraction = (fraction) => {
    const top = Math.max(0, Math.min(maxScroll, Math.round(Number(fraction) * maxScroll)));
    setScrollUp(Math.max(0, maxScroll - top));
  };

  const statusBarTop = statusBarMode === 'top' ? statusBar : null;
  const statusBarBottom = statusBarMode === 'bottom' ? statusBar : null;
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
        `↓ ${hiddenNewer} newer · PgDn`)
      : h(Box, { key: 'scroll-space', height: 1, flexShrink: 0 }),
    h(Box, {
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
        contentOffsetY,
        justifyContent: 'flex-start',
      },
        h(Box, { flexDirection: 'column', flexShrink: 0, width: transcriptWidth },
          ...transcriptBubbles)),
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
      ? h(Box, { key: 'approval-center-spacer', height: approvalBottomSpacer, flexShrink: 0 })
      : null,
    slashOpen && slashItems.length && slashVisible > 0 ? h(Box, {
      alignSelf: 'flex-start',
      backgroundColor: t.completionBg,
      flexDirection: 'row',
      width: slashMenuWidth,
    },
      h(Box, { flexDirection: 'column', flexGrow: 1 },
        ...slashWindow.map((item, i) => {
          const idx = slashOffset + i;
          const activeItem = idx === slashIndex;
          return h(Box, {
            key: item.display,
            backgroundColor: activeItem ? t.completionCurrentBg : undefined,
            flexDirection: 'row',
            width: '100%',
          },
            h(Box, { flexShrink: 0, width: slashNameWidth },
              h(Text, {
                bold: activeItem,
                color: activeItem ? t.primary : t.text,
                wrap: 'truncate-end',
              }, ` ${item.display}`)),
            h(Box, { flexGrow: 1 },
              h(Text, {
                color: activeItem ? t.accent : t.muted,
                wrap: 'truncate-end',
              }, item.meta)));
        })),
      slashHasScrollbar ? h(Box, {
        backgroundColor: t.completionBg,
        flexDirection: 'column',
        width: 1,
      },
        ...scrollbarLines(slashOffset, slashItems.length, slashWindow.length).map((ch, i) =>
          h(Text, { key: i, color: ch === '┃' ? t.primary : t.muted }, ch))) : null) : null,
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
    room.notice ? h(Box, {}, h(Text, { color: t.muted, dimColor: true }, room.notice)) : null,
    queuedImageVisible ? h(Box, {}, h(Text, { color: t.accent, wrap: 'truncate-end' }, `\u{1F4CE} ${queuedImage.name} queued (${queuedImage.count}) - sends with next message`)) : null,
    h(ComposerView, {
      composer,
      composerCursor,
      view,
      lastLine,
      composerHint,
      t,
      bodyWidth,
      composerRule,
      layout: composerLayout,
    }),
    statusBarBottom,
    bottomRule);

  return h(Box, { flexDirection: 'column', paddingX: 1, height: rows },
    h(Box, { flexDirection: 'column', flexShrink: 0 },
      h(StagePanelBar, { focusedName, total: room.roster.length, view, t, columns, version: STAGE_VERSION })),
    h(Box, { flexDirection: 'row', width: '100%', height: Math.max(6, rows - 1), flexShrink: 0 },
      h(ProfileSidebar, {
        tabs,
        view,
        cursor: tabCursor,
        unread: room.unread,
        statuses: room.statuses,
        t,
        columns,
        tick: room.tick,
        registerClickArea,
        approvalNames,
        onVisibleProfiles,
        height: Math.max(6, rows - 1),
      }),
      content));
}

export default Stage;
