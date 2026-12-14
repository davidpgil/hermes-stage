/**
 * Boot banner, feature/help panels, and boot progress chrome.
 * Extracted verbatim from entry.mjs at v0.93.0.
 */
import React from 'react';
import { Box, Text } from 'ink';
import stringWidth from 'string-width';
import { fitText } from './text-utils.mjs';
import { StagePanelBar } from './status-board.mjs';
import { STAGE_VERSION } from './stage-config.mjs';

const h = React.createElement;

const STAGE_ART = [
  '██╗  ██╗███████╗██████╗ ███╗   ███╗███████╗███████╗    ███████╗████████╗ █████╗  ██████╗ ███████╗',
  '██║  ██║██╔════╝██╔══██╗████╗ ████║██╔════╝██╔════╝    ██╔════╝╚══██╔══╝██╔══██╗██╔════╝ ██╔════╝',
  '███████║█████╗  ██████╔╝██╔████╔██║█████╗  ███████╗    ███████╗   ██║   ███████║██║  ███╗█████╗',
  '██╔══██║██╔══╝  ██╔══██╗██║╚██╔╝██║██╔══╝  ╚════██║    ╚════██║   ██║   ██╔══██║██║   ██║██╔══╝',
  '██║  ██║███████╗██║  ██║██║ ╚═╝ ██║███████╗███████║    ███████║   ██║   ██║  ██║╚██████╔╝███████╗',
  '╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚═╝     ╚═╝╚══════╝╚══════╝    ╚══════╝   ╚═╝   ╚═╝  ╚═╝ ╚═════╝ ╚══════╝',
];
const STAGE_ART_WIDTH = Math.max(...STAGE_ART.map((line) => line.length));
const STAGE_ART_COLORS = ['primary', 'primary', 'accent', 'accent', 'border', 'border'];

const STAGE_FEATURES = [
  'Runs inside a terminal over SSH or a headless session.',
  'Fast startup and lightweight footprint, lower resource overhead.',
  'Keyboard-first operation; no window management or pointer dependency.',
  'Persistent terminal/tmux session that survives disconnects, preserving room state.',
  'Text-native transcript that is easy to copy, grep, log, or automate.',
  'Compact layout with the room, status, tabs, and composer in one frame.',
  'Theme and colors derived from the profile skin and terminal palette.',
  'Straightforward CLI launch and environment-configured roster.',
  'More predictable behavior on remote or low-resource machines.',
  'One user-centered multi-profile room with a single shared transcript.',
  'Unfiltered room view plus per-profile lens views over the same log.',
  'Public @name addressing and opt-in peer pull-in.',
  'Bounded whole-room context per member, with each reply posted once.',
  'Concurrent turns for different profiles, with queued messages for a busy profile.',
  'Focused-profile status board: thinking/tool activity, queue state, and unread indicators.',
  'Profile-lens switching, focus control, and a separate STAGE room row.',
];

export function StageHelp({ columns, t }) {
  const width = Math.max(20, Math.min(columns - 2, 120));
  const col = Math.max(14, Math.floor((width - 6) / 2));
  const gap = Math.max(0, width - (2 * col + 6));
  const title = 'HOW TO USE';
  const topDashes = Math.max(0, width - title.length - 5);

  const row = (leftKey, leftDesc, rightKey, rightDesc, key) => {
    const descLeftWidth = Math.max(6, col - stringWidth(leftKey) - 2);
    const descRightWidth = Math.max(6, col - stringWidth(rightKey) - 2);
    const leftDescFit = fitText(leftDesc, descLeftWidth);
    const rightDescFit = fitText(rightDesc, descRightWidth);
    const leftPlain = `${leftKey}  ${leftDescFit}`;
    const rightPlain = `${rightKey}  ${rightDescFit}`;
    const leftPad = ' '.repeat(Math.max(0, col - stringWidth(leftPlain)));
    const rightPad = ' '.repeat(Math.max(0, col - stringWidth(rightPlain)));
    return h(Text, { key, wrap: 'truncate-end' },
      h(Text, { color: t.border }, '│ '),
      h(Text, { color: t.label }, leftKey),
      h(Text, { color: t.muted }, `  ${leftDescFit}`),
      h(Text, { color: t.border }, leftPad + '  '),
      h(Text, { color: t.label }, rightKey),
      h(Text, { color: t.muted }, `  ${rightDescFit}`),
      h(Text, { color: t.border }, rightPad + ' '.repeat(gap) + ' │'));
  };

  return h(Box, { flexDirection: 'column', marginTop: 1, flexShrink: 0 },
    h(Text, { wrap: 'truncate-end' },
      h(Text, { color: t.border }, '╭─ '),
      h(Text, { color: t.primary, bold: true }, title),
      h(Text, { color: t.border }, ` ${'─'.repeat(topDashes)}╮`)),
    row('@', 'command menu', 'Shift+Arrow', 'focus profile', 'help-1'),
    row('Tab / Shift+Tab', 'cycle lenses', '↑ ↓ ← →', 'select tab', 'help-2'),
    row('@name', 'route one message', 'Esc', 'STAGE room', 'help-3'),
    row('Enter', 'send / open tab', 'Alt+Enter', 'newline', 'help-4'),
    row('Ctrl+J', 'newline', 'PgUp/PgDn', 'scroll', 'help-5'),
    h(Text, { color: t.border }, `╰${'─'.repeat(Math.max(0, width - 2))}╯`));
}

export function StageFeatures({ columns, t }) {
  const width = Math.max(20, Math.min(columns - 2, 120));
  const title = 'FEATURES';
  const topDashes = Math.max(0, width - title.length - 5);
  const textWidth = Math.max(10, width - 6);

  return h(Box, { flexDirection: 'column', marginTop: 0, flexShrink: 0 },
    h(Text, { wrap: 'truncate-end' },
      h(Text, { color: t.border }, '╭─ '),
      h(Text, { color: t.primary, bold: true }, title),
      h(Text, { color: t.border }, ` ${'─'.repeat(topDashes)}╮`)),
    ...STAGE_FEATURES.map((item, i) => {
      const text = fitText(item, textWidth);
      const plain = `• ${text}`;
      const pad = ' '.repeat(Math.max(0, width - 4 - stringWidth(plain)));
      return h(Text, { key: `feature-${i}`, wrap: 'truncate-end' },
        h(Text, { color: t.border }, '│ '),
        h(Text, { color: t.accent }, '• '),
        h(Text, { color: t.muted }, text),
        h(Text, { color: t.border }, pad + ' │'));
    }),
    h(Text, { color: t.border }, `╰${'─'.repeat(Math.max(0, width - 2))}╯`));
}

export function StageBanner({ columns, t, ref = null }) {
  if (columns >= STAGE_ART_WIDTH + 2) {
    return h(Box, { ref, flexDirection: 'column', marginBottom: 0 },
      ...STAGE_ART.map((line, i) => h(Text, {
        key: `logo-${i}`,
        color: t[STAGE_ART_COLORS[i]] || t.muted,
        wrap: 'truncate-end',
      }, line)),
      h(StageFeatures, { columns, t }),
      h(StageHelp, { columns, t }));
  }
  const w = Math.max(20, Math.min(columns - 2, 72));
  return h(Box, { ref, flexDirection: 'column', marginBottom: 0 },
    h(Text, { color: t.primary, bold: true }, '─ HERMES STAGE ─'),
    h(Text, { color: t.muted }, 'multi-bot room'),
    h(Text, { color: t.border }, '─'.repeat(w)));
}

/**
 * Ambient automation rows — background-process notices, delegation completions,
 * diagnostics — are system chatter, not room speech. They render as a full-width
 * centred row with no bubble frame. A cron report is delivered as normal content
 * (machine:false), so a profile that actually says or does something keeps its
 * bubble; only unattributed machine chatter loses the frame.
 */
/** Lens view: only messages addressed to this profile by the user, plus the profile's own replies. */

export function bootPhaseLabel(phase) {
  if (phase === 'connecting') return 'connecting to the gateway';
  if (phase === 'roster') return 'seating the roster';
  return 'minting the gateway ticket';
}

export function bootStep(phase) {
  if (phase === 'connecting') return 2;
  if (phase === 'roster') return 3;
  return 1;
}

export function BootFrame({ columns, t, notice, focusedName, total, view, rows, phase = 'ticket', elapsed = 0, tick = 0 }) {
  const spinner = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧'][tick % 8];
  return h(Box, { flexDirection: 'column', paddingX: 1, height: rows, flexShrink: 0 },
    h(StagePanelBar, { focusedName, total, view, t, columns, version: STAGE_VERSION }),
    h(Box, { key: 'boot-banner-space', height: 1, flexShrink: 0 }),
    h(StageBanner, { columns, t }),
    h(Text, { color: t.muted }, `${spinner} starting room… [${bootStep(phase)}/3] ${bootPhaseLabel(phase)} · ${elapsed}s`),
    h(Text, { color: t.muted, dimColor: true }, 'the rest of the crew joins once the default profile is ready'),
    notice ? h(Text, { color: t.error }, notice) : null);
}


/**
 * Set a notice that clears itself after a short delay, but only if no newer
 * notice replaced it. Used for approval acknowledgements and mode toggles.
 */
