/**
 * Per-profile presentation settings fetched over the gateway.
 *
 * Stage never reads a profile's config.yaml or .env itself. The gateway's
 * `config.get` RPC returns the presentation-only projection (display,
 * approvals) for the profile named in the request, and `gateway.ready`
 * carries each served profile's resolved skin. This module normalizes those
 * replies and bounds the fan-out so a large roster does not flood the gateway.
 */

export const PROFILE_SETTINGS_CONCURRENCY = 4;

/** Normalize the two config.get replies into the flags Stage renders from. */
export function normalizeProfileSettings(fullReply, reasoningReply) {
  const config = fullReply && typeof fullReply === 'object'
    && fullReply.config && typeof fullReply.config === 'object'
    ? fullReply.config
    : {};
  const display = config.display && typeof config.display === 'object' ? config.display : {};
  const approvals = config.approvals && typeof config.approvals === 'object' ? config.approvals : {};
  const reasoningDisplay = reasoningReply && typeof reasoningReply === 'object'
    ? String(reasoningReply.display || '')
    : '';
  const showReasoning = reasoningDisplay === 'hide'
    ? false
    : reasoningDisplay === 'show'
      ? true
      : display.show_reasoning !== false;
  return {
    display,
    approvals,
    showReasoning,
    timestamps: display.timestamps !== false,
  };
}

/** Global override wins; otherwise the profile's own display setting decides. */
export function profileShowsReasoning(settings, globalOverride = true) {
  if (!globalOverride) return false;
  if (!settings || typeof settings !== 'object') return true;
  return settings.showReasoning !== false;
}

/** Stage default is on; only an explicit display.timestamps: false hides stamps. */
export function profileTimestamps(settings) {
  if (!settings || typeof settings !== 'object') return true;
  return settings.timestamps !== false;
}

/** Build the profile -> skin map from a gateway.ready payload (or connectRaw result). */
export function skinMapFromReady(ready) {
  const map = new Map();
  const payload = ready && typeof ready === 'object' ? ready : {};
  const own = payload.skin && typeof payload.skin === 'object' ? payload.skin : null;
  if (own) {
    const profile = String(payload.skinProfile || own.profile || '').trim();
    if (profile) map.set(profile, own);
  }
  const siblings = payload.profileSkins && typeof payload.profileSkins === 'object'
    ? payload.profileSkins
    : {};
  for (const [name, skin] of Object.entries(siblings)) {
    if (name && skin && typeof skin === 'object') map.set(name, skin);
  }
  return map;
}

export function skinForProfile(skins, profile, fallback = {}) {
  if (skins && typeof skins.get === 'function') {
    const skin = skins.get(profile);
    if (skin && typeof skin === 'object') return skin;
  }
  return fallback && typeof fallback === 'object' ? fallback : {};
}

/** The profile skin's bubble-edge colour, or '' when it defines none. */
export function skinBorderColor(skin) {
  const colors = skin && typeof skin === 'object' && skin.colors && typeof skin.colors === 'object'
    ? skin.colors
    : {};
  const value = String(colors.bubble_border || colors.response_border || '').trim();
  return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(value) ? value : '';
}

async function mapPool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      out[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * Fetch each profile's presentation config with a bounded fan-out.
 * Returns a Map keyed by profile name; a failed profile keeps safe defaults.
 */
export async function fetchProfileSettings(rpc, profiles, { concurrency = PROFILE_SETTINGS_CONCURRENCY } = {}) {
  const names = (Array.isArray(profiles) ? profiles : [])
    .map((p) => (typeof p === 'string' ? p : p && p.name))
    .filter((name) => typeof name === 'string' && name);
  const unique = [...new Set(names)];
  const rows = await mapPool(unique, Math.max(1, Number(concurrency) || 1), async (profile) => {
    try {
      const [full, reasoning] = await Promise.all([
        rpc('config.get', { profile, key: 'full' }),
        rpc('config.get', { profile, key: 'reasoning' }),
      ]);
      return [profile, normalizeProfileSettings(full, reasoning)];
    } catch (err) {
      return [profile, {
        display: {},
        approvals: {},
        showReasoning: true,
        timestamps: true,
        error: String((err && err.message) || err),
      }];
    }
  });
  return new Map(rows);
}
