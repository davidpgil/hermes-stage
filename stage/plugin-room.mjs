/**
 * Plugin-owned hosted room for Hermes Stage.
 *
 * The gateway's groups.* room hard-caps a roster at six and validates that cap
 * again when preparing a send. Stage must seat any roster, and we cannot change
 * Hermes core or shard the room. This class therefore owns the room and its
 * discussion driver inside the plugin.
 *
 * Transport: one host-scoped gateway connection. Member turns use
 * `session.create {profile}` / `prompt.submit {profile}` / `session.resume
 * {profile}`. The room log is the plugin's event log; no groups.* calls.
 *
 * This is not the old per-profile Stage room (`useRoom`): one connection, one
 * plugin-owned room log, roster-sized budget, rounds, presence, and approvals.
 */

export const ROOM_NAME = 'Hermes Stage Room';
export const MAX_ROUNDS = 3;
export const MAX_MESSAGES_FLOOR = 10;
const DEFAULT_TIMEOUT_MS = 1800000;
const TURN_TIMEOUT_MS = (() => {
  const raw = Number(process.env.HERMES_STAGE_TURN_TIMEOUT_MS);
  return Number.isFinite(raw) && raw >= 60000 ? raw : DEFAULT_TIMEOUT_MS;
})();
const POLL_MS = 1500;
const TICK_MS = 200;
const MAX_EVENTS = 2000;

import {
  appendTextPart, appendReasoningPart, upsertToolPartInArray,
  hasToolPartInArray, finalBubbleText, ensureFinalText,
} from './turn-parts.mjs';
import { cleanInlineDiff, stripAnsi } from './text-utils.mjs';
import { retryRpc } from './rpc-retry.mjs';

const now = () => Date.now() / 1000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const norm = (s) => String(s || '').trim();
const isPass = (s) => !norm(s) || /^\(?\s*pass\s*\)?\.?$/i.test(norm(s));

/** Fields Stage's data row needs from session.info / session.usage; never store prompts or secrets. */
const RUNTIME_INFO_FIELDS = [
  'model', 'provider', 'reasoning_effort', 'reasoning_effort_wire', 'fast',
  'cwd', 'branch', 'title', 'started_at', 'last_active_at', 'running',
  'turn_started_at', 'execution_generation',
];
const RUNTIME_USAGE_FIELDS = [
  'model', 'input', 'output', 'prompt', 'completion', 'reasoning', 'total',
  'calls', 'compressions', 'context_used', 'context_max', 'context_percent',
  'context_source', 'context_estimated', 'cache_hit_pct', 'cache_read',
  'cache_write', 'avg_latency_s', 'avg_tps', 'active_subagents',
  'dev_credits_spent_micros', 'cache_warm_until', 'plan_gauge',
];

export function pickRuntimeFields(info) {
  const out = {};
  for (const key of RUNTIME_INFO_FIELDS) {
    if (info && info[key] !== undefined) out[key] = info[key];
  }
  if (info && info.usage && typeof info.usage === 'object') {
    const usage = {};
    for (const key of RUNTIME_USAGE_FIELDS) {
      if (info.usage[key] !== undefined) usage[key] = info.usage[key];
    }
    out.usage = usage;
  }
  return out;
}

export function pickUsageFields(usage) {
  const out = {};
  for (const key of RUNTIME_USAGE_FIELDS) {
    if (usage && usage[key] !== undefined) out[key] = usage[key];
  }
  return out;
}

/** Numeric strings are accepted; missing, empty or non-numeric stays invalid. */
const generationOf = (value) => {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/** Tokens in a user message: @handle only. There is no broadcast address. */
export function resolveMentions(text, members) {
  const raw = String(text || '');
  const handles = new Map(members.map((m) => [String(m.handle || m.profile).toLowerCase(), m.profile]));
  const out = [];
  const seen = new Set();
  for (const match of raw.matchAll(/@([A-Za-z0-9][A-Za-z0-9._:-]*)/g)) {
    // A handle glued to sentence punctuation (`@mieu:` / `@mieu.`) must still resolve:
    // trim trailing separators that are not part of a profile name.
    const h = match[1].toLowerCase().replace(/[.:]+$/, '');
    const profile = handles.get(h);
    if (profile && !seen.has(profile)) { seen.add(profile); out.push(profile); }
  }
  return out;
}

/** Peers cited by a member reply, excluding the speaker and already-heard members. */
export function citedPeers(text, members, heard, speaker) {
  return resolveMentions(text, members).filter((p) => p !== speaker && !heard.has(p));
}

export function budgetFor(rosterSize) {
  return Math.max(MAX_MESSAGES_FLOOR, rosterSize * MAX_ROUNDS);
}

export const MAX_PROMPT_CHARS = 12000;
export const MAX_RECENT_MESSAGE_CHARS = 1500;

export function buildMemberPrompt({ roomName, member, members, recent, roundIndex }) {
  const handles = members.map((m) => `@${m.handle || m.profile}`).join(', ');
  const lines = [
    `[Discussion: "${roomName}"] You are @${member.handle || member.profile}, one participant with ${handles} and the user.`,
    '',
    `Round ${roundIndex + 1}. New messages since your last turn (oldest first):`,
  ];
  for (const msg of recent) {
    const text = String(msg.text || '').slice(0, MAX_RECENT_MESSAGE_CHARS);
    lines.push(`  ${msg.speaker}: ${text}`);
  }
  lines.push(
    '',
    'Reply with your answer, result, or concrete blocker. To pull a teammate into the next round, mention them by @handle. Do not repeat points already made.',
  );
  const body = lines.join('\n');
  return body.length > MAX_PROMPT_CHARS
    ? `${body.slice(0, MAX_PROMPT_CHARS)}\n… [prompt truncated]`
    : body;
}

export class PluginRoom {
  constructor(rpc, members = [], {
    roomId = 'stage-room', name = ROOM_NAME,
    turnTimeoutMs = TURN_TIMEOUT_MS, pollMs = POLL_MS, tickMs = TICK_MS,
  } = {}) {
    this.rpc = rpc;
    this.roomId = roomId;
    this.name = name;
    this.members = members;
    this.turnTimeoutMs = turnTimeoutMs;
    this.pollMs = pollMs;
    this.tickMs = tickMs;
    this.seq = 0;
    this.cursor = 0;
    this.events = [];
    this.sessions = new Map();
    this.sessionMembers = new Map();
    this.reasoningSessions = new Set();
    this.active = new Map();
    this.byAdmission = new Map();
    this.pendingFrames = [];
    this.approvals = new Map();
    this.discussions = new Map();
    this.discussionByEvent = new Map();
    this.bounded = new Map();
    this.runtimes = new Map();
    this.stoppedThrough = 0;
    this.listeners = new Set();
    this.slashChains = new Map();
    this.turnChains = new Map();
  }

  /** Observe newly appended room events without the UI polling the local log. */
  subscribe(listener) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /**
   * Rebuild the room's gateway-facing state after a socket restart.
   *
   * Gateway session ids are not durable across a restart. Keeping the old ids
   * makes ensureSession reuse a session that no longer exists, so the next
   * member turn fails. The local transcript belongs to the UI and is not cleared
   * here. The caller must reload the profile roster separately when the gateway's
   * profile set may have changed.
   */
  resetForReconnect(rpc) {
    this.rpc = rpc;
    this.seq = 0;
    this.cursor = 0;
    this.events = [];
    this.sessions.clear();
    this.sessionMembers.clear();
    this.reasoningSessions.clear();
    this.active.clear();
    this.byAdmission.clear();
    this.pendingFrames = [];
    this.approvals.clear();
    this.discussions.clear();
    this.discussionByEvent.clear();
    this.bounded.clear();
    this.runtimes.clear();
    this.stoppedThrough = 0;
    this.slashChains.clear();
    this.turnChains.clear();
    this._notify();
  }

  /** Wake subscribers without appending a log row (an out-of-band state change). */
  _notify() {
    for (const listener of this.listeners) {
      try { listener(); } catch { /* a listener must not break the room */ }
    }
  }

  _mergeRuntime(profile, patch) {
    if (!profile || !patch || !Object.keys(patch).length) return;
    const prev = this.runtimes.get(profile) || {};
    const next = { ...prev, ...patch };
    if (patch.usage && typeof patch.usage === 'object') {
      next.usage = { ...(prev.usage || {}), ...patch.usage };
    }
    this.runtimes.set(profile, next);
    this._notify();
  }

  /** Re-read the profile's live session info (model, usage, cwd, title) for the data row. */
  async refreshRuntime(profile) {
    const sessionId = this.sessions.get(profile);
    if (!sessionId) return null;
    let info;
    try {
      info = await retryRpc(() => this.rpc('session.info', { session_id: sessionId }));
    } catch {
      return null;
    }
    if (info) this._mergeRuntime(profile, pickRuntimeFields(info));
    return this.runtimes.get(profile) || null;
  }

  ensureRoom(members) {
    this.members = members;
    const room = {
      room_id: this.roomId,
      name: this.name,
      members: members.map((m) => ({
        member_id: m.member_id, profile: m.profile, handle: m.handle, display_name: m.display_name,
      })),
      next_seq: 1,
    };
    return { room };
  }

  _append(kind, payload, actor = { kind: 'gateway', id: 'stage-plugin' }) {
    this.seq += 1;
    const event = {
      room_id: this.roomId,
      seq: this.seq,
      event_id: `${kind}:${this.seq}:${Math.random().toString(36).slice(2, 10)}`,
      kind,
      actor,
      authority_epoch: 1,
      payload,
      created_at: now(),
    };
    this.events.push(event);
    if (this.events.length > MAX_EVENTS) {
      this.events.splice(0, this.events.length - MAX_EVENTS);
    }
    for (const listener of this.listeners) {
      try { listener(event); } catch { /* a listener must not break the room */ }
    }
    return event;
  }

  state() {
    const activity = [];
    for (const row of this.active.values()) {
      activity.push({
        member_id: row.member.member_id,
        status: row.status || 'running',
        started_at: row.startedAt,
        turn_id: row.turnId,
        ...(row.currentTool ? { tool: row.currentTool } : {}),
        ...(row.progressAt ? { progress_at: row.progressAt } : {}),
      });
    }
    const pending = [...this.approvals.values()].map((a) => ({
      kind: 'approval',
      request_id: a.request_id,
      prompt_id: a.prompt_id,
      execution_generation: a.execution_generation,
      member_id: a.member.member_id,
      approval: {
        tool_name: a.tool_name,
        command: a.command,
        description: a.description,
        choices: a.choices,
      },
    }));
    return {
      room: { room_id: this.roomId, name: this.name, members: this.members, next_seq: this.seq + 1 },
      driver_status: { member_activity: activity, pending_actions: pending },
      runtime_by_profile: Object.fromEntries(this.runtimes),
    };
  }

  poll(sinceSeq = this.cursor) {
    const events = this.events.filter((e) => e.seq > sinceSeq);
    if (events.length) this.cursor = events[events.length - 1].seq;
    return { events, state: this.state() };
  }

  async ensureSession(member) {
    if (this.sessions.has(member.profile)) return this.sessions.get(member.profile);
    const snap = await this.rpc('session.create', {
      profile: member.profile,
      source: 'tui',
      title: `Group: ${this.roomId}`,
      hidden: true,
    });
    const sessionId = snap.session_id;
    this.sessions.set(member.profile, sessionId);
    this.sessionMembers.set(sessionId, member);
    void this.refreshRuntime(member.profile);
    // The gateway only streams reasoning.delta for a session whose show_reasoning
    // flag is on. This is a session-scoped display control, not a config write.
    if (!this.reasoningSessions.has(sessionId)) {
      this.reasoningSessions.add(sessionId);
      try {
        await this.rpc('config.set', {
          session_id: sessionId,
          profile: member.profile,
          key: 'show_reasoning',
          value: 'on',
        });
      } catch {
        // Older gateway or a refused control: reasoning is still read from
        // message.complete / resume history, so the turn is not lost.
      }
    }
    return sessionId;
  }

  async resume(member, sessionId) {
    return await this.rpc('session.resume', { session_id: sessionId, profile: member.profile });
  }

  /**
   * Project the session's pending approval prompts into the room.
   *
   * `session.resume` returns `prompts`, the gateway's generation-bound prompt
   * table: each approval carries `prompt_id` and `execution_generation` — the
   * exact keys canonical `approval.respond` accepts. `approval.pending` alone
   * exposes only `request_id`, so answering from it sends a key the canonical
   * contract rejects (4001 invalid_params, fields ["request_id"]).
   */
  syncApprovals(member, sessionId, snapshot) {
    const prompts = Array.isArray(snapshot && snapshot.prompts) ? snapshot.prompts : [];
    const seen = new Set();
    for (const prompt of prompts) {
      if (!prompt || prompt.kind !== 'approval') continue;
      const id = prompt.prompt_id;
      if (!id) continue;
      seen.add(id);
      this.approvals.set(id, {
        request_id: id,
        prompt_id: id,
        session_id: sessionId,
        profile: member.profile,
        member,
        execution_generation: generationOf(prompt.execution_generation),
        tool_name: prompt.tool_name || prompt.tool || '',
        command: prompt.command || prompt.description || '',
        description: prompt.description || '',
        choices: Array.isArray(prompt.choices) && prompt.choices.length ? prompt.choices : ['once', 'deny'],
      });
    }
    // A prompt the gateway no longer lists has settled; drop its stale card.
    for (const [id, approval] of this.approvals) {
      if (approval.session_id === sessionId && !seen.has(id)) this.approvals.delete(id);
    }
  }

  /** Drop every approval card bound to a session that is no longer running. */
  dropApprovalsForSession(sessionId) {
    for (const [id, approval] of this.approvals) {
      if (approval.session_id === sessionId) this.approvals.delete(id);
    }
    this._notify();
  }

  async stop(cancelId) {
    this.stoppedThrough = this.seq;
    for (const disc of new Set([
      ...this.discussions.values(),
      ...this.discussionByEvent.values(),
      ...this.bounded.values(),
    ])) {
      disc.cancelled = true;
    }
    this.bounded.clear();
    const ev = this._append('room.stop_requested', { cancel_id: cancelId });
    for (const row of this.active.values()) {
      row.cancelled = true;
      const generation = generationOf(row.generation);
      const interruptParams = { session_id: row.sessionId, profile: row.member.profile };
      if (Number.isFinite(generation)) interruptParams.execution_generation = generation;
      try {
        await this.rpc('session.interrupt', interruptParams);
      } catch {
        // the turn loop will surface cancellation
      }
      this.dropApprovalsForSession(row.sessionId);
    }
    return ev;
  }

  async continueDiscussion(eventId) {
    const disc = this.bounded.get(eventId)
      || this.discussionByEvent.get(eventId)
      || this.discussions.get(eventId);
    if (!disc) throw new Error('discussion is not paused or does not exist');
    if (disc.cancelled) throw new Error('discussion was stopped');
    if (!disc.bounded) return {};
    const resumeRound = disc.pausedRound || 0;
    const resumeIndex = disc.pausedIndex || 0;
    disc.bounded = false;
    disc.cancelled = false;
    disc.messages = 0;
    disc.pausedRound = 0;
    disc.pausedIndex = 0;
    this.bounded.delete(eventId);
    this._append('room.activity', {
      status: 'continued',
      reason_code: 'continued',
      discussion_event_id: eventId,
      thread_id: disc.threadId,
    });
    this.runDiscussion(disc, { startRound: resumeRound, startIndex: resumeIndex }).catch((err) => {
      this._append('member.unavailable', {
        error: `Discussion resume failed: ${err.message}`,
        reason_code: 'discussion_resume_failed',
      });
    });
    return { resumed: true, eventId, round: resumeRound, index: resumeIndex };
  }

  async approve(action, choice) {
    const pending = action && typeof action === 'object' ? action : {};
    const id = pending.request_id || pending.prompt_id;
    const found = this.approvals.get(id);
    if (!found) throw new Error('approval is no longer pending');
    // Coerce again so a card built before the coercion, or a caller-supplied
    // card, still accepts a numeric string generation.
    const generation = generationOf(found.execution_generation);
    if (!Number.isFinite(generation)) {
      throw new Error('approval is missing its execution generation');
    }
    // The canonical contract is session_id, execution_generation, prompt_id and
    // choice. `profile` is an optional routing field used by named-profile
    // gateways; `request_id` is refused as an unknown key.
    await this.rpc('approval.respond', {
      session_id: found.session_id,
      profile: found.profile,
      execution_generation: generation,
      prompt_id: found.prompt_id,
      choice,
    });
    this.approvals.delete(found.request_id);
    this._notify();
    return { choice };
  }

  async send(text, { threadId } = {}) {
    const userEvent = this._append('message.user', { text, thread_id: threadId }, { kind: 'user', id: 'desktop' });
    const mentioned = resolveMentions(text, this.members);
    const responders = mentioned.length ? mentioned : this.members.map((m) => m.profile);
    const disc = {
      eventId: userEvent.event_id,
      threadId,
      responders,
      cited: new Set(responders),
      heard: new Set(),
      messages: 0,
      recent: [{ speaker: 'You', text }],
    };
    this.discussions.set(threadId ?? disc.eventId, disc);
    this.discussionByEvent.set(disc.eventId, disc);
    this.runDiscussion(disc).catch((err) => {
      this._append('member.unavailable', {
        error: `Discussion failed: ${err.message}`,
        reason_code: 'discussion_failed',
      });
    });
    return { event: userEvent };
  }

  /**
   * Resolve a slash skill command for one profile without loading plugin code in
   * Stage. The gateway's `slash.exec` builds the expanded skill payload (the
   * same path stock Hermes uses), and the payload is submitted as that
   * profile's next user turn.
   */
  /**
   * Run a slash command for one profile. Skills come back as an expanded user
   * payload (submitted as that profile's next turn); registry/plugin commands
   * come back as gateway-rendered text and are logged as a machine row.
   */
  async runSlash(profile, command, display) {
    // Commands for one profile run in order. A skill/turn directive awaits its
    // member turn; the next command must not race the same hidden session.
    const prev = this.slashChains.get(profile) || Promise.resolve();
    const next = prev.then(() => this._runSlash(profile, command, display));
    this.slashChains.set(profile, next.catch(() => {}));
    return next;
  }

  async _runSlash(profile, command, display) {
    const member = this.members.find((m) => m.profile === profile);
    if (!member) throw new Error(`unknown profile: ${profile}`);
    const sessionId = await this.ensureSession(member);
    const directive = await this.rpc('slash.exec', {
      command,
      session_id: sessionId,
      profile: member.profile,
    });
    if (!directive) throw new Error(`/${command}: no reply from the gateway`);
    if (directive.type === 'skill' && String(directive.message || '').trim()) {
      const threadId = `skill-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const userEvent = this._append('message.user', {
        text: display,
        thread_id: threadId,
        targets: [member.display_name || member.profile],
      }, { kind: 'user', id: 'desktop' });
      const disc = {
        eventId: userEvent.event_id,
        threadId,
        responders: [member.profile],
        cited: new Set(),
        heard: new Set(),
        messages: 0,
        recent: [{ speaker: 'You', text: display }],
      };
      this.discussions.set(threadId, disc);
      this.discussionByEvent.set(disc.eventId, disc);
      try {
        await this.runMember(disc, member, 0, { promptOverride: directive.message, noPeers: true });
      } catch (err) {
        this._append('member.unavailable', {
          error: `Skill turn failed: ${err.message}`,
          reason_code: 'skill_turn_failed',
        });
      }
      return { event: userEvent, skill: directive };
    }
    // A prompt-command (/plan, /learn, /queue-style rewrite, ...) comes back as
    // a send directive. It is a member turn, not a machine row.
    if (directive.type === 'send' && String(directive.message || '').trim()) {
      const shown = String(directive.display || display || '').trim();
      const threadId = `send-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const userEvent = this._append('message.user', {
        text: shown,
        thread_id: threadId,
        targets: [member.display_name || member.profile],
      }, { kind: 'user', id: 'desktop' });
      const disc = {
        eventId: userEvent.event_id,
        threadId,
        responders: [member.profile],
        cited: new Set(),
        heard: new Set(),
        messages: 0,
        recent: [{ speaker: 'You', text: shown }],
      };
      this.discussions.set(threadId, disc);
      this.discussionByEvent.set(disc.eventId, disc);
      const notice = String(directive.notice || '').trim();
      if (notice) {
        this._append('command.output', {
          member_id: member.member_id,
          profile: member.profile,
          command: String(command || '').trim(),
          display: shown,
          output: notice,
        }, { kind: 'stage', id: 'command' });
      }
      try {
        await this.runMember(disc, member, 0, { promptOverride: directive.message, noPeers: true });
      } catch (err) {
        this._append('member.unavailable', {
          error: `Command turn failed: ${err.message}`,
          reason_code: 'command_turn_failed',
        });
      }
      return { event: userEvent, send: directive };
    }
    const output = String(directive.output || directive.display || directive.message || '').trim();
    this._append('command.output', {
      member_id: member.member_id,
      profile: member.profile,
      command: String(command || '').trim(),
      display: String(display || '').trim(),
      output: output || `✓ /${String(command || '').trim()} done`,
    }, { kind: 'stage', id: 'command' });
    return { output: output || '', directive };
  }

  async submitSkill(profile, command, display) {
    return this.runSlash(profile, command, display);
  }

  async slashCatalog(profile) {
    return this.rpc('commands.catalog', { profile });
  }

  activeRowFor(profile) {
    for (const row of this.active.values()) {
      if (row && row.member && row.member.profile === profile && row.sessionId) return row;
    }
    return null;
  }

  /**
   * Redirect the profile's live turn with the user's correction. The gateway
   * owns the atomic decision: it injects the text into the current generation
   * or reports that no live agent can take it. A rejected, undelivered redirect
   * is safe to submit as the next prompt; a rejected delivered one is not.
   */
  async redirectMember(profile, text, display) {
    const member = this.members.find((m) => m.profile === profile);
    if (!member) throw new Error(`unknown profile: ${profile}`);
    const row = this.activeRowFor(profile);
    const generation = row ? generationOf(row.generation) : null;
    if (!row || !Number.isFinite(generation)) {
      return { status: 'inactive', redirected: false };
    }
    const response = await this.rpc('session.redirect', {
      session_id: row.sessionId,
      profile: member.profile,
      execution_generation: generation,
      text,
    });
    const status = response && response.status;
    if (status === 'redirected' || status === 'queued') {
      const threadId = row.discussion.threadId;
      const userEvent = this._append('message.user', {
        text: display,
        thread_id: threadId,
        targets: [member.display_name || member.profile],
      }, { kind: 'user', id: 'desktop' });
      row.discussion.recent.push({ speaker: 'You', text: display });
      this._notify();
      return { status, redirected: true, event: userEvent };
    }
    return {
      status: status || 'rejected',
      redirected: false,
      retry: Boolean(response && response.delivered === false),
    };
  }

  /** Interrupt one profile's live turn and seal its partial reply as interrupted. */
  async interruptMember(profile) {
    const member = this.members.find((m) => m.profile === profile);
    if (!member) throw new Error(`unknown profile: ${profile}`);
    const row = this.activeRowFor(profile);
    if (!row) return false;
    const generation = generationOf(row.generation);
    if (!Number.isFinite(generation)) return false;
    await this.rpc('session.interrupt', {
      session_id: row.sessionId,
      profile: member.profile,
      execution_generation: generation,
    });
    const partial = finalBubbleText(row.parts, '');
    const text = partial ? `${partial}\n\n*[interrupted]*` : '*[interrupted]*';
    row.parts = ensureFinalText(row.parts, text);
    row.text = text;
    row.interrupted = true;
    row.passed = false;
    row.error = null;
    row.done = true;
    this._notify();
    return true;
  }

  turnIdFor(member, disc, roundIndex) {
    return `${disc.eventId}:${member.member_id}:${roundIndex}`;
  }

  memberIndex(member) {
    return this.members.findIndex((m) => m.profile === member.profile);
  }

  appendStream(row, type, payload) {
    this._append('turn.stream', {
      turn_id: row.turnId,
      member_id: row.member.member_id,
      member_index: this.memberIndex(row.member),
      discussion_event_id: row.discussion.eventId,
      round_index: row.roundIndex,
      type,
      payload,
    });
  }

  /**
   * Route one gateway session frame into the room's turn stream.
   *
   * The frame's admission_id is the binding: it names the exact prompt this turn
   * submitted, so a reply to another queued prompt on the same profile session
   * cannot be attributed to this one. The room log carries the frames; the
   * session itself stays the gateway's.
   */
  handleEvent(params) {
    if (!params || typeof params !== 'object') return;
    if (params.type === 'session.info') {
      const member = this.sessionMembers.get(params.session_id);
      if (member) this._mergeRuntime(member.profile, pickRuntimeFields(params.payload || {}));
      return;
    }
    if (params.type === 'session.usage') {
      const member = this.sessionMembers.get(params.session_id);
      if (member) {
        const payload = params.payload || {};
        const usage = payload.usage && typeof payload.usage === 'object' ? payload.usage : payload;
        this._mergeRuntime(member.profile, { usage: pickUsageFields(usage) });
      }
      return;
    }
    if (params.type === 'review.summary') {
      const text = String((params.payload && params.payload.text) || '').trim();
      if (!text) return;
      const member = this.sessionMembers.get(params.session_id);
      this._append('review.summary', {
        text,
        member_id: member ? member.member_id : '',
        member_name: member ? member.display_name : '',
        session_id: params.session_id || '',
      }, { kind: 'gateway', id: 'review' });
      return;
    }
    if (params.type === 'skills.changed') {
      this._append('skills.changed', {}, { kind: 'gateway', id: 'skills' });
      return;
    }
    const payload = params.payload || {};
    const admissionId = String(params.admission_id || payload.admission_id || '');
    const row = admissionId ? this.byAdmission.get(admissionId) : null;
    if (!row) {
      // A frame can race the prompt.submit reply; keep it until the receipt
      // names its admission, then replay it in order.
      if (this.pendingFrames.length < 200) this.pendingFrames.push(params);
      return;
    }
    if (row.done || row.cancelled) return;
    const type = String(params.type || '');
    if (type === 'message.start') {
      row.streamed = true;
      row.progressAt = Date.now();
      this.appendStream(row, 'message.start', {});
      return;
    }
    if (type === 'reasoning.delta') {
      row.streamed = true;
      row.progressAt = Date.now();
      row.parts = appendReasoningPart(row.parts, payload.text);
      this.appendStream(row, type, { text: payload.text });
      return;
    }
    if (type === 'message.delta' || type === 'message.interim') {
      row.streamed = true;
      row.progressAt = Date.now();
      if (payload.text != null) row.parts = appendTextPart(row.parts, payload.text);
      this.appendStream(row, type, { text: payload.text });
      return;
    }
    if (type === 'tool.start') {
      row.streamed = true;
      row.progressAt = Date.now();
      const tool = {
        tool_id: payload.tool_id || payload.tool_call_id || payload.id || '',
        name: payload.name || 'tool',
        context: stripAnsi(payload.context || ''),
        labels: Array.isArray(payload.labels) ? payload.labels : undefined,
        started_at: Date.now(),
        status: 'active',
      };
      row.parts = upsertToolPartInArray(row.parts, tool);
      row.currentTool = tool.name;
      row.status = 'running';
      this.appendStream(row, type, payload);
      return;
    }
    if (type === 'tool.complete') {
      row.streamed = true;
      row.progressAt = Date.now();
      const tool = {
        tool_id: payload.tool_id || payload.tool_call_id || payload.id || '',
        name: payload.name || 'tool',
        context: stripAnsi(payload.context || ''),
        labels: Array.isArray(payload.labels) ? payload.labels : undefined,
        duration_s: Number.isFinite(Number(payload.duration_s)) ? Number(payload.duration_s) : undefined,
        summary: stripAnsi(payload.result_text || payload.result || payload.summary || ''),
        status: payload.is_error ? 'error' : 'done',
        diff: payload.inline_diff ? cleanInlineDiff(payload.inline_diff) || undefined : undefined,
      };
      row.parts = upsertToolPartInArray(row.parts, tool);
      if (row.currentTool === tool.name) row.currentTool = '';
      this.appendStream(row, type, payload);
      return;
    }
    if (type === 'message.complete') {
      this.finalizeRow(row, payload);
    }
  }

  finalizeRow(row, payload) {
    if (!row || row.done) return;
    const data = payload || {};
    const status = String(data.status || '');
    if (!Array.isArray(row.parts)) row.parts = [];
    if (!row.parts.some((part) => part.kind === 'reasoning')
        && typeof data.reasoning === 'string' && data.reasoning.trim()) {
      row.parts = appendReasoningPart(row.parts, data.reasoning);
      this.appendStream(row, 'reasoning.delta', { text: data.reasoning });
    }
    const explicit = data.text != null ? data.text : data.content;
    row.parts = ensureFinalText(row.parts, explicit);
    const text = finalBubbleText(row.parts, explicit);
    if (status === 'error') {
      row.error = data.warning || data.failure_reason
        || (data.error_surface && data.error_surface.message) || 'turn failed';
      row.done = true;
      return;
    }
    if (status === 'interrupted' && !text) {
      row.error = data.warning || 'turn interrupted';
      row.done = true;
      return;
    }
    const passed = text ? isPass(text) : !hasToolPartInArray(row.parts);
    row.passed = passed;
    row.text = passed ? '(pass)' : text;
    row.interrupted = status === 'interrupted';
    row.outcome = data.outcome;
    row.done = true;
  }

  async runMember(disc, member, roundIndex, options = {}) {
    // One member turn at a time per profile. This keeps a slash skill turn, a
    // room round, and a redirected prompt from racing the same hidden session.
    const prev = this.turnChains.get(member.profile) || Promise.resolve();
    const next = prev.then(() => this._runMember(disc, member, roundIndex, options));
    this.turnChains.set(member.profile, next.catch(() => {}));
    return next;
  }

  async _runMember(disc, member, roundIndex, { promptOverride = null, noPeers = false } = {}) {
    let sessionId;
    try {
      sessionId = await this.ensureSession(member);
    } catch (err) {
      this._append('member.unavailable', {
        error: `${member.display_name || member.profile}: could not create session — ${err.message}`,
        reason_code: 'session_create_failed',
      });
      return false;
    }

    const opening = await this.resume(member, sessionId);
    const baseline = Array.isArray(opening.messages) ? opening.messages.length : 0;
    this.syncApprovals(member, sessionId, opening);

    const turnId = this.turnIdFor(member, disc, roundIndex);
    const row = {
      turnId, member, sessionId, status: 'running', startedAt: now(), cancelled: false,
      roundIndex, discussion: disc, parts: [], admissionId: null, generation: null,
      done: false, passed: false, text: '', error: null, interrupted: false,
      streamed: false, progressAt: Date.now(), currentTool: '',
    };
    this.active.set(turnId, row);
    this._append('turn.started', {
      turn_id: turnId,
      member_id: member.member_id,
      member_index: this.memberIndex(member),
      round_index: roundIndex,
      thread_id: disc.threadId,
      discussion_event_id: disc.eventId,
    });

    const prompt = promptOverride || buildMemberPrompt({
      roomName: this.name,
      member,
      members: this.members,
      recent: disc.recent.slice(-20),
      roundIndex,
    });

    let receipt = null;
    try {
      receipt = await this.rpc('prompt.submit', {
        session_id: sessionId,
        submission_id: `sub-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${member.profile}`,
        text: prompt,
        profile: member.profile,
      });
    } catch (err) {
      this.active.delete(turnId);
      this._append('turn.failed', {
        turn_id: turnId,
        member_id: member.member_id,
        round_index: roundIndex,
        thread_id: disc.threadId,
        discussion_event_id: disc.eventId,
        error: `prompt failed: ${err.message}`,
      });
      return false;
    }

    row.admissionId = receipt && (receipt.admission_id || receipt.admissionId) || null;
    row.generation = receipt && (receipt.execution_generation ?? receipt.executionGeneration) || null;
    row.queued = receipt && receipt.status === 'queued';
    row.status = row.queued ? 'queued' : 'running';
    if (row.admissionId) {
      this.byAdmission.set(row.admissionId, row);
      const pending = this.pendingFrames.filter((frame) => (
        frame && frame.session_id === sessionId
        && (!frame.admission_id || frame.admission_id === row.admissionId)
      ));
      this.pendingFrames = this.pendingFrames.filter((frame) => !pending.includes(frame));
      for (const frame of pending) this.handleEvent(frame);
    }
    this._append('turn.admitted', {
      turn_id: turnId,
      member_id: member.member_id,
      discussion_event_id: disc.eventId,
      round_index: roundIndex,
      admission_id: row.admissionId,
      execution_generation: row.generation,
      queued: row.queued === true,
    });

    const deadline = Date.now() + this.turnTimeoutMs;
    let lastPoll = 0;
    while (!row.done) {
      if (row.cancelled) {
        this.active.delete(turnId);
        if (row.admissionId) this.byAdmission.delete(row.admissionId);
        this.dropApprovalsForSession(sessionId);
        this._append('turn.cancelled', {
          turn_id: turnId,
          member_id: member.member_id,
          member_index: this.memberIndex(member),
          round_index: roundIndex,
          thread_id: disc.threadId,
          discussion_event_id: disc.eventId,
          reason: 'member turn cancelled',
        });
        return false;
      }
      if (Date.now() >= deadline) {
        row.error = `turn timed out after ${Math.round(this.turnTimeoutMs / 60000)} min`;
        const generation = generationOf(row.generation);
        const interruptParams = { session_id: sessionId, profile: member.profile };
        if (Number.isFinite(generation)) interruptParams.execution_generation = generation;
        try {
          await this.rpc('session.interrupt', interruptParams);
        } catch {
          // the turn may already be gone
        }
        break;
      }

      if (Date.now() - lastPoll >= this.pollMs) {
        lastPoll = Date.now();
        let snapshot = null;
        try {
          snapshot = await this.resume(member, sessionId);
        } catch {
          // transient resume failure: retry on the next poll
        }
        if (snapshot) {
          this.syncApprovals(member, sessionId, snapshot);
          const waiting = [...this.approvals.values()].some((a) => a.session_id === sessionId);
          if (!row.done) {
            row.status = waiting ? 'waiting approval' : (row.queued ? 'queued' : 'running');
          }
          // A gateway without the event stream (or a lost subscription) still
          // yields the reply from history. Only one active row per session is
          // allowed to use this fallback: when several prompts are queued on one
          // session, every resume returns the same latest assistant row and would
          // otherwise be copied into every queued turn (the repeated-reply bug).
          if (!row.done && !row.streamed && Array.isArray(snapshot.messages)) {
            const otherActive = [...this.active.values()].some(
              (other) => other !== row && other.sessionId === sessionId && !other.done,
            );
            if (!otherActive) {
              const newMessages = snapshot.messages.slice(baseline);
              const assistant = [...newMessages].reverse()
                .find((m) => m.role === 'assistant' && norm(m.content));
              if (assistant && newMessages.some((m) => m.role === 'user')) {
                this.finalizeRow(row, { text: norm(assistant.content), status: 'complete' });
              }
            }
          }
        }
        if (!row.done && row.admissionId) {
          try {
            const current = await this.rpc('prompt.receipt', {
              session_id: sessionId,
              profile: member.profile,
              admission_id: row.admissionId,
              include_result: true,
            });
            if (current && current.status === 'terminal') {
              const result = current.result || {};
              const finalText = (result.result && result.result.final_response)
                ?? result.final_response ?? '';
              this.finalizeRow(row, {
                text: finalText,
                status: current.outcome === 'cancelled' ? 'interrupted' : 'complete',
                outcome: current.outcome,
              });
            }
          } catch {
            // receipt is a fallback; the stream is the primary path
          }
        }
      }
      await sleep(this.tickMs);
    }

    this.active.delete(turnId);
    if (row.admissionId) this.byAdmission.delete(row.admissionId);
    if (row.error) {
      this.dropApprovalsForSession(sessionId);
      this._append('turn.failed', {
        turn_id: turnId,
        member_id: member.member_id,
        member_index: this.memberIndex(member),
        round_index: roundIndex,
        thread_id: disc.threadId,
        discussion_event_id: disc.eventId,
        error: row.error,
      });
      return false;
    }

    const passed = row.passed === true;
    const text = passed ? '(pass)' : (row.text || '');
    const cited = (passed || noPeers || row.interrupted) ? []
      : citedPeers(text, this.members, disc.heard, member.profile);
    if (!passed) {
      disc.heard.add(member.profile);
      disc.messages += 1;
      disc.recent.push({ speaker: member.handle || member.profile, text });
      for (const p of cited) disc.cited.add(p);
    }
    this._append('message.member', {
      turn_id: turnId,
      discussion_event_id: disc.eventId,
      member_id: member.member_id,
      member_index: this.memberIndex(member),
      round_index: roundIndex,
      task_id: `task-${this.seq}`,
      text,
      parts: row.parts,
      passed,
      interrupted: row.interrupted === true,
      thread_id: disc.threadId,
      peer_targets: cited,
      peer_names: cited.map((p) => this.members.find((m) => m.profile === p)?.display_name || p),
      asks_peer: cited.length > 0,
    });

    // The turn is over: re-read the prompt table so settled approvals do not linger
    // as a stale card (the poll loop runs only while the turn is live).
    try {
      const finalSnapshot = await this.resume(member, sessionId);
      this.syncApprovals(member, sessionId, finalSnapshot);
    } catch {
      // the session may already be gone; its approvals are dropped below
    }
    this.dropApprovalsForSession(sessionId);
    this._append('turn.settled', {
      turn_id: turnId,
      discussion_event_id: disc.eventId,
      member_id: member.member_id,
      member_index: this.memberIndex(member),
      round_index: roundIndex,
      task_id: `task-${this.seq}`,
      passed,
      message_event_id: null,
      thread_id: disc.threadId,
      seen_through_seq: this.seq,
    });
    return !passed;
  }

  _finishDiscussion(disc) {
    if (!disc) return;
    this.discussions.delete(disc.threadId ?? disc.eventId);
    this.discussionByEvent.delete(disc.eventId);
    this.bounded.delete(disc.eventId);
  }

  async runDiscussion(disc, { startRound = 0, startIndex = 0 } = {}) {
    if (!disc) return;
    if (disc.cancelled) {
      this._append('room.activity', {
        discussion_event_id: disc.eventId,
        status: 'stopped',
        reason_code: 'stop_requested',
        thread_id: disc.threadId,
      });
      this._finishDiscussion(disc);
      return;
    }
    const budget = budgetFor(this.members.length);
    let round = startRound;
    while (round < MAX_ROUNDS) {
      if (disc.cancelled) {
        this._append('room.activity', {
          discussion_event_id: disc.eventId,
          status: 'stopped',
          reason_code: 'stop_requested',
          thread_id: disc.threadId,
        });
        this._finishDiscussion(disc);
        return;
      }
      const firstIndex = round === startRound ? startIndex : 0;
      const responders = (round === 0
        ? disc.responders
        : [...disc.cited].filter((p) => !disc.heard.has(p))).slice(firstIndex);
      if (!responders.length) {
        this._append('room.activity', {
          discussion_event_id: disc.eventId,
          status: 'settled',
          reason_code: 'silent_round',
          thread_id: disc.threadId,
        });
        this._finishDiscussion(disc);
        return;
      }
      for (let offset = 0; offset < responders.length; offset += 1) {
        if (disc.cancelled) {
          this._append('room.activity', {
            discussion_event_id: disc.eventId,
            status: 'stopped',
            reason_code: 'stop_requested',
            thread_id: disc.threadId,
          });
          this._finishDiscussion(disc);
          return;
        }
        if (disc.messages >= budget) {
          disc.bounded = true;
          disc.pausedRound = round;
          disc.pausedIndex = firstIndex + offset;
          this.bounded.set(disc.eventId, disc);
          this._append('room.activity', {
            discussion_event_id: disc.eventId,
            status: 'bounded',
            reason_code: 'max_messages',
            thread_id: disc.threadId,
          });
          return;
        }
        const profile = responders[offset];
        const member = this.members.find((m) => m.profile === profile);
        if (!member) continue;
        await this.runMember(disc, member, round);
        if (disc.cancelled) {
          this._append('room.activity', {
            discussion_event_id: disc.eventId,
            status: 'stopped',
            reason_code: 'stop_requested',
            thread_id: disc.threadId,
          });
          this._finishDiscussion(disc);
          return;
        }
      }
      round += 1;
    }
    this._append('room.activity', {
      discussion_event_id: disc.eventId,
      status: 'bounded',
      reason_code: 'max_rounds',
      thread_id: disc.threadId,
    });
    this._finishDiscussion(disc);
  }
}
