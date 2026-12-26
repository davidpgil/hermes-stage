/** Text width, wrapping, truncation, and contrast helpers for Stage. */
import stringWidth from 'string-width';

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function graphemes(value) {
  return Array.from(graphemeSegmenter.segment(String(value)), (part) => part.segment);
}

/** Code-unit offset for a grapheme index. */
export function graphemeOffset(value, index) {
  const chars = graphemes(value);
  const limit = Math.max(0, Math.min(Number(index) || 0, chars.length));
  let offset = 0;
  for (let i = 0; i < limit; i += 1) offset += chars[i].length;
  return offset;
}

/** Grapheme index for a code-unit offset. */
export function graphemeIndex(value, offset) {
  const chars = graphemes(value);
  const target = Math.max(0, Math.min(Number(offset) || 0, String(value ?? '').length));
  let pos = 0;
  for (let i = 0; i < chars.length; i += 1) {
    if (pos >= target) return i;
    pos += chars[i].length;
  }
  return chars.length;
}

/** Slice a string by grapheme count, without a truncation marker. */
export function sliceGraphemes(value, max) {
  const limit = Math.max(0, Math.floor(Number(max) || 0));
  return graphemes(String(value ?? '')).slice(0, limit).join('');
}

/** Slice by grapheme count and append a truncation marker when cut. */
export function truncateGraphemes(value, max, marker = ' … [truncated]') {
  const chars = graphemes(String(value ?? ''));
  if (chars.length <= max) return String(value ?? '');
  return `${chars.slice(0, max).join('')}${marker}`;
}

/** ANSI 24-bit foreground for a hex color; gray maps to the dim gray code. */
export function ansiFg(color, text) {
  if (!text) return '';
  if (typeof color === 'string' && color.startsWith('#') && color.length >= 7) {
    const r = Number.parseInt(color.slice(1, 3), 16);
    const g = Number.parseInt(color.slice(3, 5), 16);
    const b = Number.parseInt(color.slice(5, 7), 16);
    return `\x1b[38;2;${r};${g};${b}m${text}\x1b[39m`;
  }
  if (color === 'gray') return `\x1b[90m${text}\x1b[39m`;
  return text;
}

export function trimTrailingSpaces(text) {
  return String(text || '').split('\n').map((line) => line.replace(/[ \t]+$/, '')).join('\n');
}

export function wrapDisplayLine(line, width) {
  const chunks = [];
  let current = '';
  let used = 0;
  for (const glyph of graphemes(line)) {
    const glyphWidth = stringWidth(glyph);
    if (current && used + glyphWidth > width) {
      chunks.push(current);
      current = '';
      used = 0;
    }
    current += glyph;
    used += glyphWidth;
  }
  chunks.push(current);
  return chunks;
}

export function fitTail(text, maxLines, width) {
  const limit = Math.max(1, maxLines);
  const col = Math.max(8, width - 2);
  const lines = [];
  for (const raw of String(text || '').split('\n')) {
    const clean = raw.replace(/[ \t]+$/, '');
    if (!clean) { lines.push(''); continue; }
    lines.push(...wrapDisplayLine(clean, col));
  }
  if (lines.length <= limit) return lines.join('\n');
  if (limit === 1) {
    const last = lines[lines.length - 1] || '';
    const marker = '…';
    const budget = Math.max(1, col - stringWidth(marker));
    return marker + fitText(last, budget);
  }
  const tail = lines.slice(-(limit - 1));
  return `…\n${tail.join('\n')}`;
}

export function fitText(s, width) {
  const text = String(s);
  const max = Math.max(1, width);
  if (stringWidth(text) <= max) return text;
  const limit = Math.max(0, max - 1);
  let out = '';
  let used = 0;
  for (const glyph of graphemes(text)) {
    const glyphWidth = stringWidth(glyph);
    if (used + glyphWidth > limit) break;
    out += glyph;
    used += glyphWidth;
  }
  return `${out}…`;
}

export function stripAnsi(value) {
  return String(value || '')
    .replace(/\u001b\[[0-9;?]*[ -\/]*[@-~]/g, '')
    .replace(/\u001b\][^\u0007]*(\u0007|\u001b\\)/g, '');
}

export function cleanInlineDiff(raw) {
  const text = stripAnsi(raw).trim();
  return text.replace(/^\s*┊[^\n]*\n?/, '').trim();
}

export function compactPreview(value, max = 64) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

const COLOR_HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function parseHexColor(value) {
  const match = COLOR_HEX.exec(String(value || '').trim());
  if (!match) return null;
  let hex = match[1];
  if (hex.length === 3 || hex.length === 4) {
    hex = hex.slice(0, 3).split('').map((c) => c + c).join('');
  } else {
    hex = hex.slice(0, 6);
  }
  return [
    parseInt(hex.slice(0, 2), 16),
    parseInt(hex.slice(2, 4), 16),
    parseInt(hex.slice(4, 6), 16),
  ];
}

/** True for white and near-white hex colors, so a white scrollbar thumb stays distinct. */
export function isNearWhite(color) {
  const rgb = parseHexColor(color);
  if (!rgb) return false;
  return Math.min(rgb[0], rgb[1], rgb[2]) >= 230;
}

function channelLuminance(value) {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(rgb) {
  return 0.2126 * channelLuminance(rgb[0]) + 0.7152 * channelLuminance(rgb[1]) + 0.0722 * channelLuminance(rgb[2]);
}

function contrastRatio(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  const light = Math.max(la, lb);
  const dark = Math.min(la, lb);
  return (light + 0.05) / (dark + 0.05);
}

export function readableColor(color, background) {
  const fg = parseHexColor(color);
  const bg = parseHexColor(background);
  if (!fg || !bg) return color;
  if (contrastRatio(fg, bg) >= 4.5) return color;
  const black = contrastRatio([0, 0, 0], bg);
  const white = contrastRatio([255, 255, 255], bg);
  return black >= white ? '#000000' : '#ffffff';
}
