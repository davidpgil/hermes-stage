/**
 * Session bookkeeping for the plugin-owned room.
 *
 * Owns the hidden gateway session map, subscriptions, LRU/idle eviction, and
 * the per-session member and reasoning indexes. PluginRoom delegates to it.
 */
import { SESSION_IDLE_MS, SESSION_CAP } from './stage-config.mjs';

export class SessionStore {
  constructor({
    rpc,
    members = [],
    active = new Map(),
    approvals = new Map(),
    sessionCap = SESSION_CAP,
    sessionIdleMs = SESSION_IDLE_MS,
    titleFor = null,
    onOpened = null,
    showsReasoning = null,
  } = {}) {
    this.rpc = rpc;
    this.members = members;
    this.active = active;
    this.approvals = approvals;
    this.sessionCap = sessionCap;
    this.sessionIdleMs = sessionIdleMs;
    this.titleFor = titleFor;
    this.onOpened = onOpened;
    this.showsReasoning = showsReasoning;
    this.sessions = new Map();
    this.sessionSubs = new Map();
    this.sessionInflight = new Map();
    this.sessionMembers = new Map();
    this.reasoningSessions = new Set();
    this.sessionLastUsed = new Map();
  }

  reset() {
    this.sessions.clear();
    this.sessionSubs.clear();
    this.sessionLastUsed.clear();
    this.sessionInflight.clear();
    this.sessionMembers.clear();
    this.reasoningSessions.clear();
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

  /** Mark a profile's session as used now (LRU and idle-TTL input). */
  touchSession(profile, now = Date.now()) {
    if (profile) this.sessionLastUsed.set(profile, now);
  }

  /**
   * Drop idle sessions past the idle TTL, then the least-recently-used idle
   * sessions over the cache cap. A session with an active turn or a pending
   * approval is never evicted.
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

  async _openSession(member) {
    const title = this.titleFor ? this.titleFor(member.profile) : '';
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
    if (this.onOpened) this.onOpened(member.profile);
    // The gateway only streams reasoning.delta for a session whose show_reasoning
    // flag is on. This is a session-scoped display control, not a config write.
    if (this.showsReasoning && this.showsReasoning(member.profile) && !this.reasoningSessions.has(sessionId)) {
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
}
