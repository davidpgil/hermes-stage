/**
 * Per-turn prompt-size ledger for Hermes Stage.
 *
 * Owner process: the Node room driver (`PluginRoom`). The ledger is a bounded
 * in-memory ring; the optional JSONL debug log is written by the same process.
 * It is deliberately NOT stored in `plugin_db()`: the Python plugin host is a
 * different process and Node cannot call it without a bridge.
 *
 * Token counts are estimates: four characters per token, rounded up. The exact
 * character counts ride alongside so the estimate is auditable. The ledger is
 * observability only; it never changes prompt assembly or delivery.
 */
import { appendFileSync } from 'node:fs';

export const PROMPT_LEDGER_MAX = 200;
export const CHARS_PER_TOKEN = 4;

/** Estimate tokens from a character count (4 chars/token, rounded up). */
export function estimateTokens(chars) {
  const n = Number(chars) || 0;
  return n > 0 ? Math.ceil(n / CHARS_PER_TOKEN) : 0;
}

function count(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * Build one ledger entry. `parts` carries the character counts of the prompt
 * components: the static role/room header, the folded summary head (0 until the
 * summary chain exists), and the volatile delta since the member cursor.
 */
export function makeLedgerEntry({
  profile, room, round, parts, eventsDelivered = 0, eventsSkipped = 0, fanOut = 0,
  at = Date.now() / 1000,
} = {}) {
  const chars = {
    header: count(parts && parts.header),
    summary: count(parts && parts.summary),
    delta: count(parts && parts.delta),
  };
  return {
    profile: String(profile || ''),
    room: String(room || ''),
    round: count(round),
    injected_chars: chars,
    injected_tokens: {
      header: estimateTokens(chars.header),
      summary: estimateTokens(chars.summary),
      delta: estimateTokens(chars.delta),
    },
    events_delivered: count(eventsDelivered),
    events_skipped: count(eventsSkipped),
    fan_out: count(fanOut),
    at,
  };
}

export class PromptLedger {
  constructor({ max = PROMPT_LEDGER_MAX, logPath = '', enabled = false } = {}) {
    this.max = Math.max(1, count(max) || PROMPT_LEDGER_MAX);
    this.entries = [];
    this.logPath = logPath || '';
    this.enabled = enabled === true;
  }

  /** Append one entry, trim the ring, and mirror it to the debug log when on. */
  record(entry) {
    if (!entry || typeof entry !== 'object') return null;
    this.entries.push(entry);
    if (this.entries.length > this.max) {
      this.entries.splice(0, this.entries.length - this.max);
    }
    if (this.enabled && this.logPath) this._appendLog(entry);
    return entry;
  }

  last() {
    return this.entries.length ? this.entries[this.entries.length - 1] : null;
  }

  recent(limit = 20) {
    const n = Math.max(1, count(limit) || 20);
    return this.entries.slice(-n);
  }

  _appendLog(entry) {
    try {
      appendFileSync(this.logPath, `${JSON.stringify(entry)}\n`);
    } catch {
      // A debug log must never break a member turn.
    }
  }
}
