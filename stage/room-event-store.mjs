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
    this._events = [];
    this._head = 0;
    this.listeners = new Set();
  }

  /** Live view of the ring, oldest first. */
  get events() {
    return this._events.slice(this._head);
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
      payload,
      created_at: now(),
    };
    this._events.push(event);
    if (this._events.length - this._head > this.maxEvents) this._head += 1;
    if (this._head > this.maxEvents) {
      this._events = this._events.slice(this._head);
      this._head = 0;
    }
    this.notify(event);
    return event;
  }

  /** Clear the log and sequence; subscribers are deliberately kept. */
  reset() {
    this.seq = 0;
    this.cursor = 0;
    this._events = [];
    this._head = 0;
  }
}
