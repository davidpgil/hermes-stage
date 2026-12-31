/**
 * Wheel-scroll acceleration, ported from the stock Hermes TUI.
 *
 * One event moves one row by default, so a trackpad or a sustained wheel does
 * not teleport. Native terminals ramp on a tight 40 ms window; xterm.js
 * embedders use a decay curve with a carried fractional row. A modifier-held
 * wheel is precision mode: at most one row per 16 ms frame.
 */

const WHEEL_ACCEL_WINDOW_MS = 120;
const WHEEL_ACCEL_STEP = 0.5;
const WHEEL_ACCEL_MAX = 12;

const WHEEL_BOUNCE_GAP_MAX_MS = 200;
const WHEEL_MODE_STEP = 15;
const WHEEL_MODE_CAP = 15;
const WHEEL_MODE_RAMP = 3;
const WHEEL_MODE_IDLE_DISENGAGE_MS = 1500;

const WHEEL_DECAY_HALFLIFE_MS = 150;
const WHEEL_DECAY_STEP = 5;
const WHEEL_BURST_MS = 5;
const WHEEL_DECAY_GAP_MS = 80;
const WHEEL_DECAY_CAP_SLOW = 3;
const WHEEL_DECAY_CAP_FAST = 6;
const WHEEL_DECAY_IDLE_MS = 500;

const PRECISION_WHEEL_FRAME_MS = 16;
const PRECISION_WHEEL_STICKY_MS = 80;

export const WHEEL_SCROLL_STEP = 1;

export function initWheelAccel(xtermJs = false, base = 1) {
  return {
    burstCount: 0,
    base,
    dir: 0,
    frac: 0,
    mult: base,
    pendingFlip: false,
    time: 0,
    wheelMode: false,
    xtermJs,
  };
}

export function readScrollSpeedBase(env = process.env) {
  const raw = String(
    env.HERMES_STAGE_SCROLL_SPEED
      ?? env.HERMES_TUI_SCROLL_SPEED
      ?? env.CLAUDE_CODE_SCROLL_SPEED
      ?? '',
  );
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 20) : 3;
}

/** Stock detects xterm.js via XTVERSION; a plugin can only inspect the environment. */
export function isXtermJs(env = process.env) {
  const program = String(env.TERM_PROGRAM || '').toLowerCase();
  if (program === 'vscode') return true;
  if (program.includes('xterm.js') || program === 'cursor') return true;
  return String(env.TERM || '').toLowerCase().includes('xterm.js');
}

export function initWheelAccelForHost(env = process.env) {
  return initWheelAccel(isXtermJs(env), readScrollSpeedBase(env));
}

export function computeWheelStep(state, dir, now) {
  return state.xtermJs
    ? xtermJsStep(state, dir, now)
    : nativeStep(state, dir, now);
}

/** Vertical wheel only: bit 64 plus low button bits 0/1. Horizontal 66/67 return 0. */
export function wheelDirection(button) {
  if ((button & 64) === 0) return 0;
  const base = button & 3;
  if (base > 1) return 0;
  return base === 0 ? 1 : -1;
}

/** The panel under the pointer, if it scrolls. Later areas win when they overlap. */
export function hitScrollArea(areas, x, y) {
  let hit = null;
  const list = areas && typeof areas.values === 'function' ? areas.values() : [];
  for (const area of list) {
    if (!area || area.kind !== 'panel' || typeof area.onScroll !== 'function') continue;
    if (x >= area.left && x < area.left + area.width && y >= area.top && y < area.top + area.height) {
      hit = area;
    }
  }
  return hit;
}

function nativeStep(state, dir, now) {
  if (state.wheelMode && now - state.time > WHEEL_MODE_IDLE_DISENGAGE_MS) {
    state.wheelMode = false;
    state.burstCount = 0;
    state.mult = state.base;
  }

  if (state.pendingFlip) {
    state.pendingFlip = false;
    if (dir !== state.dir || now - state.time > WHEEL_BOUNCE_GAP_MAX_MS) {
      state.dir = dir;
      state.time = now;
      state.mult = state.base;
      return Math.floor(state.mult);
    }
    state.wheelMode = true;
  }

  const gap = now - state.time;

  if (dir !== state.dir && state.dir !== 0) {
    state.pendingFlip = true;
    state.time = now;
    return 0;
  }

  state.dir = dir;
  state.time = now;

  if (state.wheelMode) {
    if (gap < WHEEL_BURST_MS) {
      if (++state.burstCount >= 5) {
        state.wheelMode = false;
        state.burstCount = 0;
        state.mult = state.base;
      } else {
        return 1;
      }
    } else {
      state.burstCount = 0;
    }
  }

  if (state.wheelMode) {
    const m = Math.pow(0.5, gap / WHEEL_DECAY_HALFLIFE_MS);
    const cap = Math.max(WHEEL_MODE_CAP, state.base * 2);
    const next = 1 + (state.mult - 1) * m + WHEEL_MODE_STEP * m;
    state.mult = Math.min(cap, next, state.mult + WHEEL_MODE_RAMP);
    return Math.floor(state.mult);
  }

  if (gap > WHEEL_ACCEL_WINDOW_MS) {
    state.mult = state.base;
  } else {
    const cap = Math.max(WHEEL_ACCEL_MAX, state.base * 2);
    state.mult = Math.min(cap, state.mult + WHEEL_ACCEL_STEP);
  }

  return Math.floor(state.mult);
}

function xtermJsStep(state, dir, now) {
  const gap = now - state.time;
  const sameDir = dir === state.dir;

  state.time = now;
  state.dir = dir;

  if (sameDir && gap < WHEEL_BURST_MS) return 1;

  if (!sameDir || gap > WHEEL_DECAY_IDLE_MS) {
    state.mult = 2;
    state.frac = 0;
  } else {
    const m = Math.pow(0.5, gap / WHEEL_DECAY_HALFLIFE_MS);
    const cap = gap >= WHEEL_DECAY_GAP_MS ? WHEEL_DECAY_CAP_SLOW : WHEEL_DECAY_CAP_FAST;
    state.mult = Math.min(cap, 1 + (state.mult - 1) * m + WHEEL_DECAY_STEP * m);
  }

  const total = state.mult + state.frac;
  const rows = Math.floor(total);
  state.frac = total - rows;
  return rows;
}

export function initPrecisionWheel() {
  return { active: false, dir: 0, lastEventAtMs: 0, lastScrollAtMs: 0 };
}

export function computePrecisionWheelStep(state, dir, hasModifier, now) {
  const active = hasModifier || now - state.lastEventAtMs < PRECISION_WHEEL_STICKY_MS;
  if (!active) {
    state.active = false;
    return { active: false, entered: false, rows: 0 };
  }

  const entered = !state.active;
  state.active = true;
  state.lastEventAtMs = now;

  if (dir === state.dir && now - state.lastScrollAtMs < PRECISION_WHEEL_FRAME_MS) {
    return { active: true, entered, rows: 0 };
  }

  state.dir = dir;
  state.lastScrollAtMs = now;
  return { active: true, entered, rows: 1 };
}
