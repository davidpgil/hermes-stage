/**
 * Profile-scoped capacity broker (Node side).
 *
 * Runs `profile-capacity.py` with only that profile's home and a sanitized
 * environment. The helper reads the profile's key through the public
 * `agent.secret_scope` API and never returns it; Stage never receives one.
 * Failure degrades to the conservative one-slot gate.
 */
import { execFile } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HELPER = `${dirname(fileURLToPath(import.meta.url))}/profile-capacity.py`;
const PY = process.env.HERMES_STAGE_PY || 'python3';
const EMPTY = { available: false, slots: 1, ctx: 0, model: '', base_url: '', error: '' };

export function probeProfileCapacity(home) {
  return new Promise((resolve) => {
    if (!home) {
      resolve({ ...EMPTY, error: 'no profile home' });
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
        resolve({
          available: value.available === true,
          slots: Number(value.slots) > 0 ? Number(value.slots) : 1,
          ctx: Number(value.ctx) > 0 ? Number(value.ctx) : 0,
          model: String(value.model || ''),
          base_url: String(value.base_url || ''),
          error: value.error ? String(value.error) : '',
        });
      } catch {
        resolve({ ...EMPTY, error: 'invalid capacity helper output' });
      }
    });
  });
}
