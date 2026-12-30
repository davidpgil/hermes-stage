import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const DEFAULT_WATCH_LEAD_MS = 120000;
export const DEFAULT_WATCH_HOLD_MS = 300000;
export const DEFAULT_WATCH_INTERVAL_MS = 60000;
export const DEFAULT_PENDING_GRACE_MS = 120000;
export const MAX_PENDING_LATE_MS = 20 * 60 * 1000;
export const MAX_CRON_FILE_BYTES = 512 * 1024;
const PAUSED_STATES = new Set(['paused', 'disabled']);
const cronCache = new Map();

export function cronScheduleText(job) {
  if (!job) return '';
  const sched = job.schedule;
  if (sched && typeof sched === 'object') {
    return String(sched.display || job.schedule_display || sched.expr || sched.kind || '');
  }
  return String(job.schedule_display || job.schedule || '');
}

export function isManualCron(job) {
  const sched = job && job.schedule;
  const kind = String(
    (job && job.schedule_kind)
    || (sched && typeof sched === 'object' ? sched.kind : '')
    || '',
  ).toLowerCase();
  const text = cronScheduleText(job).trim().toLowerCase();
  return kind === 'manual' || text === 'manual';
}

export const MANUAL_CRON_GLYPH = '💪';

export function readCronJobs(home) {
  try {
    const path = join(home, 'cron', 'jobs.json');
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > MAX_CRON_FILE_BYTES) return [];
    const key = `${path}:${stat.mtimeMs}:${stat.size}`;
    const cached = cronCache.get(key);
    if (cached) return cached;
    const raw = readFileSync(path, 'utf8');
    const data = JSON.parse(raw);
    const jobs = Array.isArray(data) ? data : (data && Array.isArray(data.jobs) ? data.jobs : []);
    const filtered = jobs.filter((job) => job && typeof job === 'object');
    cronCache.set(key, filtered);
    if (cronCache.size > 512) cronCache.clear();
    return filtered;
  } catch {
    return [];
  }
}

export function isActiveJob(job) {
  if (!job || job.enabled === false) return false;
  if (job.state && PAUSED_STATES.has(String(job.state).toLowerCase())) return false;
  return true;
}

export function nextCronJob(jobs, now = Date.now()) {
  let best = null;
  for (const job of jobs || []) {
    if (!isActiveJob(job)) continue;
    const at = Date.parse(job.next_run_at || '');
    if (!Number.isFinite(at) || at <= now) continue;
    if (!best || at < best.at) best = { at, job };
  }
  return best;
}

export function wakeDelay(at, now = Date.now(), leadMs = DEFAULT_WATCH_LEAD_MS) {
  return Math.max(0, at - leadMs - now);
}

/**
 * Profiles with a cron job inside the lead window but still outstanding.
 *
 * A job's `next_run_at` stays at the scheduled time until the cron worker
 * records completion; it then advances (recurring) or becomes null/disabled
 * (one-shot). While a job is inside the lead window, the profile must stay
 * awake so its feed can mirror the report when it lands. The bounded late
 * window prevents a stale store from pinning a profile forever.
 */
export function pendingCronProfiles(profiles, now = Date.now(), {
  leadMs = DEFAULT_WATCH_LEAD_MS,
  maxLateMs = MAX_PENDING_LATE_MS,
} = {}) {
  const byProfile = new Map();
  for (const profile of profiles || []) {
    const name = profile.name || profile.profile;
    if (!name || !profile.home) continue;
    for (const job of readCronJobs(profile.home)) {
      if (!isActiveJob(job)) continue;
      const at = Date.parse(job.next_run_at || '');
      if (!Number.isFinite(at)) continue;
      if (at > now + leadMs || at < now - maxLateMs) continue;
      const entry = byProfile.get(name) || { name, jobs: [] };
      entry.jobs.push({ job, at });
      byProfile.set(name, entry);
    }
  }
  return [...byProfile.values()];
}

/**
 * Non-LLM cron watcher. It reads the profile cron stores, schedules the next
 * due job, and wakes the profile only in a bounded window around that job.
 * It never calls a model or runs the cron job itself.
 */
export class CronWatcher {
  constructor({ profiles, onWake, onError, leadMs = DEFAULT_WATCH_LEAD_MS, intervalMs = DEFAULT_WATCH_INTERVAL_MS }) {
    this.profiles = profiles || [];
    this.onWake = onWake;
    this.onError = onError;
    this.leadMs = leadMs;
    this.intervalMs = intervalMs;
    this.timer = null;
    this.interval = null;
    this.woken = new Set();
    this.stopped = false;
  }

  _pruneWoken(now) {
    for (const key of this.woken) {
      const at = Number(String(key).split(':').pop());
      if (Number.isFinite(at) && at < now - this.leadMs - 3600000) this.woken.delete(key);
    }
    if (this.woken.size > 512) {
      const keep = [...this.woken].slice(-256);
      this.woken = new Set(keep);
    }
  }

  start() {
    if (this.stopped) return;
    this.refresh();
    this._pruneWoken(Date.now());
    this.interval = setInterval(() => this.refresh(), this.intervalMs);
    if (this.interval.unref) this.interval.unref();
  }

  refresh() {
    if (this.stopped) return;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const now = Date.now();
    this._pruneWoken(now);
    let best = null;
    for (const profile of this.profiles) {
      const job = nextCronJob(readCronJobs(profile.home), now);
      if (!job) continue;
      const key = `${profile.name}:${job.job.id || job.job.name || 'job'}:${job.at}`;
      if (this.woken.has(key)) continue;
      if (!best || job.at < best.at) {
        best = { profile, at: job.at, key };
      }
    }
    if (!best) return;
    const delay = wakeDelay(best.at, now, this.leadMs);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.stopped) return;
      const wakeNow = Date.now();
      const dueThrough = wakeNow + this.leadMs;
      const due = [{ profile: best.profile, key: best.key }];
      for (const profile of this.profiles) {
        for (const job of readCronJobs(profile.home)) {
          if (!isActiveJob(job)) continue;
          const at = Date.parse(job.next_run_at || '');
          if (!Number.isFinite(at)) continue;
          const key = `${profile.name}:${job.id || job.name || 'job'}:${at}`;
          if (key === best.key || this.woken.has(key)) continue;
          if (at <= dueThrough && at >= best.at - 1000) due.push({ profile, key });
        }
      }
      const wakes = due.map((item) => {
        this.woken.add(item.key);
        return Promise.resolve(this.onWake(item.profile))
          .catch((e) => { if (this.onError) this.onError(e); });
      });
      Promise.all(wakes).finally(() => this.refresh());
    }, delay);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.interval) clearInterval(this.interval);
    this.timer = null;
    this.interval = null;
  }
}
