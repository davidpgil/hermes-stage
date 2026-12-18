/**
 * Paint a streaming bubble's last line when its height does not change.
 * A full Ink frame is reserved for a new wrapped row, a tool card, or any
 * other structural change.
 */
import stringWidth from 'string-width';
import wrapAnsi from 'wrap-ansi';

const slots = new Map();

function measureBox(node) {
  const yogaNode = node && node.yogaNode;
  if (!yogaNode) return null;
  let x = yogaNode.getComputedLeft();
  let y = yogaNode.getComputedTop();
  let current = node.parentNode;
  while (current) {
    if (current.yogaNode) {
      x += current.yogaNode.getComputedLeft();
      y += current.yogaNode.getComputedTop();
    }
    current = current.parentNode;
  }
  return {
    x,
    y,
    width: yogaNode.getComputedWidth(),
    height: yogaNode.getComputedHeight(),
  };
}

export function noteStreamBox(id, node, color) {
  if (!id) return;
  const measured = node ? measureBox(node) : null;
  if (!measured || measured.height < 1 || measured.width < 1) {
    slots.delete(id);
    return;
  }
  slots.set(id, {
    x: measured.x,
    y: measured.y,
    width: Math.max(1, Math.round(measured.width)),
    height: Math.max(1, Math.round(measured.height)),
    color: color || '',
  });
}

export function clearStreamLine(id) {
  if (id) slots.delete(id);
}

function lastText(bubble) {
  const parts = bubble && Array.isArray(bubble.parts) ? bubble.parts : [];
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    if (parts[i] && parts[i].kind === 'text') return String(parts[i].text || '');
  }
  return '';
}

function visualLines(text, width) {
  const body = String(text || '').replace(/\r\n?/g, '\n');
  const lines = [];
  for (const raw of body.split('\n')) {
    const line = raw.replace(/[ \t]+$/, '');
    if (!line) {
      lines.push('');
      continue;
    }
    lines.push(...wrapAnsi(line, width, { trim: false, hard: true }).split('\n'));
  }
  return lines.length ? lines : [''];
}

function ansiFg(color, text) {
  if (!text) return '';
  if (typeof color === 'string' && color.startsWith('#') && color.length >= 7) {
    const r = Number.parseInt(color.slice(1, 3), 16);
    const g = Number.parseInt(color.slice(3, 5), 16);
    const b = Number.parseInt(color.slice(5, 7), 16);
    return `\x1b[38;2;${r};${g};${b}m${text}\x1b[39m`;
  }
  return text;
}

export function tryPaintStableStream(stdout, before, after) {
  if (!stdout || !stdout.isTTY) return false;
  if (!Array.isArray(before) || !Array.isArray(after) || before.length !== after.length) return false;
  let changed = null;
  for (let i = 0; i < after.length; i += 1) {
    if (before[i] !== after[i]) {
      if (changed) return false;
      changed = { prev: before[i], next: after[i] };
    }
  }
  if (!changed) return false;
  const { prev, next } = changed;
  if (!next || next.done || !prev || prev.id !== next.id) return false;
  const slot = slots.get(next.id);
  if (!slot) return false;
  const prevLines = visualLines(lastText(prev), slot.width);
  const nextLines = visualLines(lastText(next), slot.width);
  if (prevLines.length !== nextLines.length || nextLines.length !== slot.height) return false;
  const last = nextLines[nextLines.length - 1] || '';
  const gap = slot.width - stringWidth(last);
  const padded = gap > 0 ? `${last}${' '.repeat(gap)}` : last;
  const row = slot.y + slot.height;
  const col = slot.x + 1;
  stdout.write(`\x1b7\x1b[${row};${col}H${ansiFg(slot.color, padded)}\x1b8`);
  return true;
}
