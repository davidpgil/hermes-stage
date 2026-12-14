/** Tool-name and activity labels shared by the status board and tool cards. */
import { compactPreview } from './text-utils.mjs';

export function toolTrailLabel(name) {
  const raw = String(name || 'tool');
  return raw.split('_').filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1)).join(' ') || raw;
}

export function formatToolCall(name, context = '') {
  const label = toolTrailLabel(name);
  const preview = compactPreview(context, 64);
  return preview ? `${label}("${preview}")` : label;
}

export function formatToolLabelPayload(label) {
  const text = String(label.text || label.name || 'tool').trim();
  const preview = compactPreview(label.preview || '', 72);
  const combined = preview ? `${text}  ${preview}` : text;
  return `${String(label.emoji || '●').trim() || '●'} ${combined.slice(0, 72)}`;
}

export function formatToolLabels(labels) {
  if (!Array.isArray(labels) || !labels.length) return '';
  const first = formatToolLabelPayload(labels[0]);
  return labels.length > 1 ? `${first} +${labels.length - 1}` : first;
}

export function activeToolLabel(toolState, now = Date.now()) {
  if (!toolState) return '';
  const items = [];
  if (toolState.draftName) {
    items.push({ drafting: true, name: toolState.draftName });
  }
  for (const tool of Object.values(toolState.active || {})) items.push(tool);
  if (toolState.name && !toolState.active) items.push(toolState);
  if (!items.length) return '';

  const first = items[0];
  let label;
  if (first.drafting) {
    label = `● drafting ${toolTrailLabel(first.name)}…`;
  } else if (first.labels && first.labels.length) {
    label = formatToolLabels(first.labels);
  } else {
    label = `● ${formatToolCall(first.name, first.context)}`;
  }
  const startedAt = Number(first.startedAt ?? first.started_at);
  if (!first.drafting && Number.isFinite(startedAt)) {
    label += ` (${(Math.max(0, now - startedAt) / 1000).toFixed(1)}s)`;
  }
  if (items.length > 1) label += ` +${items.length - 1}`;
  return label;
}
