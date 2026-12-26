/**
 * Discussion queue and failed-submit retry state for the plugin-owned room.
 *
 * Owns the outbound discussion queue, the live/paused discussion maps, and the
 * per-profile failed-submit records. PluginRoom delegates to it.
 */
export class DiscussionQueue {
  constructor({ runDiscussion, runMember, onError = () => {}, notify = () => {} } = {}) {
    this.runDiscussion = runDiscussion;
    this.runMember = runMember;
    this.onError = onError;
    this.notify = notify;
    this.outbound = [];
    this.outboundBusy = false;
    this.discussions = new Map();
    this.discussionByEvent = new Map();
    this.bounded = new Map();
    this.failedSubmits = new Map();
  }

  reset() {
    this.outbound = [];
    this.outboundBusy = false;
    this.discussions.clear();
    this.discussionByEvent.clear();
    this.bounded.clear();
    this.failedSubmits.clear();
  }

  enqueue(disc) {
    this.outbound.push(disc);
    this.drain();
  }

  drain() {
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
      this.onError(err);
    }).finally(() => {
      this.outboundBusy = false;
      this.drain();
    });
  }

  /** Record a discussion under its thread id and event id. */
  track(disc, threadId) {
    this.discussions.set(threadId ?? disc.eventId, disc);
    this.discussionByEvent.set(disc.eventId, disc);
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
    return { resumed: true, eventId, round: resumeRound, index: resumeIndex, profile: resumeProfile, disc };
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

  async retryFailedSubmit(profile, members) {
    const rec = this.failedSubmits.get(profile);
    if (!rec) return { ok: false, error: 'no failed submit' };
    const member = members.find((m) => m.profile === profile);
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
}
