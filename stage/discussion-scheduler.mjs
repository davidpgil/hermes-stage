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

export async function runDiscussion(room, disc, { startRound = 0, startIndex = 0 } = {}) {
    if (!disc) return;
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
      const firstIndex = round === startRound ? startIndex : 0;
      const responders = (round === 0
        ? disc.responders
        : [...disc.cited].filter((p) => !disc.heard.has(p))).slice(firstIndex);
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
      for (let offset = 0; offset < responders.length; offset += 1) {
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
        if (disc.messages >= budget) {
          disc.bounded = true;
          disc.pausedRound = round;
          disc.pausedIndex = firstIndex + offset;
          room.bounded.set(disc.eventId, disc);
          room._append('room.activity', {
            discussion_event_id: disc.eventId,
            status: 'bounded',
            reason_code: 'max_messages',
            thread_id: disc.threadId,
          });
          return;
        }
        const profile = responders[offset];
        const member = room.members.find((m) => m.profile === profile);
        if (!member) continue;
        await room.runMember(disc, member, round);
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
      }
      round += 1;
    }
    room._append('room.activity', {
      discussion_event_id: disc.eventId,
      status: 'bounded',
      reason_code: 'max_rounds',
      thread_id: disc.threadId,
    });
    finishDiscussion(room, disc);
  }
