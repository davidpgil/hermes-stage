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
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import React from 'react';
import { render, Box, Text, useApp, useInput, useBoxMetrics, measureElement, useWindowSize } from 'ink';
import stringWidth from 'string-width';
import {
  normalizeEndpoint, makeGate, admit, release as releaseGate,
  enqueue, pump, roomMode, responderLimit, pickResponders, resolveReserved,
  probeOccupancy, foreignOccupancyLeavesRoom,
} from './capacity.mjs';
import { backoffDelay, isTerminalError, attemptAllowed, DEFAULT_MAX_ATTEMPTS } from './reconnect.mjs';
import { resolveStatusSource } from './status.mjs';
import { retryRpc } from './rpc-retry.mjs';
import { serializeRoomBubbles, restoreRoomBubbles } from './persistence.mjs';
import { resolveStatusRefreshMs } from './status-refresh.mjs';
import { CronWatcher, DEFAULT_WATCH_HOLD_MS } from './cron-watch.mjs';
import { automationText, isAutomationTurn, isCronReport, cronReportText, makeAutomationBubble, makeReportBubble } from './automation.mjs';
import { buildRoomMembers } from './hosted-client.mjs';
import { PluginRoom } from './plugin-room.mjs';
import {
  appendTextPart, appendReasoningPart, upsertToolPartInArray,
  hasToolPartInArray, hasDiffPartInArray, finalBubbleText, partsText,
} from './turn-parts.mjs';

import { startProfileFeed } from './profile-feed.mjs';
import { initialPresence, wakeMember as wakePresence, isAwake, expireSleep } from './presence.mjs';
import { probeProfileCapacity } from './profile-capacity.mjs';
import { wakeColdMentions } from './cold-wake.mjs';

const h = React.createElement;
const ROOT = process.env.HERMES_STAGE_ROOT || '';
const PY = process.env.HERMES_STAGE_PY || 'python3';
const DEFAULT_HOME = process.env.HERMES_STAGE_HOME || process.env.HERMES_HOME || '';
const ENV_PROFILES = (process.env.HERMES_STAGE_PROFILES || '').trim();
const PROFILE_ORDER = ENV_PROFILES
  ? (ENV_PROFILES === 'all' ? null : ENV_PROFILES.split(',').map((s) => s.trim()).filter(Boolean))
  : null;
const PROFILE_FILTER = PROFILE_ORDER ? new Set(PROFILE_ORDER) : null;
const PROFILE_RANK = PROFILE_ORDER ? new Map(PROFILE_ORDER.map((n, i) => [n, i])) : null;
const AT_COMMANDS = [
  { display: '@mention', text: '@mention', meta: 'One-time message to a profile', stage: true },
  { display: '@focus', text: '@focus', meta: 'Switch the focused profile', stage: true },
  { display: '@diff', text: '@diff', meta: 'Git working tree diff' },
  { display: '@staged', text: '@staged', meta: 'Git staged diff' },
  { display: '@file:', text: '@file:', meta: 'Attach a file' },
  { display: '@folder:', text: '@folder:', meta: 'Attach a folder' },
  { display: '@git:', text: '@git:', meta: 'Git log with diffs (e.g. @git:5)' },
  { display: '@url:', text: '@url:', meta: 'Fetch web content' },
  { display: '@session:', text: '@session:', meta: 'Reference a session' },
];
const AT_BACK = { display: '‹ Back', text: 'back', meta: 'Close menu', isBack: true };

/** Stage-only slash commands the gateway registry does not own. */
const STAGE_SLASH_COMMANDS = [
  { text: '/queue', meta: 'Queue a prompt for the next turn', kind: 'local' },
  { text: '/statusbar', meta: 'Toggle the data row [on|off|top|bottom]', kind: 'local' },
  { text: '/quit', meta: 'Exit Stage', kind: 'local' },
  { text: '/stop', meta: 'Interrupt the focused profile', kind: 'local' },
];

/**
 * Skill rows from a profile's `commands.catalog` reply, ranked like stock
 * Hermes browsing. Kept as the skill-only projection for callers that still
 * need it; the composer menu uses slashCatalogItems().
 */
export function skillCatalogItems(catalog) {
  const pairs = Array.isArray(catalog && catalog.pairs) ? catalog.pairs : [];
  const skills = catalog && catalog.skills && typeof catalog.skills === 'object' ? catalog.skills : {};
  return pairs
    .filter((pair) => Array.isArray(pair) && pair[0] && skills[pair[0]])
    .map(([key, desc]) => ({
      text: key,
      meta: desc || 'Skill',
      usage: Number(skills[key].usage) || 0,
    }))
    .sort((a, b) => (b.usage - a.usage) || a.text.localeCompare(b.text));
}

/**
 * Full composer `/` menu: every registry command the local gateway can execute
 * through `slash.exec`, plus quick/plugin rows and skills. The catalog's
 * `commands[key].slash_exec === false` entries are dropped because Stage has no
 * local handler for them; the stage-only rows are prepended separately.
 */
export function slashCatalogItems(catalog) {
  const pairs = Array.isArray(catalog && catalog.pairs) ? catalog.pairs : [];
  const skills = catalog && catalog.skills && typeof catalog.skills === 'object' ? catalog.skills : {};
  const meta = catalog && catalog.commands && typeof catalog.commands === 'object' ? catalog.commands : {};
  const seen = new Set();
  const out = [];
  const local = new Set(STAGE_SLASH_COMMANDS.map((row) => row.text));
  for (const pair of pairs) {
    if (!Array.isArray(pair) || !pair[0]) continue;
    const text = String(pair[0]);
    const normalized = text.startsWith('/') ? text : `/${text}`;
    if (seen.has(normalized) || local.has(normalized)) continue;
    seen.add(normalized);
    const skill = skills[normalized] || skills[text];
    const commandMeta = meta[normalized] || meta[text];
    if (!skill && commandMeta && commandMeta.slash_exec === false) continue;
    out.push({
      text: normalized,
      meta: pair[1] || (skill ? 'Skill' : 'Command'),
      kind: skill ? 'skill' : 'command',
      usage: skill ? Number(skill.usage) || 0 : 0,
    });
  }
  return [...STAGE_SLASH_COMMANDS, ...out];
}


const MAX_ROUNDS = 3;
const MAX_MESSAGES = 10;
const MAX_DELTA_MESSAGES = 200;
const MAX_DELTA_CHARS = 32000;
const OVERSIZED_MESSAGE_CHARS = 8000;
const MAX_STATE_MESSAGES = 400;
const TOOL_CALL_COLOR = '#8A8F98';
const MENTION_COLOR = '#4DA6FF';
const SIDEBAR_SELECTED_BG = '#262626';
// Inactive rail cells leave background unset so they inherit the terminal
// surface used by the transcript, composer, and panel bar.
const PROFILE_COLORS = [
  '#e06c75', '#e5c07b', '#98c379', '#56b6c2', '#61afef', '#c678dd',
  '#d19a66', '#7f9cf5', '#f472b6', '#34d399', '#fbbf24', '#a78bfa',
];

/** Deterministic placeholder color for a profile's avatar box. */
export function profileAvatarColor(name) {
  const key = String(name || '');
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return PROFILE_COLORS[hash % PROFILE_COLORS.length];
}

export function acknowledgementFor(bot) {
  const branding = (bot && bot.skin && bot.skin.branding) || {};
  const phrase = String(branding.pass_ack || '').trim();
  return phrase || '*nods*';
}

const RPC_TIMEOUT_MS = 60000;
const RESERVED_SLOTS = resolveReserved(process.env.HERMES_STAGE_RESERVED_SLOTS);
const RECONNECT_MAX = Math.max(0, Number(process.env.HERMES_STAGE_RECONNECT_MAX) || DEFAULT_MAX_ATTEMPTS);
const CAPACITY_TTL_MS = 30000;
const BUSY_TTL_MS = 3000;
const BUSY_RETRY_MS = 2000;
const BUSY_MAX_WAIT_MS = 60000;
const STATUS_REFRESH_MS = resolveStatusRefreshMs(process.env.HERMES_STAGE_STATUS_REFRESH_MS);
// `hermes stage` sets HERMES_STAGE_HOME from the active profile home, resolved by
// hermes_constants.get_hermes_home. There is no $HOME/.hermes fallback here: a bare
// `node entry.mjs` run without a home keeps the room in memory only.
const ROOM_STATE_PATH = process.env.HERMES_STAGE_ROOM_STATE
  || (DEFAULT_HOME ? `${DEFAULT_HOME}/state/hermes-stage-room.json` : '');
const PROFILE_FEED_STATE_PATH = process.env.HERMES_STAGE_FEED_STATE
  || (ROOM_STATE_PATH ? `${dirname(ROOM_STATE_PATH)}/hermes-stage-feed.json` : '');
const PROFILE_FEED_MS = Math.max(5000, Number(process.env.HERMES_STAGE_PROFILE_FEED_MS) || 15000);
const DIFF_ADDED_BG = '#14532d';
const DIFF_REMOVED_BG = '#7f1d1d';
const STAGE_VERSION = '0.88.3';

const GRANT_CACHE_PATH = ROOM_STATE_PATH ? `${dirname(ROOM_STATE_PATH)}/hermes-stage-grants.json` : '';
// Dial target learned from a documented `gateway attach` reply: url, protocol and
// ticket subprotocol prefix. It is reused while the gateway instance is unchanged.
const grantCache = new Map();

function loadGrantCache() {
  if (!GRANT_CACHE_PATH) return;
  try {
    const data = JSON.parse(readFileSync(GRANT_CACHE_PATH, 'utf8'));
    for (const [home, entry] of Object.entries(data || {})) {
      if (entry && entry.url && entry.protocol && entry.prefix) grantCache.set(home, entry);
    }
  } catch {
    // A cache is best-effort: an unreadable file only costs one attach call.
  }
}

function saveGrantCache() {
  if (!GRANT_CACHE_PATH) return;
  try {
    const dir = dirname(GRANT_CACHE_PATH);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${GRANT_CACHE_PATH}.tmp`;
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(grantCache)), { mode: 0o600 });
    renameSync(tmp, GRANT_CACHE_PATH);
  } catch {
    // Best-effort: a failed save never blocks the room.
  }
}

function runGrant(helper, home, extraArgs) {
  // Async so the Ink frame keeps repainting while a ticket is minted.
  return new Promise((resolve, reject) => {
    const env = {
      PATH: process.env.PATH || '',
      HOME: process.env.HOME || '',
      LANG: process.env.LANG || '',
      LC_ALL: process.env.LC_ALL || '',
      TMPDIR: process.env.TMPDIR || '',
      HERMES_HOME: home,
      PYTHONPATH: ROOT,
      HERMES_PYTHON_SRC_ROOT: ROOT,
    };
    if (process.env.HERMES_STAGE_HERMES_BIN) env.HERMES_STAGE_HERMES_BIN = process.env.HERMES_STAGE_HERMES_BIN;
    if (process.env.VIRTUAL_ENV) env.VIRTUAL_ENV = process.env.VIRTUAL_ENV;
    execFile(PY, [helper, home, ...extraArgs], {
      cwd: ROOT,
      env,
      timeout: 90000,
      maxBuffer: 1024 * 1024,
    }, (err, stdout) => {
      if (err) { reject(err); return; }
      try {
        const line = stdout.toString().trim().split('\n').filter(Boolean).pop();
        resolve(JSON.parse(line));
      } catch (e) {
        reject(e);
      }
    });
  });
}

export async function getGrant(home) {
  const helper = `${dirname(new URL(import.meta.url).pathname)}/host-grant.py`;
  const cached = grantCache.get(home);
  if (cached) {
    try {
      const grant = await runGrant(helper, home, [
        '--url', cached.url,
        '--protocol', cached.protocol,
        '--prefix', cached.prefix,
        '--instance', cached.instance || '',
      ]);
      grantCache.set(home, {
        url: grant.url, protocol: grant.protocol, prefix: grant.prefix,
        instance: grant.instance || '',
      });
      saveGrantCache();
      return grant;
    } catch {
      // Gateway restarted or moved: fall through to the documented attach path.
    }
  }
  const grant = await runGrant(helper, home, []);
  if (grant.url && grant.protocol && grant.prefix) {
    grantCache.set(home, {
      url: grant.url, protocol: grant.protocol, prefix: grant.prefix,
      instance: grant.instance || '',
    });
    saveGrantCache();
  }
  return grant;
}

loadGrantCache();

const newId = (prefix) => `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;

function loadRoomState() {
  if (!ROOM_STATE_PATH) return [];
  try {
    const raw = readFileSync(ROOM_STATE_PATH, 'utf8');
    const data = JSON.parse(raw);
    const list = Array.isArray(data) ? data : (data && Array.isArray(data.bubbles) ? data.bubbles : []);
    return restoreRoomBubbles(list, MAX_STATE_MESSAGES);
  } catch {
    return [];
  }
}

function saveRoomState(bubbles) {
  if (!ROOM_STATE_PATH) return;
  try {
    const clean = serializeRoomBubbles(bubbles, MAX_STATE_MESSAGES);
    const dir = dirname(ROOM_STATE_PATH);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${ROOM_STATE_PATH}.tmp`;
    writeFileSync(tmp, JSON.stringify({
      version: 1,
      savedAt: new Date().toISOString(),
      bubbles: clean,
    }), { mode: 0o600 });
    renameSync(tmp, ROOM_STATE_PATH);
  } catch {
    // Persistence is best-effort; a failed save must never break the room.
  }
}

let stateSaveTimer = null;
function scheduleRoomStateSave(bubbles) {
  if (stateSaveTimer) clearTimeout(stateSaveTimer);
  stateSaveTimer = setTimeout(() => {
    stateSaveTimer = null;
    saveRoomState(bubbles);
  }, 150);
}

export async function connectRaw(home, onEvent, onRequest, onClose, onPhase) {
  onPhase?.('ticket');
  const grant = await getGrant(home);
  onPhase?.('connecting');
  return new Promise((resolve, reject) => {
    let settleReady;
    let settleReadyReject;
    const ready = new Promise((res, rej) => { settleReady = res; settleReadyReject = rej; });
    // A connection that fails before 'open' rejects this promise while nothing is
    // awaiting it yet; without a handler that is an unhandled rejection and kills
    // the process during a reconnect attempt.
    ready.catch(() => {});
    let readyDone = false;
    let readyPayload = {};
    let connected = false;
    let finished = false;
    const ws = new WebSocket(grant.url, grant.protocols);
    const pending = new Map();
    const waiting = [];
    let nextId = 1;
    let inFlight = 0;
    // Bound one connection's concurrent JSON-RPC calls. Stage polls several
    // profiles at once; a burst should queue locally instead of flooding the
    // gateway and tripping its socket/RPC timeouts.
    const RPC_MAX_INFLIGHT = Math.max(1, Number(process.env.HERMES_STAGE_RPC_INFLIGHT) || 8);

    const close = (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(readyTimer);
      for (const entry of pending.values()) entry.reject(err);
      pending.clear();
      for (const job of waiting) job.reject(err);
      waiting.length = 0;
      if (!readyDone) settleReadyReject(err);
      if (!connected) { reject(err); return; }
      try { onClose?.(err); } catch {}
    };
    const readyTimer = setTimeout(() => close(new Error('gateway ready timeout')), 30000);

    const launch = (job) => {
      if (ws.readyState !== 1) {
        job.reject(new Error('gateway socket not open'));
        return;
      }
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        inFlight = Math.max(0, inFlight - 1);
        job.reject(new Error(`gateway RPC timeout: ${job.method}`));
        pump();
      }, RPC_TIMEOUT_MS);
      pending.set(id, {
        resolve: (value) => { clearTimeout(timer); job.resolve(value); },
        reject: (error) => { clearTimeout(timer); job.reject(error); },
      });
      inFlight += 1;
      ws.send(JSON.stringify({ jsonrpc: '2.0', id, method: job.method, params: job.params }));
    };

    const pump = () => {
      while (inFlight < RPC_MAX_INFLIGHT && waiting.length) launch(waiting.shift());
    };

    const rpc = (method, params = {}) => new Promise((resolve, reject) => {
      if (ws.readyState !== 1) return reject(new Error('gateway socket not open'));
      waiting.push({ method, params, resolve, reject });
      pump();
    });

    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data.toString()); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.method === 'event') {
        const p = msg.params || {};
        if (p.type === 'gateway.ready') {
          if (!readyDone) {
            readyDone = true;
            readyPayload = p.payload || {};
            clearTimeout(readyTimer);
            settleReady();
          }
          return;
        }
        if (readyDone) onEvent(p);
        return;
      }
      if (msg.method && msg.id) {
        if (readyDone) onRequest?.(msg);
        return;
      }
      const entry = pending.get(msg.id);
      if (entry) {
        pending.delete(msg.id);
        inFlight = Math.max(0, inFlight - 1);
        msg.error ? entry.reject(new Error(JSON.stringify(msg.error))) : entry.resolve(msg.result);
        pump();
      }
    });

    ws.addEventListener('error', () => close(new Error('gateway socket error')));
    ws.addEventListener('close', () => close(new Error('gateway socket closed')));

    ws.addEventListener('open', async () => {
      if (ws.protocol !== 'hermes-gateway-v1') {
        close(new Error(`bad subprotocol: ${ws.protocol}`));
        return;
      }
      try {
        await ready;
        try { await rpc('client.capabilities', { server_requests: true }); } catch {}
        connected = true;
        resolve({ ws, rpc, skin: readyPayload.skin || {} });
      } catch (e) {
        close(e);
      }
    });
  });
}

function skinAgentName(skin) {
  const b = (skin && skin.branding) || {};
  const n = String(b.agent_name || '').trim();
  return n ? n.replace(/\s+Agent$/i, '') : '';
}

function skinIcon(skin) {
  const b = (skin && skin.branding) || {};
  return String(b.icon || b.glyph || '').trim();
}

function profileIcon(p, skin) {
  const meta = (p && p.ui_meta && p.ui_meta['hermes-bots']) || {};
  return String(meta.icon || skinIcon(skin) || '').trim();
}

function displayName(p, skin, defaultAgent = '') {
  const d = String(p.display_name || '').trim();
  const t = String((p.ui_meta?.['hermes-bots'] || {}).title || '').trim();
  const agent = skinAgentName(skin);
  // The default profile is branded by its skin, not by the Bot Mode title.
  if (p.is_default && agent) return agent;
  // A custom per-profile skin may name a bot even without display_name; do not let the
  // install-wide default skin branding rename every profile.
  if (agent && agent !== defaultAgent && !d) return agent;
  return d || t || p.name;
}

export function scrollbarLines(offset, total, visible) {
  const vp = Math.max(0, Math.min(visible, total));
  if (!vp) return [];
  if (total <= vp) return Array(vp).fill('┃');
  const thumb = Math.max(1, Math.round((vp * vp) / total));
  const travel = Math.max(1, vp - thumb);
  const pos = Math.max(0, Math.min(offset, total - vp));
  const track = Math.max(1, total - vp);
  const top = Math.max(0, Math.min(travel, Math.round((pos / track) * travel)));
  const below = Math.max(0, vp - top - thumb);
  return [
    ...Array(top).fill('│'),
    ...Array(thumb).fill('┃'),
    ...Array(below).fill('│'),
  ];
}

const COLOR_HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

function parseHexColor(value) {
  const match = COLOR_HEX.exec(String(value || '').trim());
  if (!match) return null;
  let hex = match[1];
  if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
  return [
    parseInt(hex.slice(0, 2), 16),
    parseInt(hex.slice(2, 4), 16),
    parseInt(hex.slice(4, 6), 16),
  ];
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

/** Keep a label readable on its own background: return the requested colour when
 *  it already clears 4.5:1, otherwise choose black or white against the background.
 *  Named or unparseable colours are passed through (Ink handles them). */
export function readableColor(color, background) {
  const fg = parseHexColor(color);
  const bg = parseHexColor(background);
  if (!fg || !bg) return color;
  if (contrastRatio(fg, bg) >= 4.5) return color;
  const black = contrastRatio([0, 0, 0], bg);
  const white = contrastRatio([255, 255, 255], bg);
  return black >= white ? '#000000' : '#ffffff';
}

function buildTheme(skin) {
  const b = (skin && skin.branding) || {};
  const c = (skin && skin.colors) || {};
  const pick = (...keys) => {
    for (const k of keys) {
      const v = c[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '';
  };
  return {
    primary: pick('ui_primary', 'banner_title', 'ui_accent', 'banner_accent') || '#FFD700',
    accent: pick('ui_accent', 'banner_accent', 'ui_primary') || '#FFBF00',
    border: pick('ui_border', 'banner_border', 'input_rule', 'response_border') || '#CD7F32',
    bubbleBorder: pick('bubble_border') || '',
    text: pick('ui_text', 'banner_text', 'prompt') || '#FFF8DC',
    label: pick('ui_label', 'session_label', 'banner_dim') || '#DAA520',
    muted: pick('banner_dim', 'status_bar_dim', 'session_border') || '#B8860B',
    ok: pick('ui_ok', 'status_bar_good') || '#4caf50',
    warn: pick('ui_warn', 'status_bar_warn') || '#ffa726',
    error: pick('ui_error', 'status_bar_bad') || '#ef5350',
    tool: pick('ui_tool', 'ui_accent', 'banner_accent') || '#FFBF00',
    completionBg: pick('completion_menu_bg', 'background') || '#1b1b1b',
    completionCurrentBg: pick('completion_menu_current_bg', 'completion_menu_bg', 'background') || '#3a3a3a',
    promptSymbol: String(b.prompt_symbol || '❯').trim() || '❯',
    toolPrefix: String(skin && skin.tool_prefix || '┊').trim() || '┊',
  };
}

export function admitDelta(cursor, payload, text) {
  const turnId = payload && typeof payload.turn_id === 'string' ? payload.turn_id : '';
  const segment = payload && Number.isInteger(payload.segment) ? payload.segment : null;
  if (!turnId || segment === null) return { cursor, text };
  const offset = Number.isInteger(payload.offset) ? payload.offset : 0;
  const end = offset + text.length;
  if (!cursor || cursor.turnId !== turnId || segment > cursor.segment) {
    return { cursor: { turnId, segment, end }, text };
  }
  if (segment < cursor.segment || end <= cursor.end) return { cursor, text: '' };
  return { cursor: { ...cursor, end }, text: text.slice(Math.max(0, cursor.end - offset)) };
}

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

function StageHelp({ columns, t }) {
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

function StageFeatures({ columns, t }) {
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

function StageBanner({ columns, t, ref = null }) {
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

function graphemes(value) {
  return Array.from(graphemeSegmenter.segment(String(value)), (part) => part.segment);
}

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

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
  const col = Math.max(8, width - 4);
  const lines = [];
  for (const raw of String(text || '').split('\n')) {
    const clean = raw.replace(/[ \t]+$/, '');
    if (!clean) { lines.push(''); continue; }
    lines.push(...wrapDisplayLine(clean, col));
  }
  if (lines.length <= limit) return lines.join('\n');
  const tail = limit > 1 ? lines.slice(-(limit - 1)) : lines.slice(-1);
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

/**
 * Ambient automation rows — background-process notices, delegation completions,
 * diagnostics — are system chatter, not room speech. They render as a full-width
 * centred row with no bubble frame. A cron report is delivered as normal content
 * (machine:false), so a profile that actually says or does something keeps its
 * bubble; only unattributed machine chatter loses the frame.
 */
/** Lens view: only messages addressed to this profile by the user, plus the profile's own replies. */
export function lensBubbles(all, view) {
  if (view === 'stage') return all;
  return all.filter((b) => {
    if (b.role === 'user') return Array.isArray(b.targets) && b.targets.includes(view);
    return b.role === 'bot' && b.speaker === view;
  });
}

export function isAmbientMachine(b) {
  return Boolean(b && b.machine === true && b.peerIndicator !== true);
}

function formatPeerList(names) {
  const unique = [...new Set((Array.isArray(names) ? names : []).filter(Boolean))];
  if (!unique.length) return 'another profile';
  if (unique.length === 1) return unique[0];
  return `${unique.slice(0, -1).join(', ')} and ${unique[unique.length - 1]}`;
}

/**
 * A profile lens keeps only messages to the user. When the profile relays a
 * message by mentioning peers, its own lens shows a dim thought summary
 * ("messaged <peers>") instead of the full peer body. STAGE keeps the
 * actual relayed message.
 */
export function displayBubble(b, view) {
  if (view === 'stage') return b;
  const peerNames = Array.isArray(b && b.peerNames) ? b.peerNames.filter(Boolean) : [];
  const peerTargets = Array.isArray(b && b.peerTargets) ? b.peerTargets.filter(Boolean) : [];
  const asksPeer = (b && b.asksPeer === true) || peerNames.length > 0;
  if (b && b.role === 'bot' && b.speaker === view && asksPeer) {
    const summary = `💭 messaged ${formatPeerList(peerNames.length ? peerNames : peerTargets)}`;
    return {
      ...b,
      machine: true,
      speaker: '',
      text: summary,
      parts: [{ kind: 'text', text: summary }],
      asksPeer: false,
      peerTargets: [],
      peerNames: [],
      tag: 'thought',
    };
  }
  return b;
}

export function turnBubbleId(turnId) {
  return `turn:${String(turnId)}`;
}

export function makeTurnBubble(turnId, member, at = Date.now()) {
  return {
    id: turnBubbleId(turnId),
    turnId: String(turnId),
    speaker: member.name,
    color: member.color,
    borderColor: member.borderColor,
    text: '',
    done: false,
    at,
    role: 'bot',
    icon: member.icon || '',
    parts: [],
    asksPeer: false,
    peerTargets: [],
    peerNames: [],
    auto: false,
    streaming: true,
  };
}

/**
 * Apply one gateway frame to the in-progress turn bubble.
 *
 * Frames are the gateway's own wire contract: reasoning.delta / message.delta /
 * message.interim / tool.start / tool.complete. A turn with several tool loops
 * keeps every reasoning block and every tool card in order, and a completed
 * bubble ignores late frames so a replay cannot repaint it.
 */
export function applyTurnStream(log, { turnId, member, type, payload, at = Date.now() }) {
  const list = Array.isArray(log) ? log.slice() : [];
  const id = turnBubbleId(turnId);
  let index = list.findIndex((b) => b.id === id);
  if (index >= 0 && list[index].done) return list;
  if (index < 0) {
    if (!member) return list;
    list.push(makeTurnBubble(turnId, member, at));
    index = list.length - 1;
  }
  const bubble = list[index];
  let parts = Array.isArray(bubble.parts) ? bubble.parts : [];
  const data = payload || {};
  if (type === 'message.start') {
    // The bubble already exists; keep it empty until the first part lands.
  } else if (type === 'reasoning.delta') {
    parts = appendReasoningPart(parts, data.text);
  } else if (type === 'message.delta' || type === 'message.interim') {
    if (data.text != null) parts = appendTextPart(parts, data.text);
  } else if (type === 'tool.start') {
    parts = upsertToolPartInArray(parts, {
      tool_id: data.tool_id || data.tool_call_id || data.id || '',
      name: data.name || 'tool',
      context: data.context || '',
      labels: Array.isArray(data.labels) ? data.labels : undefined,
      started_at: Date.now(),
      status: 'active',
    });
  } else if (type === 'tool.complete') {
    parts = upsertToolPartInArray(parts, {
      tool_id: data.tool_id || data.tool_call_id || data.id || '',
      name: data.name || 'tool',
      context: data.context || '',
      labels: Array.isArray(data.labels) ? data.labels : undefined,
      duration_s: Number.isFinite(Number(data.duration_s)) ? Number(data.duration_s) : undefined,
      summary: data.result_text || data.result || data.summary || '',
      status: data.is_error ? 'error' : 'done',
      diff: data.inline_diff ? cleanInlineDiff(data.inline_diff) || undefined : undefined,
    });
  } else {
    return list;
  }
  list[index] = { ...bubble, parts, done: false };
  return list;
}

/** Merge the final member reply into the streamed bubble, keeping its parts. */
export function finalizeTurnBubble(log, { turnId, member, payload, at = Date.now() }) {
  const list = Array.isArray(log) ? log.slice() : [];
  const data = payload || {};
  const incoming = Array.isArray(data.parts) ? data.parts : null;
  const id = turnBubbleId(turnId);
  const index = list.findIndex((b) => b.id === id);
  let bubble = index >= 0 ? list[index] : (member ? makeTurnBubble(turnId, member, at) : null);
  if (!bubble) return list;
  const parts = incoming && incoming.length
    ? incoming
    : (Array.isArray(bubble.parts) ? bubble.parts : []);
  const text = finalBubbleText(parts, data.text);
  const passed = data.passed === true;
  const next = {
    ...bubble,
    at,
    text: passed && !text ? '(pass)' : text,
    parts: parts.length ? parts : [{ kind: 'text', text: passed ? '(pass)' : text }],
    done: true,
    streaming: false,
    passed,
    interrupted: data.interrupted === true,
    peerTargets: Array.isArray(data.peer_targets) ? data.peer_targets : [],
    peerNames: Array.isArray(data.peer_names) ? data.peer_names : [],
    asksPeer: data.asks_peer === true || (Array.isArray(data.peer_targets) && data.peer_targets.length > 0),
    auto: false,
  };
  if (index >= 0) list[index] = next;
  else list.push(next);
  return list;
}

/** Target profile display names from an @handle, tolerant of trailing ':' or '.'. */
export function resolveUserTargets(text, members) {
  const out = [];
  const raw = String(text || '');
  for (const match of raw.matchAll(/@([A-Za-z0-9][A-Za-z0-9._:-]*)/g)) {
    const handle = match[1].toLowerCase().replace(/[.:]+$/, '');
    for (const m of members) {
      const profile = String(m.profile || '').toLowerCase();
      const short = String(m.name || '').split(' · ')[0].toLowerCase();
      if (profile === handle || short === handle) {
        if (!out.includes(m.name)) out.push(m.name);
      }
    }
  }
  return out;
}

/** Left for the user and for a peer initiator; right for ordinary replies. */
export function bubbleAlignment(b) {
  if (!b) return 'flex-end';
  if (isAmbientMachine(b)) return 'center';
  if (b.speaker === 'You') return 'flex-start';
  if (b.peerIndicator === true) return 'flex-start';
  return b.asksPeer === true ? 'flex-start' : 'flex-end';
}

/** Centre one line inside `width`, preserving display width for wide glyphs. */
export function centerLine(text, width) {
  const w = stringWidth(text);
  if (w >= width) return text;
  const left = Math.floor((width - w) / 2);
  return `${' '.repeat(left)}${text}${' '.repeat(width - w - left)}`;
}

/**
 * Wrap `text` to `width` and centre every line, so the row spans the full frame.
 * Exported so the layout is testable without mounting Ink.
 */
export function machineRowLines(text, width) {
  const frame = Math.max(8, width);
  const clean = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  const lines = [];
  for (const raw of clean.split('\n')) {
    if (!raw.trim()) {
      lines.push(' '.repeat(frame));
      continue;
    }
    let current = '';
    for (const word of raw.trim().split(/ +/)) {
      const candidate = current ? `${current} ${word}` : word;
      if (!current || stringWidth(candidate) <= frame) {
        current = candidate;
      } else {
        lines.push(centerLine(current, frame));
        current = word;
      }
    }
    if (current) lines.push(centerLine(current, frame));
  }
  return lines.length ? lines : [' '.repeat(frame)];
}

/**
 * Approximate row budget for one bubble at a given frame width.
 * Over-estimating is safe (renders one extra bubble); under-estimating leaves a
 * gap at the top of the transcript viewport. Used to window the transcript
 * instead of laying out every stored bubble on every frame.
 */
export function bubbleLineBudget(b, bubbleWidth, displayText = null) {
  if (isAmbientMachine(b)) {
    const text = displayText == null ? (b.text || '') : displayText;
    return machineRowLines(text, Math.max(8, bubbleWidth)).length + 1;
  }
  const width = Math.max(8, bubbleWidth - 4);
  const parts = Array.isArray(b.parts) && b.parts.length
    ? b.parts
    : [{ kind: 'text', text: displayText == null ? b.text : displayText }];
  const lastTextIndex = parts.reduce((idx, part, i) => (part.kind === 'text' ? i : idx), -1);
  let lines = 0;
  parts.forEach((part, i) => {
    if (part.kind === 'tool') { lines += 4; return; }
    if (part.kind === 'diff') { lines += 12; return; }
    const raw = displayText != null && i === lastTextIndex ? displayText : part.text;
    const text = String(raw == null ? '' : raw);
    if (!text) { lines += 1; return; }
    for (const row of text.split('\n')) {
      const clean = row.replace(/[ \t]+$/, '');
      if (!clean) { lines += 1; continue; }
      lines += Math.max(1, Math.ceil(stringWidth(clean) / width));
    }
  });
  // marginTop 1 + top rule 1 + bottom rule 1 + header/stamp 1 (+ tag 1)
  return Math.max(1, lines) + 3 + (b.tag ? 1 : 0) + 1;
}

/** Tail slice of bubbles that fits a line budget, oldest first. */
export function tailWindow(items, lineBudget, bubbleWidth, getDisplay = () => null) {
  const out = [];
  let used = 0;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    out.push(item);
    used += bubbleLineBudget(item, bubbleWidth, getDisplay(item));
    if (used >= lineBudget) break;
  }
  return out.reverse();
}

/**
 * Virtual transcript window: locate the slice that intersects a line offset
 * without rendering every stored bubble. Heights are precomputed once per
 * bubble; the banner is the first item.
 */
export function virtualTranscriptWindow(items, heights, bannerHeight, topOffset, viewportHeight) {
  const banner = Math.max(0, Number(bannerHeight) || 0);
  const view = Math.max(1, Number(viewportHeight) || 1);
  const totalHeight = banner + heights.reduce((sum, h) => sum + (Number(h) || 0), 0);
  const maxScroll = Math.max(0, totalHeight - view);
  const top = Math.max(0, Math.min(maxScroll, Number(topOffset) || 0));
  const spans = [];
  if (banner > 0) spans.push({ type: 'banner', start: 0, end: banner });
  let cum = banner;
  for (let i = 0; i < items.length; i += 1) {
    const h = Math.max(0, Number(heights[i]) || 0);
    spans.push({ type: 'bubble', index: i, start: cum, end: cum + h });
    cum += h;
  }
  if (!spans.length) {
    return { startBubble: 0, endBubble: -1, includeBanner: false, localOffset: 0,
      totalHeight, maxScroll, top };
  }
  let si = spans.findIndex((span) => top < span.end);
  if (si < 0) si = spans.length - 1;
  let ei = si;
  while (ei < spans.length && spans[ei].end < top + view) ei += 1;
  if (ei >= spans.length) ei = spans.length - 1;
  const includeBanner = spans[si].type === 'banner';
  const startBubble = includeBanner ? 0 : spans[si].index;
  const endBubble = spans[ei].type === 'bubble' ? spans[ei].index : startBubble - 1;
  return {
    startBubble,
    endBubble,
    includeBanner,
    localOffset: Math.max(0, top - spans[si].start),
    totalHeight,
    maxScroll,
    top,
  };
}

/** Line offset of a bubble from the top of the transcript content. */
export function bubbleOffset(heights, bannerHeight, index) {
  let offset = Math.max(0, Number(bannerHeight) || 0);
  for (let i = 0; i < index; i += 1) offset += Math.max(0, Number(heights[i]) || 0);
  return offset;
}

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Hierarchical year > month > day > hour buckets for the STAGE timeline. */
export function timeBuckets(items) {
  const out = [];
  let year = null;
  let month = null;
  let day = null;
  let hour = null;
  items.forEach((item, index) => {
    const ms = Number(item && item.at);
    if (!Number.isFinite(ms)) return;
    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) return;
    const y = date.getFullYear();
    const m = date.getMonth();
    const d = date.getDate();
    const h = date.getHours();
    if (y !== year) {
      out.push({ level: 0, label: String(y), index, key: `y${y}` });
      year = y; month = null; day = null; hour = null;
    }
    if (m !== month) {
      out.push({ level: 1, label: MONTH_LABELS[m], index, key: `m${y}-${m}` });
      month = m; day = null; hour = null;
    }
    if (d !== day) {
      out.push({ level: 2, label: String(d).padStart(2, '0'), index, key: `d${y}-${m}-${d}` });
      day = d; hour = null;
    }
    if (h !== hour) {
      out.push({ level: 3, label: `${String(h).padStart(2, '0')}h`, index, key: `h${y}-${m}-${d}-${h}` });
      hour = h;
    }
  });
  return out;
}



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

function BootFrame({ columns, t, notice, focusedName, total, view, rows, phase = 'ticket', elapsed = 0, tick = 0 }) {
  const spinner = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧'][tick % 8];
  return h(Box, { flexDirection: 'column', paddingX: 1, height: rows, flexShrink: 0 },
    h(StagePanelBar, { focusedName, total, view, t, columns }),
    h(Box, { key: 'boot-banner-space', height: 1, flexShrink: 0 }),
    h(StageBanner, { columns, t }),
    h(Text, { color: t.muted }, `${spinner} starting room… [${bootStep(phase)}/3] ${bootPhaseLabel(phase)} · ${elapsed}s`),
    h(Text, { color: t.muted, dimColor: true }, 'the rest of the crew joins once the default profile is ready'),
    notice ? h(Text, { color: t.error }, notice) : null);
}

function StagePanelBar({ focusedName, total, view, t, columns }) {
  const width = Math.max(20, Math.min(columns - 2, 100));
  const lens = view && view !== 'stage' ? `${String(view).split(' · ')[0]} lens` : 'room';
  const head = `Hermes Stage v${STAGE_VERSION} · ${lens} · ${total} profiles · focus `;
  return h(Box, { width, marginBottom: 0 },
    h(Text, { wrap: 'truncate-end', width },
      h(Text, { color: t.primary, bold: true }, head),
      h(Text, { color: 'yellow', bold: true }, focusedName)));
}

/**
 * Cursor movement over the tab row. The cursor is separate from the active
 * view: arrows only move the cursor, and Enter activates it.
 */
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

/**
 * Order profile rows for the tab row: the profile that spoke most recently is
 * leftmost. Profiles that have not spoken keep their roster order behind the
 * spoken ones, and equal timestamps keep roster order. This is a render-time
 * projection only; the room roster stays frozen.
 */
export function orderTabsByLastSpeech(roster, bubbles) {
  const rows = Array.isArray(roster) ? roster : [];
  const last = new Map();
  for (const bubble of Array.isArray(bubbles) ? bubbles : []) {
    if (!bubble || !bubble.speaker || bubble.speaker === 'You') continue;
    const raw = bubble.at;
    let at = null;
    if (typeof raw === 'number') at = raw;
    else if (typeof raw === 'string' && raw) {
      const numeric = Number(raw);
      at = Number.isFinite(numeric) ? numeric : Date.parse(raw);
    }
    if (!Number.isFinite(at)) continue;
    if (!last.has(bubble.speaker) || at > last.get(bubble.speaker)) last.set(bubble.speaker, at);
  }
  const entries = rows.map((row, index) => ({ row, index, at: last.get(row.name) ?? null }));
  entries.sort((a, b) => {
    if (a.at === b.at) return a.index - b.index;
    if (a.at === null) return 1;
    if (b.at === null) return -1;
    return b.at - a.at;
  });
  return entries.map((entry) => entry.row);
}

export function connectingOrbGlyph(tick) {
  return tick % 2 === 0 ? '●' : '';
}

export function tabIndicator({ status = 'ready', count = 0, needsApproval = false, tick = 0, t = {} } = {}) {
  const spinner = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧'][tick % 8];
  if (needsApproval) return { glyph: '!', color: '#2ecc71', dim: false };
  if (count > 0) return { glyph: '●', color: '#5aa9ff', dim: false };
  if (status === 'not-ready') return { glyph: '○', color: 'gray', dim: false };
  if (status === 'error' || status === 'offline') {
    return { glyph: '●', color: t.error, dim: status === 'offline' };
  }
  if (String(status).startsWith('queued')) {
    return { glyph: spinner, color: '#2ecc71', dim: false };
  }
  if (status === 'connecting') {
    // A connecting profile is a blinking yellow orb, not a spinner. Keep a
    // fixed three-cell indicator so the tab row does not shift between frames.
    return { glyph: connectingOrbGlyph(tick) ? '●  ' : '   ', color: t.primary || '#FFD700', dim: false };
  }
  if (status !== 'ready') {
    return { glyph: '●', color: t.primary || '#FFD700', dim: false };
  }
  return { glyph: '●', color: 'gray', dim: false };
}

/**
 * Left-hand profile rail. STAGE is a room: a full-width button. Each seated
 * profile is one member of that room, so its button is indented and narrower,
 * with the right edge still aligned to the room button. A later room kind
 * (a team, for example) uses the same full-width treatment; only `kind: 'profile'`
 * indents. Every button is three rows tall and the buttons touch. Clicking any
 * row of a button selects it, including the indent gutter, so a smaller frame
 * does not shrink the hit target. Scroll markers are not clickable. The rail
 * scrolls with the keyboard cursor and with the mouse wheel when the roster
 * is taller than the terminal.
 */
export const RAIL_MEMBER_INSET = 2;

/** Room width, member width, left inset, and the gap before the transcript. */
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

const RAIL_BUTTON_ROWS = 3; // top border, label row, bottom border
const RAIL_BUTTON_GAP = 0; // profile buttons touch; STAGE has its own spacer below
export const SIDEBAR_ROW_STRIDE = RAIL_BUTTON_ROWS + RAIL_BUTTON_GAP;
export const RAIL_STAGE_GAP_ROWS = 1;
export const SCROLLBAR_WIDTH = 1;
export const RIGHT_GAP = 1;
export const TIMELINE_WIDTH = 12;

/** Map a zero-based terminal row inside a registered rail area to a profile key. */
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
  // Legacy uniform-stride areas (kept for older registrations and tests).
  const shifted = Math.floor(offset - Number(area.topOffset || 0));
  if (shifted < 0) return null;
  const stride = Math.max(1, Number(area.stride) || 1);
  const boxRows = Math.max(1, Number(area.boxRows) || stride);
  if (shifted % stride >= boxRows) return null;
  const index = Math.floor(shifted / stride);
  return index >= 0 && index < area.items.length ? (area.items[index] || null) : null;
}

export function ProfileSidebar({
  tabs, view, cursor, unread, statuses, t, columns, tick,
  registerClickArea, approvalNames = new Set(), height = 20, onVisibleProfiles = null,
}) {
  const metrics = railMetrics(columns);
  const width = metrics.width;
  const [scroll, setScroll] = React.useState(0);
  const items = [];
  for (const item of tabs) {
    const st = statuses[item.name] || (item.connected ? 'ready' : 'connecting');
    const count = unread[item.name] || 0;
    const indicator = tabIndicator({
      status: st,
      count,
      needsApproval: approvalNames.has(item.name),
      tick,
      t,
    });
    items.push({
      key: item.name,
      kind: 'profile',
      label: item.name.split(' · ')[0],
      color: profileAvatarColor(item.profile || item.name),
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

  // STAGE is fixed at the top; only profile buttons scroll below its spacer.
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
  const rowMetrics = useBoxMetrics(rowRef);

  React.useEffect(() => {
    if (onVisibleProfiles) onVisibleProfiles(windowKeyList);
  }, [onVisibleProfiles, windowKeySignature]);

  React.useEffect(() => {
    if (!registerClickArea) return;
    const node = rowRef.current;
    if (!node) {
      registerClickArea('sidebar', null);
      return;
    }
    // useBoxMetrics reports parent-relative left/top; measureElement walks the
    // layout tree and yields absolute frame cells, so the rail's own offset is
    // the same coordinate space as the SGR mouse event after the 1-based to
    // 0-based conversion.
    const box = measureElement(node);
    if (!box.width || !box.height) {
      registerClickArea('sidebar', null);
      return;
    }
    const rows = [{ key: 'stage', start: 0, rows: RAIL_BUTTON_ROWS }];
    let y = RAIL_BUTTON_ROWS + RAIL_STAGE_GAP_ROWS;
    if (hasAbove) y += 1; // marker row
    for (const item of windowItems) {
      rows.push({ key: item.key, start: y, rows: RAIL_BUTTON_ROWS });
      y += RAIL_BUTTON_ROWS;
    }
    registerClickArea('sidebar', {
      kind: 'sidebar',
      left: box.x,
      top: box.y,
      width: box.width,
      height: box.height,
      rows,
      onScroll: (delta) => {
        manualScrollRef.current = true;
        setScroll((current) => Math.max(0, Math.min(maxScroll, current + delta)));
      },
    });
  }, [registerClickArea, rowMetrics.width, rowMetrics.height, rowMetrics.hasMeasured, scroll, scrollMode, actualWindow, tabs.length, hasAbove, hasBelow, windowKeySignature]);

  const markerRow = (glyph, count, key) => h(Text, {
    key,
    width: metrics.roomWidth,
    color: t.muted,
    dimColor: true,
    wrap: 'truncate-end',
  }, `${glyph} ${count} more`);

  const renderButton = (item, index) => {
    const isRoom = item.kind === 'room';
    const buttonWidth = isRoom ? metrics.roomWidth : metrics.memberWidth;
    const labelWidth = Math.max(3, buttonWidth - (isRoom ? 6 : 8));
    const label = fitText(item.label, labelWidth).padEnd(labelWidth, ' ');
    const indicator = item.indicator || { glyph: '', color: t.muted, dim: false };
    const glyph = fitText(indicator.glyph || '', 3).padEnd(3, ' ');
    const activeBg = item.active ? SIDEBAR_SELECTED_BG : undefined;
    const borderColor = item.active
      ? (t.primary || '#FFD700')
      : item.pending
        ? (t.accent || '#f22c3b')
        : item.asleep ? '#2f2f2f' : '#3f3f3f';
    const fg = item.active
      ? t.text
      : item.pending ? (t.primary || '#FFD700') : item.asleep ? 'gray' : t.text;
    return h(Box, {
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
    h(Text, { color: indicator.color, dimColor: indicator.dim }, glyph),
    isRoom ? null : h(Text, { color: item.color }, '██'),
    h(Text, { color: fg, bold: item.active || item.pending, underline: item.pending, dimColor: item.asleep }, ` ${label}`));
  };

  return h(Box, {
    ref: rowRef,
    flexDirection: 'column',
    alignItems: 'flex-start',
    width,
    flexShrink: 0,
    paddingRight: metrics.gap,
  },
  renderButton(stageItem, 0),
  tabs.length ? h(Box, { key: 'sidebar-stage-gap', height: RAIL_STAGE_GAP_ROWS, flexShrink: 0 }) : null,
  hasAbove ? markerRow('▲', scroll, 'sidebar-above') : null,
  ...windowItems.map((item, i) => renderButton(item, i + 1)),
  hasBelow ? markerRow('▼', tabs.length - scroll - actualWindow, 'sidebar-below') : null);
}

export function TranscriptScrollbar({ height, total, visible, top, registerClickArea, onScrollTo, t }) {
  const ref = React.useRef(null);
  const metrics = useBoxMetrics(ref);

  React.useEffect(() => {
    if (!registerClickArea) return undefined;
    const node = ref.current;
    if (!node) { registerClickArea('transcript-scrollbar', null); return undefined; }
    const box = measureElement(node);
    if (!box.width || !box.height) { registerClickArea('transcript-scrollbar', null); return undefined; }
    registerClickArea('transcript-scrollbar', {
      kind: 'scrollbar',
      left: box.x,
      top: box.y,
      width: box.width,
      height: box.height,
      onScrollTo: (row) => {
        const span = Math.max(1, box.height - 1);
        const fraction = Math.max(0, Math.min(1, (row - box.y) / span));
        onScrollTo(fraction);
      },
    });
    return () => registerClickArea('transcript-scrollbar', null);
  }, [registerClickArea, metrics.width, metrics.height, metrics.hasMeasured, onScrollTo]);

  const lines = scrollbarLines(top, total, visible);
  return h(Box, { ref, width: 1, height, flexShrink: 0, flexDirection: 'column' },
    lines.map((ch, i) => h(Text, { key: i, color: ch === '┃' ? (t.primary || '#FFD700') : t.muted }, ch)));
}

export function timelinePrefix(level) {
  if (Number(level) === 0) return '';
  if (Number(level) === 1) return '├ ';
  if (Number(level) === 2) return '│ ├ ';
  return '│ │ └ ';
}

export function BlankColumn({ width, height }) {
  return h(Box, {
    width,
    height,
    flexShrink: 0,
    flexDirection: 'column',
  },
    ...Array.from({ length: Math.max(0, height) }, (_, i) =>
      h(Text, { key: i, width }, '\u00A0'.repeat(Math.max(1, width)))));
}

export function TimelineRail({
  buckets, height, activeBucket, registerClickArea, onJump, t,
}) {
  const [scroll, setScroll] = React.useState(0);
  const ref = React.useRef(null);
  const metrics = useBoxMetrics(ref);
  const markerBudget = 2;
  const windowSize = Math.max(1, height - markerBudget);
  const scrollMode = buckets.length > windowSize;
  const maxScroll = Math.max(0, scrollMode ? buckets.length - 1 : 0);
  const actualWindow = buckets.length
    ? Math.max(0, Math.min(windowSize, buckets.length - scroll))
    : 0;
  const manualRef = React.useRef(false);

  React.useEffect(() => {
    // The initial window follows the transcript. Once the user clicks a bucket
    // or wheels the rail, the rail stays put so its columns do not jump.
    if (!scrollMode) {
      manualRef.current = false;
      if (scroll !== 0) setScroll(0);
      return;
    }
    if (manualRef.current) {
      if (scroll > maxScroll) setScroll(maxScroll);
      return;
    }
    const idx = Math.max(0, Math.min(buckets.length - 1, Number(activeBucket) || 0));
    let anchor = idx;
    if (buckets[idx] && buckets[idx].level > 2) {
      for (let j = idx; j >= 0; j -= 1) {
        if (buckets[j].level === 2) { anchor = j; break; }
      }
    }
    setScroll(Math.max(0, Math.min(maxScroll, anchor)));
  }, [scrollMode, actualWindow, activeBucket, buckets.length, scroll, maxScroll]);

  const hasAbove = scrollMode && scroll > 0;
  const hasBelow = scrollMode && scroll + actualWindow < buckets.length;
  const windowItems = buckets.slice(scroll, scroll + actualWindow);
  const rows = [];
  let y = 0;
  if (hasAbove) { rows.push({ key: 'above', start: 0, rows: 1 }); y = 1; }
  for (let i = 0; i < windowItems.length; i += 1) {
    rows.push({ key: windowItems[i].key, start: y, rows: 1, bucket: scroll + i });
    y += 1;
  }

  React.useEffect(() => {
    if (!registerClickArea) return undefined;
    const node = ref.current;
    if (!node) { registerClickArea('timeline', null); return undefined; }
    const box = measureElement(node);
    if (!box.width || !box.height) { registerClickArea('timeline', null); return undefined; }
    registerClickArea('timeline', {
      kind: 'timeline',
      left: box.x,
      top: box.y,
      width: box.width,
      height: box.height,
      buckets,
      rows,
      onJump: (index) => {
        manualRef.current = true;
        onJump(index);
      },
      onScroll: (delta) => {
        manualRef.current = true;
        setScroll((current) => Math.max(0, Math.min(maxScroll, current + delta)));
      },
    });
    return () => registerClickArea('timeline', null);
  }, [registerClickArea, metrics.width, metrics.height, metrics.hasMeasured, scroll, buckets.length, actualWindow, maxScroll, activeBucket]);

  const marker = (glyph, count, key) => h(Text, {
    key, width: TIMELINE_WIDTH, color: t.muted, dimColor: true, wrap: 'truncate-end',
  }, `${glyph} ${count}`);

  return h(Box, { ref, width: TIMELINE_WIDTH, height, flexShrink: 0, flexDirection: 'column' },
    hasAbove ? marker('▲', scroll, 'timeline-above') : null,
    ...windowItems.map((bucket, i) => h(Text, {
      key: bucket.key,
      width: TIMELINE_WIDTH,
      color: bucket.level === 0 ? (t.primary || '#FFD700') : bucket.level === 1 ? t.text : t.muted,
      bold: bucket.level === 0,
      dimColor: bucket.level >= 2,
      wrap: 'truncate-end',
    }, `${timelinePrefix(bucket.level)}${bucket.label}`)),
    hasBelow ? marker('▼', buckets.length - scroll - actualWindow, 'timeline-below') : null);
}

function centeredRule(label, rule, width, leftShift = 0) {
  const text = String(label);
  if (text.length >= width) return text.slice(0, width);
  const center = (width - text.length) / 2;
  const left = Math.max(1, Math.round(center - (width / 2) * leftShift));
  return rule.repeat(left) + text + rule.repeat(Math.max(0, width - left - text.length));
}

/** Cursor/word editing helpers shared with the stock Hermes composer keymap. */
export function wordLeft(text, cursor) {
  const s = String(text || '');
  let i = Math.max(0, Math.min(cursor, s.length)) - 1;
  while (i > 0 && /\s/.test(s[i])) i -= 1;
  while (i > 0 && !/\s/.test(s[i - 1])) i -= 1;
  return i;
}

export function wordRight(text, cursor) {
  const s = String(text || '');
  let i = Math.max(0, Math.min(cursor, s.length));
  while (i < s.length && !/\s/.test(s[i])) i += 1;
  while (i < s.length && /\s/.test(s[i])) i += 1;
  return i;
}

export function lineNav(text, cursor, dir) {
  const s = String(text || '');
  const pos = Math.max(0, Math.min(cursor, s.length));
  const start = s.lastIndexOf('\n', pos - 1) + 1;
  const col = pos - start;
  if (dir < 0) {
    if (start === 0) return null;
    const prevStart = s.lastIndexOf('\n', start - 2) + 1;
    return Math.min(prevStart + col, start - 1);
  }
  const nextBreak = s.indexOf('\n', pos);
  if (nextBreak < 0) return null;
  const nextEnd = s.indexOf('\n', nextBreak + 1);
  const lineEnd = nextEnd < 0 ? s.length : nextEnd;
  return Math.min(nextBreak + 1 + col, lineEnd);
}

export function killToLineStart(value, cursor) {
  const s = String(value || '');
  const start = s.lastIndexOf('\n', Math.max(0, cursor - 1)) + 1;
  const from = start === cursor && cursor > 0 ? start - 1 : start;
  return { value: s.slice(0, from) + s.slice(cursor), cursor: from };
}

export function killToLineEnd(value, cursor) {
  const s = String(value || '');
  const nl = s.indexOf('\n', cursor);
  const to = nl < 0 ? s.length : nl === cursor ? nl + 1 : nl;
  return { value: s.slice(0, cursor) + s.slice(to), cursor };
}

export function deleteWordForward(value, cursor) {
  const s = String(value || '');
  return { value: s.slice(0, cursor) + s.slice(wordRight(s, cursor)), cursor };
}

/** Strip bracketed-paste markers and normalise CRLF to LF. */
export function sanitizeComposerInput(input) {
  return String(input || '')
    .replace(/\u001b\[(?:200|201)~/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
}

function toolTrailLabel(name) {
  const raw = String(name || 'tool');
  return raw.split('_').filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1)).join(' ') || raw;
}

function compactPreview(value, max = 64) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function roomLine(entry) {
  const name = entry.speaker === 'You' ? 'user' : entry.speaker;
  return `${name}: ${entry.text}`;
}

export function boundedRoomDelta(log, from) {
  const start = Math.max(0, from || 0);
  let entries = log.slice(start).filter((b) => !b.private);
  let omitted = 0;
  if (entries.length > MAX_DELTA_MESSAGES) {
    omitted += entries.length - MAX_DELTA_MESSAGES;
    entries = entries.slice(-MAX_DELTA_MESSAGES);
  }
  const lines = entries.map((b) => {
    let line = roomLine(b);
    if (line.length > OVERSIZED_MESSAGE_CHARS) {
      line = `${line.slice(0, OVERSIZED_MESSAGE_CHARS)} … [truncated]`;
    }
    return line;
  });
  let joined = lines.join('\n');
  while (joined.length > MAX_DELTA_CHARS && lines.length > 1) {
    lines.shift();
    omitted += 1;
    joined = lines.join('\n');
  }
  if (joined.length > MAX_DELTA_CHARS) {
    joined = `${joined.slice(0, MAX_DELTA_CHARS)} … [truncated]`;
  }
  return { text: joined, omitted };
}

function formatToolCall(name, context = '') {
  const label = toolTrailLabel(name);
  const preview = compactPreview(context, 64);
  return preview ? `${label}("${preview}")` : label;
}

function formatToolLabelPayload(label) {
  const text = String(label.text || label.name || 'tool').trim();
  const preview = compactPreview(label.preview || '', 72);
  const combined = preview ? `${text}  ${preview}` : text;
  return `${String(label.emoji || '●').trim() || '●'} ${combined.slice(0, 72)}`;
}

function formatToolLabels(labels) {
  if (!Array.isArray(labels) || !labels.length) return '';
  const first = formatToolLabelPayload(labels[0]);
  return labels.length > 1 ? `${first} +${labels.length - 1}` : first;
}

function activeToolLabel(toolState, now) {
  if (!toolState) return '';
  const items = [];
  if (toolState.draftName) {
    items.push({ drafting: true, name: toolState.draftName });
  }
  for (const tool of Object.values(toolState.active || {})) items.push(tool);
  if (!items.length) return '';

  const first = items[0];
  let label;
  if (first.drafting) {
    label = `● drafting ${toolTrailLabel(first.name)}…`;
  } else if (first.labels && first.labels.length) {
    label = formatToolLabels(first.labels);
  } else {
    label = `● ${formatToolCall(first.name, first.context)}`;
  }
  if (!first.drafting && first.startedAt) {
    label += ` (${(Math.max(0, now - first.startedAt) / 1000).toFixed(1)}s)`;
  }
  if (items.length > 1) label += ` +${items.length - 1}`;
  return label;
}

function stripAnsi(value) {
  return String(value || '')
    .replace(/\u001b\[[0-9;?]*[ -\/]*[@-~]/g, '')
    .replace(/\u001b\][^\u0007]*(\u0007|\u001b\\)/g, '');
}

function cleanInlineDiff(raw) {
  const text = stripAnsi(raw).trim();
  return text.replace(/^\s*┊[^\n]*\n?/, '').trim();
}

const DIFF_FILE_RE = /^a\/(.+?) → b\/(.+)$/m;

// Display paths resolve cwd-relative first, then home-relative, then absolute.
export function mentionSegments(text) {
  const value = String(text || '');
  const re = /@(?!everyone\b|all\b)[A-Za-z][\w-]*/g;
  const segments = [];
  let last = 0;
  for (const match of value.matchAll(re)) {
    const start = match.index;
    const prev = start > 0 ? value[start - 1] : '';
    if (prev && /[A-Za-z0-9_]/.test(prev)) continue;
    if (start > last) segments.push({ text: value.slice(last, start), mention: false });
    segments.push({ text: match[0], mention: true });
    last = start + match[0].length;
  }
  if (last < value.length) segments.push({ text: value.slice(last), mention: false });
  return segments.length ? segments : [{ text: value, mention: false }];
}

function renderMentions(text, keyPrefix = 'text') {
  const value = String(text || '');
  const segments = mentionSegments(value);
  if (!segments.some((segment) => segment.mention)) return value;
  return segments.map((segment, index) => (segment.mention
    ? h(Text, {
      key: `${keyPrefix}-mention-${index}`,
      color: MENTION_COLOR,
    }, segment.text)
    : segment.text));
}

export function displayPath(path, cwd) {
  let p = String(path || '').trim();
  if (p.startsWith('//')) p = p.slice(1);
  if (!p || !p.startsWith('/')) return p;
  const home = process.env.HOME || '';
  const base = String(cwd || '').replace(/\/+$/, '');
  if (base && p.startsWith(`${base}/`)) return p.slice(base.length + 1);
  if (home && (p === home || p.startsWith(`${home}/`))) return `~${p.slice(home.length)}`;
  return p;
}

// Stock collapses the `a/<path> → b/<path>` header into one path line.
function diffFileLabel(line, cwd) {
  const match = DIFF_FILE_RE.exec(String(line || ''));
  if (!match) return null;
  const oldPath = displayPath(match[1], cwd);
  const newPath = displayPath(match[2], cwd);
  return oldPath === newPath ? newPath : `${oldPath} → ${newPath}`;
}

export function splitDiffFences(text) {
  const src = String(text || '');
  const re = /```[ \t]*diff[ \t]*\r?\n([\s\S]*?)```/gi;
  re.lastIndex = 0;
  const first = re.exec(src);
  if (!first) return null;
  re.lastIndex = 0;
  const parts = [];
  let last = 0;
  let match;
  while ((match = re.exec(src))) {
    const before = src.slice(last, match.index);
    if (before) parts.push({ kind: 'text', text: before });
    const diff = match[1].replace(/[ \t]+$/gm, '').trim();
    if (diff) parts.push({ kind: 'diff', text: diff });
    last = re.lastIndex;
  }
  const after = src.slice(last);
  if (after) parts.push({ kind: 'text', text: after });
  return parts.length ? parts : null;
}


export function upsertToolPart(bubble, tool) {
  return { ...bubble, parts: upsertToolPartInArray(bubble && bubble.parts, tool) };
}

export function hasToolPart(bubble) {
  return hasToolPartInArray(bubble && bubble.parts);
}

function hasDiffPart(bubble) {
  return hasDiffPartInArray(bubble && bubble.parts);
}

function renderDiffPart(diff, t, partIndex = 0, prefix = '', cwd = '') {
  const lines = String(diff || '').split('\n');
  return h(Box, { key: `diff-part-${partIndex}`, flexDirection: 'column', marginTop: 1 }, lines.map((line, i) => {
    const clean = line.replace(/[ \t]+$/, '');
    const fileLabel = diffFileLabel(clean, cwd);
    if (fileLabel) {
      return h(Text, {
        key: `diff-${partIndex}-${i}`,
        color: t.text,
        bold: true,
        wrap: 'truncate-end',
      }, prefix + fileLabel);
    }
    const add = clean.startsWith('+');
    const del = clean.startsWith('-');
    const hunk = clean.startsWith('@@');
    return h(Text, {
      key: `diff-${partIndex}-${i}`,
      color: add || del ? '#ffffff' : hunk ? t.muted : undefined,
      backgroundColor: add ? DIFF_ADDED_BG : del ? DIFF_REMOVED_BG : undefined,
      dimColor: !add && !del && !hunk && clean.startsWith(' '),
      wrap: 'truncate-end',
    }, prefix + (clean || ' '));
  }));
}

function renderToolPart(part, t, partIndex = 0, ctx = {}) {
  const name = toolTrailLabel(part.name || 'tool');
  const cwd = ctx.cwd || '';
  const context = compactPreview(part.context || part.args_text || '', 80);
  const summary = compactPreview(part.summary || part.result_text || '', 180);
  const status = String(part.status || (part.duration_s != null ? 'done' : 'active'));
  const duration = typeof part.duration_s === 'number' ? ` ${part.duration_s.toFixed(1)}s` : '';
  const mark = status === 'waiting_approval' ? ' …' : status === 'timed_out' || status === 'error' ? ' ✗' : status === 'done' ? ' ✓' : ' …';
  const call = context ? `${name}("${context}")` : name;
  const lead = `🔧 ${call}`;
  const header = `${lead}${duration}${mark}`;
  const children = [
    h(Text, {
      key: `tool-${partIndex}-header`,
      color: TOOL_CALL_COLOR,
      italic: true,
      wrap: 'truncate-end',
    }, header),
  ];
  if (summary) {
    children.push(h(Text, {
      key: `tool-${partIndex}-summary`,
      color: TOOL_CALL_COLOR,
      wrap: 'truncate-end',
      dimColor: true,
    }, summary));
  }
  if (part.diff) children.push(renderDiffPart(part.diff, t, partIndex, '│ ', cwd));
  return h(Box, { key: `tool-part-${partIndex}`, flexDirection: 'column' }, children);
}

/**
 * Local wall-clock stamp for a bubble: `YYYY-MM-DD HH:MM`.
 * Bubble `at` is epoch milliseconds (Date.now() or event created_at * 1000).
 */
export function formatBubbleStamp(at) {
  const ms = Number(at);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** OSC 52 clipboard payload: works through the terminal without a display server. */
export function clipboardEscape(text) {
  return `\u001b]52;c;${Buffer.from(String(text ?? ''), 'utf8').toString('base64')}\u0007`;
}

/** Copy text to the system clipboard. OSC 52 is the fallback for remote/tmux terminals. */
export function copyToClipboard(text) {
  const value = String(text ?? '');
  if (!value) return false;
  try {
    process.stdout.write(clipboardEscape(value));
  } catch {
    // stdout may be closed during shutdown; xclip below still covers a local terminal.
  }
  try {
    const child = execFile('xclip', ['-selection', 'clipboard'], { timeout: 3000 }, () => {});
    child.stdin?.end(value);
  } catch {
    // No xclip/display: OSC 52 is the remaining path.
  }
  return true;
}

export function sortBubblesByAt(items) {
  return (Array.isArray(items) ? items.slice() : [])
    .sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));
}

/**
 * Completed dialogue bubbles plus in-progress turns, in one timestamp order.
 * A streaming reply keeps its turn's timestamp instead of being pinned below
 * every completed bubble, so a later user message does not appear above an
 * earlier in-progress reply.
 */
export function transcriptOrder(items) {
  const list = Array.isArray(items) ? items : [];
  return sortBubblesByAt(list.filter((b) => {
    if (!b) return false;
    if (b.done) return Boolean(b.text || hasToolPart(b) || hasDiffPart(b));
    return true;
  }));
}

export function Bubble({ b, displayText, t, bubbleWidth, bodyWidth, bots, cwd, tick, registerClickArea, onCopy, copyText, hitOffset = 0 }) {
  const user = b.speaker === 'You';
  const machine = b.machine === true;
  const copyRef = React.useRef(null);
  const copyKey = `copy:${b.id}`;
  const clipboardText = copyText == null ? String(b.text || '') : String(copyText);

  React.useEffect(() => {
    if (!registerClickArea) return undefined;
    const node = copyRef.current;
    if (!node) { registerClickArea(copyKey, null); return undefined; }
    const box = measureElement(node);
    if (!box.width || !box.height) { registerClickArea(copyKey, null); return undefined; }
    registerClickArea(copyKey, {
      kind: 'copy',
      left: box.x,
      top: box.y + Number(hitOffset || 0),
      width: box.width,
      height: box.height,
      onCopy: () => onCopy(clipboardText),
    });
    return () => registerClickArea(copyKey, null);
  }, [registerClickArea, copyKey, onCopy, clipboardText, hitOffset]);
  const parts = Array.isArray(b.parts) && b.parts.length
    ? b.parts
    : [{ kind: 'text', text: displayText == null ? b.text : displayText }];
  const hasDiff = parts.some((part) => part.kind === 'diff');
  const lastTextIndex = parts.reduce((idx, part, i) => (part.kind === 'text' ? i : idx), -1);
  const dots = b.done ? '' : '.'.repeat(1 + (tick % 3));
  const bubbleText = displayText == null ? (b.text || '') : displayText;
  const ambient = isAmbientMachine(b);
  const stamp = formatBubbleStamp(b.at);

  // System chatter gets its own full-width centred row: no bubble frame, no
  // speaker label. Anything a profile actually says or does keeps a bubble.
  if (ambient) {
    const rows = machineRowLines(b.done ? bubbleText : `${bubbleText}${dots}`, bodyWidth);
    const tagLine = [b.tag, stamp].filter(Boolean).join(' · ');
    return h(Box, {
      width: bodyWidth,
      flexShrink: 0,
      flexDirection: 'column',
      marginTop: 1,
      alignItems: 'center',
    },
      tagLine ? h(Text, { color: t.muted, dimColor: true, wrap: 'truncate-end' }, tagLine) : null,
      rows.map((line, i) => h(Text, {
        key: `machine-${i}`,
        color: 'gray',
        dimColor: true,
        wrap: 'truncate-end',
      }, line)));
  }

  const align = bubbleAlignment(b);

  const borderColor = user ? t.accent : (b.borderColor || t.border);
  const edgeColor = machine ? 'gray' : borderColor;
  const topRule = `┏${'━'.repeat(Math.max(0, bubbleWidth - 2))}┓`;
  const bottomRule = `┗${'━'.repeat(Math.max(0, bubbleWidth - 2))}┛`;

  return h(Box, {
    width: bodyWidth,
    flexShrink: 0,
    justifyContent: align,
    marginTop: 1,
  },
    h(Box, {
      width: bubbleWidth,
      flexShrink: 0,
      flexDirection: 'column',
    },
      h(Text, { color: edgeColor, dimColor: machine }, topRule),
      h(Box, { flexDirection: 'column', paddingX: 1 },
        h(Box, {
          flexDirection: 'row',
          width: Math.max(10, bubbleWidth - 2),
          justifyContent: 'space-between',
        },
          h(Box, { flexGrow: 1, flexShrink: 1 },
            user
              ? h(Text, { color: t.muted, dimColor: true, wrap: 'truncate-end' },
                `You${stamp ? ` · ${stamp}` : ''}`)
              : machine
                ? (stamp ? h(Text, { color: t.muted, dimColor: true, wrap: 'truncate-end' }, stamp) : null)
                : h(Text, { color: t.label, bold: true, wrap: 'truncate-end' },
                  `${b.icon ? `${b.icon}  ` : ''}${t.toolPrefix} ${b.speaker}${b.interrupted ? '  · interrupted' : ''}${stamp ? ` · ${stamp}` : ''}`)),
          h(Box, { ref: copyRef, width: 2, flexShrink: 0, justifyContent: 'flex-end' },
            h(Text, { color: t.muted, dimColor: true }, '⧉'))),
        b.tag ? h(Text, { color: t.muted, dimColor: true, wrap: 'truncate-end' }, b.tag) : null,
        parts.map((part, i) => {
          if (part.kind === 'reasoning') {
            const reasoning = trimTrailingSpaces(part.text);
            if (!reasoning) return null;
            return h(Text, {
              key: `reasoning-${i}`,
              color: t.muted,
              dimColor: true,
              wrap: 'wrap',
            }, `💭 ${reasoning}`);
          }
          if (part.kind === 'tool') {
            return renderToolPart(part, t, i, { cwd, width: Math.max(20, bubbleWidth - 4) });
          }
          if (part.kind === 'diff') return renderDiffPart(part.text, t, i, '', cwd);
          const rawText = displayText != null && i === lastTextIndex ? displayText : part.text;
          const text = trimTrailingSpaces(rawText);
          if (displayText != null && hasDiff && i !== lastTextIndex) return null;
          if (!text) {
            return hasDiff ? null : h(Text, {
              key: `part-${i}`,
              color: machine ? 'gray' : (user ? t.label : t.text),
              wrap: 'wrap',
              dimColor: true,
            }, dots);
          }
          return h(Text, {
            key: `part-${i}`,
            color: machine ? 'gray' : (user ? t.label : t.text),
            wrap: 'wrap',
            dimColor: machine || !String(part.text || '').trim(),
          }, machine ? text : renderMentions(text, `part-${i}`));
        })),
      h(Text, { color: edgeColor, dimColor: machine }, bottomRule)));
}

const MemoBubble = React.memo(Bubble);

export function isEnterKey(input, key) {
  // Composer submit treats any CR/LF in the chunk as Enter. The card must do
  // the same: some terminals deliver one read of CR+LF, or a digit key and its
  // CR/LF in one chunk, which is not key.return and is not a single CR or LF,
  // so the approval branch used to swallow it.
  if (key && (key.return || key.enter)) return true;
  const raw = String(input || '');
  return raw.length > 0 && /[\r\n]/.test(raw);
}

export function isEscapeKey(input, key) {
  if (key && key.escape) return true;
  return String(input || '') === '\u001b';
}

export function approvalAction(input, key, selected, choices) {
  if (isEscapeKey(input, key)) return { kind: 'choose', choice: 'deny' };

  const raw = String(input || '');
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 1 && n <= choices.length) {
    return { kind: 'choose', choice: choices[n - 1] };
  }

  // A terminal can deliver several keys in one read. Count the arrow sequences
  // in the chunk so Down/Down/Enter selects the highlighted option rather than
  // the stale default. This is also why Enter must be handled after the moves.
  const ups = (raw.match(/\u001b\[A/g) || []).length;
  const downs = (raw.match(/\u001b\[B/g) || []).length;
  const move = downs - ups;

  if (isEnterKey(input, key)) {
    const index = Math.max(0, Math.min(selected + move, choices.length - 1));
    return { kind: 'choose', choice: choices[index] || 'deny' };
  }

  if (move !== 0) return { kind: 'move', delta: move };
  if (!key) return { kind: 'noop' };
  if (key.upArrow) return { kind: 'move', delta: -1 };
  if (key.downArrow) return { kind: 'move', delta: 1 };
  return { kind: 'noop' };
}

/** Numeric strings are accepted; missing, empty or non-numeric stays invalid. */
function coerceGeneration(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function approvalAnswer(entry, choice) {
  if (entry.server_request_id) {
    return { path: 'server', id: entry.server_request_id, result: { choice } };
  }
  const generation = coerceGeneration(entry.execution_generation);
  if (entry.source === 'event' && entry.prompt_id && generation !== null) {
    return {
      path: 'canonical',
      method: 'approval.respond',
      params: {
        session_id: entry.session_id,
        prompt_id: entry.prompt_id,
        execution_generation: generation,
        choice,
      },
    };
  }
  return {
    path: 'legacy',
    method: 'approval.respond',
    params: {
      session_id: entry.session_id,
      request_id: entry.request_id,
      choice,
    },
  };
}

const APPROVAL_LABELS = {
  once: 'Approve once',
  session: 'Approve for session',
  always: 'Always allow',
  deny: 'Deny',
};

const APPROVAL_CARD_CHROME_ROWS = 4;

export function approvalCommandLines(approval, columns, maxLines = 6) {
  const innerWidth = Math.max(20, Math.min(columns - 8, 100));
  const command = String(approval.command || approval.description || '');
  const wrapped = wrapDisplayLine(command, innerWidth);
  const limit = Math.max(0, Math.floor(maxLines));
  if (!limit) return [];
  if (wrapped.length <= limit) return wrapped.slice(0, limit);
  const shown = wrapped.slice(0, Math.max(0, limit - 1));
  const omitted = wrapped.length - shown.length;
  return [...shown, `… ${omitted} more line${omitted === 1 ? '' : 's'}`];
}

export function approvalCardRows(approval, columns, maxLines = 6) {
  const choices = approval.choices && approval.choices.length ? approval.choices : ['once', 'deny'];
  return APPROVAL_CARD_CHROME_ROWS + approvalCommandLines(approval, columns, maxLines).length + choices.length;
}

/**
 * Screen budget for an approval card.
 *
 * The card's visible box (its border rows, not the one-row top margin) is placed
 * so its center lands on the terminal's middle row. The transcript viewport
 * above it absorbs the freed rows, and a spacer below it keeps the composer,
 * status board and tab row on the last rows. When the terminal is too short for
 * that split, the card falls back to the bottom-of-transcript layout.
 */
export function approvalLayout({ rows, approvalRows, fixedChromeRows, menuRows = 0 }) {
  const bottomChromeRows = Math.max(0, fixedChromeRows - 2);
  const centeredCardStart = Math.floor((rows - approvalRows) / 2);
  const centeredViewport = Math.max(1, centeredCardStart - 3);
  const spaceAfterCenteredCard = approvalRows
    ? rows - (2 + centeredViewport + 1 + approvalRows + bottomChromeRows + menuRows)
    : 0;
  const centered = approvalRows > 0 && centeredCardStart >= 3 && spaceAfterCenteredCard >= 0;
  const viewportHeight = approvalRows
    ? (centered ? centeredViewport : Math.max(1, rows - (fixedChromeRows + approvalRows + menuRows + 1)))
    : Math.max(3, rows - (fixedChromeRows + menuRows));
  return {
    centered,
    viewportHeight,
    bottomSpacer: centered ? spaceAfterCenteredCard : 0,
    cardStart: centered ? centeredCardStart : null,
    cardCenter: centered ? centeredCardStart + approvalRows / 2 : null,
  };
}

export function ApprovalCard({ approval, selected, t, columns, maxCommandRows = 6, registerClickArea, onChoose }) {
  const width = Math.max(20, Math.min(columns - 2, 120));
  const choices = approval.choices && approval.choices.length ? approval.choices : ['once', 'deny'];
  const lines = approvalCommandLines(approval, columns, maxCommandRows);
  const sel = Math.max(0, Math.min(selected, choices.length - 1));
  const choicesRef = React.useRef(null);
  const choicesMetrics = useBoxMetrics(choicesRef);
  const areaKey = `approval:${approval.request_id}`;
  React.useEffect(() => {
    if (!registerClickArea || !onChoose) return;
    registerClickArea(areaKey, choicesMetrics.hasMeasured ? {
      kind: 'approval',
      left: choicesMetrics.left,
      top: choicesMetrics.top,
      width: choicesMetrics.width,
      height: Math.max(1, choicesMetrics.height),
      choices,
      requestId: approval.request_id,
      onChoose,
    } : null);
    return () => registerClickArea(areaKey, null);
  }, [registerClickArea, onChoose, areaKey, choicesMetrics.left, choicesMetrics.top, choicesMetrics.width, choicesMetrics.height, choicesMetrics.hasMeasured, choices.length, approval.request_id]);
  return h(Box, {
    width,
    flexShrink: 0,
    borderStyle: 'double',
    borderColor: t.warn,
    paddingX: 1,
    marginTop: 1,
    flexDirection: 'column',
  },
  h(Text, { color: t.warn, bold: true, wrap: 'wrap' },
    `⚠ Approval required · ${approval.bot.name}${approval.tool_name ? ` · ${toolTrailLabel(approval.tool_name)}` : ''}`),
  ...lines.map((line, i) => h(Text, {
    key: `approval-command-${i}`,
    color: t.text,
    wrap: 'wrap',
  }, line || ' ')),
  h(Text, { color: t.muted, dimColor: true },
    `↑/↓ select · Enter confirm · 1-${choices.length} pick · Esc deny`),
  h(Box, { ref: choicesRef, flexDirection: 'column' },
    ...choices.map((choice, i) => h(Text, {
      key: `approval-choice-${i}`,
      color: i === sel ? t.primary : t.text,
      bold: i === sel,
      backgroundColor: i === sel ? t.completionCurrentBg : undefined,
      wrap: 'truncate-end',
    }, `${i === sel ? '▸ ' : '  '}${i + 1}. ${APPROVAL_LABELS[choice] || choice}`))));
}

function ctxBar(pct, w = 10) {
  const p = Math.max(0, Math.min(100, Number(pct) || 0));
  const filled = Math.round((p / 100) * w);
  return '█'.repeat(filled) + '░'.repeat(w - filled);
}

function ctxBarColor(pct, t) {
  if (pct == null) return t.muted;
  if (pct >= 95) return t.error;
  if (pct > 80) return t.error;
  if (pct >= 50) return t.warn;
  return t.ok;
}

export function shortModelLabel(model) {
  return String(model || '')
    .split('/')
    .pop()
    .replace(/^claude[-_]/i, '')
    .replace(/^anthropic[-_]/i, '')
    .replace(/[-_]/g, ' ')
    .replace(/\b(\d+)\s+(\d+)\b/g, '$1.$2')
    .trim();
}

export function effortLabel(effort, wire) {
  const value = String(effort || '').trim().toLowerCase();
  const sent = String(wire || '').trim().toLowerCase();
  if (!value || value === 'medium' || value === 'normal' || value === 'default') return '';
  return sent && sent !== value ? `${value}→${sent}` : value;
}

export function statusModelLabel(runtime, modelHint = '') {
  const model = shortModelLabel((runtime && runtime.model) || modelHint || '');
  const effort = effortLabel(runtime && runtime.reasoning_effort, runtime && runtime.reasoning_effort_wire);
  const fast = runtime && runtime.fast ? 'fast' : '';
  return [model || '—', effort, fast].filter(Boolean).join(' ');
}

export function statusActivity(status, { hasApproval = false, unreadCount = 0, tick = 0, t = {} } = {}) {
  const spinner = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧'][tick % 8];
  const raw = String(status || '');
  if (hasApproval) return { glyph: '!', label: 'approval', color: '#2ecc71' };
  if (raw === 'error') return { glyph: '●', label: 'error', color: t.error || '#ff5555' };
  if (unreadCount > 0) return { glyph: '●', label: 'unread', color: '#5aa9ff' };
  if (raw.startsWith('queued')) return { glyph: spinner, label: 'queued', color: '#2ecc71' };
  if (raw === 'not-ready' || raw === 'offline') {
    return { glyph: '○', label: raw === 'offline' ? 'offline' : 'asleep', color: 'gray' };
  }
  if (raw === 'connecting') return { glyph: connectingOrbGlyph(tick), label: 'connecting', color: t.primary || '#FFD700' };
  if (raw !== 'ready') {
    return { glyph: '●', label: raw.replace(/…$/, ''), color: t.primary || '#FFD700' };
  }
  return { glyph: '●', label: 'ready', color: t.muted };
}

function formatElapsed(ms) {
  const sec = Math.max(0, Math.floor(Number(ms) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${sec % 60}s`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m`;
}

function shortPath(path) {
  const value = String(path || '').trim();
  if (!value) return '';
  const parts = value.split('/').filter(Boolean);
  return parts.length > 1 ? `…/${parts[parts.length - 1]}` : value;
}

/**
 * Stock-Hermes data row: the focused profile's live model, context occupancy,
 * token totals, latency/throughput, cache hit, compressions, subagents and
 * session title, with the same progressive tail-drop rule the Ink status bar
 * uses. Absent gateway figures are omitted, never shown as fabricated zeros.
 */
export function StatusDataRow({
  runtime,
  status,
  live,
  t,
  columns,
  tool,
  unreadCount,
  thinking,
  queuedCount,
  capacityInfo,
  modelHint,
  hasApproval,
  focused,
  tick,
}) {
  const u = (runtime && runtime.usage) || {};
  const max = Number(u.context_max) || 0;
  const used = Number(u.context_used) || 0;
  const total = Number(u.total) || 0;
  const pct = typeof u.context_percent === 'number'
    ? Math.max(0, Math.min(100, Math.round(u.context_percent)))
    : (max ? Math.max(0, Math.min(100, Math.round((used / max) * 100))) : null);
  const estimated = u.context_estimated ? '~' : '';
  const contextLabel = max
    ? `${estimated}${compactNumber(used)}/${compactNumber(max)}`
    : total
      ? `${compactNumber(total)} tok`
      : '';
  const bar = max && pct !== null ? ctxBar(pct) : '';
  const pctText = pct !== null ? `${estimated}${pct}%` : '';
  const barColor = ctxBarColor(pct, t);
  const model = shortModelLabel((runtime && runtime.model) || modelHint || '');
  const effort = effortLabel(runtime && runtime.reasoning_effort, runtime && runtime.reasoning_effort_wire);
  const modelLabelText = [model || '—', effort, runtime && runtime.fast ? 'fast' : ''].filter(Boolean).join(' ');
  const activity = statusActivity(status, { hasApproval, unreadCount, tick, t });

  const chunks = [];
  chunks.push({ key: 'lead', prefix: '', text: '─ ', color: t.border });
  chunks.push({ key: 'state', prefix: '', text: `${activity.glyph} ${activity.label}`, color: activity.color });
  chunks.push({ key: 'model', prefix: ' │ ', text: modelLabelText, color: t.muted });
  if (contextLabel) chunks.push({ key: 'ctx', prefix: ' │ ', text: contextLabel, color: t.muted });

  const tail = [];
  const addTail = (key, text, color, dim = false) => tail.push({ key, prefix: ' │ ', text, color, dim });
  if (bar) addTail('bar', `[${bar}] ${pctText}`, barColor);
  const busy = status !== 'ready' && status !== 'not-ready' && status !== 'offline' && status !== 'error';
  const elapsedSince = busy && live && live.startedAt ? Date.now() - live.startedAt
    : (runtime && runtime.started_at ? Date.now() - Number(runtime.started_at) * 1000 : 0);
  if (elapsedSince > 0) addTail('duration', `◷ ${formatElapsed(elapsedSince)}`, t.muted);
  if (typeof u.compressions === 'number' && u.compressions > 0) {
    addTail('compressions', `cmp ${u.compressions}`, u.compressions >= 10 ? t.error : u.compressions >= 5 ? t.warn : t.muted);
  }
  if (typeof u.cache_hit_pct === 'number') {
    addTail('cache', `◎ ${u.cache_hit_pct}%`, u.cache_hit_pct >= 70 ? t.ok : u.cache_hit_pct >= 40 ? t.warn : t.muted);
  }
  if (typeof u.avg_latency_s === 'number') addTail('latency', `◷ ${u.avg_latency_s.toFixed(1)}s`, t.muted);
  const tpsValue = typeof u.avg_tps === 'number' && u.avg_tps > 0
    ? u.avg_tps
    : (live && typeof live.tps === 'number' ? live.tps : 0);
  if (tpsValue > 0) addTail('tps', `↑ ${Math.round(tpsValue)} t/s`, t.muted);
  if (typeof u.active_subagents === 'number' && u.active_subagents > 0) {
    addTail('subagents', `⛓ ${u.active_subagents}`, t.muted);
  }
  if (total > 0) addTail('total', `Σ ${compactNumber(total)} tok`, t.muted);
  if (capacityInfo && capacityInfo.max) {
    addTail('capacity', `cap ${capacityInfo.max}/${capacityInfo.slots}${capacityInfo.mode === 'serial' ? ' serial' : ''}`, t.muted);
  }
  if (typeof u.dev_credits_spent_micros === 'number') {
    addTail('credits', `Δ ${(u.dev_credits_spent_micros / 10000).toFixed(1)}¢`, t.accent);
  }
  if (thinking) addTail('thinking', '◇ Thinking…', t.muted);
  if (tool) addTail('tool', activeToolLabel(tool, Date.now()), t.tool || t.accent);
  if (queuedCount > 0) addTail('queued', `⏸ ${queuedCount} queued`, t.muted);
  if (focused) addTail('focus', '◉ focus', t.warn);

  const title = runtime && runtime.title && !String(runtime.title).startsWith('Group: ')
    ? String(runtime.title)
    : '';
  const rightLabel = title
    ? fitText(title, 24)
    : [shortPath(runtime && runtime.cwd), runtime && runtime.branch ? `⎇ ${runtime.branch}` : ''].filter(Boolean).join(' ');
  const rightWidth = rightLabel ? Math.max(6, Math.min(30, stringWidth(rightLabel) + 2)) : 0;
  const leftWidth = Math.max(20, columns - (rightWidth ? rightWidth + 3 : 0));

  const essentialsWidth = chunks.reduce((sum, c) => sum + stringWidth(c.prefix) + stringWidth(c.text), 0);
  let budget = leftWidth - essentialsWidth;
  const fitted = [];
  for (const item of tail) {
    const w = stringWidth(' │ ') + stringWidth(item.text);
    if (budget < w) break;
    budget -= w;
    fitted.push(item);
  }

  const left = h(Box, { flexDirection: 'row', width: leftWidth, flexShrink: 1, overflow: 'hidden' },
    ...chunks.flatMap((c) => [
      c.prefix ? h(Text, { key: `${c.key}-sep`, color: t.border }, c.prefix) : null,
      h(Text, { key: c.key, color: c.color, wrap: 'truncate-end' }, c.text),
    ]),
    ...fitted.flatMap((c) => [
      h(Text, { key: `${c.key}-sep`, color: t.border }, c.prefix),
      h(Text, { key: c.key, color: c.color, dimColor: c.dim, wrap: 'truncate-end' }, c.text),
    ]));

  return h(Box, { height: 1, width: columns, flexShrink: 0, flexDirection: 'row' },
    left,
    rightLabel ? h(Text, { key: 'status-sep', color: t.border }, ' ─ ') : null,
    rightLabel ? h(Box, { width: rightWidth, flexShrink: 0 },
      h(Text, { color: title ? t.accent : t.label, bold: !!title, wrap: 'truncate-end' }, rightLabel)) : null);
}

function compactNumber(n) {
  const v = Number(n) || 0;
  if (v >= 999950) return `${(v / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (v >= 999.5) return `${(v / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
  return String(Math.round(v));
}

/**
 * Set a notice that clears itself after a short delay, but only if no newer
 * notice replaced it. Used for approval acknowledgements and mode toggles.
 */
export function useTransientNotice(setNotice, defaultMs = 3000) {
  const timerRef = React.useRef(null);
  React.useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);
  return React.useCallback((text, ms = defaultMs) => {
    setNotice(text);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      setNotice((current) => (current === text ? '' : current));
    }, ms);
  }, [setNotice, defaultMs]);
}

function useHostedRoom(viewRef, getActiveProfiles = null) {
  const [bubbles, setBubbles] = React.useState(() => loadRoomState());
  const bubblesRef = React.useRef(bubbles);
  const setLog = React.useCallback((updater) => {
    const next = typeof updater === 'function' ? updater(bubblesRef.current) : updater;
    const trimmed = next.length > MAX_STATE_MESSAGES ? next.slice(-MAX_STATE_MESSAGES) : next;
    bubblesRef.current = trimmed;
    setBubbles(trimmed);
  }, []);

  const [statuses, setStatuses] = React.useState({});
  const [notice, setNotice] = React.useState('');
  const flashNotice = useTransientNotice(setNotice);
  const [tick, setTick] = React.useState(0);
  const [online, setOnline] = React.useState(false);
  const [bootPhase, setBootPhase] = React.useState('ticket');
  const [approvals, setApprovals] = React.useState([]);
  const [runtimes, setRuntimes] = React.useState({});
  const [liveMetrics, setLiveMetrics] = React.useState({});
  const [unread, setUnread] = React.useState({});
  const [skillsRevision, setSkillsRevision] = React.useState(0);
  const [roster, setRoster] = React.useState([]);
  const [theme, setTheme] = React.useState(null);
  const [tools, setTools] = React.useState({});
  const [thinking, setThinking] = React.useState({});
  const [focusName, setFocusName] = React.useState('');
  const [capacity, setCapacity] = React.useState({ mode: 'serial', slots: 1, ctx: 0 });
  const gatesRef = React.useRef(new Map());

  const membersRef = React.useRef(new Map());
  const profilesRef = React.useRef([]);
  const botsRef = React.useRef([]);
  const rosterRef = React.useRef([]);
  const clientRef = React.useRef(null);
  const wsRef = React.useRef(null);
  const timerRef = React.useRef(null);
  const skinRef = React.useRef({});
  const defaultAgentRef = React.useRef('');
  const themeRef = React.useRef(null);
  const seenRef = React.useRef(new Set());
  const bootAtRef = React.useRef(Date.now());
  const boundedRef = React.useRef(null);
  const approvalsRef = React.useRef([]);
  approvalsRef.current = approvals;
  const statusesRef = React.useRef({});
  statusesRef.current = statuses;
  const focusNameRef = React.useRef('');
  focusNameRef.current = focusName;
  const deadRef = React.useRef(false);
  const presenceRef = React.useRef({ awake: {}, holdUntil: {} });
  const cronSeenRef = React.useRef(new Set());
  const feedRef = React.useRef(null);

  const normCron = React.useCallback((text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 400), []);

  const syncPresence = React.useCallback(() => {
    const presence = presenceRef.current;
    const rows = rosterRef.current;
    setRoster((prev) => {
      const next = prev.map((r) => ({ ...r, connected: isAwake(presence, r.profile) }));
      rosterRef.current = next;
      return next;
    });
    setStatuses((prev) => {
      const next = { ...prev };
      for (const row of rows) {
        if (!isAwake(presence, row.profile)) next[row.name] = 'not-ready';
        else if (next[row.name] === 'not-ready') next[row.name] = 'ready';
      }
      return next;
    });
  }, []);

  const markAwake = React.useCallback((profile, { holdMs = 0 } = {}) => {
    if (!profile) return;
    const presence = presenceRef.current;
    const already = isAwake(presence, profile);
    const oldHold = presence.holdUntil[profile] || 0;
    if (already && holdMs === 0 && oldHold === 0) return;
    wakePresence(presence, profile, { holdMs });
    syncPresence();
  }, [syncPresence]);

  React.useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);

  React.useEffect(() => {
    const t = setTimeout(() => saveRoomState(bubblesRef.current), 1000);
    return () => clearTimeout(t);
  }, [bubbles]);

  // Hold-expiry sweep: a cron-woken member goes back to sleep once its hold
  // elapses and it is not focused, busy, or holding an approval.
  React.useEffect(() => {
    const timer = setInterval(() => {
      const locked = new Set();
      const focused = rosterRef.current.find((r) => r.name === focusNameRef.current);
      if (focused) locked.add(focused.profile);
      for (const bot of botsRef.current) {
        if (bot.primary) locked.add(bot.profile);
        if (approvalsRef.current.some((a) => a && a.bot && a.bot.name === bot.name)) locked.add(bot.profile);
        const st = String(statusesRef.current[bot.name] || '');
        if (st.startsWith('streaming') || st.startsWith('waiting') || st.startsWith('queued')) locked.add(bot.profile);
      }
      const slept = expireSleep(presenceRef.current, { lockedProfiles: [...locked] });
      if (slept.length) syncPresence();
    }, 15000);
    return () => clearInterval(timer);
  }, [syncPresence]);

  React.useEffect(() => () => {
    deadRef.current = true;
    if (timerRef.current) clearInterval(timerRef.current);
    try { wsRef.current?.close(); } catch {}
  }, []);

  const memberFor = React.useCallback((memberId) => membersRef.current.get(memberId) || null, []);

  const machineBubble = React.useCallback((text, eventId, at) => ({
    id: `ev-${eventId}`,
    speaker: '',
    color: 'gray',
    text: String(text),
    done: true,
    at: at || Date.now(),
    role: 'bot',
    icon: '',
    auto: true,
    machine: true,
    parts: [{ kind: 'text', text: String(text) }],
    asksPeer: false,
  }), []);

  const mentionsAny = React.useCallback((text, selfName) => {
    const raw = String(text);
    for (const m of membersRef.current.values()) {
      if (m.name === selfName) continue;
      const short = m.name.split(' · ')[0];
      if (new RegExp(`@(${escapeRe(short)}|${escapeRe(m.profile)})\\b`, 'i').test(raw)) return true;
    }
    return false;
  }, []);

  const applyEvents = React.useCallback((events) => {
    const ops = [];
    const statusPatch = {};
    const thinkPatch = {};
    const appendBubble = (bubble) => ops.push({ kind: 'append', bubble });
    for (const ev of events) {
      if (!ev || !ev.event_id || seenRef.current.has(ev.event_id)) continue;
      seenRef.current.add(ev.event_id);
      const at = ev.created_at ? ev.created_at * 1000 : Date.now();
      const payload = ev.payload || {};
      if (ev.kind === 'message.user') {
        const text = String(payload.text || '');
        const actor = ev.actor || {};
        const actorId = String(actor.id || '');
        const scheduled = actor.kind === 'user'
          && (actorId.startsWith('cron:') || actorId.startsWith('cron-notice:'));
        if (scheduled) {
          // A gateway-delivered cron post: a scheduler-authored message.user.
          // Render it as a machine row with the job tag, and remember the text so
          // the state.db feed does not mirror the same report twice.
          const job = String(actor.display_name || actorId.replace(/^cron(-notice)?:/, ''));
          const key = normCron(text);
          if (!cronSeenRef.current.has(key)) {
            cronSeenRef.current.add(key);
            appendBubble(machineBubble(`⚙ cron · ${job} · ${text}`, ev.event_id, at));
          }
          continue;
        }
        const targets = Array.isArray(payload.targets)
          ? payload.targets.filter((p) => typeof p === 'string' && p)
          : resolveUserTargets(text, [...membersRef.current.values()]);
        // Only new messages wake cold members; replaying the log must not.
        if (at > bootAtRef.current) {
          for (const m of membersRef.current.values()) {
            if (targets.includes(m.name)) markAwake(m.profile);
          }
        }
        appendBubble({
          id: `ev-${ev.event_id}`, speaker: 'You', color: 'gray', text,
          done: true, at, role: 'user', targets, queued: false,
        });
        continue;
      }
      if (ev.kind === 'message.member') {
        const m = memberFor(payload.member_id);
        if (!m) continue;
        const text = String(payload.text || '');
        const parts = Array.isArray(payload.parts) ? payload.parts : null;
        const structured = parts && parts.length;
        if (!text.trim() && !structured && payload.passed !== true) continue;
        const finalPayload = {
          ...payload,
          text,
          parts: structured ? parts : (text ? [{ kind: 'text', text }] : []),
        };
        if (payload.turn_id) {
          ops.push({ kind: 'finalize', turnId: payload.turn_id, member: m, at, payload: finalPayload });
        } else {
          appendBubble({
            id: `ev-${ev.event_id}`, speaker: m.name, color: m.color, borderColor: m.borderColor,
            text: payload.passed ? '(pass)' : text, done: true, at, role: 'bot', icon: m.icon,
            parts: finalPayload.parts, asksPeer: payload.asks_peer === true || mentionsAny(text, m.name),
            peerTargets: Array.isArray(payload.peer_targets) ? payload.peer_targets : [],
            peerNames: Array.isArray(payload.peer_names) ? payload.peer_names : [],
            interrupted: payload.interrupted === true,
            passed: payload.passed === true,
            auto: false,
          });
        }
        statusPatch[m.name] = 'streaming…';
        thinkPatch[m.name] = true;
        if (at > bootAtRef.current) {
          markAwake(m.profile);
          if (viewRef.current !== m.name && payload.passed !== true) {
            setUnread((prev) => ({ ...prev, [m.name]: (prev[m.name] || 0) + 1 }));
          }
        }
        continue;
      }
      if (ev.kind === 'review.summary') {
        const m = memberFor(payload.member_id);
        const text = String(payload.text || '').trim();
        if (!text) continue;
        appendBubble({
          id: `ev-${ev.event_id}`,
          speaker: m ? m.name : '',
          color: 'gray',
          text,
          done: true,
          at,
          role: 'bot',
          icon: '',
          auto: true,
          machine: true,
          parts: [{ kind: 'text', text }],
          asksPeer: false,
          tag: 'review',
        });
        if (m) {
          if (at > bootAtRef.current) {
            markAwake(m.profile);
            if (viewRef.current !== m.name) {
              setUnread((prev) => ({ ...prev, [m.name]: (prev[m.name] || 0) + 1 }));
            }
          }
        }
        continue;
      }
      if (ev.kind === 'skills.changed') {
        setSkillsRevision((n) => n + 1);
        continue;
      }
      if (ev.kind === 'command.output') {
        const m = memberFor(payload.member_id);
        if (!m) continue;
        const text = String(payload.output || '').trim();
        const command = String(payload.command || '').trim();
        const tag = `⚡ /${command.split(/\s+/)[0] || 'command'}`;
        appendBubble({
          ...machineBubble(text || `✓ /${command} done`, ev.event_id, at),
          speaker: m.name,
          tag,
        });
        continue;
      }
      if (ev.kind === 'turn.stream') {
        const m = memberFor(payload.member_id);
        if (!m || payload.turn_id == null || !payload.type) continue;
        ops.push({
          kind: 'stream', turnId: payload.turn_id, member: m, at,
          type: payload.type, payload: payload.payload || payload,
        });
        statusPatch[m.name] = 'streaming…';
        thinkPatch[m.name] = true;
        if (at > bootAtRef.current) markAwake(m.profile);
        continue;
      }
      if (ev.kind === 'turn.started') {
        const m = memberFor(payload.member_id);
        if (m) {
          statusPatch[m.name] = 'streaming…';
          thinkPatch[m.name] = true;
          if (at > bootAtRef.current) markAwake(m.profile);
        }
        continue;
      }
      if (ev.kind === 'turn.settled') {
        const m = memberFor(payload.member_id);
        if (m) {
          statusPatch[m.name] = payload.status === 'queued' ? 'queued…' : 'ready';
          thinkPatch[m.name] = false;
        }
        continue;
      }
      if (ev.kind === 'turn.failed') {
        const m = memberFor(payload.member_id);
        appendBubble(machineBubble(`⚠ ${m ? m.name : 'member'}: ${payload.error || 'turn failed'}`, ev.event_id, at));
        if (m) { statusPatch[m.name] = 'error'; thinkPatch[m.name] = false; }
        continue;
      }
      if (ev.kind === 'turn.cancelled') {
        const m = memberFor(payload.member_id);
        appendBubble(machineBubble(`⏹ ${m ? m.name : 'member'}: cancelled — ${payload.reason || 'stopped'}`, ev.event_id, at));
        if (m) { statusPatch[m.name] = 'ready'; thinkPatch[m.name] = false; }
        continue;
      }
      if (ev.kind === 'turn.deferred') {
        const m = memberFor(payload.member_id);
        appendBubble(machineBubble(`⏸ ${m ? m.name : 'member'}: deferred — ${payload.reason || 'waiting'}`, ev.event_id, at));
        if (m) { statusPatch[m.name] = 'ready'; thinkPatch[m.name] = false; }
        continue;
      }
      if (ev.kind === 'room.activity') {
        const status = String(payload.status || '');
        if (status === 'bounded') {
          boundedRef.current = payload.discussion_event_id || null;
          appendBubble(machineBubble(`⏸ room paused after ${payload.reason_code || 'the reply budget'} — /continue to resume`, ev.event_id, at));
        }
        continue;
      }
      if (ev.kind === 'member.unavailable') {
        const detail = payload.error || 'members could not be woken';
        const code = payload.reason_code ? ` (${payload.reason_code})` : '';
        appendBubble(machineBubble(`⚠ ${detail}${code}`, ev.event_id, at));
        continue;
      }
      if (ev.kind === 'room.stop_requested') {
        appendBubble(machineBubble('⏹ stop requested', ev.event_id, at));
      }
    }
    if (ops.length) {
      setLog((prev) => ops.reduce((log, op) => {
        if (op.kind === 'append') {
          if (log.some((b) => b.id === op.bubble.id)) return log;
          return [...log, op.bubble];
        }
        if (op.kind === 'stream') return applyTurnStream(log, op);
        if (op.kind === 'finalize') return finalizeTurnBubble(log, op);
        return log;
      }, prev));
    }
    if (Object.keys(statusPatch).length) {
      setStatuses((prev) => ({ ...prev, ...statusPatch }));
    }
    if (Object.keys(thinkPatch).length) {
      setThinking((prev) => ({ ...prev, ...thinkPatch }));
    }
  }, [memberFor, machineBubble, mentionsAny, setLog, viewRef, markAwake, normCron]);

  const applyState = React.useCallback((state) => {
    if (!state || !state.driver_status) return;
    const driver = state.driver_status;
    const activity = Array.isArray(driver.member_activity) ? driver.member_activity : [];
    const nextStatuses = {};
    const nextThinking = {};
    const nextTools = {};
    const nextMetrics = {};
    for (const row of activity) {
      const m = memberFor(row.member_id);
      if (!m) continue;
      const rowStatus = String(row.status || 'running');
      if (rowStatus === 'queued') {
        nextStatuses[m.name] = 'queued…';
        nextThinking[m.name] = false;
      } else if (rowStatus === 'stopping') {
        nextStatuses[m.name] = 'stopping…';
        nextThinking[m.name] = false;
      } else {
        nextStatuses[m.name] = 'streaming…';
        nextThinking[m.name] = true;
      }
      markAwake(m.profile);
      if (row.tool) nextTools[m.name] = { name: row.tool, started_at: (row.progress_at || Date.now() / 1000) * 1000 };
      nextMetrics[m.name] = { startedAt: (row.started_at || Date.now() / 1000) * 1000, chars: 0, tps: 0 };
    }
    for (const b of botsRef.current) {
      if (nextStatuses[b.name]) continue;
      nextStatuses[b.name] = isAwake(presenceRef.current, b.profile) ? 'ready' : 'not-ready';
    }
    setStatuses(nextStatuses);
    setThinking(nextThinking);
    setTools(nextTools);
    setLiveMetrics(nextMetrics);

    if (state.runtime_by_profile && typeof state.runtime_by_profile === 'object') {
      setRuntimes((prev) => {
        const next = { ...prev };
        for (const b of botsRef.current) {
          const info = state.runtime_by_profile[b.profile];
          if (!info) continue;
          const current = next[b.name] || {};
          const merged = { ...current, ...info };
          if (info.usage && typeof info.usage === 'object') {
            merged.usage = { ...(current.usage || {}), ...info.usage };
          }
          next[b.name] = merged;
        }
        return next;
      });
    }

    const actions = Array.isArray(driver.pending_actions) ? driver.pending_actions : [];
    const cards = actions.filter((a) => a && a.kind === 'approval' && a.request_id).map((a) => {
      const m = memberFor(a.member_id);
      const info = a.approval || {};
      if (m) markAwake(m.profile);
      return {
        request_id: a.request_id,
        bot: { name: m ? m.name : String(a.member_id || 'member') },
        tool_name: info.tool_name || info.tool || '',
        command: info.command || info.description || '',
        choices: Array.isArray(info.choices) && info.choices.length ? info.choices : ['once', 'deny'],
        action: a,
      };
    });
    setApprovals(cards);
  }, [memberFor, markAwake]);

  const rosterKey = roster.map((r) => r.profile).join('|');

  const addFeedBubble = React.useCallback((bubble) => {
    setLog((prev) => (prev.some((b) => b.id === bubble.id) ? prev : [...prev, bubble]));
  }, [setLog]);

  const markFeedUnread = React.useCallback((name) => {
    if (!name || viewRef.current === name) return;
    setUnread((prev) => ({ ...prev, [name]: (prev[name] || 0) + 1 }));
  }, [viewRef, setUnread]);

  // Restore the profile-side layers the hosted room does not carry: public Bot
  // Chat speech, cron reports, and background-process / delegation notifications.
  React.useEffect(() => {
    if (!rosterKey) return;
    const feed = startProfileFeed({
      roster,
      addBubble: addFeedBubble,
      markUnread: markFeedUnread,
      onError: (profile, err) => setNotice(`${profile}: profile feed — ${err.message}`),
      statePath: PROFILE_FEED_STATE_PATH,
      intervalMs: PROFILE_FEED_MS,
      activeProfiles: getActiveProfiles,
      shouldAdd: (bubble) => {
        if (!bubble.tag || !bubble.tag.startsWith('⚙ cron')) return true;
        const key = normCron(bubble.text);
        if (cronSeenRef.current.has(key)) return false;
        cronSeenRef.current.add(key);
        const row = rosterRef.current.find((r) => r.name === bubble.speaker);
        if (row) markAwake(row.profile);
        return true;
      },
    });
    feedRef.current = feed;
    return () => { feed.stop(); feedRef.current = null; };
  }, [rosterKey, addFeedBubble, markFeedUnread, setNotice, markAwake, normCron, getActiveProfiles]);

  // Due cron jobs wake their profile for the old hold window, then it sleeps again.
  React.useEffect(() => {
    if (!rosterKey) return;
    const profiles = rosterRef.current
      .filter((r) => !r.isDefault && r.home)
      .map((r) => ({ name: r.profile, home: r.home }));
    if (!profiles.length) return;
    const watcher = new CronWatcher({
      profiles,
      onWake: async (profile) => {
        markAwake(profile.name, { holdMs: DEFAULT_WATCH_HOLD_MS });
      },
      onError: (err) => setNotice(`cron watch: ${err.message}`),
    });
    watcher.start();
    return () => watcher.stop();
  }, [rosterKey, markAwake, setNotice]);

  const normalizeMentions = React.useCallback((text) => {
    let body = String(text);
    for (const m of membersRef.current.values()) {
      const short = m.name.split(' · ')[0];
      const rx = new RegExp(`@(${escapeRe(short)}|${escapeRe(m.profile)})\\b`, 'gi');
      body = body.replace(rx, `@${m.profile}`);
    }
    return body;
  }, []);

  const submit = React.useCallback(async (text, defaultTarget) => {
    const client = clientRef.current;
    if (!client) { setNotice('hosted room: not connected'); return false; }
    const trimmed = String(text || '').trim();
    if (!trimmed) return false;
    if (trimmed === '/stop') {
      try {
        await client.stop(newId('stop'));
        setNotice('stop requested');
        return true;
      } catch (e) {
        setNotice(`stop: ${e.message}`);
        return false;
      }
    }
    if (trimmed === '/continue') {
      if (!boundedRef.current) { setNotice('room is not paused'); return false; }
      try {
        await client.continueDiscussion(boundedRef.current);
        boundedRef.current = null;
        setNotice('continued');
        return true;
      } catch (e) {
        setNotice(`continue: ${e.message}`);
        return false;
      }
    }
    let body = normalizeMentions(trimmed);
    if (defaultTarget) {
      const target = [...membersRef.current.values()].find(
        (m) => m.name === defaultTarget || m.profile === defaultTarget);
      if (target && !new RegExp(`@${escapeRe(target.profile)}\\b`, 'i').test(body)) {
        body = `@${target.profile} ${body}`;
      }
    }
    try {
      const result = await client.send(body, {
        threadId: newId('thread'),
        eventId: newId('u'),
      });
      if (result && result.event) applyEvents([result.event]);
      return true;
    } catch (e) {
      setNotice(`send: ${e.message}`);
      return false;
    }
  }, [applyEvents, normalizeMentions]);

  const loadSkillCatalog = React.useCallback(async (profile) => {
    const client = clientRef.current;
    if (!client) throw new Error('hosted room: not connected');
    return client.slashCatalog(profile);
  }, []);

  const submitSkill = React.useCallback(async (profile, command, display) => {
    const client = clientRef.current;
    if (!client) { setNotice('hosted room: not connected'); return false; }
    try {
      const result = await client.submitSkill(profile, command, display);
      if (result && result.event) applyEvents([result.event]);
      if (result && result.skill) {
        setNotice(`skill loaded: ${result.skill.name || command}`);
      } else if (result && result.output) {
        setNotice(String(result.output).split('\n')[0].slice(0, 200));
      }
      return true;
    } catch (e) {
      setNotice(`skill: ${e.message}`);
      return false;
    }
  }, [applyEvents]);

  const redirectProfile = React.useCallback(async (profile, text, display) => {
    const client = clientRef.current;
    if (!client) { setNotice('hosted room: not connected'); return 'error'; }
    try {
      const result = await client.redirectMember(profile, text, display);
      if (result && result.event) applyEvents([result.event]);
      if (result && result.redirected) {
        setNotice(`interrupted and resumed: ${result.status}`);
        return 'redirected';
      }
      if (result && result.retry) {
        setNotice('redirect rejected; sending as the next turn');
        return 'retry';
      }
      if (result && result.status !== 'inactive') {
        setNotice(`redirect rejected: ${result.status}`);
        return 'rejected';
      }
      return 'inactive';
    } catch (e) {
      setNotice(`redirect: ${e.message}`);
      return 'error';
    }
  }, [applyEvents]);

  const interruptProfile = React.useCallback(async (profile) => {
    const client = clientRef.current;
    if (!client) { setNotice('hosted room: not connected'); return false; }
    try {
      const done = await client.interruptMember(profile);
      if (done) setNotice(`interrupted: ${profile}`);
      return done;
    } catch (e) {
      setNotice(`interrupt: ${e.message}`);
      return false;
    }
  }, []);

  const respond = React.useCallback(async (choice, target) => {
    const approval = target || approvalsRef.current[0];
    if (!approval) return;
    try {
      await clientRef.current.approve(approval.action, choice);
      // Optimistically remove the answered card; the poll confirms the same
      // state from PluginRoom shortly afterwards.
      const remaining = approvalsRef.current.filter((a) => a.request_id !== approval.request_id);
      approvalsRef.current = remaining;
      setApprovals(remaining);
      flashNotice(`approval ${choice}`);
    } catch (e) {
      flashNotice(`approval: ${e.message}`);
    }
  }, [flashNotice]);

  const clearUnread = React.useCallback((name) => {
    setUnread((prev) => {
      if (!prev[name]) return prev;
      const next = { ...prev };
      delete next[name];
      return next;
    });
  }, []);

  const setFocus = React.useCallback((name, wake = false) => {
    setFocusName(name);
    if (!wake) return;
    const row = rosterRef.current.find((r) => r.name === name || r.profile === name);
    if (row) markAwake(row.profile);
    setNotice(`focus: ${name}`);
  }, [markAwake]);

  const cycleFocus = React.useCallback((direction = 1) => {
    const names = rosterRef.current.map((r) => r.name);
    if (!names.length) return null;
    const current = focusNameRef.current || names[0];
    const index = names.indexOf(current);
    const next = names[((index < 0 ? 0 : index) + direction + names.length) % names.length];
    setFocusName(next);
    return rosterRef.current.find((r) => r.name === next) || null;
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    let unsubscribe = null;
    let reconnectTimer = null;
    let reconnectAttempt = 0;
    const onEvent = (params) => {
      try { clientRef.current?.handleEvent(params); } catch { /* a frame must not break the room */ }
    };
    const reconnect = async () => {
      if (cancelled) return;
      const raw = await connectRaw(DEFAULT_HOME, onEvent, undefined, handleClose, (phase) => {
        if (!cancelled) setBootPhase(phase);
      });
      if (cancelled) { try { raw.ws.close(); } catch {} return; }
      wsRef.current = raw.ws;
      if (clientRef.current) clientRef.current.rpc = raw.rpc;
      reconnectAttempt = 0;
      setOnline(true);
      setNotice('gateway reconnected');
    };
    const scheduleReconnect = () => {
      if (cancelled || reconnectTimer) return;
      if (!attemptAllowed(reconnectAttempt)) {
        setNotice('gateway offline; restart Stage after the gateway is back');
        return;
      }
      const delay = backoffDelay(reconnectAttempt);
      reconnectAttempt += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        reconnect().catch((err) => {
          if (cancelled) return;
          setNotice(`reconnect: ${err.message}`);
          scheduleReconnect();
        });
      }, delay);
    };
    const handleClose = (err) => {
      if (cancelled) return;
      setOnline(false);
      if (!clientRef.current) {
        setNotice(`gateway closed: ${err.message}`);
        return;
      }
      setNotice(`gateway closed: ${err.message}; reconnecting…`);
      scheduleReconnect();
    };
    (async () => {
      try {
        const raw = await connectRaw(DEFAULT_HOME, onEvent, undefined, handleClose, (phase) => {
          if (!cancelled) setBootPhase(phase);
        });
        if (cancelled) { try { raw.ws.close(); } catch {} return; }
        setBootPhase('roster');
        wsRef.current = raw.ws;
        skinRef.current = raw.skin || {};
        const palette = buildTheme(skinRef.current);
        themeRef.current = palette;
        setTheme(palette);
        defaultAgentRef.current = skinAgentName(skinRef.current);

        const profs = await raw.rpc('profiles.list', { include_sessions: false });
        const rows = Array.isArray(profs.profiles) ? profs.profiles : [];
        profilesRef.current = rows;

        let selected = PROFILE_FILTER ? rows.filter((p) => PROFILE_FILTER.has(p.name)) : rows;
        const defaultRow = rows.find((p) => p.is_default);
        if (defaultRow && !selected.some((p) => p.is_default)) selected = [defaultRow, ...selected];
        if (!selected.length) selected = rows.filter((p) => p.is_default);
        selected.sort((a, b) => {
          if (a.is_default !== b.is_default) return a.is_default ? -1 : 1;
          if (PROFILE_RANK) {
            const ra = PROFILE_RANK.get(a.name);
            const rb = PROFILE_RANK.get(b.name);
            return (ra === undefined ? 1e9 : ra) - (rb === undefined ? 1e9 : rb);
          }
          return 0;
        });

        const rosterEntries = selected.map((p) => ({
          profile: p.name,
          name: displayName(p, skinRef.current, defaultAgentRef.current),
          isDefault: !!p.is_default,
          icon: p.is_default ? profileIcon(p, skinRef.current) : '',
          connected: !!p.is_default,
          model: p.model || '',
          home: p.path || '',
        }));
        rosterRef.current = rosterEntries;
        setRoster(rosterEntries);

        const botEntries = rosterEntries.map((r) => ({
          name: r.name,
          profile: r.profile,
          color: palette.label,
          borderColor: palette.bubbleBorder || palette.border,
          icon: r.icon,
          primary: r.isDefault,
          modelHint: r.model,
          endpoint: '',
          offline: false,
          placeholder: false,
        }));
        botsRef.current = botEntries;

        const runtimesNext = {};
        const statusesNext = {};
        for (const bot of botEntries) {
          runtimesNext[bot.name] = { model: bot.modelHint };
          statusesNext[bot.name] = bot.primary ? 'ready' : 'not-ready';
        }
        setRuntimes(runtimesNext);
        setStatuses(statusesNext);

        const members = buildRoomMembers(selected, (p) => displayName(p, skinRef.current, defaultAgentRef.current));
        const client = new PluginRoom(raw.rpc, members);
        clientRef.current = client;
        const { room } = await client.ensureRoom(members);
        if (cancelled) return;

        const roomMembers = Array.isArray(room.members) ? room.members : members;
        const memberMap = new Map();
        for (const member of roomMembers) {
          const profile = profilesRef.current.find((p) => p.name === member.profile) || { name: member.profile };
          const name = displayName(profile, skinRef.current, defaultAgentRef.current);
          memberMap.set(member.member_id, {
            memberId: member.member_id,
            profile: member.profile,
            handle: member.handle,
            name,
            color: palette.label,
            borderColor: palette.bubbleBorder || palette.border,
            icon: profile.is_default ? profileIcon(profile, skinRef.current) : '',
          });
        }
        membersRef.current = memberMap;

        // Roster/bots follow the room's frozen member order, not the profiles list.
        const ordered = roomMembers.map((m) => memberMap.get(m.member_id)).filter(Boolean);
        const roomRoster = ordered.map((m) => {
          const profileRow = profilesRef.current.find((p) => p.name === m.profile) || {};
          return {
            profile: m.profile,
            name: m.name,
            isDefault: m.profile === defaultRow?.name,
            icon: m.icon,
            connected: m.profile === defaultRow?.name,
            model: profileRow.model || '',
            home: profileRow.path || '',
          };
        });
        const presence = initialPresence(roomRoster);
        presenceRef.current = presence;
        for (const row of roomRoster) row.connected = isAwake(presence, row.profile);
        rosterRef.current = roomRoster;
        setRoster(roomRoster);
        const presenceStatuses = {};
        for (const row of roomRoster) {
          presenceStatuses[row.name] = isAwake(presence, row.profile) ? 'ready' : 'not-ready';
        }
        setStatuses(presenceStatuses);
        const roomBots = roomRoster.map((r) => ({
          name: r.name, profile: r.profile,
          color: palette.label, borderColor: palette.bubbleBorder || palette.border,
          icon: r.icon, primary: r.isDefault, modelHint: r.model,
          home: r.home, endpoint: '',
          offline: false, placeholder: false,
        }));
        botsRef.current = roomBots;
        const runtimeNext = {};
        for (const b of roomBots) runtimeNext[b.name] = { model: b.modelHint };
        setRuntimes(runtimeNext);
        setFocusName(roomBots.find((b) => b.primary)?.name || roomBots[0]?.name || '');
        setOnline(true);
        setNotice((n) => (String(n).startsWith('hosted room:') ? '' : n));

        // Persisted transcript is local; drop bubbles from profiles that are not
        // seated in this room so an older room's speakers never leak into it.
        const seatedNames = new Set(roomRoster.map((r) => r.name));
        setLog((prev) => {
          const kept = prev.filter((b) =>
            b && (b.speaker === 'You' || b.speaker === '' || seatedNames.has(b.speaker)));
          return kept.length === prev.length ? prev : kept;
        });

        // Capacity: a plugin-local, profile-scoped broker probes each profile's own
        // endpoint inside that profile's home. Stage never reads config or credentials;
        // only slots/ctx and display metadata come back.
        (async () => {
          const gates = new Map();
          const modelUpdates = new Map();
          let minSlots = Infinity;
          let maxCtx = 0;
          for (const bot of roomBots) {
            const cap = await probeProfileCapacity(bot.home);
            const endpoint = normalizeEndpoint(cap.base_url || '');
            if (cap.model) modelUpdates.set(bot.profile, cap.model);
            if (!endpoint) {
              gates.set(`profile:${bot.profile}`, makeGate(1));
              minSlots = Math.min(minSlots, 1);
              continue;
            }
            bot.endpoint = endpoint;
            if (cap.model) bot.modelHint = cap.model;
            const slots = Math.max(1, Number(cap.slots) || 1);
            const gate = makeGate(slots, RESERVED_SLOTS);
            gate.endpoint = endpoint;
            gates.set(endpoint, gate);
            minSlots = Math.min(minSlots, slots);
            maxCtx = Math.max(maxCtx, Number(cap.ctx) || 0);
          }
          if (cancelled) return;
          gatesRef.current = gates;
          setCapacity({
            mode: roomMode(gates),
            slots: Number.isFinite(minSlots) ? minSlots : 1,
            ctx: maxCtx,
          });
          if (modelUpdates.size) {
            setRoster((prev) => {
              const next = prev.map((r) =>
                modelUpdates.has(r.profile) ? { ...r, model: modelUpdates.get(r.profile) } : r);
              rosterRef.current = next;
              return next;
            });
            setRuntimes((prev) => {
              const next = { ...prev };
              for (const bot of roomBots) {
                next[bot.name] = { ...(next[bot.name] || {}), model: bot.modelHint };
              }
              return next;
            });
          }
        })();

        client.seq = Math.max(0, (room.next_seq || 1) - 300);
        const poll = async () => {
          if (cancelled || deadRef.current) return;
          try {
            const { events, state } = await client.poll();
            if (cancelled) return;
            applyEvents(events);
            applyState(state);
          } catch (e) {
            if (!cancelled) setNotice(`room: ${e.message}`);
          }
        };
        await poll();
        // Event-driven: batch bursts of gateway frames into one poll per ~60 ms.
        // The slow poll is only a backstop.
        let pollTimer = null;
        unsubscribe = client.subscribe(() => {
          if (pollTimer) return;
          pollTimer = setTimeout(() => {
            pollTimer = null;
            void poll();
          }, 60);
        });
        timerRef.current = setInterval(poll, 15000);
      } catch (e) {
        if (!cancelled) {
          setOnline(false);
          setNotice(`hosted room: ${e.message}`);
        }
      }
    })();
    return () => {
      cancelled = true;
      deadRef.current = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (timerRef.current) clearInterval(timerRef.current);
      try { unsubscribe?.(); } catch {}
      try { wsRef.current?.close(); } catch {}
    };
  }, [applyEvents, applyState]);

  // Keep the focused profile's data row live. The gateway also streams
  // session.info / session.usage frames, which update the same map.
  React.useEffect(() => {
    if (!online) return;
    let cancelled = false;
    const refresh = async () => {
      if (cancelled) return;
      const bot = botsRef.current.find((b) => b.name === focusNameRef.current);
      if (!bot) return;
      try {
        await clientRef.current?.refreshRuntime(bot.profile);
      } catch { /* the next poll retries */ }
    };
    void refresh();
    const timer = setInterval(refresh, STATUS_REFRESH_MS);
    return () => { cancelled = true; clearInterval(timer); };
  }, [online, focusName]);

  return {
    bubbles, statuses, notice, setNotice, tick, online, submit, approvals, respond,
    loadSkillCatalog, submitSkill,
    redirectProfile, interruptProfile, skillsRevision,
    bootPhase, bootAt: bootAtRef.current,
    bootElapsed: Math.max(0, Math.floor((Date.now() - bootAtRef.current) / 1000)),
    runtimes, liveMetrics, focusName, cycleFocus, setFocus, roster, theme,
    bots: botsRef.current, tools, thinking, unread, clearUnread,
    queues: {}, pending: {}, gates: gatesRef.current, capacity,
    refreshFeed: () => { feedRef.current?.poll?.(); },
  };
}

function escapeRe(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function approvalsForProfile(approvals, view) {
  if (!view || view === 'stage') return [];
  return (Array.isArray(approvals) ? approvals : []).filter((a) => a && a.bot && a.bot.name === view);
}

function Stage() {
  const app = useApp();
  const { columns, rows } = useWindowSize();
  const [view, setView] = React.useState('stage');
  const sidebarWidth = sidebarWidthFor(columns);
  // Keep one right-rail layout in every view: transcript, gap, timeline
  // (or placeholder), gap, scrollbar. The scrollbar is the far-right column, so
  // content borders cannot be mistaken for a broken rail segment.
  let rightRailWidth = RIGHT_GAP + TIMELINE_WIDTH + RIGHT_GAP + SCROLLBAR_WIDTH;
  let contentWidth = Math.max(20, columns - 2 - sidebarWidth - 1 - rightRailWidth);
  let bodyWidth = Math.min(96, contentWidth);
  let reserveTimeline = true;
  let showTimeline = view === 'stage';
  if (bodyWidth < 60) {
    // A narrow terminal cannot hold the timeline; keep the same gap + scrollbar.
    rightRailWidth = RIGHT_GAP + SCROLLBAR_WIDTH;
    contentWidth = Math.max(20, columns - 2 - sidebarWidth - 1 - rightRailWidth);
    bodyWidth = Math.min(96, contentWidth);
    reserveTimeline = false;
    showTimeline = false;
  }
  const viewRef = React.useRef('stage');
  const lastLensRef = React.useRef('');
  viewRef.current = view;
  const roomRef = React.useRef(null);
  const visibleProfilesRef = React.useRef(new Set());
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
  // Tab order is a render-time projection: the profile that spoke most recently
  // moves to the far left. The frozen room roster itself is not reordered.
  const orderedRoster = orderTabsByLastSpeech(room.roster, room.bubbles);
  // Only awake (or just-woken) profiles get a tab. A sleeping profile stays
  // reachable through @mention / @focus, which wakes it and brings it back.
  const tabRoster = orderedRoster.filter((r) => r.connected);
  const tabKeySignature = tabRoster.map((r) => r.name).join('|');
  const [tabCursor, setTabCursor] = React.useState('stage');
  const tabCursorRef = React.useRef('stage');
  tabCursorRef.current = tabCursor;
  const flashStageNotice = useTransientNotice(room.setNotice, 4000);
  const copyBubble = React.useCallback((text) => {
    const ok = copyToClipboard(text);
    room.setNotice(ok ? 'copied bubble' : 'copy failed');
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
  const undoRef = React.useRef([]);
  const redoRef = React.useRef([]);
  const historyIndexRef = React.useRef(null);
  const historyDraftRef = React.useRef('');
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

  const setComposerText = React.useCallback((next, caret, record = false) => {
    const before = composerRef.current;
    const beforeCursor = composerCursorRef.current;
    const text = typeof next === 'function' ? next(before) : String(next ?? '');
    const nextCaret = caret == null ? text.length : Math.max(0, Math.min(caret, text.length));
    if (record && (text !== before || nextCaret !== beforeCursor)) {
      undoRef.current.push({ text: before, cursor: beforeCursor });
      if (undoRef.current.length > 100) undoRef.current.shift();
      redoRef.current = [];
      historyIndexRef.current = null;
    }
    commitComposer(text, nextCaret);
  }, [commitComposer]);

  const insertText = React.useCallback((text, record = true) => {
    const value = sanitizeComposerInput(text);
    if (!value) return;
    const base = composerRef.current;
    const cursor = composerCursorRef.current;
    setComposerText(base.slice(0, cursor) + value + base.slice(cursor), cursor + value.length, record);
  }, [setComposerText]);

  const deleteBackward = React.useCallback((word = false) => {
    const base = composerRef.current;
    const cursor = composerCursorRef.current;
    if (cursor <= 0) return;
    const from = word ? wordLeft(base, cursor) : cursor - 1;
    setComposerText(base.slice(0, from) + base.slice(cursor), from, true);
  }, [setComposerText]);

  const deleteForward = React.useCallback((word = false) => {
    const base = composerRef.current;
    const cursor = composerCursorRef.current;
    if (cursor >= base.length) return;
    const to = word ? wordRight(base, cursor) : cursor + 1;
    setComposerText(base.slice(0, cursor) + base.slice(to), cursor, true);
  }, [setComposerText]);

  const undoComposer = React.useCallback(() => {
    const prev = undoRef.current.pop();
    if (!prev) return;
    redoRef.current.push({ text: composerRef.current, cursor: composerCursorRef.current });
    commitComposer(prev.text, prev.cursor);
    historyIndexRef.current = null;
  }, [commitComposer]);

  const redoComposer = React.useCallback(() => {
    const next = redoRef.current.pop();
    if (!next) return;
    undoRef.current.push({ text: composerRef.current, cursor: composerCursorRef.current });
    commitComposer(next.text, next.cursor);
    historyIndexRef.current = null;
  }, [commitComposer]);

  const recallHistory = React.useCallback((dir) => {
    const entries = (viewRef.current === 'stage' ? room.bubbles : lensBubbles(room.bubbles, viewRef.current))
      .filter((b) => b && b.role === 'user' && String(b.text || '').trim())
      .map((b) => String(b.text));
    if (!entries.length) return;
    if (historyIndexRef.current == null) {
      historyDraftRef.current = composerRef.current;
      historyIndexRef.current = entries.length - 1;
    } else {
      historyIndexRef.current += dir;
    }
    if (historyIndexRef.current >= entries.length) {
      historyIndexRef.current = null;
      commitComposer(historyDraftRef.current, historyDraftRef.current.length);
      return;
    }
    if (historyIndexRef.current < 0) historyIndexRef.current = 0;
    const text = entries[historyIndexRef.current];
    commitComposer(text, text.length);
  }, [commitComposer, room.bubbles]);
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [pickerMode, setPickerMode] = React.useState(null);
  const [pickerIndex, setPickerIndex] = React.useState(0);
  const [lastProfile, setLastProfile] = React.useState(null);
  const [slashOpen, setSlashOpen] = React.useState(false);
  const [slashIndex, setSlashIndex] = React.useState(0);
  const [skillCatalog, setSkillCatalog] = React.useState([]);
  const [skillCatalogState, setSkillCatalogState] = React.useState('idle');
  const [skillCatalogError, setSkillCatalogError] = React.useState('');
  const [scrollUp, setScrollUp] = React.useState(0);
  const contentRef = React.useRef(null);
  const viewportRef = React.useRef(null);
  const bannerRef = React.useRef(null);
  const scrollMaxRef = React.useRef(0);
  const heightCacheRef = React.useRef(new Map());
  const contentMetrics = useBoxMetrics(contentRef);
  const viewportMetrics = useBoxMetrics(viewportRef);
  const bannerMetrics = useBoxMetrics(bannerRef);
  const scrollBy = React.useCallback((delta) => {
    setScrollUp((s) => Math.max(0, Math.min(scrollMaxRef.current, s + delta)));
  }, []);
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
        if (button === 64 || button === 65) {
          const sidebarArea = clickAreasRef.current.get('sidebar');
          const overSidebar = sidebarArea
            && x >= sidebarArea.left && x < sidebarArea.left + sidebarArea.width
            && y >= sidebarArea.top && y < sidebarArea.top + sidebarArea.height;
          if (overSidebar && typeof sidebarArea.onScroll === 'function') {
            // Wheel up moves toward the top of the rail; wheel down moves toward
            // the bottom. The rail scrolls one profile per notch.
            sidebarArea.onScroll(button === 64 ? -1 : 1);
            continue;
          }
          const timelineArea = clickAreasRef.current.get('timeline');
          const overTimeline = timelineArea
            && x >= timelineArea.left && x < timelineArea.left + timelineArea.width
            && y >= timelineArea.top && y < timelineArea.top + timelineArea.height;
          if (overTimeline && typeof timelineArea.onScroll === 'function') {
            timelineArea.onScroll(button === 64 ? -1 : 1);
            continue;
          }
          // The transcript wheel is twice the keyboard line step.
          scrollBy(button === 64 ? 2 : -2);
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

  // Fixed chrome: version row, scroll-hint row, optional data row, three composer
  // rows, bottom rule, and an optional notice row. Menu rows are budgeted separately.
  const fixedChromeRows = 1 + 1 + (statusBarMode !== 'off' ? 1 : 0) + 3 + 1 + (room.notice ? 1 : 0);
  const menuBudget = Math.max(8, rows - fixedChromeRows - 3);
  const approval = viewApproval;
  const approvalChoices = approval && approval.choices && approval.choices.length
    ? approval.choices
    : ['once', 'deny'];
  const maxApprovalRows = approval
    ? Math.min(Math.max(10, rows - fixedChromeRows - 3), rows - fixedChromeRows - 1)
    : 0;
  const maxApprovalCommandRows = approval
    ? Math.max(1, maxApprovalRows - APPROVAL_CARD_CHROME_ROWS - approvalChoices.length)
    : 0;
  const approvalRows = approval
    ? approvalCardRows(approval, columns, maxApprovalCommandRows)
    : 0;
  const respondApproval = React.useCallback((choice, target = approval) => {
    if (target) room.respond(choice, target);
  }, [room, approval]);

  const pickerVisible = Math.max(4, Math.min(12, menuBudget - approvalRows));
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

  const slashVisible = 12;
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

  const submit = React.useCallback(async () => {
    const text = composer;
    if (!text.trim()) return;
    setSlashOpen(false);
    setComposerText('', 0);
    setScrollUp(0);
    const trimmed = text.trim();
    if (trimmed === '/quit' || trimmed === '/exit') {
      app.exit();
      return;
    }
    if (trimmed === '/statusbar' || trimmed.startsWith('/statusbar ')) {
      const arg = (trimmed.split(/\s+/)[1] || '').toLowerCase();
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
      return;
    }
    if (trimmed === '/stop') {
      if (view !== 'stage' && skillsProfile) {
        const stopped = await room.interruptProfile(skillsProfile);
        if (!stopped) room.setNotice('no active turn for this profile');
      } else {
        await room.submit(trimmed, null);
      }
      return;
    }
    // /queue is a gateway session command that the gateway's viewer verdict
    // refuses on slash.exec. Stage handles the prompt form locally: the payload
    // is submitted as the member's next turn, which queues behind a live turn.
    if (trimmed === '/queue' || trimmed.startsWith('/queue ')) {
      const payload = trimmed.slice(6).trim();
      if (!payload) {
        room.setNotice('usage: /queue <prompt>');
        return;
      }
      if (/^(list|edit|rm|move|clear|add)\b/i.test(payload)) {
        room.setNotice('queue list/edit/rm/move/clear are not available in Stage; use the profile chat.');
        return;
      }
      const ok = await room.submit(payload, view === 'stage' ? null : view);
      if (ok) room.setNotice(view === 'stage' ? 'queued for the room' : 'queued for this profile');
      return;
    }
    if (trimmed.startsWith('/') && trimmed !== '/continue') {
      if (!skillsProfile) {
        room.setNotice('Commands load from a profile tab.');
        return;
      }
      await room.submitSkill(skillsProfile, trimmed.slice(1), trimmed);
      return;
    }
    const mentionCmd = trimmed.match(/^@mention(?:\s+(.+))?$/i);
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
    const focusCmd = text.trim().match(/^@focus(?:\s+(.+))?$/i);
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
        setComposerText('', 0);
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
      setComposerText('', 0);
      return;
    }
    const mentioned = resolveUserTargets(trimmed, room.roster);
    const targetsCurrent = !mentioned.length || mentioned.includes(activeProfileRow?.name);
    if (view !== 'stage' && skillsProfile && targetsCurrent && !trimmed.startsWith('/')) {
      const redirected = await room.redirectProfile(skillsProfile, trimmed, trimmed);
      if (redirected === 'redirected' || redirected === 'rejected' || redirected === 'error') return;
    }
    await room.submit(text, view === 'stage' ? null : view);
  }, [composer, room, openPicker, view, skillsProfile, activeProfileRow]);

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
    const list = ['stage', ...tabRoster.map((r) => r.name)];
    if (list.length <= 1) return false;
    const idx = Math.max(0, list.indexOf(tabCursorRef.current));
    const delta = dir === 'up' || dir === 'left' ? -1 : 1;
    const next = list[(idx + delta + list.length) % list.length];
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
          area.onJump?.(area.buckets[hit.bucket].index);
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
    if (ctrl && lower === 'p') { recallHistory(-1); return; }
    if (ctrl && lower === 'n') { recallHistory(1); return; }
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
    if (key.pageUp) { scrollBy(4); return; }
    if (key.pageDown) { scrollBy(-4); return; }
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

  const transcriptWidth = Math.max(20, bodyWidth - rightRailWidth);
  const bubbleWidth = Math.max(20, Math.min(90, transcriptWidth - 6));
  const all = room.bubbles;
  const lens = lensBubbles(all, view);
  const lastResponse = view === 'stage'
    ? null
    : lens.filter((b) => b.speaker === view && b.text && b.text.trim()).slice(-1)[0];
  const lastLine = lastResponse
    ? fitText(String(lastResponse.text).replace(/\s+/g, ' ').trim(), Math.max(20, columns - 8))
    : '';

  const bots = room.bots;
  // Profile tabs follow the render-time speech order: the profile that spoke
  // most recently is leftmost. Profiles that have not spoken stay behind the
  // spoken ones in roster order; each tab un-dims as its profile connects.
  const tabs = tabRoster.map((r) => ({
    name: r.name,
    icon: r.icon || '',
    primary: !!r.isDefault,
    connected: !!r.connected,
  }));
  const t = room.theme || buildTheme({});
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
  const composerHint = view === 'stage'
    ? 'Type your message to the room here. Directional Key or Tab to switch'
    : `Type your message to ${focusShort} here. Directional Key or Tab to switch`;

  const statusSource = resolveStatusSource(bots, room.roster, room.focusName);
  const statusBot = statusSource || null;
  const statusGate = statusBot && room.gates && statusBot.endpoint ? room.gates.get(statusBot.endpoint) : null;
  const statusCapacity = statusGate
    ? { max: statusGate.max, slots: statusGate.slots, mode: statusGate.max <= 1 ? 'serial' : 'parallel' }
    : null;
  const statusQueued = statusBot
    ? (room.queues[statusBot.name] || 0) + Math.max(0, (room.pending[statusBot.name] || 0) - 1)
    : 0;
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

  const active = lens.filter((b) => !b.done);

  // Fixed chrome: one version row, one scroll-hint row, the status board,
  // three composer rows, and three bottom rows. Menu rows are budgeted separately.
  const pickerRowsVisible = pickerOpen ? pickerItems.length : 0;
  const slashRowsVisible = slashOpen && slashItems.length ? slashWindow.length : 0;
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
  const approvalBottomSpacer = approvalBudget.bottomSpacer;

  const activePerBubble = active.length
    ? Math.max(1, Math.min(8, Math.floor(viewportHeight / active.length) - 4))
    : 0;
  const streamDisplay = (b) => fitTail(bubbleTail(b), activePerBubble, bubbleWidth);
  const displayTextFor = (b) => (b.done ? displayBubble(b, view).text : streamDisplay(b));
  const bubbleProps = (b, displayText, tick, copyText, hitOffset = 0) => ({
    key: b.id,
    b,
    displayText,
    t,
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
  const measuredViewportHeight = viewportMetrics.clientHeight || viewportHeight;
  const contentViewportHeight = viewportHeight;
  const orderedTranscript = transcriptOrder(lens);
  const bannerHeight = bannerMetrics.height || 3;

  // Precompute bubble line heights once per bubble; a streaming bubble's cached
  // height is invalidated by its changing display text.
  const heights = orderedTranscript.map((b) => {
    const display = b.done ? displayBubble(b, view).text : displayTextFor(b);
    const cacheKey = `${b.id}|${bubbleWidth}|${b.done ? 1 : 0}|${String(display).length}|${String(display).slice(0, 24)}|${String(display).slice(-24)}`;
    const cached = heightCacheRef.current.get(cacheKey);
    if (cached != null) return cached;
    const value = bubbleLineBudget(b, bubbleWidth, display);
    if (heightCacheRef.current.size > 5000) heightCacheRef.current.clear();
    heightCacheRef.current.set(cacheKey, value);
    return value;
  });

  const totalHeight = bannerHeight + heights.reduce((sum, h) => sum + h, 0);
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
      return h(MemoBubble, bubbleProps(shown, null, 0, shown.text, copyHitOffset));
    }
    const shown = displayTextFor(b);
    return h(MemoBubble, bubbleProps(b, shown, room.tick, shown, copyHitOffset));
  });
  if (win.includeBanner) {
    transcriptBubbles.unshift(h(StageBanner, { key: 'stage-banner', ref: bannerRef, columns: transcriptWidth, t }));
  }

  const buckets = view === 'stage' ? timeBuckets(orderedTranscript) : [];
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
        h(Box, { ref: contentRef, flexDirection: 'column', flexShrink: 0, width: transcriptWidth },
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
    slashOpen && slashItems.length ? h(Box, {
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
    pickerOpen ? h(Box, {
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
    h(Box, { flexDirection: 'column', flexShrink: 0, width: bodyWidth },
      h(Text, { color: t.border, dimColor: true }, composerRule),
      composer
        ? h(Text, { wrap: 'wrap' },
          h(Text, { color: t.label }, `${t.promptSymbol} `),
          h(Text, { color: t.text }, composer.slice(0, composerCursor)),
          h(Text, { color: t.primary, inverse: true },
            composer[composerCursor] === '\n' ? ' ' : (composer[composerCursor] || ' ')),
          h(Text, { color: t.text },
            composer.slice(composer[composerCursor] === '\n' ? composerCursor : composerCursor + 1)))
        : h(Text, { wrap: 'truncate-end' },
          h(Text, { color: t.label }, `${t.promptSymbol} `),
          h(Text, {
            color: 'gray',
            italic: view !== 'stage' && !!lastLine,
            dimColor: view !== 'stage' && !!lastLine,
          }, view === 'stage' ? composerHint : (lastLine || composerHint))),
      h(Text, { color: t.border, dimColor: true }, composerRule)),
    statusBarBottom,
    bottomRule);

  return h(Box, { flexDirection: 'column', paddingX: 1, height: rows },
    h(Box, { flexDirection: 'column', flexShrink: 0 },
      h(StagePanelBar, { focusedName, total: room.roster.length, view, t, columns })),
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

let mouseTrackingEnabled = false;

function enableMouseTracking() {
  if (mouseTrackingEnabled) return;
  // 1000 = click, 1002 = button-event motion (needed to drag the scrollbar), 1006 = SGR cells.
  process.stdout.write('\x1b[?1000h\x1b[?1002h\x1b[?1006h');
  mouseTrackingEnabled = true;
}

function disableMouseTracking() {
  if (!mouseTrackingEnabled) return;
  process.stdout.write('\x1b[?1006l\x1b[?1002l\x1b[?1000l');
  mouseTrackingEnabled = false;
}


function main() {
  if (!process.stdout.isTTY) {
    process.stderr.write('Hermes Stage needs a TTY; run it in a terminal, not a pipe.\n');
    process.exit(1);
  }
  // Clear the terminal so the banner starts on a fresh
  // blank page instead of immediately below the `hermes stage` command.
  process.stdout.write('\x1b[2J\x1b[H\x1b[3J');
  // Visible during gateway bring-up: a cleared screen with no line looks hung.
  process.stdout.write('Hermes Stage: starting room…\n');
  // Return the cursor to the top: the fixed-height frame is painted from row 1,
  // so writing the pre-render line must not shift it one row down.
  process.stdout.write('\x1b[H');
  process.on('exit', disableMouseTracking);
  const cleanup = (code = 1) => {
    try { disableMouseTracking(); } catch {}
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
  let appInstance = null;
  let repaintTimer = null;
  const forceRepaint = () => {
    if (repaintTimer) clearTimeout(repaintTimer);
    repaintTimer = setTimeout(() => {
      repaintTimer = null;
      try {
        process.stdout.write('\x1b[2J\x1b[H');
        if (appInstance) appInstance.rerender(h(Stage));
      } catch { /* resize repaint is best-effort */ }
    }, 50);
  };
  process.stdout.on('resize', forceRepaint);
  enableMouseTracking();
  try {
    appInstance = render(h(Stage), {
      alternateScreen: true,
      incrementalRendering: false,
      exitOnCtrlC: false,
    });
  } catch (e) {
    process.stderr.write(`Hermes Stage failed to render: ${e && e.message ? e.message : e}\n`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
