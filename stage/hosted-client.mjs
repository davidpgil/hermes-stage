/**
 * Hosted-room client for Hermes Stage.
 *
 * Mirrors the Desktop contract: one gateway-owned room, `groups.state` + `groups.log`
 * polling, `groups.send` for user messages. Member turns land on hidden
 * ``Group: <room>`` sessions inside each member's own profile store; Stage never
 * creates a session per profile.
 */

export const STAGE_ROOM_ID = 'stage-room';
export const STAGE_ROOM_NAME = 'Hermes Stage Room';

export async function rpcOrNull(rpc, method, params = {}) {
  try {
    return await rpc(method, params);
  } catch (err) {
    const text = String(err && err.message ? err.message : err);
    if (text.includes('not_found') || text.includes('-32004')) return null;
    throw err;
  }
}

export class HostedRoom {
  constructor(rpc) {
    this.rpc = rpc;
    this.seq = 0;
    this.room = null;
    this.roomId = STAGE_ROOM_ID;
  }

  capabilities() {
    return this.rpc('groups.capabilities', {});
  }

  async state(roomId = this.roomId) {
    try {
      return await this.rpc('groups.state', { room_id: roomId });
    } catch (err) {
      const text = String(err && err.message ? err.message : err);
      // A room the caller cannot see and a room that does not exist both answer
      // permission_denied; a disbanded tombstone answers invalid_params.
      if (text.includes('permission_denied') || text.includes('not_found') || text.includes('invalid_params') || text.includes('-32004')) return null;
      throw err;
    }
  }

  /**
   * Create or adopt the one persistent Stage room. A stable room_id makes relaunches
   * reuse the same room and hidden member sessions; a retired tombstone (only after a
   * deliberate Disband) falls back to the next generation.
   *
   * A room's roster is frozen at creation. Adopting a generation whose members do not
   * match the current profile set would silently keep the old speakers (a room created
   * with two profiles would never seat the rest), so a mismatched generation is left
   * intact and the next generation is used instead.
   */
  async ensureRoom(members) {
    const wanted = memberSignature(members);
    const candidates = [STAGE_ROOM_ID];
    for (let i = 2; i <= 5; i += 1) candidates.push(`${STAGE_ROOM_ID}-${i}`);
    let lastError = null;
    for (const roomId of candidates) {
      this.roomId = roomId;
      const existing = await this.state(roomId);
      if (existing && existing.room) {
        if (memberSignature(existing.room.members || []) !== wanted) continue;
        this.room = existing.room;
        return { room: existing.room, created: false, state: existing };
      }
      try {
        const result = await this.rpc('groups.create', {
          room_id: roomId,
          name: STAGE_ROOM_NAME,
          members,
        });
        this.room = result.room;
        this.roomId = result.room.room_id || roomId;
        return { room: result.room, created: true };
      } catch (err) {
        lastError = err;
        const text = String(err && err.message ? err.message : err);
        if (!text.includes('disbanded') && !text.includes('invalid_params')) throw err;
      }
    }
    throw lastError || new Error('could not create a Stage room');
  }

  async send(text, { threadId, eventId } = {}) {
    const payload = { thread_id: threadId, text };
    return this.rpc('groups.send', {
      room_id: this.roomId,
      event_id: eventId,
      payload,
    });
  }

  async poll(sinceSeq = this.seq, limit = 500) {
    const log = await this.rpc('groups.log', {
      room_id: this.roomId,
      since_seq: sinceSeq,
      limit,
    });
    const events = Array.isArray(log.events) ? log.events : [];
    for (const event of events) {
      if (typeof event.seq === 'number' && event.seq > this.seq) this.seq = event.seq;
    }
    const state = await this.state(this.roomId);
    return { events, state };
  }

  stop(cancelId) {
    return this.rpc('groups.stop', { room_id: this.roomId, cancel_id: cancelId });
  }

  continueDiscussion(discussionEventId) {
    return this.rpc('groups.continue', {
      room_id: this.roomId,
      discussion_event_id: discussionEventId,
    });
  }

  approve(action, choice) {
    return this.rpc('groups.approve', {
      room_id: this.roomId,
      member_id: action.member_id,
      task_id: action.task_id,
      execution_generation: action.execution_generation,
      request_id: action.request_id,
      choice,
    });
  }

  retry(action) {
    return this.rpc('groups.retry', {
      room_id: this.roomId,
      member_id: action.member_id,
      task_id: action.task_id,
      execution_generation: action.execution_generation,
    });
  }

  discard(action) {
    return this.rpc('groups.discard', {
      room_id: this.roomId,
      member_id: action.member_id,
      task_id: action.task_id,
      execution_generation: action.execution_generation,
    });
  }
}

export function roomMemberId(profile) {
  return `m-${profile}`;
}

/** Order-independent identity of a roster, so a relaunch compares sets, not JSON. */
export function memberSignature(members) {
  return members.map((m) => String(m.member_id)).sort().join('|');
}

export function buildRoomMembers(profiles, displayNameFor) {
  return profiles.map((p) => ({
    member_id: roomMemberId(p.name),
    profile: p.name,
    handle: p.name,
    display_name: displayNameFor(p),
  }));
}
