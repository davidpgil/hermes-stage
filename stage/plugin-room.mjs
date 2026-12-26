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

import { writeFileSync, unlinkSync } from 'node:fs';
import { finalBubbleText, ensureFinalText } from './turn-parts.mjs';
import { retryRpc } from './rpc-retry.mjs';
import {
  ROOM_NAME, TURN_TIMEOUT_MS, POLL_MS, TICK_MS, MAX_EVENTS, MAX_PROMPT_CHARS,
  pickRuntimeFields, generationOf, resolveMentions, resolveResponders,
} from './room-protocol.mjs';
import { RoomEventStore } from './room-event-store.mjs';
import { RoomDialogueLog } from './room-dialogue.mjs';
import { runDiscussion, finishDiscussion } from './discussion-scheduler.mjs';
import { runMember, handleEvent } from './turn-runner.mjs';
import { MAX_PASTE_CHARS, MAX_PASTE_TOKENS, expandTokens } from './paste.mjs';
import { sliceGraphemes } from './text-utils.mjs';
import { showReasoning, CATALOG_TTL_MS, promptSizeEnabled, PROMPT_LEDGER_LOG_PATH, FOLD_REQUEST_PATH, addressFilterEnabled, SESSION_IDLE_MS, SESSION_CAP, WAKE_RATE_MAX, WAKE_RATE_WINDOW_MS, ROOM_TOKENS_PER_HOUR, SPEAK_CAP_MIN, SPEAK_CAP_MAX, SPEAK_CAP_START } from './stage-config.mjs';
import { WakeLimiter, HourlyTokenBudget, SpeakCap } from './runtime-budget.mjs';
import { estimateTokens } from './prompt-ledger.mjs';
import { profileShowsReasoning } from './profile-settings.mjs';
import { PromptLedger, makeLedgerEntry } from './prompt-ledger.mjs';
import { emptyHead, shouldFold, foldRequest, mergeFoldResult } from './summary-chain.mjs';
import { splitSlashCommand } from './commands.mjs';
import {
  formatAgents, formatCheckpoints, formatConfig, formatCronJobs, formatHistory,
  parseRollbackArg, parseTimestampArg,
} from './stock-commands.mjs';

export { buildMemberPrompt, resolveMentions, MAX_PROMPT_CHARS, MAX_RECENT_MESSAGE_CHARS, TRUNCATION_MARK } from './room-protocol.mjs';

/** Keep caller-supplied paste metadata bounded and shaped; never persist arbitrary payloads. */
function sanitizePastes(pastes, displayText = '') {
  if (!Array.isArray(pastes)) return null;
  const display = displayText == null ? '' : String(displayText);
  const out = [];
  for (const paste of pastes.slice(0, MAX_PASTE_TOKENS)) {
    if (!paste || typeof paste.label !== 'string' || typeof paste.text !== 'string') continue;
    if (display && !display.includes(paste.label)) continue;
    out.push({
      label: sliceGraphemes(paste.label, 160),
      text: sliceGraphemes(paste.text, MAX_PASTE_CHARS),
    });
  }
  return out.length ? out : null;
}

export class PluginRoom {
  constructor(rpc, members = [], {
    roomId = 'stage-room', name = ROOM_NAME, coordinator = 'default',
    turnTimeoutMs = TURN_TIMEOUT_MS, pollMs = POLL_MS, tickMs = TICK_MS,
    history = [], memberCursors = {},
    ledgerLogPath = PROMPT_LEDGER_LOG_PATH, foldRequestPath = FOLD_REQUEST_PATH,
  } = {}) {
    this.rpc = rpc;
    this.roomId = roomId;
    this.name = name;
    this.coordinator = coordinator;
    this.ledgerLogPath = ledgerLogPath;
    this.foldRequestPath = foldRequestPath;
    this.members = members;
    this.turnTimeoutMs = turnTimeoutMs;
    this.pollMs = pollMs;
    this.tickMs = tickMs;
    this.store = new RoomEventStore({ roomId, maxEvents: MAX_EVENTS });
    // Hidden gateway sessions are new on relaunch, so persisted cursors cannot
    // suppress the restored recap. The first prompt re-seeds from dialogue; the
    // cursor advances again after a successful submit.
    const bootCursors = Array.isArray(history) && history.length ? {} : memberCursors;
    this.dialogueLog = new RoomDialogueLog({ entries: history, memberCursors: bootCursors, members });
    this.sessions = new Map();
    this.sessionSubs = new Map();
    this.sessionInflight = new Map();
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
    this.slashChains = new Map();
    this.turnChains = new Map();
    this.profileSettings = new Map();
    this.catalogCache = new Map();
    this.catalogInflight = new Map();
    this.failedSubmits = new Map();
    // Each launch gets its own hidden member sessions. Reusing a titled
    // `Group: <room>` session would freeze that session's launch credentials;
    // after a config credential change the gateway refuses its turns
    // (launch_credentials_unavailable). A launch-unique title mints fresh
    // sessions under the current config.
    this.sessionTitle = this._mintSessionTitle();
    this.memberSessionTitles = new Map();
    // Prompt-size ledger: in-memory ring owned by this Node room driver, with an
    // optional JSONL debug log when --prompt-size is on. Not plugin_db(): the
    // Python plugin host is a separate process and Node cannot call it directly.
    this.promptLedger = new PromptLedger({
      logPath: this.ledgerLogPath,
      enabled: promptSizeEnabled(),
    });
    // Room summary chain: the head is folded by the Python plugin host's
    // ctx.llm.complete_structured through the stage-fold command. The Node
    // driver owns the head and the fold trigger; the head rides in the prompt
    // as the summary part.
    this.summaryHead = emptyHead();
    this.foldInflight = false;
    // Runtime scaling: idle sessions are evicted from the cache (the room
    // cursor and summary head live here, so the next turn re-creates the
    // session and still gets the dialogue since the cursor). The wake limiter
    // and hourly token budget are the plugin's own backpressure; the capacity
    // probe is display-only, the gateway's per-session busy FIFO does
    // admission, and the Kanban board bounds work processes.
    this.sessionLastUsed = new Map();
    this.sessionIdleMs = SESSION_IDLE_MS;
    this.sessionCap = SESSION_CAP;
    this.wakeLimiter = new WakeLimiter({ max: WAKE_RATE_MAX, windowMs: WAKE_RATE_WINDOW_MS });
    this.tokenBudget = new HourlyTokenBudget({ limit: ROOM_TOKENS_PER_HOUR });
    this.speakCap = new SpeakCap({ min: SPEAK_CAP_MIN, max: SPEAK_CAP_MAX, start: SPEAK_CAP_START });
    this.outbound = [];
    this.outboundBusy = false;
  }

  _mintSessionTitle() {
    return `Group: ${this.roomId} · ${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  /** Observe newly appended room events without the UI polling the local log. */
  subscribe(listener) {
    return this.store.subscribe(listener);
  }

  get seq() { return this.store.seq; }
  get cursor() { return this.store.cursor; }
  get events() { return this.store.events; }
  get listeners() { return this.store.listeners; }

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
    this.store.reset();
    this.dialogueLog.resetForReconnect();
    for (const disc of new Set([
      ...this.discussions.values(),
      ...this.discussionByEvent.values(),
      ...this.bounded.values(),
    ])) {
      disc.cancelled = true;
    }
    this.sessions.clear();
    this.sessionSubs.clear();
    this.sessionLastUsed.clear();
    this.sessionInflight.clear();
    this.sessionMembers.clear();
    this.reasoningSessions.clear();
    for (const row of this.active.values()) {
      if (row) row.cancelled = true;
    }
    this.active.clear();
    this.byAdmission.clear();
    this.pendingFrames = [];
    this.approvals.clear();
    this.discussions.clear();
    this.discussionByEvent.clear();
    this.bounded.clear();
    this.runtimes.clear();
    this.slashChains.clear();
    this.turnChains.clear();
    this.catalogCache.clear();
    this.catalogInflight.clear();
    this.failedSubmits.clear();
    // A reconnect after a config change also needs fresh sessions, not the
    // same launch-frozen credentials.
    this.sessionTitle = this._mintSessionTitle();
    this.memberSessionTitles = new Map();
    this.outboundBusy = false;
    this.outbound = [];
    this.speakCap = new SpeakCap({ min: SPEAK_CAP_MIN, max: SPEAK_CAP_MAX, start: SPEAK_CAP_START });
    this._notify();
  }

  enqueueDiscussion(disc) {
    this.outbound.push(disc);
    this.drainOutbound();
  }

  drainOutbound() {
    if (this.outboundBusy) return;
    const disc = this.outbound.shift();
    if (!disc) return;
    this.outboundBusy = true;
    const startRound = disc.startRound || 0;
    const startIndex = disc.startIndex || 0;
    const startProfile = disc.startProfile || '';
    disc.startRound = 0;
    disc.startIndex = 0;
    disc.startProfile = '';
    this.runDiscussion(disc, { startRound, startIndex, startProfile }).catch((err) => {
      this._append('member.unavailable', {
        error: `Discussion failed: ${err.message}`,
        reason_code: 'discussion_failed',
      });
    }).finally(() => {
      this.outboundBusy = false;
      this.drainOutbound();
    });
  }

  /** Wake subscribers without appending a log row (an out-of-band state change). */
  _notify() {
    this.store.notify();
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

  /**
   * Add a member to the running thread (a mention pulled it into the group).
   * A member joining an existing thread starts at the current sequence so it
   * does not replay the backlog; the summary head carries the folded state.
   */
  addMember(member) {
    if (!member || !member.profile) return false;
    if (this.members.some((m) => m.profile === member.profile)) return false;
    this.members.push(member);
    if (!this.dialogueLog.cursors.has(member.profile)) {
      this.dialogueLog.cursors.set(member.profile, this.dialogueLog.seq);
    }
    return true;
  }

  /** Remove a member from the running thread (the group dissolved). */
  removeMember(profile) {
    const before = this.members.length;
    this.members = this.members.filter((m) => m.profile !== profile);
    if (this.members.length === before) return false;
    this._dropSession(profile);
    return true;
  }

  _append(kind, payload, actor = { kind: 'gateway', id: 'stage-plugin' }) {
    const event = this.store.append(kind, payload, actor);
    this.dialogueLog.record(event, this.members);
    return event;
  }

  /** Snapshot of dialogue and per-member cursors persisted with the room state. */
  exportDialogueState() {
    return this.dialogueLog.export();
  }

  /** Dialogue since this member's last turn, oldest first. */
  memberCatchup(member, options = {}) {
    return this.dialogueLog.catchupFor(member && member.profile, options);
  }

  /** Record one per-turn prompt-size ledger entry (observability only). */
  recordPromptSize(entry) {
    return this.promptLedger.record(makeLedgerEntry(entry));
  }

  /**
   * Fold the room dialogue into the summary head at a round boundary. The
   * Python plugin host performs the model call (ctx.llm.complete_structured)
   * through the stage-fold command; the fold runs off the round loop and a
   * failure leaves the previous head in place.
   */
  maybeFoldSummary(roundIndex, { force = false } = {}) {
    const foldPath = this.foldRequestPath;
    if (this.foldInflight || !addressFilterEnabled() || !foldPath) return null;
    const head = this.summaryHead || emptyHead();
    const lastSeq = Number(head.as_of_seq) || 0;
    const entries = this.dialogueLog.entries.filter((entry) => Number(entry.seq) > lastSeq);
    if (!force && !shouldFold({ round: roundIndex, head, entriesSinceFold: entries.length })) return null;
    const profile = [...this.sessions.keys()].find((p) => this.sessions.get(p));
    const sessionId = profile ? this.sessions.get(profile) : null;
    if (!profile || !sessionId) return null;
    this.foldInflight = true;
    const request = foldRequest({ room: this.name, head, entries });
    return (async () => {
      try {
        writeFileSync(foldPath, JSON.stringify(request), { mode: 0o600 });
        const directive = await this.rpc('slash.exec', {
          command: `stage-fold ${JSON.stringify(foldPath)}`,
          session_id: sessionId,
          profile,
        });
        const output = directive && typeof directive === 'object' ? directive.output : '';
        const parsed = JSON.parse(String(output || '{}'));
        if (parsed && !parsed.error) {
          this.summaryHead = mergeFoldResult(head, parsed, roundIndex);
          const foldedSeq = entries.reduce((max, entry) => Math.max(max, Number(entry.seq) || 0), lastSeq);
          this.summaryHead.as_of_seq = Math.max(Number(this.summaryHead.as_of_seq) || 0, foldedSeq);
          this._notify();
        }
      } catch {
        // A fold failure leaves the previous head in place.
      } finally {
        this.foldInflight = false;
        try { unlinkSync(foldPath); } catch { /* best effort */ }
      }
    })();
  }

  advanceMemberCursor(profile, seq) {
    this.dialogueLog.advance(profile, seq);
  }

  /**
   * `/stage compact`: fold the room state head now, at the current round
   * boundary. Returns false when no fold could start (no session yet, a fold
   * already in flight, or the fold path is unset).
   */
  compactNow() {
    const round = this.dialogueLog.entries.reduce(
      (max, entry) => Math.max(max, Number(entry.round) || 0), 0,
    );
    return Boolean(this.maybeFoldSummary(round, { force: true }));
  }

  /**
   * Profile of the member who spoke most recently. Passes and own echoes are
   * not dialogue entries, so a bare STAGE message follows real speech only.
   */
  lastSpeakerProfile() {
    const entries = this.dialogueLog.entries;
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i];
      if (!entry || entry.kind !== 'member' || !entry.profile) continue;
      if (this.members.some((m) => m && m.profile === entry.profile)) return entry.profile;
    }
    return null;
  }

  state() {
    this.evictIdleSessions();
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

  poll(sinceSeq = this.store.cursor) {
    const events = this.store.events.filter((e) => e.seq > sinceSeq);
    if (events.length) this.store.cursor = events[events.length - 1].seq;
    return { events, state: this.state() };
  }

  async ensureSession(member) {
    if (!member || !member.profile) throw new Error('session create: profile missing');
    const profile = member.profile;
    if (this.sessions.has(profile)) {
      this.touchSession(profile);
      return this.sessions.get(profile);
    }
    const inflight = this.sessionInflight.get(profile);
    if (inflight) return inflight;
    this.evictIdleSessions();
    const pending = this._openSession(member);
    this.sessionInflight.set(profile, pending);
    try {
      return await pending;
    } finally {
      this.sessionInflight.delete(profile);
    }
  }

  setCapacity(gates) {
    const list = gates instanceof Map ? [...gates.values()] : Array.isArray(gates) ? gates : [];
    const min = list.length
      ? Math.min(...list.map((gate) => Math.max(1, Number(gate && gate.max) || 1)))
      : SPEAK_CAP_MAX;
    const max = Math.max(SPEAK_CAP_MIN, Math.min(SPEAK_CAP_MAX, min));
    this.speakCap = new SpeakCap({ min: SPEAK_CAP_MIN, max, start: max });
  }

  /** Mark a profile's session as used now (LRU and idle-TTL input). */
  touchSession(profile, now = Date.now()) {
    if (profile) this.sessionLastUsed.set(profile, now);
  }

  /**
   * Drop idle sessions past the idle TTL, then the least-recently-used idle
   * sessions over the cache cap. A session with an active turn or a pending
   * approval is never evicted. The room cursor and summary head live on the
   * room, so the next turn re-creates the session and still receives the
   * dialogue since the cursor.
   */
  evictIdleSessions(now = Date.now()) {
    const busy = new Set();
    for (const row of this.active.values()) {
      if (row && row.member && row.sessionId) busy.add(row.member.profile);
    }
    for (const approval of this.approvals.values()) {
      const member = approval && approval.session_id ? this.sessionMembers.get(approval.session_id) : null;
      if (member) busy.add(member.profile);
    }
    let evicted = 0;
    for (const [profile, at] of [...this.sessionLastUsed]) {
      if (busy.has(profile)) continue;
      if (now - at >= this.sessionIdleMs) {
        this._dropSession(profile);
        evicted += 1;
      }
    }
    const idle = [...this.sessions.keys()]
      .filter((profile) => !busy.has(profile))
      .sort((a, b) => (this.sessionLastUsed.get(a) || 0) - (this.sessionLastUsed.get(b) || 0));
    while (this.sessions.size > this.sessionCap && idle.length) {
      this._dropSession(idle.shift());
      evicted += 1;
    }
    return evicted;
  }

  _dropSession(profile) {
    void this.detachSession(profile, 'idle');
    const sessionId = this.sessions.get(profile);
    this.sessions.delete(profile);
    this.sessionSubs.delete(profile);
    this.sessionLastUsed.delete(profile);
    if (sessionId) {
      this.sessionMembers.delete(sessionId);
      this.reasoningSessions.delete(sessionId);
    }
  }

  rememberSubscription(profile, snap) {
    const sub = snap && (snap.subscription_id || snap.subscriptionId);
    if (profile && sub) this.sessionSubs.set(profile, String(sub));
  }

  async detachSession(profile, endReason = 'replaced') {
    const sessionId = this.sessions.get(profile);
    const sub = this.sessionSubs.get(profile);
    if (!sessionId || !sub) return;
    try {
      await this.rpc('session.detach', {
        session_id: sessionId,
        subscription_id: sub,
        end_reason: endReason,
        profile,
      });
    } catch { /* best effort: the next create still proceeds */ }
  }

  /**
   * Check the plugin's own backpressure before a member turn: the per-profile
   * wake rate limit and the room's rolling hourly token budget. The tokens are
   * reserved and the wake recorded here, before the async submit, so a
   * concurrent batch cannot all pass the check and overshoot the budget. A
   * refused submit refunds the tokens (refundTurn).
   */
  admitTurn(member, prompt, now = Date.now()) {
    const tokens = estimateTokens(String(prompt || '').length);
    if (this.tokenBudget.limit && this.tokenBudget.remaining(now) < tokens) {
      return { ok: false, reason: 'token_budget', tokens };
    }
    if (!this.wakeLimiter.allow(member.profile, now)) {
      return { ok: false, reason: 'wake_rate_limited', tokens };
    }
    if (this.speakCap && !this.speakCap.allow()) {
      return { ok: false, reason: 'speak_cap', tokens };
    }
    this.tokenBudget.spend(tokens, now);
    this.wakeLimiter.record(member.profile, now);
    return { ok: true, reason: '', tokens };
  }

  /** Refund a reserved turn whose submit was refused. */
  refundTurn(tokens, now = Date.now(), profile = '') {
    const n = Math.max(0, Math.floor(Number(tokens) || 0));
    if (n) this.tokenBudget.refund(n, now);
    if (profile) this.wakeLimiter.refund(profile, now);
  }

  /**
   * Open hidden sessions before the first message. Failures stay quiet: the
   * next ensureSession call tries again. Does not mark a profile awake.
   *
   * Pass only the profiles that should start ready (the default, and the
   * focused lens). Other members open on their first addressed turn.
   */
  prewarmSessions(members, { priority = [], concurrency = 2 } = {}) {
    const list = (members || []).filter((m) => m && m.profile);
    if (!list.length) return Promise.resolve();
    const prioritySet = new Set((priority || []).filter(Boolean));
    const ordered = [
      ...list.filter((m) => prioritySet.has(m.profile)),
      ...list.filter((m) => !prioritySet.has(m.profile)),
    ];
    const seen = new Set();
    const queue = ordered.filter((m) => {
      if (seen.has(m.profile)) return false;
      seen.add(m.profile);
      return true;
    });
    const limit = Math.max(1, Math.min(Number(concurrency) || 1, queue.length));
    let next = 0;
    const worker = async () => {
      while (true) {
        const index = next++;
        if (index >= queue.length) return;
        try {
          await this.ensureSession(queue[index]);
        } catch {
          // A failed prewarm stays quiet; the next ensureSession retries.
        }
      }
    };
    return Promise.all(Array.from({ length: limit }, worker)).then(() => {});
  }

  /** Install the per-profile presentation settings fetched over the gateway. */
  setProfileSettings(settings) {
    this.profileSettings = settings instanceof Map ? settings : new Map(Object.entries(settings || {}));
  }

  /** Whether this profile's config shows reasoning (global env override wins). */
  profileShowsReasoning(profile) {
    return profileShowsReasoning(this.profileSettings.get(profile), showReasoning());
  }

  async _openSession(member) {
    const title = this.memberSessionTitles.get(member.profile) || this.sessionTitle;
    const snap = await this.rpc('session.create', {
      profile: member.profile,
      source: 'tui',
      title,
      hidden: true,
      request_id: `stage-create-${member.profile}-${title}`,
    });
    const sessionId = snap.session_id;
    this.sessions.set(member.profile, sessionId);
    this.rememberSubscription(member.profile, snap);
    this.touchSession(member.profile);
    this.sessionMembers.set(sessionId, member);
    void this.refreshRuntime(member.profile);
    // The gateway only streams reasoning.delta for a session whose show_reasoning
    // flag is on. This is a session-scoped display control, not a config write.
    // The profile's own display.show_reasoning decides; HERMES_STAGE_SHOW_REASONING=0
    // remains a global override for a silent demo.
    if (this.profileShowsReasoning(member.profile) && !this.reasoningSessions.has(sessionId)) {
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
    const snap = await this.rpc('session.resume', { session_id: sessionId, profile: member.profile });
    this.rememberSubscription(member.profile, snap);
    return snap;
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
      if (!row.sessionId) continue;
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
    const resumeProfile = disc.pausedProfile || '';
    disc.bounded = false;
    disc.cancelled = false;
    disc.messages = 0;
    disc.pausedRound = 0;
    disc.pausedIndex = 0;
    disc.pausedProfile = '';
    disc.startRound = resumeRound;
    disc.startIndex = resumeIndex;
    disc.startProfile = resumeProfile;
    this.bounded.delete(eventId);
    this._append('room.activity', {
      status: 'continued',
      reason_code: 'continued',
      discussion_event_id: eventId,
      thread_id: disc.threadId,
    });
    this.enqueueDiscussion(disc);
    return { resumed: true, eventId, round: resumeRound, index: resumeIndex, profile: resumeProfile };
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

  async send(text, { threadId, displayText, pastes, routeText } = {}) {
    const bodyText = sliceGraphemes(String(text), MAX_PROMPT_CHARS);
    const payload = { text: bodyText, thread_id: threadId };
    const display = displayText == null ? bodyText : String(displayText);
    const safePastes = sanitizePastes(pastes, display);
    const rebuilt = expandTokens(display, safePastes || []);
    if (rebuilt.trim().toLowerCase() === bodyText.trim().toLowerCase()) {
      if (displayText != null) payload.display_text = display;
      if (safePastes) payload.pastes = safePastes;
    } else {
      // The chip display and the model payload diverged; keep the sent body and
      // drop the compact display rather than persisting a misleading transcript.
      payload.display_text = bodyText;
    }
    const route = routeText == null ? bodyText : String(routeText);
    const mentioned = resolveMentions(route, this.members);
    const responders = resolveResponders({
      mentioned,
      members: this.members,
      lastSpeaker: this.lastSpeakerProfile(),
    });
    // Record the resolved targets on the bubble so a profile lens can show the
    // messages addressed to it. A bare STAGE message resolves to the last
    // speaker (or the roster before anyone has spoken), not to the whole room.
    const targets = responders.map((profile) => {
      const member = this.members.find((m) => m.profile === profile);
      return member ? (member.display_name || profile) : profile;
    });
    if (targets.length) payload.targets = targets;
    // Profiles this message is addressed to (Phase 1 address filter). The
    // dialogue log stores this so a member's catchup can deliver only the
    // entries addressed to it.
    payload.addresses = responders;
    const userEvent = this._append('message.user', payload, { kind: 'user', id: 'desktop' });
    const disc = {
      eventId: userEvent.event_id,
      threadId,
      responders,
      cited: new Set(responders),
      heard: new Set(),
      messages: 0,
      recent: [{ speaker: 'You', text: bodyText }],
    };
    this.discussions.set(threadId ?? disc.eventId, disc);
    this.discussionByEvent.set(disc.eventId, disc);
    this.enqueueDiscussion(disc);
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

  async _slashDirective(member, sessionId, command) {
    let slashErr = null;
    try {
      const directive = await this.rpc('slash.exec', {
        command,
        session_id: sessionId,
        profile: member.profile,
      });
      if (directive) return directive;
    } catch (err) {
      slashErr = err;
    }
    const { name, arg } = splitSlashCommand(command);
    try {
      const directive = await this.rpc('command.dispatch', {
        name,
        arg,
        session_id: sessionId,
        profile: member.profile,
      });
      if (directive) return directive;
    } catch (err) {
      const msg = String(err && err.message || err);
      if (slashErr && /not a quick\/plugin\/(?:bundle\/)?skill command/i.test(msg)) {
        throw slashErr;
      }
      throw err;
    }
    if (slashErr) throw slashErr;
    throw new Error(`/${command}: no reply from the gateway`);
  }

  async _runSlash(profile, command, display, hops = 0) {
    const member = this.members.find((m) => m.profile === profile);
    if (!member) throw new Error(`unknown profile: ${profile}`);
    const sessionId = await this.ensureSession(member);
    const directive = await this._slashDirective(member, sessionId, command);
    if (!directive) throw new Error(`/${command}: no reply from the gateway`);
    if (directive.type === 'alias' && String(directive.target || '').trim()) {
      if (hops >= 5) throw new Error(`/${command}: alias loop`);
      const target = String(directive.target).trim().replace(/^\//, '');
      return this._runSlash(profile, target, `/${target}`, hops + 1);
    }
    if (directive.type === 'prefill' && String(directive.message || '').trim()) {
      return { prefill: directive.message, notice: String(directive.notice || '').trim(), directive };
    }
    if (directive.type === 'skill' && String(directive.message || '').trim()) {
      const threadId = `skill-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const userEvent = this._append('message.user', {
        text: display,
        thread_id: threadId,
        targets: [member.display_name || member.profile],
        addresses: [member.profile],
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
      } finally {
        finishDiscussion(this, disc);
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
        addresses: [member.profile],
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
      } finally {
        finishDiscussion(this, disc);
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

  _logCommand(member, command, display, output) {
    const text = String(output || '').trim() || `✓ /${String(command || '').trim()} done`;
    const event = this._append('command.output', {
      member_id: member.member_id,
      profile: member.profile,
      command: String(command || '').trim(),
      display: String(display || '').trim(),
      output: text,
    }, { kind: 'stage', id: 'command' });
    return { output: text, event };
  }

  rememberFailedSubmit(member, disc, roundIndex) {
    if (!member || !member.profile || !disc) return;
    this.failedSubmits.set(member.profile, {
      profile: member.profile,
      eventId: disc.eventId,
      threadId: disc.threadId || disc.eventId,
      roundIndex: Number(roundIndex) || 0,
    });
  }

  hasFailedSubmit(profile) {
    return this.failedSubmits.has(profile);
  }

  async retryFailedSubmit(profile) {
    const rec = this.failedSubmits.get(profile);
    if (!rec) return { ok: false, error: 'no failed submit' };
    const member = this.members.find((m) => m.profile === profile);
    if (!member) return { ok: false, error: `unknown profile: ${profile}` };
    this.failedSubmits.delete(profile);
    const live = this.discussions.get(rec.threadId) || this.discussionByEvent.get(rec.eventId);
    const disc = live || {
      eventId: rec.eventId,
      threadId: rec.threadId,
      responders: [profile],
      cited: new Set([profile]),
      heard: new Set(),
      messages: 0,
      recent: [],
    };
    if (disc.heard && typeof disc.heard.delete === 'function') disc.heard.delete(profile);
    const ok = await this.runMember(disc, member, rec.roundIndex);
    return { ok: Boolean(ok) };
  }

  async resetMemberSession(member, title = '') {
    if (this.activeRowFor(member.profile)) {
      return this._logCommand(member, 'new', '/new', 'cannot replace a session while a turn is active');
    }
    await this.detachSession(member.profile, 'new_session');
    this._dropSession(member.profile);
    const nextTitle = String(title || '').trim() || this._mintSessionTitle();
    this.memberSessionTitles.set(member.profile, nextTitle);
    await this.ensureSession(member);
    void this.refreshRuntime(member.profile);
    return this._logCommand(member, 'new', '/new', `new session for ${member.profile}`);
  }

  async runStockCommand(profile, stock) {
    const member = this.members.find((m) => m.profile === profile);
    if (!member) throw new Error(`unknown profile: ${profile}`);
    const name = stock && stock.name;
    const arg = String((stock && stock.arg) || '');
    const display = `/${(stock && stock.raw) || name}${arg ? ` ${arg}` : ''}`;
    if (name === 'redraw') return { redraw: true, output: 'redraw' };
    if (name === 'new') return this.resetMemberSession(member, arg);
    if (name === 'timestamps') {
      const current = this.profileSettings.get(member.profile);
      const parsed = parseTimestampArg(arg, current ? current.timestamps !== false : true);
      if (parsed.mode === 'usage') return this._logCommand(member, 'timestamps', display, 'usage: /timestamps [on|off|status]');
      if (parsed.mode === 'status') {
        return this._logCommand(member, 'timestamps', display, `timestamps ${parsed.value ? 'on' : 'off'}`);
      }
      try {
        await this.rpc('config.set', {
          key: 'timestamps',
          value: parsed.value ? 'on' : 'off',
          profile: member.profile,
        });
      } catch (err) {
        return this._logCommand(member, 'timestamps', display, `timestamps: ${err.message}`);
      }
      const prev = this.profileSettings.get(member.profile) || {};
      this.profileSettings.set(member.profile, { ...prev, timestamps: parsed.value });
      this._notify();
      return { ...this._logCommand(member, 'timestamps', display, `timestamps ${parsed.value ? 'on' : 'off'}`), timestamps: parsed.value, profile: member.profile };
    }
    if (name === 'cron') {
      const mode = arg.trim().toLowerCase();
      if (mode && mode !== 'list') {
        return this._logCommand(member, 'cron', display, 'usage: /cron');
      }
      const result = await this.rpc('cron.manage', {
        action: 'list',
        profile: member.profile,
        include_disabled: true,
      });
      return this._logCommand(member, 'cron', display, formatCronJobs(result));
    }
    const sessionId = await this.ensureSession(member);
    if (name === 'history') {
      const result = await this.rpc('session.history', { session_id: sessionId, profile: member.profile });
      return this._logCommand(member, 'history', display, formatHistory(result));
    }
    if (name === 'save') {
      const result = await this.rpc('session.save', { session_id: sessionId, profile: member.profile });
      const path = result && (result.file || result.path);
      return this._logCommand(member, 'save', display, path ? `saved ${path}` : 'saved');
    }
    if (name === 'config') {
      const result = await this.rpc('config.get', { key: 'full', session_id: sessionId, profile: member.profile });
      return this._logCommand(member, 'config', display, formatConfig(result));
    }
    if (name === 'rollback') {
      const parsed = parseRollbackArg(arg);
      if (parsed.action === 'usage') {
        return this._logCommand(member, 'rollback', display, 'usage: /rollback [list|diff <hash>|<hash|n> [--all]]');
      }
      if (parsed.action === 'list') {
        const listed = await this.rpc('rollback.list', { session_id: sessionId, profile: member.profile });
        return this._logCommand(member, 'rollback', display, formatCheckpoints(listed));
      }
      if (parsed.action === 'diff') {
        const shown = await this.rpc('rollback.diff', {
          session_id: sessionId, profile: member.profile, hash: parsed.hash,
        });
        const stat = shown && shown.stat ? String(shown.stat) : '';
        const diff = shown && shown.diff ? String(shown.diff) : '';
        const body = [stat, diff].filter(Boolean).join('\n') || 'no diff';
        return this._logCommand(member, 'rollback', display, body.length > 4000 ? `${body.slice(0, 4000).trimEnd()}…` : body);
      }
      const restored = await this.rpc('rollback.restore', {
        session_id: sessionId,
        profile: member.profile,
        hash: parsed.hash,
        ...(parsed.file ? { file_path: parsed.file } : {}),
        ...(parsed.all ? { all: true } : {}),
      });
      const ok = restored && restored.success !== false;
      return this._logCommand(member, 'rollback', display, ok
        ? `restored ${parsed.hash}`
        : String((restored && (restored.error || restored.reason)) || 'rollback failed'));
    }
    if (name === 'agents') {
      let agents = {};
      let processes = {};
      const errors = [];
      try { agents = await this.rpc('agents.list', { profile: member.profile }); } catch (err) { errors.push(`agents: ${err.message}`); }
      try { processes = await this.rpc('process.list', { session_id: sessionId, profile: member.profile }); } catch (err) { errors.push(`process: ${err.message}`); }
      return this._logCommand(member, 'agents', display, formatAgents(agents, processes, errors));
    }
    if (name === 'bg' || name === 'btw') {
      if (!arg) return this._logCommand(member, name, display, `usage: /${name} <prompt>`);
      const method = name === 'bg' ? 'prompt.background' : 'prompt.btw';
      const result = await this.rpc(method, { session_id: sessionId, profile: member.profile, text: arg });
      const task = result && result.task_id;
      return this._logCommand(member, name, display, task ? `${name} ${task}` : `${name} started`);
    }
    if (name === 'branch') {
      if (this.activeRowFor(member.profile)) {
        return this._logCommand(member, 'branch', display, 'cannot branch while a turn is active');
      }
      const runtime = this.runtimes.get(member.profile) || {};
      const result = await this.rpc('session.mutate', {
        session_id: sessionId,
        profile: member.profile,
        operation: 'branch',
        request_id: `stage-branch-${Date.now()}`,
        expected_revision: runtime.revision,
        expected_generation: runtime.generation,
        payload: arg ? { name: arg } : {},
      });
      const nextId = result && (result.branched_session_id || result.session_id);
      if (nextId) {
        await this.detachSession(member.profile, 'branch');
        this._dropSession(member.profile);
        this.sessions.set(member.profile, nextId);
        this.rememberSubscription(member.profile, result);
        this.sessionMembers.set(nextId, member);
        this.touchSession(member.profile);
        void this.refreshRuntime(member.profile);
      }
      return this._logCommand(member, 'branch', display, nextId
        ? `branched to ${result.title || nextId}`
        : 'branch failed');
    }
    if (name === 'model') {
      if (!arg) {
        const runtime = this.runtimes.get(member.profile) || {};
        const current = runtime.model || '';
        return this._logCommand(member, 'model', display, current
          ? `model ${current}\nusage: /model <name> [--global|--once]`
          : 'usage: /model <name> [--global|--once]');
      }
      const runtime = this.runtimes.get(member.profile) || {};
      const result = await this.rpc('session.mutate', {
        session_id: sessionId,
        profile: member.profile,
        operation: 'model',
        request_id: `stage-model-${Date.now()}`,
        expected_revision: runtime.revision,
        expected_generation: runtime.generation,
        payload: { model: arg },
      });
      if (result && result.confirm_required) {
        return this._logCommand(member, 'model', display, result.confirm_message || result.warning || 'confirm required: re-run with the same model');
      }
      void this.refreshRuntime(member.profile);
      const label = (result && result.value) || arg;
      return this._logCommand(member, 'model', display, result && result.deferred
        ? `model ${label} queued for the next turn`
        : `model ${label}`);
    }
    if (name === 'resume') {
      if (!arg) return this._logCommand(member, 'resume', display, 'usage: /resume <session_id>');
      if (this.activeRowFor(member.profile)) {
        return this._logCommand(member, 'resume', display, 'cannot resume while a turn is active');
      }
      const result = await this.rpc('session.resume', { session_id: arg, profile: member.profile });
      const nextId = (result && result.session_id) || arg;
      await this.detachSession(member.profile, 'resume');
      this._dropSession(member.profile);
      this.sessions.set(member.profile, nextId);
      this.rememberSubscription(member.profile, result);
      this.sessionMembers.set(nextId, member);
      this.touchSession(member.profile);
      void this.refreshRuntime(member.profile);
      return this._logCommand(member, 'resume', display, `resumed ${nextId}`);
    }
    if (name === 'reload') {
      return this.runSlash(member.profile, `reload${arg ? ` ${arg}` : ''}`, display);
    }
    throw new Error(`unsupported stock command: /${name}`);
  }

  async submitSkill(profile, command, display) {
    return this.runSlash(profile, command, display);
  }

  peekSlashCatalog(profile) {
    const cached = this.catalogCache.get(profile);
    return cached ? cached.catalog : null;
  }

  async slashCatalog(profile) {
    const cached = this.catalogCache.get(profile);
    const fresh = cached && Date.now() - cached.at < CATALOG_TTL_MS;
    if (fresh) return cached.catalog;
    const inflight = this.catalogInflight.get(profile);
    if (inflight) return cached ? cached.catalog : inflight;
    const sessionId = this.sessions.get(profile);
    const params = sessionId ? { profile, session_id: sessionId } : { profile };
    const pending = this.rpc('commands.catalog', params).then((catalog) => {
      this.catalogCache.set(profile, { at: Date.now(), catalog });
      return catalog;
    }).finally(() => {
      this.catalogInflight.delete(profile);
    });
    this.catalogInflight.set(profile, pending);
    if (cached) {
      pending.catch(() => {});
      return cached.catalog;
    }
    return pending;
  }

  async completePath(profile, word) {
    const token = String(word || '');
    if (!token) return [];
    const params = { word: token };
    if (profile) params.profile = profile;
    const sessionId = profile ? this.sessions.get(profile) : null;
    if (sessionId) params.session_id = sessionId;
    let items = [];
    try {
      const result = await this.rpc('complete.path', params);
      items = Array.isArray(result && result.items) ? result.items.slice() : [];
    } catch {
      items = [];
    }
    if (token.toLowerCase().startsWith('@session:')) {
      const query = token.slice('@session:'.length).toLowerCase();
      try {
        const listed = await this.rpc('session.list', {
          ...(profile ? { profile } : {}),
          limit: 30,
        });
        const sessions = Array.isArray(listed && listed.sessions) ? listed.sessions : [];
        const seen = new Set(items.map((item) => String(item.text || '')));
        for (const row of sessions) {
          const id = String(row.id || row.session_id || '');
          const title = String(row.title || id);
          if (!id) continue;
          if (query && !id.toLowerCase().includes(query) && !title.toLowerCase().includes(query)) continue;
          const text = `@session:${id}`;
          if (seen.has(text)) continue;
          seen.add(text);
          items.push({ text, display: text, meta: title });
        }
      } catch { /* session listing is optional */ }
    }
    return items;
  }

  async sessionIdForProfile(profile) {
    const member = this.members.find((m) => m.profile === profile);
    if (!member) throw new Error(`unknown profile: ${profile}`);
    return await this.ensureSession(member);
  }

  /** Queue the host clipboard image on the profile session for its next turn. */
  async attachClipboardImage(profile) {
    const sessionId = await this.sessionIdForProfile(profile);
    return await this.rpc('clipboard.paste', { session_id: sessionId, profile });
  }

  /** Queue a gateway-visible image path on the profile session for its next turn. */
  async attachImage(profile, path) {
    const sessionId = await this.sessionIdForProfile(profile);
    return await this.rpc('image.attach', { session_id: sessionId, profile, path });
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
  async redirectMember(profile, text, display, opts = {}) {
    const member = this.members.find((m) => m.profile === profile);
    if (!member) throw new Error(`unknown profile: ${profile}`);
    const row = this.activeRowFor(profile);
    const generation = row ? generationOf(row.generation) : null;
    if (!row || !Number.isFinite(generation)) {
      return { status: 'inactive', redirected: false };
    }
    const bodyText = sliceGraphemes(String(text), MAX_PROMPT_CHARS);
    const response = await this.rpc('session.redirect', {
      session_id: row.sessionId,
      profile: member.profile,
      execution_generation: generation,
      text: bodyText,
    });
    const status = response && response.status;
    if (status === 'redirected' || status === 'queued') {
      const threadId = row.discussion.threadId;
      const payload = {
        text: bodyText,
        thread_id: threadId,
        targets: [member.display_name || member.profile],
        addresses: [member.profile],
      };
      const displayText = display == null ? bodyText : String(display);
      const pastes = sanitizePastes(opts.pastes, displayText);
      const rebuilt = expandTokens(displayText, pastes || []);
      if (rebuilt.trim().toLowerCase() === bodyText.trim().toLowerCase()) {
        payload.display_text = displayText;
        if (pastes) payload.pastes = pastes;
      } else {
        payload.display_text = bodyText;
      }
      const userEvent = this._append('message.user', payload, { kind: 'user', id: 'desktop' });
      row.discussion.recent.push({ speaker: 'You', text: bodyText });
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

  runDiscussion(disc, options = {}) {
    return runDiscussion(this, disc, options);
  }

  runMember(disc, member, roundIndex, options = {}) {
    return runMember(this, disc, member, roundIndex, options);
  }

  handleEvent(params) {
    return handleEvent(this, params);
  }
}
