/**
 * Streaming turn parts for a Stage room bubble.
 *
 * A room turn is more than its final sentence. The gateway streams the model's
 * reasoning, its tool calls, and the reply as separate frames; this module builds
 * the ordered part list a bubble renders (text, reasoning, tool) and keeps it
 * deduplicated by tool id.
 *
 * Kept separate from entry.mjs and plugin-room.mjs so the projection is testable
 * without mounting Ink or opening a gateway socket.
 */

export function appendTextPart(parts, delta) {
  const value = String(delta == null ? '' : delta);
  const next = Array.isArray(parts) ? parts.slice() : [];
  if (!value) return next;
  const last = next[next.length - 1];
  if (!last || last.kind !== 'text') {
    next.push({ kind: 'text', text: value.replace(/^\s+/, '') });
  } else {
    next[next.length - 1] = {
      ...last,
      text: last.text + (last.text ? value : value.replace(/^\s+/, '')),
    };
  }
  return next;
}

export function appendReasoningPart(parts, delta) {
  const value = String(delta == null ? '' : delta);
  const next = Array.isArray(parts) ? parts.slice() : [];
  if (!value) return next;
  const last = next[next.length - 1];
  if (!last || last.kind !== 'reasoning') {
    next.push({ kind: 'reasoning', text: value });
  } else {
    next[next.length - 1] = { ...last, text: last.text + value };
  }
  return next;
}

export function upsertToolPartInArray(parts, tool) {
  const next = Array.isArray(parts) ? parts.slice() : [];
  const id = String(tool.tool_id || tool.id || '');
  let index = -1;
  if (id) {
    index = next.findIndex((part) => part.kind === 'tool'
      && String(part.tool_id || part.id || '') === id);
  }
  if (index < 0) {
    index = next.findIndex((part) => part.kind === 'tool'
      && part.name === tool.name
      && part.context === tool.context);
  }
  if (index >= 0) next[index] = { ...next[index], ...tool };
  else next.push({ kind: 'tool', ...tool });
  return next;
}

export function hasToolPartInArray(parts) {
  return Array.isArray(parts) && parts.some((part) => part.kind === 'tool');
}

export function hasDiffPartInArray(parts) {
  return Array.isArray(parts) && parts.some((part) =>
    part.kind === 'diff' || (part.kind === 'tool' && part.diff));
}

/** Text carried by the parts, ignoring reasoning and tool cards. */
export function partsText(parts) {
  return (Array.isArray(parts) ? parts : [])
    .filter((part) => part.kind === 'text')
    .map((part) => String(part.text || ''))
    .join('');
}

/**
 * Make sure the final reply text is present in the part list.
 *
 * A gateway with show_reasoning suppresses answer deltas ("reasoning leads"),
 * so the streamed text can be absent while message.complete carries the reply.
 * A streamed prefix is replaced; new text is appended after tool cards.
 */
export function ensureFinalText(parts, explicit) {
  const text = String(explicit == null ? '' : explicit).trim();
  const next = Array.isArray(parts) ? parts.slice() : [];
  if (!text) return next;
  const current = partsText(next).trim();
  if (current === text) return next;
  if (current && text.startsWith(current)) {
    const textIndexes = next
      .map((part, index) => (part && part.kind === 'text' ? index : -1))
      .filter((index) => index >= 0);
    if (textIndexes.length) {
      const last = textIndexes[textIndexes.length - 1];
      next[last] = { ...next[last], text };
      for (let i = textIndexes.length - 2; i >= 0; i -= 1) next.splice(textIndexes[i], 1);
      return next;
    }
    return appendTextPart(next, text);
  }
  let lastText = -1;
  for (let i = next.length - 1; i >= 0; i -= 1) {
    if (next[i].kind === 'text') { lastText = i; break; }
  }
  if (lastText >= 0 && text.startsWith(String(next[lastText].text || '').trim())) {
    next[lastText] = { ...next[lastText], text };
    return next;
  }
  return appendTextPart(next, text);
}

/** The final text for a bubble: an explicit reply, then the streamed text. */
export function finalBubbleText(parts, explicit) {
  const explicitText = String(explicit == null ? '' : explicit).trim();
  if (explicitText) return explicitText;
  return partsText(parts).trim();
}
