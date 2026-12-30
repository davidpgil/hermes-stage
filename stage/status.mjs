/**
 * Status-board source resolution for Hermes Stage.
 *
 * The status board used to render only when a connected bot resolved, so a failed
 * connect made the whole row (model, context, latency) disappear. A roster placeholder
 * keeps the row visible and degraded instead.
 */

/**
 * True when a visible animation depends on time advancing: boot progress, a
 * streaming bubble, a live or queued status, or a connecting blink. Pure ready,
 * asleep, and error states do not need a timer, so an idle Stage root does not
 * re-render once per second.
 */
export function needsAnimationTick({
  online = true, bubbles = [], statuses = {}, thinking = {}, allStatuses = {},
} = {}) {
  if (!online) return true;
  if (Array.isArray(bubbles) && bubbles.some((b) => b && b.done === false)) return true;
  for (const status of Object.values(statuses || {})) {
    const raw = String(status || '');
    if (raw === 'ready' || raw === 'not-ready' || raw === 'offline' || raw === 'error') continue;
    if (raw === '') continue;
    return true;
  }
  return Object.values(thinking || {}).some(Boolean)
    || Object.values(allStatuses || {}).some((status) => {
      const raw = String(status || '');
      return raw !== '' && raw !== 'ready' && raw !== 'not-ready' && raw !== 'offline' && raw !== 'error';
    });
}

/**
 * A sparse driver snapshot must not retire a turn that is still open.
 * Returns the status to keep, or '' when the caller should apply idle/asleep.
 */
export function keptWorkStatus(previous, pending) {
  if (!pending) return '';
  const prev = String(previous || '');
  if (prev && prev !== 'ready' && prev !== 'not-ready' && prev !== 'offline' && prev !== 'error') return prev;
  return 'streaming…';
}

/** Green braille, yellow streaming orb, and connecting blink are live work. */
export function isLiveWorkStatus(status) {
  const raw = String(status || '');
  return raw.startsWith('queued')
    || raw.startsWith('streaming')
    || raw.startsWith('stopping')
    || raw.startsWith('waiting')
    || raw === 'connecting';
}

/** Room boot must not replace a live mark with idle grey or asleep. */
export function seedPresenceStatus(prior, awake) {
  if (isLiveWorkStatus(prior)) return String(prior);
  return awake ? 'ready' : 'not-ready';
}

export function resolveStatusSource(bots, roster, focusName) {
  const list = Array.isArray(bots) ? bots : [];
  const focused = list.find((b) => b.name === focusName) || null;
  if (focused) return focused;

  const rows = Array.isArray(roster) ? roster : [];
  const focusRow = focusName
    ? rows.find((r) => r.name === focusName || r.profile === focusName) || null
    : null;
  if (focusRow) {
    return {
      name: focusRow.name,
      placeholder: true,
      modelHint: focusRow.model || '',
    };
  }

  const primary = list.find((b) => b.primary) || null;
  if (primary) return primary;

  const row = rows.length ? rows[0] : null;
  if (!row) return null;
  return {
    name: row.name,
    placeholder: true,
    modelHint: row.model || '',
  };
}
