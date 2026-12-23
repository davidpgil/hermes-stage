/**
 * Group thread registry writes.
 *
 * The Python plugin host owns the plugin store (plugin-data/hermes-stage/data.db);
 * the Node room driver reads it read-only. A mention edge forms or extends a
 * group thread, so the driver writes the thread row through this small Python
 * helper subprocess (the profile-capacity.py pattern, launched with
 * HERMES_STAGE_PY). The helper writes the same SQLite store with busy_timeout.
 */
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PY } from './stage-config.mjs';

const HELPER = fileURLToPath(new URL('./group-registry.py', import.meta.url));

export function writeGroup(home, op, args = {}) {
  return new Promise((resolve) => {
    if (!home || !PY) {
      resolve({ ok: false, error: 'group registry: home or interpreter missing' });
      return;
    }
    const env = {
      PATH: process.env.PATH || '',
      HOME: process.env.HOME || '',
      LANG: process.env.LANG || '',
      TMPDIR: process.env.TMPDIR || '',
    };
    execFile(PY, [HELPER, home, op, JSON.stringify(args)], {
      env, timeout: 10000, maxBuffer: 1024 * 1024,
    }, (err, stdout) => {
      if (err) {
        resolve({ ok: false, error: err.message });
        return;
      }
      try {
        const line = String(stdout || '').trim().split('\n').filter(Boolean).pop();
        resolve(JSON.parse(line));
      } catch (e) {
        resolve({ ok: false, error: e.message });
      }
    });
  });
}
