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
const STAGE_ART_COLORS = ['text', 'primary', 'accent', 'label', 'border', 'muted'];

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

const GALAXY_RAMP = ['text', 'primary', 'accent', 'label', 'border', 'muted'];

function parseHex(value) {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) return null;
  return [
    parseInt(value.slice(1, 3), 16),
    parseInt(value.slice(3, 5), 16),
    parseInt(value.slice(5, 7), 16),
  ];
}

function mixHex(a, b, t) {
  const pa = parseHex(a);
  const pb = parseHex(b);
  if (!pa || !pb) return t < 0.5 ? a : b;
  const channel = (i) => Math.round(pa[i] + (pb[i] - pa[i]) * t);
  return `#${channel(0).toString(16).padStart(2, '0')}${channel(1).toString(16).padStart(2, '0')}${channel(2).toString(16).padStart(2, '0')}`;
}

function galaxyColorAt(x, y, t) {
  const cx = (STAGE_GALAXY_WIDTH - 1) / 2;
  const cy = (STAGE_GALAXY.length - 1) / 2;
  const maxR = Math.hypot(cx, cy);
  const radius = Math.min(1, Math.hypot((x + 0.5) - cx, (y + 0.5) - cy) / maxR);
  const scaled = radius * (GALAXY_RAMP.length - 1);
  const index = Math.min(GALAXY_RAMP.length - 2, Math.floor(scaled));
  const fraction = scaled - index;
  return mixHex(t[GALAXY_RAMP[index]], t[GALAXY_RAMP[index + 1]], fraction);
}

/**
 * Width the galaxy is drawn at. When the block-letter logotype fits, the galaxy
 * is stretched to the same width and left-aligned with it. Otherwise it keeps
 * its native width (cropped when the terminal is narrower than the art).
 */
export function galaxyTargetWidth(columns) {
  const innerWidth = Math.max(8, columns - 2);
  if (columns >= STAGE_ART_WIDTH + 2) return STAGE_ART_WIDTH;
  return Math.min(innerWidth, STAGE_GALAXY_WIDTH);
}

function galaxyCropStart(targetWidth) {
  return targetWidth >= STAGE_GALAXY_WIDTH
    ? 0
    : Math.max(0, Math.floor((STAGE_GALAXY_WIDTH - targetWidth) / 2));
}

/** Plain galaxy rows at the given width, for tests and the renderer. */
export function stageGalaxyRows(columns) {
  const targetWidth = galaxyTargetWidth(columns);
  const start = galaxyCropStart(targetWidth);
  const scaledUp = targetWidth > STAGE_GALAXY_WIDTH;
  return STAGE_GALAXY.map((line) => {
    const padded = line.padEnd(STAGE_GALAXY_WIDTH);
    if (!scaledUp) return padded.slice(start, start + targetWidth);
    const chars = [];
    for (let x = 0; x < targetWidth; x += 1) {
      const srcX = Math.min(STAGE_GALAXY_WIDTH - 1, Math.floor((x + 0.5) * STAGE_GALAXY_WIDTH / targetWidth));
      chars.push(padded[srcX]);
    }
    return chars.join('');
  });
}

export function stageGalaxy(columns, t) {
  const targetWidth = galaxyTargetWidth(columns);
  const rows = stageGalaxyRows(columns);
  const scaledUp = targetWidth > STAGE_GALAXY_WIDTH;
  const start = galaxyCropStart(targetWidth);
  return rows.map((row, y) => {
    const groups = [];
    for (let i = 0; i < row.length; i += 1) {
      const ch = row[i];
      const x = scaledUp
        ? ((i + 0.5) * STAGE_GALAXY_WIDTH / targetWidth) - 0.5
        : start + i;
      const color = galaxyColorAt(x, y, t);
      const last = groups[groups.length - 1];
      if (last && last.color === color) last.text += ch;
      else groups.push({ color, text: ch });
    }
    return h(Text, {
      key: `galaxy-${y}`,
      wrap: 'truncate-end',
    }, ...groups.map((group, j) => h(Text, {
      key: `galaxy-${y}-${j}`,
      color: group.color,
    }, group.text)));
  });
}

const STAGE_HELP_LEFT = [
  'Enter  send',
  'Alt+Enter  newline',
  'Tab / Shift+Tab  profiles',
  '@name  route',
  '/  commands',
  'Esc  STAGE',
];

const STAGE_HELP_RIGHT = [
  'PgUp/PgDn  scroll',
  'Ctrl+P  paste chip',
  'Ctrl+C  clear/interrupt',
  'Up/Down  history',
  'Ctrl+J  newline',
  'Ctrl+D  exit empty',
];

const STAGE_HELP_ENTRIES = [...STAGE_HELP_LEFT, ...STAGE_HELP_RIGHT];

/**
 * Layout for the HOW TO USE box. The box width is capped to the logotype width
 * so the whole help block fits inside the `HERMES-STAGE` art's width and row
 * budget. It uses as many columns as fit without truncating an entry (4, then
 * 3), then falls back to two truncated columns, then one column on narrow
 * terminals.
 */
export function stageHelpLayout(columns) {
  const width = Math.min(STAGE_ART_WIDTH, Math.max(20, columns - 2));
  const inner = Math.max(8, width - 4);
  const entries = STAGE_HELP_ENTRIES;
  for (const count of [4, 3]) {
    const rows = Math.ceil(entries.length / count);
    const cols = [];
    for (let c = 0; c < count; c += 1) {
      const items = entries.slice(c * rows, (c + 1) * rows);
      cols.push({ items, width: Math.max(...items.map((item) => stringWidth(item)), 0) });
    }
    const total = cols.reduce((sum, col) => sum + col.width, 0);
    if (total + (count - 1) * 2 <= inner) {
      return {
        width,
        inner,
        count,
        rows,
        cols,
        gap: Math.floor((inner - total) / (count - 1)),
        truncate: false,
      };
    }
  }
  const count = inner >= 44 ? 2 : 1;
  const rows = Math.ceil(entries.length / count);
  const colWidth = count === 2 ? Math.max(12, Math.floor((inner - 1) / 2)) : inner;
  const cols = [];
  for (let c = 0; c < count; c += 1) {
    cols.push({ items: entries.slice(c * rows, (c + 1) * rows), width: colWidth });
  }
  return {
    width,
    inner,
    count,
    rows,
    cols,
    gap: count === 2 ? Math.max(1, inner - colWidth * 2) : 0,
    truncate: true,
  };
}

export function StageHelp({ columns, t }) {
  const grid = stageHelpLayout(columns);
  const title = 'HOW TO USE';
  const topDashes = Math.max(0, grid.width - title.length - 5);
  const cell = (value, colWidth, color, key) => {
    const text = grid.truncate ? fitText(value, colWidth) : value;
    return h(Text, { key, color, wrap: 'truncate-end' },
      text + ' '.repeat(Math.max(0, colWidth - stringWidth(text))));
  };

  return h(Box, { flexDirection: 'column', marginTop: 1, flexShrink: 0 },
    h(Text, { wrap: 'truncate-end' },
      h(Text, { color: t.border }, '╭─ '),
      h(Text, { color: t.primary, bold: true }, title),
      h(Text, { color: t.border }, ` ${'─'.repeat(topDashes)}╮`)),
    ...Array.from({ length: grid.rows }, (_, i) => {
      const cells = [];
      for (let c = 0; c < grid.count; c += 1) {
        if (c > 0) cells.push(' '.repeat(grid.gap));
        const col = grid.cols[c];
        cells.push(cell(col.items[i] || '', col.width, c === 0 ? t.label : t.muted, `help-${i}-${c}`));
      }
      const used = grid.cols.reduce((sum, col) => sum + col.width, 0)
        + grid.gap * (grid.count - 1);
      const tail = ' '.repeat(Math.max(0, grid.inner - used));
      return h(Text, { key: `help-${i}`, wrap: 'truncate-end' },
        h(Text, { color: t.border }, '│ '),
        ...cells,
        tail,
        h(Text, { color: t.border }, ' │'));
    }),
    h(Text, { color: t.border }, `╰${'─'.repeat(Math.max(0, grid.width - 2))}╯`));
}

export function StageBanner({ columns, t, ref = null, rows = null }) {
  const showHelp = rows == null || rows >= 38;
  if (columns >= STAGE_ART_WIDTH + 2) {
    return h(Box, { ref, flexDirection: 'column', marginBottom: 0 },
      ...stageGalaxy(columns, t),
      ...STAGE_ART.map((line, i) => h(Text, {
        key: `logo-${i}`,
        color: t[STAGE_ART_COLORS[i]] || t.muted,
        wrap: 'truncate-end',
      }, line)),
      showHelp ? h(StageHelp, { columns, t }) : null);
  }
  return h(Box, { ref, flexDirection: 'column', marginBottom: 0 },
    ...stageGalaxy(columns, t),
    h(Text, { color: t.primary, bold: true }, 'HERMES-STAGE'),
    showHelp ? h(StageHelp, { columns, t }) : null);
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
