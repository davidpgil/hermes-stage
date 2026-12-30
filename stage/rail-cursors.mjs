/** Pure rail colors, tab indicators, metrics, and ordering helpers for Hermes Stage. */
import { isNearWhite } from './text-utils.mjs';
import { skinBorderColor } from './profile-settings.mjs';

const PROFILE_COLORS = [
  '#e06c75', '#e5c07b', '#98c379', '#56b6c2', '#61afef', '#c678dd',
  '#d19a66', '#7f9cf5', '#f472b6', '#34d399', '#fbbf24', '#a78bfa',
].filter((color) => !isNearWhite(color));

export function profileAvatarColor(name) {
  const key = String(name || '');
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return PROFILE_COLORS[hash % PROFILE_COLORS.length];
}

/**
 * The exact avatar-block color for a rail tab. Pass the profile id (not the
 * display name) so it is the same hex as `profileColorMap(roster)` gives the
 * profile's chat-bubble edge. A profile skin's bubble_border wins when set;
 * the deterministic palette is the fallback. White is never an avatar color,
 * so the white scrollbar thumb cannot be confused with a profile rail segment.
 */
export function tabAvatarColor(tab, skinMap = null) {
  const profile = tab && (tab.profile || tab.name);
  const skin = skinMap && typeof skinMap.get === 'function' ? skinMap.get(profile) : null;
  const border = skinBorderColor(skin);
  return border && !isNearWhite(border) ? border : profileAvatarColor(profile);
}

/** Map a roster's display names to the same accent color their rail avatar uses. */
export function profileColorMap(roster, skinMap = null) {
  const map = new Map();
  for (const row of Array.isArray(roster) ? roster : []) {
    if (!row || !row.name) continue;
    const profile = row.profile || row.name;
    const skin = skinMap && typeof skinMap.get === 'function' ? skinMap.get(profile) : null;
    const border = skinBorderColor(skin);
    map.set(row.name, border && !isNearWhite(border) ? border : profileAvatarColor(profile));
  }
  return map;
}

export function nextTabCursor(profiles, current, dir) {
  if (!profiles.length) return current;
  if (current === 'stage') {
    if (dir === 'left' || dir === 'up') return profiles[profiles.length - 1];
    return profiles[0];
  }
  const idx = profiles.indexOf(current);
  if (idx < 0) return current;
  if (dir === 'up' || dir === 'down') return 'stage';
  if (dir === 'left') return idx > 0 ? profiles[idx - 1] : current;
  if (dir === 'right') return idx < profiles.length - 1 ? profiles[idx + 1] : current;
  return current;
}

export function nextTabScroll(current, delta, count) {
  if (!Number.isFinite(count) || count <= 0) return 0;
  return Math.max(0, Math.min(count - 1, current + delta));
}

export function bubbleSpeechAt(bubble) {
  if (!bubble || !bubble.speaker || bubble.speaker === 'You') return null;
  if (bubble.machine || bubble.auto || bubble.kanbanKind) return null;
  const raw = bubble.at;
  let at = null;
  if (typeof raw === 'number') at = raw;
  else if (typeof raw === 'string' && raw) {
    const numeric = Number(raw);
    at = Number.isFinite(numeric) ? numeric : Date.parse(raw);
  }
  return Number.isFinite(at) ? at : null;
}

/** Notification time: automation rows count, machine/kanban rows do not. */
export function bubbleNotifyAt(bubble) {
  if (!bubble || !bubble.speaker || bubble.speaker === 'You') return null;
  if (bubble.machine || bubble.kanbanKind) return null;
  const raw = bubble.at;
  let at = null;
  if (typeof raw === 'number') at = raw;
  else if (typeof raw === 'string' && raw) {
    const numeric = Number(raw);
    at = Number.isFinite(numeric) ? numeric : Date.parse(raw);
  }
  return Number.isFinite(at) ? at : null;
}

export function orderTabsByLastSpeech(roster, bubbles, notifiedAt = null) {
  const rows = Array.isArray(roster) ? roster : [];
  const last = new Map();
  for (const bubble of Array.isArray(bubbles) ? bubbles : []) {
    const at = bubbleSpeechAt(bubble);
    if (at == null) continue;
    if (!last.has(bubble.speaker) || at > last.get(bubble.speaker)) last.set(bubble.speaker, at);
  }
  const notifiedTime = (name) => {
    if (!notifiedAt || typeof notifiedAt !== 'object') return null;
    const at = Number(notifiedAt[name]);
    return Number.isFinite(at) ? at : null;
  };
  const entries = rows.map((row, index) => ({
    row,
    index,
    at: last.get(row.name) ?? null,
    notified: notifiedTime(row.name),
  }));
  entries.sort((a, b) => {
    const an = a.notified === null ? -Infinity : a.notified;
    const bn = b.notified === null ? -Infinity : b.notified;
    if (an !== bn) return bn - an;
    if (a.at === b.at) return a.index - b.index;
    if (a.at === null) return 1;
    if (b.at === null) return -1;
    return b.at - a.at;
  });
  return entries.map((entry) => entry.row);
}

const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧'];
const MARK_GREEN = '#2ecc71';
const MARK_YELLOW = '#FFD700';
const MARK_BLUE = '#5aa9ff';
const MARK_RED = '#ff5555';

export function connectingOrbGlyph(tick) {
  return tick % 2 === 0 ? '●' : '';
}

/** Name tint for a bee or leaf. Empty when the turn is over. */
export function turnNameColor(status, t = {}) {
  const raw = String(status || '');
  if (raw.startsWith('stopping')) return t.error || MARK_RED;
  if (raw.startsWith('streaming')) return MARK_GREEN;
  if (raw.startsWith('queued')) return t.primary || MARK_YELLOW;
  if (raw.startsWith('waiting')) return 'gray';
  return '';
}

function mark(glyph, color, dim = false, nameColor = '') {
  return { glyph, color, dim, nameColor };
}

/**
 * One slot. Approval, then unread, then bee or leaf, then the live turn,
 * then error, connecting, asleep, and idle. The slot is never empty.
 */
export function tabIndicator({ status = 'ready', count = 0, needsApproval = false, tick = 0, t = {}, work = '' } = {}) {
  const spinner = SPINNER[Math.abs(Number(tick) || 0) % SPINNER.length];
  const yellow = t.primary || MARK_YELLOW;
  const red = t.error || MARK_RED;
  const raw = String(status || 'ready');
  if (needsApproval) return mark('?', MARK_GREEN);
  if (count > 0) return mark('●', MARK_BLUE);
  if (work === 'delegator' || work === 'swarm') {
    const nameColor = turnNameColor(raw, t);
    return mark(work === 'delegator' ? '🍃' : '🐝', nameColor || yellow, false, nameColor);
  }
  if (raw.startsWith('stopping')) return mark(spinner, red);
  if (raw.startsWith('streaming')) return mark(spinner, MARK_GREEN);
  if (raw.startsWith('queued')) return mark(spinner, yellow);
  if (raw.startsWith('waiting')) return mark(spinner, 'gray');
  if (raw === 'error' || raw === 'offline') return mark('●', red, raw === 'offline');
  if (raw === 'connecting') return mark(connectingOrbGlyph(tick) ? '●  ' : '   ', yellow);
  if (raw === 'not-ready') return mark('○', 'gray');
  if (raw !== 'ready') return mark(spinner, MARK_GREEN);
  return mark('●', 'gray');
}

export const RAIL_MEMBER_INSET = 2;

export function railMetrics(columns) {
  const cols = Math.max(0, Number(columns) || 0);
  const gap = cols >= 70 ? 3 : cols >= 50 ? 2 : 1;
  const roomWidth = cols >= 140 ? 16 : 15;
  const inset = RAIL_MEMBER_INSET;
  return {
    width: roomWidth + gap,
    roomWidth,
    memberWidth: roomWidth - inset,
    inset,
    gap,
  };
}

export function sidebarWidthFor(columns) {
  return railMetrics(columns).width;
}

export const RAIL_BUTTON_ROWS = 3;
const RAIL_BUTTON_GAP = 0;
export const SIDEBAR_ROW_STRIDE = RAIL_BUTTON_ROWS + RAIL_BUTTON_GAP;
export const RAIL_STAGE_GAP_ROWS = 1;
export const SCROLLBAR_WIDTH = 3;
export const RIGHT_GAP = 1;
export const TIMELINE_WIDTH = 12;

export function sidebarItemAt(area, row) {
  if (!area) return null;
  const offset = Math.floor(row - Number(area.top || 0));
  if (offset < 0) return null;
  if (Array.isArray(area.rows)) {
    for (const entry of area.rows) {
      if (offset >= entry.start && offset < entry.start + entry.rows) return entry.key;
    }
    return null;
  }
  const shifted = Math.floor(offset - Number(area.topOffset || 0));
  if (shifted < 0) return null;
  const stride = Math.max(1, Number(area.stride) || 1);
  const boxRows = Math.max(1, Number(area.boxRows) || stride);
  if (shifted % stride >= boxRows) return null;
  const index = Math.floor(shifted / stride);
  return index >= 0 && index < area.items.length ? (area.items[index] || null) : null;
}
