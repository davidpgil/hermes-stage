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
  online = true, bubbles = [], statuses = {}, thinking = {}, workerMarks = {},
} = {}) {
  if (!online) return true;
  if (Array.isArray(bubbles) && bubbles.some((b) => b && b.done === false)) return true;
  for (const status of Object.values(statuses || {})) {
    const raw = String(status || '');
    if (raw === 'ready' || raw === 'not-ready' || raw === 'offline' || raw === 'error') continue;
    if (raw === '') continue;
    // `connecting` blinks; streaming, queued, waiting, and any other transient
    // label draws a spinner.
    return true;
  }
  if (Object.values(workerMarks || {}).some((kind) => kind === 'swarm' || kind === 'delegate')) return true;
  return Object.values(thinking || {}).some(Boolean);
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
      icon: focusRow.icon || '',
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
    icon: row.icon || '',
    placeholder: true,
    modelHint: row.model || '',
  };
}
