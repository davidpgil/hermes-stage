#!/usr/bin/env node
/**
 * Hermes Stage - Bot Room.
 *
 * One host-scoped gateway connection serves every profile. Stage owns one plugin
 * room log, and drives member turns through gateway sessions (`session.create` /
 * `prompt.submit` / `session.resume`). It does not use the gateway's groups.* room.
 *
 * Speakers are derived from `profiles.list`; `HERMES_STAGE_PROFILES` is an optional
 * allow-list, not a hardcoded roster. Names come from skin branding first, then
 * profile metadata (display_name, Bot Mode title, profile id). The default profile is
 * the primary bot.
 *
 * Views: the all-caps STAGE tab is the full room; every profile tab, including the default profile, is a lens over the same log.
 * React.createElement only - no JSX build step.
 */
import { pathToFileURL } from 'node:url';
import { writeSync } from 'node:fs';
import React from 'react';
import { render } from 'ink';
import { skillCatalogItems, slashCatalogItems } from './commands.mjs';
import { isAmbientMachine, bubbleAlignment, centerLine, machineRowLines, bubbleLineBudget, tailWindow, virtualTranscriptWindow, bubbleOffset, timeBuckets, timelinePrefix, scrollbarLines, formatBubbleStamp, sortBubblesByAt, transcriptOrder, hasToolPart, hasDiffPart } from './transcript-model.mjs';
import { readableColor, fitText, fitTail, trimTrailingSpaces, wrapDisplayLine, compactPreview } from './text-utils.mjs';
import { ProfileSidebar, MultiRoomSidebar, railMetrics, sidebarWidthFor, sidebarItemAt, orderTabsByLastSpeech, nextTabCursor, nextTabScroll, railCursorKeys, nextRailCursor, tabIndicator, connectingOrbGlyph, profileAvatarColor, profileColorMap, tabAvatarColor, RAIL_MEMBER_INSET, SIDEBAR_ROW_STRIDE, RAIL_STAGE_GAP_ROWS, SCROLLBAR_WIDTH, RIGHT_GAP, TIMELINE_WIDTH } from './rail.mjs';
import { StagePanelBar, StatusDataRow, shortModelLabel, effortLabel, statusModelLabel, statusActivity } from './status-board.mjs';
import { toolTrailLabel, formatToolCall, activeToolLabel } from './tool-labels.mjs';
import { ComposerView, wordLeft, wordRight, lineNav, killToLineStart, killToLineEnd, deleteWordForward, sanitizeComposerInput } from './composer.mjs';
import Stage from './stage-app.mjs';
import { abortGatewaySocket } from './gateway-client.mjs';
import { acquireStageLock, stageLockPath } from './stage-lock.mjs';

export { Bubble, MemoBubble, mentionSegments, displayPath, splitDiffFences, upsertToolPart } from './bubble.mjs';
export { clipboardEscape, copyToClipboard } from './clipboard.mjs';
export { isEnterKey, isEscapeKey, approvalAction, approvalAnswer, approvalCommandLines, approvalCardRows, approvalLayout, ApprovalCard } from './approval-card.mjs';
export { TranscriptScrollbar, BlankColumn, TimelineRail } from './scroll-columns.mjs';
export { admitDelta, lensBubbles, displayBubble, turnBubbleId, makeTurnBubble, applyTurnStream, finalizeTurnBubble, resolveUserTargets, approvalsForProfile } from './stage-model.mjs';
import { flushThreadSaves } from './stage-model.mjs';
export { bootPhaseLabel, bootStep, StageHelp, StageBanner, StageTitleScreen } from './stage-chrome.mjs';
export { useTransientNotice, useHostedRoom } from './hosted-room.mjs';
export { Stage };

const h = React.createElement;

export function acknowledgementFor(bot) {
  const branding = (bot && bot.skin && bot.skin.branding) || {};
  const phrase = String(branding.pass_ack || '').trim();
  return phrase || '*nods*';
}

let mouseTrackingEnabled = false;
let inkInstance = null;
let terminalRestored = false;

export const TERMINAL_RESTORE = '\x1b[?1006l\x1b[?1002l\x1b[?1000l\x1b[?1015l\x1b[?2004l\x1b[?1004l\x1b[?25h\x1b[0m';

function enableMouseTracking() {
  if (mouseTrackingEnabled) return;
  // 1000 = click, 1002 = button-event motion (needed to drag the scrollbar), 1006 = SGR cells.
  process.stdout.write('\x1b[?1000h\x1b[?1002h\x1b[?1006h');
  mouseTrackingEnabled = true;
}

function writeRestore() {
  mouseTrackingEnabled = false;
  try {
    if (process.stdin.isTTY && typeof process.stdin.setRawMode === 'function') {
      process.stdin.setRawMode(false);
    }
  } catch { /* raw mode is already off */ }
  try {
    writeSync(1, `\x1b[?1049l\x1b[?2026l${TERMINAL_RESTORE}\x1b[2J\x1b[3J\x1b[H`);
  } catch { /* the terminal is already gone */ }
}

function restoreTerminal() {
  if (terminalRestored) return;
  terminalRestored = true;
  writeRestore();
}

function main() {
  if (!process.stdout.isTTY) {
    process.stderr.write('Hermes Stage needs a TTY; run it in a terminal, not a pipe.\n');
    process.exit(1);
  }
  let releaseLock = () => {};
  try {
    const home = process.env.HERMES_STAGE_HOME || process.env.HERMES_HOME || '';
    releaseLock = acquireStageLock(stageLockPath(home));
  } catch (err) {
    process.stderr.write(`${err && err.message ? err.message : err}\n`);
    process.exit(err && err.code === 'STAGE_LOCKED' ? 2 : 1);
  }
  // Clear the terminal so the banner starts on a fresh
  // blank page instead of immediately below the `hermes stage` command.
  process.stdout.write('\x1b[2J\x1b[H\x1b[3J');
  // The title screen paints immediately (CONNECTING… then PRESS SPACE), so no
  // pre-render line is written to the main buffer. A line here survives the
  // alternate-screen restore and reads as a stray "room…" after Ctrl+C.
  process.on('exit', () => {
    try { flushThreadSaves(); } catch {}
    try { abortGatewaySocket(); } catch {}
    try { releaseLock(); } catch {}
    restoreTerminal();
  });
  const cleanup = (code = 1) => {
    try { flushThreadSaves(); } catch {}
    try { releaseLock(); } catch {}
    try { abortGatewaySocket(); } catch {}
    writeRestore();
    for (const listener of process.listeners('exit')) {
      process.removeListener('exit', listener);
    }
    process.exit(code);
  };
  for (const sig of ['SIGTERM', 'SIGHUP', 'SIGQUIT', 'SIGABRT']) {
    process.on(sig, () => cleanup(1));
  }
  process.on('SIGINT', () => cleanup(130));
  process.on('uncaughtException', (err) => {
    try { process.stderr.write(`Hermes Stage failed: ${err && err.message ? err.message : err}\n`); } catch {}
    cleanup(1);
  });
  process.on('unhandledRejection', (err) => {
    try { process.stderr.write(`Hermes Stage rejected: ${err && err.message ? err.message : err}\n`); } catch {}
    cleanup(1);
  });
  // Ink's own `resize` handling recalculates the layout and clears only when the
  // terminal shrinks or loses rows. `useWindowSize` updates the Stage dimensions.
  // Do not clear the whole frame here; an explicit clear on every resize causes a
  // visible blink, especially when widening the terminal.
  enableMouseTracking();
  try {
    let redrawNonce = 0;
    const redraw = () => {
      if (!inkInstance) return;
      inkInstance.clear();
      redrawNonce += 1;
      inkInstance.rerender(h(Stage, { redraw, redrawNonce, onExit: (code) => cleanup(code ?? 0) }));
    };
    inkInstance = render(h(Stage, { redraw, redrawNonce: 0, onExit: (code) => cleanup(code ?? 0) }), {
      alternateScreen: true,
      incrementalRendering: true,
      exitOnCtrlC: false,
    });
    process.on('exit', () => {
      terminalRestored = false;
      writeRestore();
    });
  } catch (e) {
    process.stderr.write(`Hermes Stage failed to render: ${e && e.message ? e.message : e}\n`);
    process.exit(1);
  }
}

export {
  isAmbientMachine, bubbleAlignment, centerLine, machineRowLines, bubbleLineBudget,
  tailWindow, virtualTranscriptWindow, bubbleOffset, timeBuckets, timelinePrefix,
  scrollbarLines, formatBubbleStamp, sortBubblesByAt, transcriptOrder, hasToolPart, hasDiffPart,
  skillCatalogItems, slashCatalogItems,
  readableColor, fitText, fitTail, trimTrailingSpaces, wrapDisplayLine, compactPreview,
  profileAvatarColor, profileColorMap, tabAvatarColor, railMetrics, sidebarWidthFor, sidebarItemAt, ProfileSidebar, MultiRoomSidebar,
  orderTabsByLastSpeech, nextTabCursor, nextTabScroll, railCursorKeys, nextRailCursor, tabIndicator, connectingOrbGlyph,
  RAIL_MEMBER_INSET, SIDEBAR_ROW_STRIDE, RAIL_STAGE_GAP_ROWS, SCROLLBAR_WIDTH, RIGHT_GAP, TIMELINE_WIDTH,
  StagePanelBar, StatusDataRow, shortModelLabel, effortLabel, statusModelLabel, statusActivity,
  toolTrailLabel, formatToolCall, activeToolLabel,
  ComposerView, wordLeft, wordRight, lineNav, killToLineStart, killToLineEnd, deleteWordForward, sanitizeComposerInput,
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
