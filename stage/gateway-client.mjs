/**
 * Gateway ticket, grant cache, and the bounded WebSocket JSON-RPC client.
 * Extracted verbatim from entry.mjs at v0.93.0.
 */
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, PY, GRANT_CACHE_PATH, RESERVED_SLOTS, RECONNECT_MAX, rpcTimeoutMs } from './stage-config.mjs';
import { backoffDelay, isTerminalError, attemptAllowed } from './reconnect.mjs';

// Dial target learned from a documented `gateway attach` reply: url, protocol and
// ticket subprotocol prefix. It is reused while the gateway instance is unchanged.
const grantCache = new Map();

function loadGrantCache() {
  if (!GRANT_CACHE_PATH) return;
  try {
    const data = JSON.parse(readFileSync(GRANT_CACHE_PATH, 'utf8'));
    for (const [home, entry] of Object.entries(data || {})) {
      if (entry && entry.url && entry.protocol && entry.prefix) grantCache.set(home, entry);
    }
  } catch {
    // A cache is best-effort: an unreadable file only costs one attach call.
  }
}

function saveGrantCache() {
  if (!GRANT_CACHE_PATH) return;
  try {
    const dir = dirname(GRANT_CACHE_PATH);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${GRANT_CACHE_PATH}.tmp`;
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(grantCache)), { mode: 0o600 });
    renameSync(tmp, GRANT_CACHE_PATH);
  } catch {
    // Best-effort: a failed save never blocks the room.
  }
}

function runGrant(helper, home, extraArgs) {
  // Async so the Ink frame keeps repainting while a ticket is minted.
  return new Promise((resolve, reject) => {
    const env = {
      PATH: process.env.PATH || '',
      HOME: process.env.HOME || '',
      LANG: process.env.LANG || '',
      LC_ALL: process.env.LC_ALL || '',
      TMPDIR: process.env.TMPDIR || '',
      HERMES_HOME: home,
      PYTHONPATH: ROOT,
      HERMES_PYTHON_SRC_ROOT: ROOT,
    };
    if (process.env.HERMES_STAGE_HERMES_BIN) env.HERMES_STAGE_HERMES_BIN = process.env.HERMES_STAGE_HERMES_BIN;
    if (process.env.VIRTUAL_ENV) env.VIRTUAL_ENV = process.env.VIRTUAL_ENV;
    execFile(PY, [helper, home, ...extraArgs], {
      cwd: ROOT,
      env,
      timeout: 90000,
      maxBuffer: 1024 * 1024,
    }, (err, stdout) => {
      if (err) { reject(err); return; }
      try {
        const line = stdout.toString().trim().split('\n').filter(Boolean).pop();
        resolve(JSON.parse(line));
      } catch (e) {
        reject(e);
      }
    });
  });
}

export async function getGrant(home) {
  const helper = fileURLToPath(new URL('./host-grant.py', import.meta.url));
  const cached = grantCache.get(home);
  if (cached) {
    try {
      const grant = await runGrant(helper, home, [
        '--url', cached.url,
        '--protocol', cached.protocol,
        '--prefix', cached.prefix,
        '--instance', cached.instance || '',
      ]);
      grantCache.set(home, {
        url: grant.url, protocol: grant.protocol, prefix: grant.prefix,
        instance: grant.instance || '',
      });
      saveGrantCache();
      return { ...grant, cached: true };
    } catch {
      // A dead broker or a lost ticket is not a moved gateway. Retry the
      // cached dial target once before paying for gateway attach --start.
      try {
        const grant = await runGrant(helper, home, [
          '--url', cached.url,
          '--protocol', cached.protocol,
          '--prefix', cached.prefix,
          '--instance', cached.instance || '',
        ]);
        const stored = {
          url: grant.url, protocol: grant.protocol, prefix: grant.prefix,
          instance: grant.instance || '',
        };
        grantCache.set(home, stored);
        saveGrantCache();
        return { ...grant, cached: true };
      } catch {
        // The cached target cannot mint a ticket. Learn a new dial URL.
      }
    }
  }
  const grant = await runGrant(helper, home, []);
  if (grant.url && grant.protocol && grant.prefix) {
    grantCache.set(home, {
      url: grant.url, protocol: grant.protocol, prefix: grant.prefix,
      instance: grant.instance || '',
    });
    saveGrantCache();
  }
  return grant;
}

loadGrantCache();

let liveSocket = null;

/** Drop a gateway socket immediately so a dead Stage cannot stall the gateway write path. */
export function abortSocket(ws) {
  if (!ws) return;
  if (liveSocket === ws) liveSocket = null;
  try {
    if (typeof ws.terminate === 'function') {
      ws.terminate();
      return;
    }
  } catch { /* fall through */ }
  for (const key of ['_socket', 'socket']) {
    const sock = ws[key];
    if (sock && typeof sock.destroy === 'function') {
      try { sock.destroy(); } catch { /* gone */ }
      return;
    }
  }
  // Node's global (undici) WebSocket has no terminate and rejects close(1001).
  try {
    if (ws.readyState === 0 || ws.readyState === 1) ws.close(1000);
  } catch {
    try { ws.close(); } catch { /* already closed */ }
  }
}

export function abortGatewaySocket() {
  abortSocket(liveSocket);
  liveSocket = null;
}

function dialGrant(grant, onEvent, onRequest, onClose, onPhase, readyMs) {
  onPhase?.('connecting');
  return new Promise((resolve, reject) => {
    let settleReady;
    let settleReadyReject;
    const ready = new Promise((res, rej) => { settleReady = res; settleReadyReject = rej; });
    // A connection that fails before 'open' rejects this promise while nothing is
    // awaiting it yet; without a handler that is an unhandled rejection and kills
    // the process during a reconnect attempt.
    ready.catch(() => {});
    let readyDone = false;
    let readyPayload = {};
    let connected = false;
    let finished = false;
    const ws = new WebSocket(grant.url, grant.protocols);
    liveSocket = ws;
    const inbound = [];
    let inboundFlush = false;
    const pending = new Map();
    const waiting = [];
    let nextId = 1;
    let inFlight = 0;
    // Bound one connection's concurrent JSON-RPC calls. Stage polls several
    // profiles at once; a burst should queue locally instead of flooding the
    // gateway and tripping its socket/RPC timeouts.
    const RPC_MAX_INFLIGHT = Math.max(1, Number(process.env.HERMES_STAGE_RPC_INFLIGHT) || 8);

    const close = (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(readyTimer);
      inbound.length = 0;
      inboundFlush = false;
      abortSocket(ws);
      for (const entry of pending.values()) entry.reject(err);
      pending.clear();
      for (const job of waiting) job.reject(err);
      waiting.length = 0;
      if (!readyDone) settleReadyReject(err);
      if (!connected) { reject(err); return; }
      try { onClose?.(err, ws); } catch {}
    };
    const readyTimer = setTimeout(() => close(new Error('gateway ready timeout')), readyMs);

    const launch = (job) => {
      if (ws.readyState !== 1) {
        job.reject(new Error('gateway socket not open'));
        return;
      }
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        inFlight = Math.max(0, inFlight - 1);
        job.reject(new Error(`gateway RPC timeout: ${job.method}`));
        pump();
      }, rpcTimeoutMs(job.method));
      pending.set(id, {
        resolve: (value) => { clearTimeout(timer); job.resolve(value); },
        reject: (error) => { clearTimeout(timer); job.reject(error); },
      });
      inFlight += 1;
      try {
        ws.send(JSON.stringify({ jsonrpc: '2.0', id, method: job.method, params: job.params }));
      } catch (err) {
        pending.delete(id);
        inFlight = Math.max(0, inFlight - 1);
        clearTimeout(timer);
        job.reject(err instanceof Error ? err : new Error(String(err)));
        pump();
      }
    };

    const pump = () => {
      while (inFlight < RPC_MAX_INFLIGHT && waiting.length) launch(waiting.shift());
    };

    const rpc = (method, params = {}) => new Promise((resolve, reject) => {
      if (ws.readyState !== 1) return reject(new Error('gateway socket not open'));
      waiting.push({ method, params, resolve, reject });
      pump();
    });

    const deliver = (msg) => {
      if (finished || !msg || typeof msg !== 'object') return;
      if (msg.method === 'event') {
        const p = msg.params || {};
        if (p.type === 'gateway.ready') {
          if (!readyDone) {
            readyDone = true;
            readyPayload = p.payload || {};
            clearTimeout(readyTimer);
            settleReady();
          }
          return;
        }
        if (readyDone) onEvent(p);
        return;
      }
      if (msg.method && msg.id) {
        if (readyDone) onRequest?.(msg);
        return;
      }
      const entry = pending.get(msg.id);
      if (entry) {
        pending.delete(msg.id);
        inFlight = Math.max(0, inFlight - 1);
        msg.error ? entry.reject(new Error(JSON.stringify(msg.error))) : entry.resolve(msg.result);
        pump();
      }
    };

    const flushInbound = () => {
      inboundFlush = false;
      const batch = inbound.splice(0, inbound.length);
      for (const msg of batch) deliver(msg);
    };

    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data.toString()); } catch { return; }
      inbound.push(msg);
      if (!inboundFlush) {
        inboundFlush = true;
        setImmediate(flushInbound);
      }
    });

    ws.addEventListener('error', () => close(new Error('gateway socket error')));
    ws.addEventListener('close', () => close(new Error('gateway socket closed')));

    ws.addEventListener('open', async () => {
      if (ws.protocol !== 'hermes-gateway-v1') {
        close(new Error(`bad subprotocol: ${ws.protocol}`));
        return;
      }
      try {
        await ready;
        try { await rpc('client.capabilities', { server_requests: false }); } catch {}
        connected = true;
        resolve({
          ws,
          rpc,
          skin: readyPayload.skin || {},
          skinProfile: readyPayload.skin_profile || '',
          profileSkins: readyPayload.profile_skins && typeof readyPayload.profile_skins === 'object'
            ? readyPayload.profile_skins
            : {},
        });
      } catch (e) {
        close(e);
      }
    });
  });
}

export async function connectRaw(home, onEvent, onRequest, onClose, onPhase) {
  onPhase?.('ticket');
  let grant = await getGrant(home);
  try {
    return await dialGrant(
      grant, onEvent, onRequest, onClose, onPhase,
      grant.cached ? 3000 : 30000,
    );
  } catch (err) {
    if (!grant.cached) throw err;
    // The saved dial URL did not answer. Drop it and learn a new one once.
    grantCache.delete(home);
    saveGrantCache();
    onPhase?.('ticket');
    grant = await getGrant(home);
    return await dialGrant(grant, onEvent, onRequest, onClose, onPhase, 30000);
  }
}
