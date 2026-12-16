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
  '╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚═╝     ╚═╝╚══════╝╚══════╝ ── ╚══════╝   ╚═╝   ╚═╝  ╚═╝ ╚═════╝ ╚══════╝',
];
const STAGE_ART_WIDTH = Math.max(...STAGE_ART.map((line) => line.length));
const STAGE_ART_COLORS = ['primary', 'primary', 'accent', 'accent', 'border', 'border'];

const STAGE_GALAXY = [
  '+                                    .',
  '                                                    .',
  '          +',
  '                                       .',
  '                                .:.::::::-+:::....',
  '                          . ..:--==+#+++++===+--::::..',
  ' .                        .:-++**###%****++++*===--=::...',
  '                        .:=*####*+==-=:::----====+=--:::..',
  '                       .-+#%#*=:.....      ....::---==:::...',
  '                      .-+#%#=:------::..        ...::+::-...',
  '        .             .=#%%++*#####*+=-:..         ..::-:....',
  '    .....         .   .-*%%*#%@@@@%%%%*=:.           .:......',
  '   .........          .:=*%%%%@@@@%#*%%*-.           . .....',
  '   ....::-...         ..:-=+*#####*++%%#=..',
  '    ...:::-:-...    .   ..::------:=#%#+-.',
  '    ...:::---=-::....      .....:=*#%#+-.',
  '      ..:::--+=====---=:::--==+*####*==.:',
  '       ...::==-===+++++*****###**++-:.',
  '          ...:::--=#==++++++*==--:..',
  '              .:..:::-:::::::...',
  '                    .   .',
  '                                                          +',
  '       .',
];
const STAGE_GALAXY_WIDTH = Math.max(...STAGE_GALAXY.map((line) => stringWidth(line)));
const STAGE_GALAXY_OFFSET = -20;

function galaxyColor(index) {
  const distance = Math.abs(index - Math.floor(STAGE_GALAXY.length / 2));
  if (distance <= 2) return 'primary';
  if (distance <= 5) return 'accent';
  if (distance <= 8) return 'label';
  return 'muted';
}

function stageGalaxy(columns, t) {
  const width = Math.max(8, Math.min(STAGE_GALAXY_WIDTH, columns - 2));
  const start = Math.max(0, Math.floor((STAGE_GALAXY_WIDTH - width) / 2));
  const pad = ' '.repeat(Math.max(0, Math.floor((columns - width) / 2) + STAGE_GALAXY_OFFSET));
  return STAGE_GALAXY.map((line, i) => {
    const padded = line.padEnd(STAGE_GALAXY_WIDTH);
    const cropped = padded.slice(start, start + width);
    return h(Text, {
      key: `galaxy-${i}`,
      color: t[galaxyColor(i)] || t.muted,
      wrap: 'truncate-end',
    }, pad + cropped);
  });
}

const STAGE_NOTES = [
  'One room and one transcript. Profile tabs are lenses, not separate chats.',
  'A bare message reaches the room. @name routes one profile.',
  'Approvals, cron reports, and peer replies appear in the room.',
];

const STAGE_HELP = [
  'Enter send  ·  Alt+Enter newline',
  'Tab / Shift+Tab cycle profiles',
  '@name route  ·  @ command menu',
  'Esc STAGE  ·  PgUp/PgDn scroll',
  'Ctrl+P paste chip  ·  Ctrl+C clear or interrupt',
];

export function StageHelp({ columns, t }) {
  const width = Math.max(20, columns - 2);
  const title = 'KEYS';
  const topDashes = Math.max(0, width - title.length - 5);
  const textWidth = Math.max(10, width - 4);

  return h(Box, { flexDirection: 'column', marginTop: 1, flexShrink: 0 },
    h(Text, { wrap: 'truncate-end' },
      h(Text, { color: t.border }, '╭─ '),
      h(Text, { color: t.primary, bold: true }, title),
      h(Text, { color: t.border }, ` ${'─'.repeat(topDashes)}╮`)),
    ...STAGE_HELP.map((item, i) => {
      const text = fitText(item, textWidth);
      const pad = ' '.repeat(Math.max(0, width - 4 - stringWidth(text)));
      return h(Text, { key: `help-${i}`, wrap: 'truncate-end' },
        h(Text, { color: t.border }, '│ '),
        h(Text, { color: t.muted }, text),
        h(Text, { color: t.border }, pad + ' │'));
    }),
    h(Text, { color: t.border }, `╰${'─'.repeat(Math.max(0, width - 2))}╯`));
}

export function StageFeatures({ columns, t }) {
  const width = Math.max(20, columns - 2);
  const title = 'ROOM';
  const topDashes = Math.max(0, width - title.length - 5);
  const textWidth = Math.max(10, width - 6);

  return h(Box, { flexDirection: 'column', marginTop: 0, flexShrink: 0 },
    h(Text, { wrap: 'truncate-end' },
      h(Text, { color: t.border }, '╭─ '),
      h(Text, { color: t.primary, bold: true }, title),
      h(Text, { color: t.border }, ` ${'─'.repeat(topDashes)}╮`)),
    ...STAGE_NOTES.map((item, i) => {
      const text = fitText(item, textWidth);
      const plain = `• ${text}`;
      const pad = ' '.repeat(Math.max(0, width - 4 - stringWidth(plain)));
      return h(Text, { key: `note-${i}`, wrap: 'truncate-end' },
        h(Text, { color: t.border }, '│ '),
        h(Text, { color: t.accent }, '• '),
        h(Text, { color: t.muted }, text),
        h(Text, { color: t.border }, pad + ' │'));
    }),
    h(Text, { color: t.border }, `╰${'─'.repeat(Math.max(0, width - 2))}╯`));
}

export function StageBanner({ columns, t, ref = null, rows = null }) {
  const compact = rows != null && rows < 44;
  if (columns >= STAGE_ART_WIDTH + 2) {
    return h(Box, { ref, flexDirection: 'column', marginBottom: 0 },
      ...stageGalaxy(columns, t),
      ...STAGE_ART.map((line, i) => h(Text, {
        key: `logo-${i}`,
        color: t[STAGE_ART_COLORS[i]] || t.muted,
        wrap: 'truncate-end',
      }, line)),
      h(Text, { color: t.muted }, 'one room, many profiles'),
      compact ? null : h(StageFeatures, { columns, t }),
      compact ? null : h(StageHelp, { columns, t }));
  }
  const w = Math.max(20, Math.min(columns - 2, 72));
  return h(Box, { ref, flexDirection: 'column', marginBottom: 0 },
    ...stageGalaxy(columns, t),
    h(Text, { color: t.primary, bold: true }, 'HERMES-STAGE'),
    h(Text, { color: t.muted }, 'one room, many profiles'),
    h(Text, { color: t.border }, '─'.repeat(w)));
}

export function StageTitleScreen({ columns, t, rows, ref = null }) {
  const hint = 'PRESS SPACE TO BEGIN';
  const width = Math.max(20, columns - 2);
  const pad = ' '.repeat(Math.max(0, Math.floor((width - stringWidth(hint)) / 2)));
  return h(Box, {
    ref,
    flexDirection: 'column',
    height: rows,
    paddingX: 1,
    flexShrink: 0,
  },
    h(StageBanner, { columns, t, rows }),
    h(Box, { flexGrow: 1 }),
    h(Text, { color: t.primary, bold: true }, pad + hint),
    h(Box, { height: 1 }));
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
  if (phase === 'roster') return 'seating the profiles';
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
    h(StageBanner, { columns, t, rows }),
    h(Text, { color: t.muted }, `${spinner} Starting room (${bootStep(phase)}/3): ${bootPhaseLabel(phase)}. ${elapsed}s`),
    h(Text, { color: t.muted, dimColor: true }, 'Other profiles join after the default profile connects.'),
    notice ? h(Text, { color: t.error }, notice) : null);
}


/**
 * Set a notice that clears itself after a short delay, but only if no newer
 * notice replaced it. Used for approval acknowledgements and mode toggles.
 */
