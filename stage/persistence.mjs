/**
 * Room-state persistence.
 *
 * Completed bubbles are stored as-is. A bubble that was still streaming when the room
 * was saved (or when the process died) is stored with ``interrupted: true`` so restoring
 * it renders a completed bubble with an "interrupted" marker instead of a spinner that
 * can never finish.
 */

export const MAX_STATE_MESSAGES = 400;
export const MAX_PERSISTED_PASTE_CHARS = 64000;

function validBubble(b) {
  return b && typeof b === 'object'
    && typeof b.id === 'string'
    && typeof b.speaker === 'string'
    && typeof b.text === 'string';
}

/** Bound paste bodies in persisted state; live bubbles keep the full body. */
function trimPastes(pastes) {
  if (!Array.isArray(pastes)) return undefined;
  const out = [];
  let used = 0;
  for (const paste of pastes) {
    const text = String(paste && paste.text || '');
    if (!text) continue;
    const room = MAX_PERSISTED_PASTE_CHARS - used;
    if (room <= 0) break;
    const kept = text.slice(0, room);
    out.push({
      ...paste,
      text: kept.length < text.length ? `${kept}\n… [paste body truncated]` : kept,
    });
    used += kept.length;
  }
  return out.length ? out : undefined;
}

export function serializeRoomBubbles(bubbles, limit = MAX_STATE_MESSAGES) {
  return (Array.isArray(bubbles) ? bubbles : [])
    .filter(validBubble)
    .map((b) => {
      const out = { ...b, done: true, interrupted: Boolean(b.interrupted || b.done === false) };
      const pastes = trimPastes(b.pastes);
      if (pastes) out.pastes = pastes;
      else delete out.pastes;
      return out;
    })
    .slice(-limit);
}

export function restoreRoomBubbles(list, limit = MAX_STATE_MESSAGES) {
  return (Array.isArray(list) ? list : [])
    .filter(validBubble)
    .map((b) => ({ ...b, done: true, interrupted: b.interrupted === true }))
    .slice(-limit);
}
