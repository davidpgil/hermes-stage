/**
 * Environment, roster, and path constants shared by the Stage host.
 * Extracted verbatim from entry.mjs at v0.93.0.
 *
 * Env-derived values are `let` bindings and are recomputed by `reloadConfig()`.
 * A test or launcher can set the environment after import and call
 * `reloadConfig()`; importers see the new values through the live binding.
 */
import { dirname } from 'node:path';
import { resolveReserved } from './capacity.mjs';
import { resolveStatusRefreshMs } from './status-refresh.mjs';
import { DEFAULT_MAX_ATTEMPTS } from './reconnect.mjs';

export let ROOT = '';
export let PY = 'python3';
export let DEFAULT_HOME = '';
export let ENV_PROFILES = '';
export let PROFILE_ORDER = null;

// 0 means no bubble-count cap. The state byte budget still trims the oldest
// bubbles only when the persisted file exceeds MAX_STATE_BYTES.
export const MAX_STATE_MESSAGES = 0;

// In-memory transcript cap. The persisted byte budget trims only on save, so a
// long live session would otherwise hold every bubble in memory.
export const MAX_LIVE_MESSAGES = 2000;

function envNumber(name, fallback) {
  const raw = process.env[name];
  if (raw == null || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

export const RPC_TIMEOUT_MS = 60000;
export let SESSION_CREATE_TIMEOUT_MS = RPC_TIMEOUT_MS;

export function rpcTimeoutMs(method) {
  return method === 'session.create' ? SESSION_CREATE_TIMEOUT_MS : RPC_TIMEOUT_MS;
}

export let RESERVED_SLOTS = 1;
export let RECONNECT_MAX = DEFAULT_MAX_ATTEMPTS;
export const CAPACITY_TTL_MS = 30000;
export const CATALOG_TTL_MS = 30 * 60 * 1000;
export const BUSY_TTL_MS = 3000;
export const BUSY_RETRY_MS = 2000;
export const BUSY_MAX_WAIT_MS = 60000;
export let STATUS_REFRESH_MS = 10000;
// `hermes stage` sets HERMES_STAGE_HOME from the active profile home, resolved by
// hermes_constants.get_hermes_home. There is no $HOME/.hermes fallback here: a bare
// `node entry.mjs` run without a home keeps the room in memory only.
export let ROOM_STATE_PATH = '';
export let PROFILE_FEED_STATE_PATH = '';
export let UNREAD_STATE_PATH = '';
export let PROFILE_FEED_MS = 15000;
// Room membership cap: a single room never carries the whole install roster in
// its header. The rest of the install is available on demand through the
// list_members tool. Clamped to the coordinator/work-room range (2 to 8).
export let MAX_ROOM_MEMBERS = 8;
// The room id this launch serves; the registry (plugin_db) holds its explicit
// membership. Unset keeps the single default room.
export let ROOM_ID = 'stage';
export const STAGE_VERSION = '1.23.7';

// Runtime scaling: idle session eviction, per-profile wake rate limit, and a
// rolling hourly token budget per room. The budget is the plugin's own
// backpressure; the capacity probe is display-only and the gateway's
// per-session busy FIFO does admission.
export let SESSION_IDLE_MS = 30 * 60 * 1000;
export let SESSION_CAP = 32;
export let WAKE_RATE_MAX = 6;
export let WAKE_RATE_WINDOW_MS = 60000;
export let ROOM_TOKENS_PER_HOUR = 2000000;
// Dynamic group threads: a mention edge forms a shared thread of up to
// GROUP_CAP profiles; the thread dissolves after GROUP_QUIET_MS with no
// mention or turn, and the members return to their own threads.
export let GROUP_CAP = 4;
export let GROUP_QUIET_MS = 10 * 60 * 1000;
// Concurrent member turns in one room: start at the booth size, grow by one
// after a clean settle, and halve after a fail. The scheduler starts only as
// many responders as free slots.
export const SPEAK_CAP_MIN = 1;
export let SPEAK_CAP_MAX = 4;
export let SPEAK_CAP_START = 4;

export let GRANT_CACHE_PATH = '';
export let PROMPT_LEDGER_LOG_PATH = '';
export let FOLD_REQUEST_PATH = '';

/** Recompute every env-derived value. Call after changing process.env. */
export function reloadConfig() {
  ROOT = process.env.HERMES_STAGE_ROOT || '';
  PY = process.env.HERMES_STAGE_PY || 'python3';
  DEFAULT_HOME = process.env.HERMES_STAGE_HOME || process.env.HERMES_HOME || '';
  ENV_PROFILES = (process.env.HERMES_STAGE_PROFILES || '').trim();
  PROFILE_ORDER = ENV_PROFILES
    ? (ENV_PROFILES === 'all' ? null : ENV_PROFILES.split(',').map((s) => s.trim()).filter(Boolean))
    : null;

  SESSION_CREATE_TIMEOUT_MS = Math.max(
    RPC_TIMEOUT_MS,
    envNumber('HERMES_STAGE_SESSION_CREATE_TIMEOUT_MS', 180000),
  );
  RESERVED_SLOTS = resolveReserved(process.env.HERMES_STAGE_RESERVED_SLOTS);
  RECONNECT_MAX = Math.max(0, envNumber('HERMES_STAGE_RECONNECT_MAX', DEFAULT_MAX_ATTEMPTS));
  STATUS_REFRESH_MS = resolveStatusRefreshMs(process.env.HERMES_STAGE_STATUS_REFRESH_MS);

  ROOM_STATE_PATH = process.env.HERMES_STAGE_ROOM_STATE
    || (DEFAULT_HOME ? `${DEFAULT_HOME}/state/hermes-stage-room.json` : '');
  PROFILE_FEED_STATE_PATH = process.env.HERMES_STAGE_FEED_STATE
    || (ROOM_STATE_PATH ? `${dirname(ROOM_STATE_PATH)}/hermes-stage-feed.json` : '');
  UNREAD_STATE_PATH = process.env.HERMES_STAGE_UNREAD_STATE
    || (ROOM_STATE_PATH ? `${dirname(ROOM_STATE_PATH)}/hermes-stage-unread.json` : '');
  PROFILE_FEED_MS = Math.max(5000, Number(process.env.HERMES_STAGE_PROFILE_FEED_MS) || 15000);
  MAX_ROOM_MEMBERS = Math.max(2, Math.min(8, Number(process.env.HERMES_STAGE_MAX_MEMBERS) || 8));
  ROOM_ID = String(process.env.HERMES_STAGE_ROOM || 'stage').trim() || 'stage';

  SESSION_IDLE_MS = Math.max(60000, envNumber('HERMES_STAGE_SESSION_IDLE_MS', 30 * 60 * 1000));
  SESSION_CAP = Math.max(2, Math.floor(envNumber('HERMES_STAGE_SESSION_CAP', 32)));
  WAKE_RATE_MAX = Math.max(1, Math.floor(envNumber('HERMES_STAGE_WAKE_RATE_MAX', 6)));
  WAKE_RATE_WINDOW_MS = Math.max(1000, envNumber('HERMES_STAGE_WAKE_RATE_WINDOW_MS', 60000));
  ROOM_TOKENS_PER_HOUR = Math.max(0, Math.floor(envNumber('HERMES_STAGE_ROOM_TOKENS_PER_HOUR', 2000000)));
  GROUP_CAP = Math.max(2, Math.min(4, Math.floor(envNumber('HERMES_STAGE_GROUP_CAP', 4))));
  GROUP_QUIET_MS = Math.max(60000, envNumber('HERMES_STAGE_GROUP_QUIET_MS', 10 * 60 * 1000));
  SPEAK_CAP_MAX = Math.max(SPEAK_CAP_MIN, Math.min(GROUP_CAP, Math.floor(envNumber('HERMES_STAGE_SPEAK_CAP_MAX', GROUP_CAP))));
  SPEAK_CAP_START = Math.max(SPEAK_CAP_MIN, Math.min(SPEAK_CAP_MAX, Math.floor(envNumber('HERMES_STAGE_SPEAK_CAP', GROUP_CAP))));

  GRANT_CACHE_PATH = ROOM_STATE_PATH ? `${dirname(ROOM_STATE_PATH)}/hermes-stage-grants.json` : '';
  PROMPT_LEDGER_LOG_PATH = ROOM_STATE_PATH ? `${dirname(ROOM_STATE_PATH)}/hermes-stage-prompt-ledger.jsonl` : '';
  FOLD_REQUEST_PATH = ROOM_STATE_PATH ? `${dirname(ROOM_STATE_PATH)}/hermes-stage-fold-request.json` : '';
}

reloadConfig();

/** `--prompt-size` / HERMES_STAGE_PROMPT_SIZE=1 shows the prompt-size debug panel. */
export function promptSizeEnabled() {
  const raw = process.env.HERMES_STAGE_PROMPT_SIZE;
  if (raw == null || String(raw).trim() === '') return false;
  return !['0', 'off', 'false', 'no'].includes(String(raw).trim().toLowerCase());
}

/** `--board` / HERMES_STAGE_BOARD=1 shows the room-tagged board panel. */
export function boardEnabled() {
  const raw = process.env.HERMES_STAGE_BOARD;
  if (raw == null || String(raw).trim() === '') return false;
  return !['0', 'off', 'false', 'no'].includes(String(raw).trim().toLowerCase());
}

/** `--activity` / HERMES_STAGE_ACTIVITY=1 shows the all-profile activity panel. */
export function activityEnabled() {
  const raw = process.env.HERMES_STAGE_ACTIVITY;
  if (raw == null || String(raw).trim() === '') return false;
  return !['0', 'off', 'false', 'no'].includes(String(raw).trim().toLowerCase());
}

/**
 * HERMES_STAGE_ADDRESS_FILTER narrows member delivery to entries addressed to
 * that member (direct @mention or pulled into the round). Phase 3 flipped the
 * default to narrowed delivery now that the summary head exists; set 0/off/
 * false/no to keep the bounded peer delta.
 */
export function addressFilterEnabled() {
  const raw = process.env.HERMES_STAGE_ADDRESS_FILTER;
  if (raw == null || String(raw).trim() === '') return true;
  return !['0', 'off', 'false', 'no'].includes(String(raw).trim().toLowerCase());
}

/** Unset keeps the 💭 reasoning paint. 0/off/false/no hides it for a silent demo. */
export function showReasoning() {
  const raw = process.env.HERMES_STAGE_SHOW_REASONING;
  if (raw == null || String(raw).trim() === '') return true;
  return !['0', 'off', 'false', 'no'].includes(String(raw).trim().toLowerCase());
}
