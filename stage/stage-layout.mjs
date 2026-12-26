/** Pure layout and render-cache helpers for the Stage body. */
import { RIGHT_GAP, TIMELINE_WIDTH, SCROLLBAR_WIDTH, sidebarWidthFor } from './rail.mjs';

/**
 * Widths for the Stage body. `bodyWidth` is the full row area to the right of
 * the profile rail, including the right rail itself, so the composer and data
 * row span the terminal; the transcript is the body minus the right rail.
 *
 * A narrow terminal drops the timeline and keeps only the gap plus scrollbar.
 */
export function stageWidths(columns, view = 'stage') {
  const sidebarWidth = sidebarWidthFor(columns);
  const fullWidth = Math.max(20, columns - 2 - sidebarWidth);
  let rightRailWidth = RIGHT_GAP + TIMELINE_WIDTH + RIGHT_GAP + SCROLLBAR_WIDTH;
  const bodyWidth = fullWidth;
  let reserveTimeline = true;
  let showTimeline = view === 'stage';
  if (bodyWidth - rightRailWidth < 60) {
    // A narrow terminal cannot hold the timeline. The render still draws both
    // gaps plus the scrollbar, so the reserve must count all three columns.
    rightRailWidth = RIGHT_GAP * 2 + SCROLLBAR_WIDTH;
    reserveTimeline = false;
    showTimeline = false;
  }
  const transcriptWidth = Math.max(20, bodyWidth - rightRailWidth);
  return {
    sidebarWidth,
    rightRailWidth,
    bodyWidth,
    reserveTimeline,
    showTimeline,
    transcriptWidth,
    bubbleWidth: Math.max(8, transcriptWidth - 6),
  };
}

/**
 * Keep one derived value across renders until a dependency changes. This is a
 * ref comparison, not a hook, so it is safe in the render body after the early
 * boot returns. Dependencies are compared with Object.is.
 */
export function memoFrom(holder, deps, compute) {
  const prev = holder.current;
  if (prev && prev.deps.length === deps.length
    && prev.deps.every((value, index) => Object.is(value, deps[index]))) {
    return prev.value;
  }
  const value = compute();
  holder.current = { deps, value };
  return value;
}

/** 32-bit FNV-1a hash. A cache stamp needs content identity, not text length. */
export function hashText(value) {
  const text = String(value == null ? '' : value);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}
