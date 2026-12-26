/**
 * Discussion scheduler: round loop, cancellation checks, message budget, and
 * bounded/turn settlement. Extracted verbatim from PluginRoom at v0.94.0.
 */
import { MAX_ROUNDS, budgetFor } from './room-protocol.mjs';

export function finishDiscussion(room, disc) {
    if (!disc) return;
    room.discussions.delete(disc.threadId ?? disc.eventId);
    room.discussionByEvent.delete(disc.eventId);
    room.bounded.delete(disc.eventId);
  }

export async function runDiscussion(room, disc, { startRound = 0, startIndex = 0, startProfile = '' } = {}) {
    if (!disc) return;
    try {
    if (disc.cancelled) {
      room._append('room.activity', {
        discussion_event_id: disc.eventId,
        status: 'stopped',
        reason_code: 'stop_requested',
        thread_id: disc.threadId,
      });
      finishDiscussion(room, disc);
      return;
    }
    const budget = budgetFor(room.members.length);
    let round = startRound;
    while (round < MAX_ROUNDS) {
      if (disc.cancelled) {
        room._append('room.activity', {
          discussion_event_id: disc.eventId,
          status: 'stopped',
          reason_code: 'stop_requested',
          thread_id: disc.threadId,
        });
        finishDiscussion(room, disc);
        return;
      }
      const pool = round === 0
        ? disc.responders
        : [...disc.cited].filter((p) => !disc.heard.has(p));
      const firstIndex = round === startRound
        ? (startProfile ? Math.max(0, pool.indexOf(startProfile)) : startIndex)
        : 0;
      const responders = pool.slice(firstIndex);
      if (!responders.length) {
        room._append('room.activity', {
          discussion_event_id: disc.eventId,
          status: 'settled',
          reason_code: 'silent_round',
          thread_id: disc.threadId,
        });
        finishDiscussion(room, disc);
        return;
      }
      let offset = 0;
      while (offset < responders.length) {
        if (disc.cancelled) {
          room._append('room.activity', {
            discussion_event_id: disc.eventId,
            status: 'stopped',
            reason_code: 'stop_requested',
            thread_id: disc.threadId,
          });
          finishDiscussion(room, disc);
          return;
        }
        const available = Math.max(0, budget - disc.messages);
        if (available <= 0) {
          disc.bounded = true;
          disc.pausedRound = round;
          disc.pausedIndex = firstIndex + offset;
          disc.pausedProfile = responders[offset];
          room.bounded.set(disc.eventId, disc);
          room._append('room.activity', {
            discussion_event_id: disc.eventId,
            status: 'bounded',
            reason_code: 'max_messages',
            thread_id: disc.threadId,
          });
          return;
        }
        // Start independently addressed members in the same round together.
        // A cold session or a slow turn on one profile must not serialize the
        // other responders behind it; per-profile turns remain serialized in
        // turn-runner.mjs.
        const slots = room.speakCap && typeof room.speakCap.free === 'function'
          ? Math.max(1, room.speakCap.free() || 1)
          : available;
        const batch = [];
        while (offset < responders.length && batch.length < available && batch.length < slots) {
          const profile = responders[offset++];
          const member = room.members.find((m) => m.profile === profile);
          if (member) batch.push(member);
        }
        if (!batch.length) continue;
        const settled = await Promise.allSettled(
          batch.map((member) => room.runMember(disc, member, round, { fanOut: batch.length })),
        );
        if (disc.cancelled) {
          room._append('room.activity', {
            discussion_event_id: disc.eventId,
            status: 'stopped',
            reason_code: 'stop_requested',
            thread_id: disc.threadId,
          });
          finishDiscussion(room, disc);
          return;
        }
        const failed = settled.find((result) => result.status === 'rejected');
        if (failed) throw failed.reason;
      }
      // Fold the room state at a round boundary (off the round loop; the
      // Python plugin host performs the ctx.llm call through stage-fold).
      room.maybeFoldSummary?.(round);
      round += 1;
    }
    room._append('room.activity', {
      discussion_event_id: disc.eventId,
      status: 'bounded',
      reason_code: 'max_rounds',
      thread_id: disc.threadId,
    });
    finishDiscussion(room, disc);
    } catch (err) {
      room._append('room.activity', {
        discussion_event_id: disc.eventId,
        status: 'failed',
        reason_code: 'discussion_failed',
        thread_id: disc.threadId,
        error: String((err && err.message) || err || 'discussion failed'),
      });
      finishDiscussion(room, disc);
      throw err;
    }
  }
