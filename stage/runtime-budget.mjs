/**
 * Runtime backpressure for the room driver: a per-profile wake rate limit and a
 * rolling hourly token budget. Both are in-memory and owned by the Node room
 * driver (PluginRoom). They are the plugin's own backpressure: the capacity
 * probe is display-only, the gateway's per-session busy FIFO does admission,
 * and the Kanban board bounds work processes.
 */

/** Sliding-window limiter of member turns (wakes) per profile. */
export class WakeLimiter {
  constructor({ max = 6, windowMs = 60000 } = {}) {
    this.max = Math.max(1, Math.floor(Number(max) || 6));
    this.windowMs = Math.max(1000, Number(windowMs) || 60000);
    this.hits = new Map();
  }

  _prune(profile, now) {
    const list = this.hits.get(profile);
    if (!list) return [];
    const cut = now - this.windowMs;
    while (list.length && list[0] <= cut) list.shift();
    if (!list.length) this.hits.delete(profile);
    return list;
  }

  /** True when the profile has a wake slot left in the window. */
  allow(profile, now = Date.now()) {
    return this._prune(profile, now).length < this.max;
  }

  /** Record one wake for the profile. */
  record(profile, now = Date.now()) {
    const list = this._prune(profile, now);
    list.push(now);
    this.hits.set(profile, list);
  }

  refund(profile, now = Date.now()) {
    const list = this._prune(profile, now);
    if (list.length) list.pop();
    if (!list.length) this.hits.delete(profile);
    else this.hits.set(profile, list);
  }

  count(profile, now = Date.now()) {
    return this._prune(profile, now).length;
  }

  reset() {
    this.hits.clear();
  }
}

/**
 * Rolling hourly token budget built from one-minute buckets. A zero limit means
 * unlimited. Token counts are the same 4-chars-per-token estimates the prompt
 * ledger uses.
 */
export class HourlyTokenBudget {
  constructor({ limit = 2000000, buckets = 60, bucketMs = 60000 } = {}) {
    this.limit = Math.max(0, Math.floor(Number(limit) || 0));
    this.buckets = Math.max(1, Math.floor(Number(buckets) || 60));
    this.bucketMs = Math.max(1000, Number(bucketMs) || 60000);
    this.slots = new Array(this.buckets).fill(0);
    this.stamps = new Array(this.buckets).fill(-1);
  }

  _minute(now) {
    return Math.floor(now / this.bucketMs);
  }

  _slot(now) {
    const minute = this._minute(now);
    const slot = ((minute % this.buckets) + this.buckets) % this.buckets;
    if (this.stamps[slot] !== minute) {
      this.stamps[slot] = minute;
      this.slots[slot] = 0;
    }
    return slot;
  }

  used(now = Date.now()) {
    const minute = this._minute(now);
    let sum = 0;
    for (let i = 0; i < this.buckets; i += 1) {
      if (this.stamps[i] >= minute - this.buckets + 1) sum += this.slots[i];
    }
    return sum;
  }

  remaining(now = Date.now()) {
    if (!this.limit) return Infinity;
    return Math.max(0, this.limit - this.used(now));
  }

  spend(tokens, now = Date.now()) {
    const n = Math.floor(Number(tokens) || 0);
    if (!n) return 0;
    const slot = this._slot(now);
    this.slots[slot] = Math.max(0, this.slots[slot] + n);
    return n;
  }

  refund(tokens, now = Date.now()) {
    const n = Math.max(0, Math.floor(Number(tokens) || 0));
    if (!n) return 0;
    return this.spend(-n, now);
  }
}

/**
 * Adaptive cap on concurrent member turns in one room. Start at the booth
 * size. A clean settle adds one slot; a failed turn halves the cap. Cancelled
 * turns free a slot without changing the cap.
 */
export class SpeakCap {
  constructor({ min = 1, max = 4, start = 4 } = {}) {
    this.min = Math.max(1, Math.floor(Number(min) || 1));
    this.max = Math.max(this.min, Math.floor(Number(max) || this.min));
    const n = Math.floor(Number(start) || this.max);
    this.cap = Math.min(this.max, Math.max(this.min, n));
    this.inFlight = 0;
  }

  free() {
    return Math.max(0, this.cap - this.inFlight);
  }

  allow() {
    return this.inFlight < this.cap;
  }

  begin() {
    this.inFlight += 1;
  }

  end(ok) {
    this.inFlight = Math.max(0, this.inFlight - 1);
    if (ok === true) this.cap = Math.min(this.max, this.cap + 1);
    else if (ok === false) this.cap = Math.max(this.min, Math.floor(this.cap / 2) || this.min);
  }
}
