/**
 * Display-only capacity helpers for Hermes Stage.
 *
 * Stage does not throttle member turns by brain slots. The gateway owns
 * admission; these helpers only render the `cap n/n serial` label and normalize
 * endpoint strings. The old admission queue was removed because no live caller
 * used it.
 */

const DEFAULT_RESERVED_SLOTS = 1;

export function normalizeEndpoint(api) {
  const raw = String(api || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  return raw.replace(/\/v1$/i, '');
}

/** One display gate per model endpoint. */
export function makeGate(slots, reserved = DEFAULT_RESERVED_SLOTS) {
  const total = Number.isFinite(slots) && slots >= 1 ? slots : 1;
  const held = resolveReserved(reserved);
  const max = Math.max(1, total - held);
  return { slots: total, max };
}

/** Room-wide mode: serial when the most constrained gate gives one turn at a time. */
export function roomMode(gates) {
  const list = [...gates.values()];
  if (!list.length) return 'serial';
  return Math.min(...list.map((g) => g.max)) <= 1 ? 'serial' : 'parallel';
}

export function resolveReserved(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_RESERVED_SLOTS;
  return Math.floor(n);
}
