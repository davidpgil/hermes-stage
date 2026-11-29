/**
 * Per-profile model config reader for the hosted-room Stage.
 *
 * `profiles.list` returns an empty `model` for non-default profiles, and the
 * hosted room exposes no session runtime, so Stage reads each profile's
 * `config.yaml` model block to fill the status board and the capacity gate.
 * Small line reader, not a YAML parser: only the top-level `model:` block.
 */

import { readFileSync } from 'node:fs';

const FIELDS = ['default', 'provider', 'base_url', 'context_length', 'api_mode', 'key_env'];

export function readModelConfig(home) {
  if (!home) return null;
  let text;
  try {
    text = readFileSync(`${home}/config.yaml`, 'utf8');
  } catch {
    return null;
  }
  const out = {};
  let inModel = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^model:\s*$/.test(line)) { inModel = true; continue; }
    if (inModel) {
      if (/^\S/.test(line)) break;
      const m = line.match(/^\s+([A-Za-z_]+):\s*(.*)$/);
      if (m && FIELDS.includes(m[1])) {
        out[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, '');
      }
    }
  }
  return Object.keys(out).length ? out : null;
}

let envCache = null;

/** Resolve a key env from the process, then the root Hermes `.env`. */
export function resolveEnv(keyEnv) {
  if (!keyEnv) return '';
  if (process.env[keyEnv]) return process.env[keyEnv];
  if (envCache === null) {
    envCache = {};
    const root = process.env.HERMES_STAGE_HOME || '';
    if (root) {
      try {
        for (const line of readFileSync(`${root}/.env`, 'utf8').split(/\r?\n/)) {
          const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
          if (m) envCache[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
        }
      } catch {
        // No .env is fine; an unauthenticated probe is the fallback.
      }
    }
  }
  return envCache[keyEnv] || '';
}
