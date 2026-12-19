/**
 * Profile-scoped capacity broker (Node side).
 *
 * Runs `profile-capacity.py` with only that profile's home and a sanitized
 * environment. The helper reads the profile's key through the public
 * `agent.secret_scope` API and never returns it; Stage never receives one.
 * Failure degrades to the conservative one-slot gate.
 *
 * Results are cached for CAPACITY_TTL_MS and the roster fan-out is bounded so
 * a large roster does not spawn one Python process per profile at once.
 */
import { execFile } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAPACITY_TTL_MS } from './stage-config.mjs';

const HELPER = `${dirname(fileURLToPath(import.meta.url))}/profile-capacity.py`;
const PY = process.env.HERMES_STAGE_PY || 'python3';
const EMPTY = { available: false, slots: 1, ctx: 0, model: '', base_url: '', error: '' };
const CAPACITY_CONCURRENCY = Math.max(1, Number(process.env.HERMES_STAGE_CAPACITY_CONCURRENCY) || 4);

const cache = new Map(); // home -> { at, value }

export function clearCapacityCache() {
  cache.clear();
}

export function probeProfileCapacity(home, { force = false } = {}) {
  return new Promise((resolve) => {
    if (!home) {
      resolve({ ...EMPTY, error: 'no profile home' });
      return;
    }
    const cached = cache.get(home);
    if (!force && cached && Date.now() - cached.at < CAPACITY_TTL_MS) {
      resolve({ ...cached.value });
      return;
    }
    const env = {
      PATH: process.env.PATH || '',
      HOME: process.env.HOME || '',
      LANG: process.env.LANG || '',
      LC_ALL: process.env.LC_ALL || '',
      HERMES_HOME: home,
      HERMES_STAGE_ROOT: process.env.HERMES_STAGE_ROOT || '',
      HERMES_STAGE_PYTHONPATH: process.env.HERMES_STAGE_PYTHONPATH || '',
      PYTHONPATH: process.env.PYTHONPATH || '',
    };
    execFile(PY, [HELPER, home], { env, timeout: 9000, maxBuffer: 64 * 1024 }, (err, stdout) => {
      if (err) {
        resolve({ ...EMPTY, error: 'capacity helper failed' });
        return;
      }
      const line = stdout.trim().split('\n').filter(Boolean).pop();
      try {
        const value = JSON.parse(line);
        const result = {
          available: value.available === true,
          slots: Number(value.slots) > 0 ? Number(value.slots) : 1,
          ctx: Number(value.ctx) > 0 ? Number(value.ctx) : 0,
          model: String(value.model || ''),
          base_url: String(value.base_url || ''),
          error: value.error ? String(value.error) : '',
        };
        cache.set(home, { at: Date.now(), value: result });
        resolve({ ...result });
      } catch {
        resolve({ ...EMPTY, error: 'invalid capacity helper output' });
      }
    });
  });
}

/** Probe several profile homes with a bounded pool; returns a Map keyed by home. */
export async function probeProfileCapacities(homes, { concurrency = CAPACITY_CONCURRENCY } = {}) {
  const list = (Array.isArray(homes) ? homes : []).filter(Boolean);
  const out = new Map();
  let next = 0;
  const limit = Math.max(1, Math.min(Number(concurrency) || 1, list.length));
  const workers = Array.from({ length: limit }, async () => {
    while (true) {
      const index = next++;
      if (index >= list.length) return;
      const home = list[index];
      out.set(home, await probeProfileCapacity(home));
    }
  });
  await Promise.all(workers);
  return out;
}
