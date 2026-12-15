/**
 * Public profile speech feed for Hermes Stage.
 *
 * Stage already owns the shared room transcript. This module makes each
 * profile's public Bot Chat speech, cron reports, and background-process /
 * delegation notifications visible in that room without importing tool calls,
 * reasoning, or private session machinery.
 *
 * In hosted-room mode a member's turn lands in a hidden `Group: <room>` session;
 * that reply is already in the gateway room log, so bot_room assistant rows are
 * excluded here and only their notification rows are mirrored.
 *
 * It reads profile state.db files directly with node:sqlite. No gateway or
 * core changes are involved.
 */

import { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

export const DEFAULT_FEED_MS = 15000;
export const FEED_STATE_VERSION = 2;

const CRON_PREFIX = /^\[Cronjob\s+[\s\S]*?\s+output\s+—\s+scheduled job, not the user\. Review it, act on anything that needs action, and summarize for the chat\.\]\s*/;

// Job name from the same transport header, used for the report tag.
const CRON_JOB_NAME = /^\[Cronjob\s+"?([^"\]]*?)"?\s+output\s+—/;

const PUBLIC_FEED_FILTER = `
  s.title NOT LIKE 'Hermes Stage Room%'
  AND (s.title = 'Bot Chat' OR s.source = 'cron' OR s.source = 'bot_room')
  AND m.role IN ('assistant', 'user')
  AND (m.display_kind IS NULL OR m.display_kind NOT IN ('hidden', 'failed_turn'))
  AND m.content IS NOT NULL AND TRIM(m.content) <> ''
  AND NOT (m.role = 'assistant' AND TRIM(m.content) = '(pass)')
  AND (
    -- Public speech: Bot Chat and cron-session replies. A hosted room's hidden
    -- Group session replies are already in the room log, so they are excluded.
    (m.role = 'assistant' AND s.source <> 'bot_room' AND s.title NOT LIKE 'Group:%'
      AND (m.display_kind IS NULL OR m.display_kind <> 'internal_notification'))
    -- Cron reports and ambient automation notifications (background process /
    -- delegation completions), which the gateway room log does not carry.
    OR (m.role = 'user' AND (
        (m.display_kind = 'internal_notification' AND SUBSTR(m.content, 1, 8) = '[Cronjob')
        OR m.display_kind IN ('process_complete', 'async_delegation_complete')
    ))
  )
`;

export const AUTOMATION_KINDS = new Set(['process_complete', 'async_delegation_complete']);

// A local bot-to-bot DM is delivered by Hermes' message_agent runner. The runner
// records its completion in the sender's Bot Chat as a process_complete row, so
// Stage otherwise paints the raw "Background Process Finished: …" line. The
// command is stable enough to recover the recipient without importing core code.
const DM_DELIVERY_RE = /bots\/dm_delivery\.py\b[^\n]*--run-delivery/;

/** Short Profile Name from a Stage display name ("Profile Name · epithet" -> "Profile Name"). */
export function shortProfileName(name) {
  return String(name || '').split(' · ')[0].trim();
}

/** Recipient profile id for a bot-to-bot DM completion row, or null. */
export function dmPeerTarget(text) {
  const raw = String(text || '');
  if (!DM_DELIVERY_RE.test(raw)) return null;
  const home = /--profile-home\s+["']?([^"'\s]+)["']?/.exec(raw);
  if (home) {
    const parts = home[1].split('/').filter(Boolean);
    if (parts.length >= 2 && parts[parts.length - 2] === 'profiles') {
      return parts[parts.length - 1];
    }
  }
  const peer = /\bpeer\s+dm\s+([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)/.exec(raw);
  if (peer) return peer[2];
  const outcome = /"outcome"\s*:\s*"@?([A-Za-z0-9][A-Za-z0-9._:-]*)\s+(?:answered|finished)/.exec(raw);
  if (outcome) return outcome[1];
  return null;
}

/** A dim "<sender> messages <recipient>" line for a DM row, or null when the target is unknown. */
export function peerDmLine(senderName, targetProfile, roster = []) {
  const sender = shortProfileName(senderName);
  const targetRow = roster.find((r) => r && r.profile === targetProfile);
  const target = shortProfileName(targetRow ? targetRow.name : targetProfile);
  if (!sender || !target || sender === target) return null;
  return `${sender} messages ${target}`;
}

/** Classify one feed row: 'speech' | 'cron' | 'automation' | null. */
export function feedKind(row) {
  if (!row) return null;
  // A cron session's assistant row is the job's report, not ordinary speech:
  // it must carry the cron tag instead of appearing as untagged bot chatter.
  if (row.role === 'assistant' && row.source === 'cron') return 'cron';
  if (row.role === 'assistant') return 'speech';
  if (row.role !== 'user') return null;
  if (row.display_kind === 'internal_notification'
      && String(row.content || '').trim().startsWith('[Cronjob')) return 'cron';
  if (AUTOMATION_KINDS.has(row.display_kind)) return 'automation';
  return null;
}

/** A short, single-machine-row description for an automation notification. */
export function automationDisplayText(row) {
  let meta = null;
  try {
    meta = row && row.display_metadata ? JSON.parse(row.display_metadata) : null;
  } catch {
    meta = null;
  }
  if (meta && typeof meta.display_text === 'string' && meta.display_text.trim()) {
    return meta.display_text.trim();
  }
  const body = String((row && row.content) || '')
    .replace(/^\[IMPORTANT:\s*([\s\S]*?)\]\s*/, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return body;
}

export function cleanCronNotification(text) {
  return String(text || '').replace(CRON_PREFIX, '').trim();
}

export function cronJobNameFromText(text) {
  const match = CRON_JOB_NAME.exec(String(text || '').trim());
  return match ? String(match[1] || '').trim() : null;
}

export function loadFeedState(path) {
  if (!path) return { version: FEED_STATE_VERSION, cursors: {} };
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { version: FEED_STATE_VERSION, cursors: {} };
    }
    if (value.version !== FEED_STATE_VERSION) {
      return { version: FEED_STATE_VERSION, cursors: {} };
    }
    return value;
  } catch {
    return { version: FEED_STATE_VERSION, cursors: {} };
  }
}

export function saveFeedState(path, state) {
  if (!path) return;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = `${path}.tmp-${process.pid}`;
    state.version = FEED_STATE_VERSION;
    writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    renameSync(tmp, path);
  } catch {
    // Feed state is an optimization, not a correctness requirement.
  }
}

/**
 * Start a profile from its most recent feed-eligible public row, not from the
 * newest row of any kind. A newer tool row or Stage Room row must not push the
 * cursor past an unseen notification or speech item.
 */
function latestPublicCursor(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    const row = db.prepare(`
      SELECT m.id, m.timestamp
      FROM messages AS m
      JOIN sessions AS s ON s.id = m.session_id
      WHERE ${PUBLIC_FEED_FILTER}
      ORDER BY m.timestamp DESC, m.id DESC
      LIMIT 1
    `).get();
    if (!row) return { ts: Date.now() / 1000, id: 0 };
    return { ts: Number(row.timestamp || 0), id: Number(row.id || 0) - 1 };
  } finally {
    db.close();
  }
}

/**
 * New public speech rows for one profile.
 * Assistant final text from the canonical Bot Chat and cron sessions, plus
 * cron notification rows. Tool rows and failed turns are excluded.
 */
export function speechRows(dbPath, cursor = { ts: 0, id: 0 }) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    return db.prepare(`
      SELECT m.id, m.session_id, m.role, m.display_kind, m.content, m.display_metadata, m.timestamp,
             s.title, s.source
      FROM messages AS m
      JOIN sessions AS s ON s.id = m.session_id
      WHERE (m.timestamp > ? OR (m.timestamp = ? AND m.id > ?))
        AND ${PUBLIC_FEED_FILTER}
      ORDER BY m.timestamp ASC, m.id ASC
      LIMIT 50
    `).all(cursor.ts, cursor.ts, cursor.id);
  } finally {
    db.close();
  }
}

export function makeFeedBubble({ speaker, icon, text, machine, tag = null, at, id }) {
  return {
    id,
    speaker,
    color: machine ? 'gray' : undefined,
    borderColor: machine ? 'gray' : undefined,
    text,
    done: true,
    at,
    role: 'bot',
    icon: icon || '',
    auto: true,
    machine: Boolean(machine),
    tag,
    parts: [{ kind: 'text', text }],
    asksPeer: false,
  };
}

/**
 * Poll all non-default roster profiles for new public speech.
 * addBubble(bubble) inserts a bubble; markUnread(profileName) is invoked by the
 * caller. The feed itself does not know the current view.
 */
export function startProfileFeed({
  roster,
  addBubble,
  markUnread,
  onError,
  statePath,
  intervalMs = DEFAULT_FEED_MS,
  shouldAdd = null,
  activeProfiles = null,
}) {
  const state = loadFeedState(statePath);
  const cursors = state.cursors && typeof state.cursors === 'object' ? state.cursors : {};
  let stopped = false;
  let timer = null;
  const reported = new Set();

  const report = (profile, err) => {
    if (reported.has(profile)) return;
    reported.add(profile);
    onError?.(profile, err);
  };

  const poll = (extraProfiles = null) => {
    if (stopped) return;
    const allowed = typeof activeProfiles === 'function' ? activeProfiles() : activeProfiles;
    const extra = extraProfiles == null
      ? null
      : (typeof extraProfiles === 'string' ? new Set([extraProfiles]) : new Set(extraProfiles));
    const profiles = roster.filter(
      (r) => r && r.profile && r.home && !r.isDefault
        && (!allowed || allowed.has(r.profile) || (extra && extra.has(r.profile))),
    );
    for (const row of profiles) {
      const profile = row.profile;
      const dbPath = `${row.home}/state.db`;
      if (!existsSync(dbPath)) continue;
      if (!cursors[profile]) {
        try {
          cursors[profile] = latestPublicCursor(dbPath);
          reported.delete(profile);
        } catch (err) {
          report(profile, err);
          continue;
        }
      }
      let rows;
      try {
        rows = speechRows(dbPath, cursors[profile]);
        reported.delete(profile);
      } catch (err) {
        report(profile, err);
        continue;
      }
      for (const message of rows) {
        const kind = feedKind(message);
        if (kind) {
          const rawText = String(message.content || '').trim();
          let text = '';
          let machine = false;
          let tag = null;
          if (kind === 'cron') {
            // A cron row is a report the job delivered: real content with a dim
            // tag naming the job, not a machine note.
            text = cleanCronNotification(rawText);
            tag = `⚙ cron · ${cronJobNameFromText(rawText) || message.title || 'scheduled'}`;
          } else if (kind === 'automation') {
            // Background-process / delegation completion: ambient machine chatter.
            // A local bot-to-bot DM is a delivery, not process chatter: show the
            // peer line and hide the command and the private reply body.
            const peerTarget = dmPeerTarget(rawText);
            const peerLine = peerTarget ? peerDmLine(row.name, peerTarget, roster) : null;
            text = peerLine || automationDisplayText(message);
            machine = true;
          } else {
            if (rawText === '(pass)') text = '';
            else text = rawText;
          }
          if (text) {
            const bubble = makeFeedBubble({
              speaker: row.name,
              icon: row.icon,
              text,
              machine,
              tag,
              at: Number(message.timestamp || 0) * 1000,
              id: `feed:${profile}:${message.id}`,
            });
            const add = shouldAdd ? shouldAdd(bubble) : true;
            if (add) {
              addBubble(bubble);
              markUnread?.(row.name);
            }
          }
        }
        cursors[profile] = { ts: Number(message.timestamp || 0), id: Number(message.id || 0) };
      }
    }
    state.cursors = cursors;
    state.version = FEED_STATE_VERSION;
    saveFeedState(statePath, state);
  };

  poll();
  timer = setInterval(poll, Math.max(1000, Number(intervalMs) || DEFAULT_FEED_MS));
  return {
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
    poll,
  };
}
