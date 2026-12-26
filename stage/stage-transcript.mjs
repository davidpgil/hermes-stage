/**
 * Pure transcript render helpers for the Stage root component.
 */
import { displayBubble } from './stage-model.mjs';
import { bubbleLineBudget } from './transcript-model.mjs';
import { hashText } from './stage-layout.mjs';
import { expandTokens } from './paste.mjs';
import { fitTail } from './text-utils.mjs';

export function bubbleTail(b) {
  const parts = Array.isArray(b.parts) ? b.parts : [];
  const texts = parts.filter((part) => part.kind === 'text');
  return texts.length ? texts[texts.length - 1].text : b.text;
}

export function streamDisplay(b, activePerBubble, bubbleWidth) {
  return fitTail(bubbleTail(b), activePerBubble, bubbleWidth);
}

export function displayTextFor(b, view, activePerBubble, bubbleWidth) {
  return b.done ? displayBubble(b, view).text : streamDisplay(b, activePerBubble, bubbleWidth);
}

export function bubbleCopyText(b) {
  if (Array.isArray(b.pastes) && b.pastes.length) {
    return expandTokens(String(b.text || ''), b.pastes);
  }
  return b.text;
}

export function bubbleProps(b, displayText, tick, copyText, hitOffset, ctx) {
  return {
    key: b.id,
    b,
    displayText,
    t: ctx.t,
    borderColor: ctx.speakerColors.get(b.speaker) || '',
    bubbleWidth: ctx.bubbleWidth,
    bodyWidth: ctx.transcriptWidth,
    bots: ctx.bots,
    cwd: (ctx.runtimes[b.speaker] && ctx.runtimes[b.speaker].cwd) || '',
    tick,
    registerClickArea: ctx.registerClickArea,
    onCopy: ctx.onCopy,
    copyText,
    hitOffset,
  };
}

export function bubbleHeight(b, view, { bubbleWidth, transcriptWidth, activePerBubble, heightCache }) {
  const shown = b.done ? displayBubble(b, view) : b;
  const display = b.done ? shown.text : displayTextFor(b, view, activePerBubble, bubbleWidth);
  const partsKey = (Array.isArray(shown.parts) ? shown.parts : []).map((part) => [
    part.kind,
    hashText(part.text),
    String(part.name || ''),
    String(part.tool_id || part.id || ''),
    String(part.status || ''),
    hashText(part.diff),
    hashText(part.summary || part.result_text),
  ].join(':')).join('|');
  const stamp = `${bubbleWidth}\u001f${transcriptWidth}\u001f${activePerBubble}\u001f${b.done ? 1 : 0}\u001f${shown.machine ? 1 : 0}\u001f${shown.tag || ''}\u001f${partsKey}\u001f${hashText(display)}`;
  let byStamp = heightCache.get(b);
  const cached = byStamp && byStamp.get(stamp);
  if (cached != null) return cached;
  const value = bubbleLineBudget(shown, bubbleWidth, display, transcriptWidth);
  if (!byStamp) {
    byStamp = new Map();
    heightCache.set(b, byStamp);
  }
  if (byStamp.size > 24) byStamp.clear();
  byStamp.set(stamp, value);
  return value;
}
