/**
 * Room summary chain: a round-keyed, appendable state head folded from the
 * room dialogue.
 *
 * The Node room driver owns the head and the fold trigger. The Python plugin
 * host performs the model call: the `stage-fold` command (registered with
 * ctx.register_command) reads the fold request and calls
 * ctx.llm.complete_structured with a JSON schema. A helper subprocess cannot
 * call ctx.llm, so the plugin-host command is the documented bridge.
 *
 * The head is capped at about 2,000 tokens (8,000 characters) and rides in the
 * member prompt as the summary part, between the static header and the
 * volatile delta. A fold rewrites the head, so folds run at round boundaries.
 */
export const MAX_HEAD_CHARS = 8000;
export const FOLD_EVERY_ROUNDS = 4;
export const FOLD_MAX_ENTRIES = 12;

export function emptyHead() {
  return {
    as_of_round: -1,
    as_of_seq: 0,
    decisions: [],
    owners: [],
    open_questions: [],
    file_paths: [],
    unresolved_failures: [],
  };
}

const HEAD_KEYS = ['decisions', 'owners', 'open_questions', 'file_paths', 'unresolved_failures'];
const HEAD_LABELS = {
  decisions: 'Decisions',
  owners: 'Owners',
  open_questions: 'Open questions',
  file_paths: 'Files',
  unresolved_failures: 'Unresolved failures',
};

function stringList(value, limit = 40) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const item of value) {
    const text = String(item || '').trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text.slice(0, 400));
  }
  return out.slice(-limit);
}

export function normalizeHead(raw) {
  const head = emptyHead();
  if (!raw || typeof raw !== 'object') return head;
  const round = Number(raw.as_of_round);
  if (Number.isFinite(round) && round >= -1) head.as_of_round = Math.floor(round);
  const seq = Number(raw.as_of_seq);
  if (Number.isFinite(seq) && seq >= 0) head.as_of_seq = Math.floor(seq);
  for (const key of HEAD_KEYS) head[key] = stringList(raw[key]);
  return head;
}

/** Render the head as a compact block; empty when the head has no items. */
export function headText(head) {
  const h = normalizeHead(head);
  const lines = [`Room state as of round ${h.as_of_round}:`];
  const section = (label, items) => {
    if (!items.length) return;
    lines.push(`${label}:`);
    for (const item of items) lines.push(`- ${item}`);
  };
  section('Decisions', h.decisions);
  section('Owners', h.owners);
  section('Open questions', h.open_questions);
  section('Files', h.file_paths);
  section('Unresolved failures', h.unresolved_failures);
  if (lines.length === 1) return '';
  return lines.join('\n');
}

/** Trim the oldest items until the rendered head fits the cap. */
export function capHead(head) {
  const h = normalizeHead(head);
  let total = headText(h).length;
  while (total > MAX_HEAD_CHARS) {
    let longest = null;
    for (const key of HEAD_KEYS) {
      if (h[key].length && (longest === null || h[key].length > h[longest].length)) longest = key;
    }
    if (longest === null) break;
    const item = h[longest].shift();
    total -= (`- ${item}`).length + 1;
    if (h[longest].length === 0) total -= (`${HEAD_LABELS[longest]}:`).length + 1;
  }
  return h;
}

/** Fold when K rounds passed since the last fold or M entries accumulated. */
export function shouldFold({ round, head, entriesSinceFold }) {
  const h = normalizeHead(head);
  const last = h.as_of_round < 0 ? 0 : h.as_of_round;
  if (Number(round) - last >= FOLD_EVERY_ROUNDS) return true;
  return Number(entriesSinceFold) >= FOLD_MAX_ENTRIES;
}

/** The fold request the Python command reads: the current head plus new entries. */
export function foldRequest({ room, head, entries }) {
  return {
    room: String(room || ''),
    head: normalizeHead(head),
    entries: (Array.isArray(entries) ? entries : []).map((entry) => ({
      seq: Number(entry.seq) || 0,
      round: Number(entry.round) || 0,
      speaker: String(entry.speaker || ''),
      text: String(entry.text || '').slice(0, 2000),
    })),
  };
}

/**
 * Append the fold result to the head and advance as_of_round. The model returns
 * only the new items; the head keeps its earlier items and caps at the budget.
 */
export function mergeFoldResult(head, result, round) {
  const prev = normalizeHead(head);
  const next = normalizeHead(result);
  const merged = emptyHead();
  merged.as_of_round = Math.max(prev.as_of_round, Number(round) || 0, next.as_of_round);
  merged.as_of_seq = Math.max(prev.as_of_seq || 0, next.as_of_seq || 0);
  for (const key of HEAD_KEYS) merged[key] = stringList([...prev[key], ...next[key]]);
  return capHead(merged);
}
