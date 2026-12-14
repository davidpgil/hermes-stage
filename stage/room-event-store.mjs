/**
 * Bounded room event store: sequence, cursor, ring of events, and subscribers.
 * Extracted verbatim from PluginRoom at v0.94.0.
 */
import { now, MAX_EVENTS } from './room-protocol.mjs';

export class RoomEventStore {
  constructor({ roomId = 'stage-room', maxEvents = MAX_EVENTS } = {}) {
    this.roomId = roomId;
    this.maxEvents = maxEvents;
    this.seq = 0;
    this.cursor = 0;
    this.events = [];
    this.listeners = new Set();
  }

  /** Observe newly appended room events without the UI polling the local log. */
  subscribe(listener) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Wake subscribers without appending a log row (an out-of-band state change). */
  notify(event) {
    for (const listener of this.listeners) {
      try { listener(event); } catch { /* a listener must not break the room */ }
    }
  }

  append(kind, payload, actor = { kind: 'gateway', id: 'stage-plugin' }) {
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
    if (this.events.length > this.maxEvents) {
      this.events.splice(0, this.events.length - this.maxEvents);
    }
    this.notify(event);
    return event;
  }

  /** Return events after the cursor and advance it to the last returned event. */
  poll() {
    const events = this.events.filter((e) => e.seq > this.cursor);
    if (events.length) this.cursor = events[events.length - 1].seq;
    return events;
  }

  /** Clear the log and sequence; subscribers are deliberately kept. */
  reset() {
    this.seq = 0;
    this.cursor = 0;
    this.events = [];
  }
}
