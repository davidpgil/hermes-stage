/**
 * Room-state persistence.
 *
 * Completed bubbles are stored as-is. A bubble that was still streaming when the room
 * was saved (or when the process died) is stored with ``interrupted: true`` so restoring
 * it renders a completed bubble with an "interrupted" marker instead of a spinner that
 * can never finish.
 */

import { graphemes } from './text-utils.mjs';

// The room history is not cut by a bubble count. The byte budget below still
// trims the oldest bubbles if the persisted file exceeds MAX_STATE_BYTES.
export const MAX_STATE_MESSAGES = 0;
export const MAX_PERSISTED_PASTE_CHARS = 64000;
export const MAX_BUBBLE_TEXT_CHARS = 32000;
export const MAX_PART_CHARS = 8000;
export const MAX_STATE_BYTES = 64_000_000;

function sliceGraphemes(value, max) {
  const chars = graphemes(String(value ?? ''));
  if (chars.length <= max) return String(value ?? '');
  return `${chars.slice(0, max).join('')} … [truncated]`;
}

function validBubble(b) {
  return b && typeof b === 'object'
    && typeof b.id === 'string'
    && typeof b.speaker === 'string'
    && typeof b.text === 'string';
}

function trimPart(part) {
  if (!part || typeof part !== 'object') return part;
  const out = { ...part };
  for (const key of ['text', 'summary', 'result_text', 'context', 'args_text', 'diff']) {
    if (typeof out[key] === 'string' && out[key].length > MAX_PART_CHARS) {
      out[key] = sliceGraphemes(out[key], MAX_PART_CHARS);
    }
  }
  return out;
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
    const chars = graphemes(text);
    const kept = chars.slice(0, room).join('');
    out.push({
      ...paste,
      text: chars.length > room ? `${kept}\n… [paste body truncated]` : kept,
    });
    used += chars.slice(0, room).length;
  }
  return out.length ? out : undefined;
}

export function serializeRoomBubbles(bubbles, limit = MAX_STATE_MESSAGES, reservedBytes = 0) {
  const out = (Array.isArray(bubbles) ? bubbles : [])
    .filter(validBubble)
    .map((b) => {
      const next = {
        ...b,
        text: sliceGraphemes(b.text, MAX_BUBBLE_TEXT_CHARS),
        done: true,
        interrupted: Boolean(b.interrupted || b.done === false),
      };
      if (Array.isArray(b.parts)) next.parts = b.parts.map(trimPart);
      const pastes = trimPastes(b.pastes);
      if (pastes) next.pastes = pastes;
      else delete next.pastes;
      return next;
    })
    .slice(-limit);

  const reserved = Math.max(0, Number(reservedBytes) || 0);
  const sizes = out.map((bubble) => Buffer.byteLength(JSON.stringify(bubble), 'utf8') + 1);
  let total = sizes.reduce((sum, size) => sum + size, 20 + reserved);
  let drop = 0;
  while (drop < out.length - 1 && total > MAX_STATE_BYTES) {
    total -= sizes[drop];
    drop += 1;
  }
  return out.slice(drop);
}

export function restoreRoomBubbles(list, limit = MAX_STATE_MESSAGES) {
  return (Array.isArray(list) ? list : [])
    .filter(validBubble)
    .map((b) => ({ ...b, done: true, interrupted: b.interrupted === true }))
    .slice(-limit);
}
