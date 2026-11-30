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
const TURN_TIMEOUT_MS = 300000;
const POLL_MS = 1500;

const now = () => Date.now() / 1000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const norm = (s) => String(s || '').trim();
const isPass = (s) => !norm(s) || /^\(?\s*pass\s*\)?\.?$/i.test(norm(s));

/** Tokens in a user message: @handle only. There is no broadcast address. */
export function resolveMentions(text, members) {
  const raw = String(text || '');
  const handles = new Map(members.map((m) => [String(m.handle || m.profile).toLowerCase(), m.profile]));
  const out = [];
  const seen = new Set();
  for (const match of raw.matchAll(/@([A-Za-z0-9][A-Za-z0-9._:-]*)/g)) {
    const h = match[1].toLowerCase();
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

export function buildMemberPrompt({ roomName, member, members, recent, roundIndex }) {
  const handles = members.map((m) => `@${m.handle || m.profile}`).join(', ');
  const lines = [
    `[Discussion: "${roomName}"] You are @${member.handle || member.profile}, one participant with ${handles} and the user.`,
    '',
    `Round ${roundIndex + 1}. New messages since your last turn (oldest first):`,
  ];
  for (const msg of recent) lines.push(`  ${msg.speaker}: ${msg.text}`);
  lines.push(
    '',
    'Reply with your answer, result, or concrete blocker. To pull a teammate into the next round, mention them by @handle. Do not repeat points already made.',
  );
  return lines.join('\n');
}

export class PluginRoom {
  constructor(rpc, members = [], { roomId = 'stage-room', name = ROOM_NAME } = {}) {
    this.rpc = rpc;
    this.roomId = roomId;
    this.name = name;
    this.members = members;
    this.seq = 0;
    this.cursor = 0;
    this.events = [];
    this.sessions = new Map();
    this.active = new Map();
    this.approvals = new Map();
    this.discussions = new Map();
    this.stoppedThrough = 0;
    this.listeners = new Set();
  }

  /** Observe newly appended room events without the UI polling the local log. */
  subscribe(listener) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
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
      });
    }
    const pending = [...this.approvals.values()].map((a) => ({
      kind: 'approval',
      request_id: a.request_id,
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
    this.sessions.set(member.profile, snap.session_id);
    return snap.session_id;
  }

  async resume(member, sessionId) {
    const res = await this.rpc('session.resume', { session_id: sessionId, profile: member.profile });
    return Array.isArray(res.messages) ? res.messages : [];
  }

  async syncApprovals(member, sessionId) {
    try {
      const res = await this.rpc('approval.pending', { session_id: sessionId, profile: member.profile });
      for (const a of res.approvals || []) {
        const id = a.request_id || a.prompt_id || a.id;
        if (!id) continue;
        this.approvals.set(id, {
          request_id: id,
          session_id: sessionId,
          profile: member.profile,
          member,
          tool_name: a.tool_name || a.tool || '',
          command: a.command || a.description || '',
          description: a.description || '',
          choices: Array.isArray(a.choices) && a.choices.length ? a.choices : ['once', 'deny'],
        });
      }
    } catch {
      // approval polling is best-effort; it must not fail a turn
    }
  }

  async stop(cancelId) {
    this.stoppedThrough = this.seq + 1;
    const ev = this._append('room.stop_requested', { cancel_id: cancelId });
    for (const row of this.active.values()) {
      row.cancelled = true;
      try {
        await this.rpc('session.interrupt', { session_id: row.sessionId, profile: row.member.profile });
      } catch {
        // the turn loop will surface cancellation
      }
    }
    return ev;
  }

  async continueDiscussion() {
    this._append('room.activity', { status: 'settled', reason_code: 'continued', discussion_event_id: '' });
    return {};
  }

  async approve(action, choice) {
    const pending = action && typeof action === 'object' ? action : {};
    const id = pending.request_id || pending.prompt_id;
    const found = this.approvals.get(id);
    if (!found) throw new Error('approval is no longer pending');
    await this.rpc('approval.respond', {
      session_id: found.session_id,
      profile: found.profile,
      request_id: found.request_id,
      choice,
    });
    this.approvals.delete(found.request_id);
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
    this.discussions.set(threadId, disc);
    this.runDiscussion(disc).catch((err) => {
      this._append('member.unavailable', {
        error: `Discussion failed: ${err.message}`,
        reason_code: 'discussion_failed',
      });
    });
    return { event: userEvent };
  }

  async runMember(disc, member, roundIndex) {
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

    const baseline = (await this.resume(member, sessionId)).length;
    const row = {
      member, sessionId, status: 'running', startedAt: now(), cancelled: false,
      roundIndex, discussion: disc,
    };
    this.active.set(member.profile, row);
    this._append('turn.started', {
      member_id: member.member_id,
      member_index: this.members.findIndex((m) => m.profile === member.profile),
      round_index: roundIndex,
      thread_id: disc.threadId,
      discussion_event_id: disc.eventId,
    });

    const prompt = buildMemberPrompt({
      roomName: this.name,
      member,
      members: this.members,
      recent: disc.recent.slice(-20),
      roundIndex,
    });

    try {
      await this.rpc('prompt.submit', {
        session_id: sessionId,
        submission_id: `sub-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${member.profile}`,
        text: prompt,
        profile: member.profile,
      });
    } catch (err) {
      this.active.delete(member.profile);
      this._append('turn.failed', {
        member_id: member.member_id,
        round_index: roundIndex,
        thread_id: disc.threadId,
        discussion_event_id: disc.eventId,
        error: `prompt failed: ${err.message}`,
      });
      return false;
    }

    const deadline = Date.now() + TURN_TIMEOUT_MS;
    let reply = null;
    while (Date.now() < deadline) {
      if (row.cancelled) {
        this.active.delete(member.profile);
        this._append('turn.cancelled', {
          member_id: member.member_id,
          member_index: this.members.findIndex((m) => m.profile === member.profile),
          round_index: roundIndex,
          thread_id: disc.threadId,
          discussion_event_id: disc.eventId,
          reason: 'member turn cancelled',
        });
        return false;
      }
      await this.syncApprovals(member, sessionId);
      if (this.approvals.size) {
        row.status = 'waiting approval';
      }
      try {
        const messages = await this.resume(member, sessionId);
        const newMessages = messages.slice(baseline);
        const assistant = [...newMessages].reverse().find((m) => m.role === 'assistant' && norm(m.content));
        if (assistant && newMessages.some((m) => m.role === 'user')) {
          reply = norm(assistant.content);
          break;
        }
      } catch {
        // transient resume failure: retry until the deadline
      }
      await sleep(POLL_MS);
    }

    this.active.delete(member.profile);
    if (reply === null) {
      this._append('turn.failed', {
        member_id: member.member_id,
        round_index: roundIndex,
        thread_id: disc.threadId,
        discussion_event_id: disc.eventId,
        error: 'turn timed out',
      });
      return false;
    }

    const passed = isPass(reply);
    if (!passed) {
      disc.heard.add(member.profile);
      disc.messages += 1;
      disc.recent.push({ speaker: member.handle || member.profile, text: reply });
      const cited = citedPeers(reply, this.members, disc.heard, member.profile);
      for (const p of cited) disc.cited.add(p);
      this._append('message.member', {
        discussion_event_id: disc.eventId,
        member_id: member.member_id,
        member_index: this.members.findIndex((m) => m.profile === member.profile),
        round_index: roundIndex,
        task_id: `task-${this.seq}`,
        text: reply,
        thread_id: disc.threadId,
      });
    }
    this._append('turn.settled', {
      discussion_event_id: disc.eventId,
      member_id: member.member_id,
      member_index: this.members.findIndex((m) => m.profile === member.profile),
      round_index: roundIndex,
      task_id: `task-${this.seq}`,
      passed,
      message_event_id: null,
      thread_id: disc.threadId,
      seen_through_seq: this.seq,
    });
    return !passed;
  }

  async runDiscussion(disc) {
    const budget = budgetFor(this.members.length);
    let round = 0;
    while (round < MAX_ROUNDS) {
      const responders = round === 0
        ? disc.responders
        : [...disc.cited].filter((p) => !disc.heard.has(p));
      if (!responders.length) {
        this._append('room.activity', {
          discussion_event_id: disc.eventId,
          status: 'settled',
          reason_code: 'silent_round',
          thread_id: disc.threadId,
        });
        return;
      }
      for (const profile of responders) {
        if (disc.messages >= budget) {
          this._append('room.activity', {
            discussion_event_id: disc.eventId,
            status: 'bounded',
            reason_code: 'max_messages',
            thread_id: disc.threadId,
          });
          return;
        }
        const member = this.members.find((m) => m.profile === profile);
        if (!member) continue;
        await this.runMember(disc, member, round);
      }
      round += 1;
    }
    this._append('room.activity', {
      discussion_event_id: disc.eventId,
      status: 'bounded',
      reason_code: 'max_rounds',
      thread_id: disc.threadId,
    });
  }
}
