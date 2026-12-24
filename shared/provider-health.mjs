// Counts dispatches, including failures. All clocks are milliseconds.
// https://openrouter.ai/docs/api_reference/limits (lower credit tier)
export const FREE_LIMITS = Object.freeze({ rpm: 20, rpd: 50 });
const DAY = 86_400_000;
export function retryDelay(value, now) {
  if (!value) return 0;
  const ms = /^\d+(\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) ? Math.max(0, ms) : 0;
}
export function rejectedModel(status, text) {
  return [400, 404, 410, 422].includes(status) && /invalid[_ ]model|model[_ ]not[_ ]found|model.*(not found|does not exist|not exist|unknown|invalid|retired|decommissioned)|unknown model|no such model|not a valid model|no endpoints.*model/i.test(text);
}
export function safeFailure(status) {
  if (status === 429) return 'Provider quota exhausted; retry after reset.';
  if (status === 402) return 'Provider credits unavailable.';
  if (status === 401 || status === 403) return 'Provider authorization failed.';
  return 'Provider request failed (' + status + ').';
}
export function quotaOverrides(raw) {
  const result = new Map();
  try {
    for (const [host, limit] of Object.entries(JSON.parse(raw || '{}'))) {
      if ([limit?.rpm, limit?.rpd].every(n => Number.isSafeInteger(n) && n > 0)) result.set(host, limit);
    }
  } catch { /* invalid overrides never disable built-in limits */ }
  return result;
}
export class ProviderHealth {
  lanes = new Map();
  constructor(limits = new Map(), clock = Date.now) {
    this.limits = limits;
    this.now = clock;
  }
  reserve(candidate, model) {
    const now = this.now();
    const host = new URL(candidate.baseUrl).host;
    const free = host === 'openrouter.ai' && (model === 'openrouter/free' || model.endsWith(':free'));
    const key = host + (free ? ':free' : '');
    const limits = this.limits.get(key) ?? (free ? FREE_LIMITS : null);
    // Explicit budgets pool all profiles on the host. Custom endpoints may
    // represent independent accounts, so isolate their unbudgeted circuits.
    const id = limits ? key : JSON.stringify([host, candidate.profileId]);
    let lane = this.lanes.get(id);
    if (!lane) {
      lane = { minute: [], daily: 0, day: -1, until: 0, failures: 0, probeUntil: 0, probeId: 0, dead: new Map() };
      this.lanes.set(id, lane);
    }
    if (lane.until > now || lane.probeUntil > now || (lane.dead.get(model) ?? 0) > now) return null;
    if (limits) {
      const day = Math.floor(now / DAY);
      if (day !== lane.day) { lane.daily = 0; lane.day = day; }
      lane.minute = lane.minute.filter(t => t > now - 60_000);
      if (lane.daily >= limits.rpd || lane.minute.length >= limits.rpm) return null;
      lane.daily++;
      lane.minute.push(now);
    }
    const probe = lane.failures > 0;
    // Half-open probe is a lease, not a latch: the gateway settles at
    // headers (90s header timeout by default), so 180s is generous for a
    // live probe, and a probe whose settle never arrives (throw between
    // reserve and dispatch, hung caller) cannot wedge the lane forever.
    // Expiry admits exactly one fresh probe; the generation id stops a
    // late settle from releasing or closing over that fresh probe.
    const probeId = probe ? ++lane.probeId : 0;
    if (probe) lane.probeUntil = now + 180_000;
    let done = false;
    return (rawStatus, delay = 0, dead = false) => {
      if (done) return;
      done = true;
      const ownsProbe = probe && lane.probeId === probeId;
      if (ownsProbe) lane.probeUntil = 0;
      const at = this.now();
      if (dead) lane.dead.set(model, at + DAY);
      // A non-finite status is an UNCERTAIN transport outcome: treat it as
      // a network failure (0), never as a pass that re-hammers the lane.
      // Auth failures (401/403) circuit for 60s like the browser health
      // recorder: a revoked key must not be retried on every request, and
      // the half-open probe picks up a fixed key after the cooldown.
      // 408/425 are provider-side timeout/too-early, same class as 5xx.
      // Request-shaped 4xx (400/404/422) and client abort (499) stay
      // circuit-free; a rejected model id quarantines via the dead map.
      const status = Number.isFinite(rawStatus) ? rawStatus : 0;
      const backoff = status === 402 ? 3600000
        : status === 429 || status === 401 || status === 403 ? 60000
        : status >= 500 || status === 0 || status === 408 || status === 425 ? 5000 : 0;
      if (backoff) {
        // Cap/floor provider-supplied Retry-After: a hostile or broken
        // endpoint must not park a lane forever or re-hammer exhausted credits.
        const wait = Math.min(8 * 3600000, Math.max(backoff, delay || backoff * 2 ** Math.min(lane.failures, 3)));
        lane.until = Math.max(lane.until, at + wait);
        lane.failures++;
      } else if (ownsProbe && status >= 200 && status < 300 && lane.until <= at) {
        lane.failures = lane.until = 0;
      }
    };
  }
}

// Gateway upstream body bounds. Provider baseUrls are user-configured
// (custom endpoints, proxies), so response bodies are untrusted input:
// an error body is only read for a short prefix, a non-stream completion
// is one JSON document, and an SSE frame is one line. Caps are estimates
// with wide headroom over real provider payloads (error JSON is a few
// hundred bytes; completions are bounded by max_tokens).
export const PROVIDER_ERROR_BODY_BYTES = 64 * 1024;
export const PROVIDER_COMPLETION_BODY_BYTES = 16 * 1024 * 1024;
export const PROVIDER_SSE_LINE_CHARS = 4 * 1024 * 1024;

/**
 * Idle bound for gateway body reads, shared with the streaming paths:
 * WINKIT_GATEWAY_STREAM_IDLE_MS, default 300s, 0 disables, 1s floor.
 * Byte caps alone don't bound time — a provider that sends headers then
 * stalls or trickles under the cap would wedge the turn, the ledger
 * hold, and failover (header timer cleared, client-abort listener
 * removed at headers). Generous default so legit thinking pauses in a
 * non-stream completion survive; the bound resets on every chunk.
 */
export function gatewayBodyIdleMs() {
  const raw = Number(process.env.WINKIT_GATEWAY_STREAM_IDLE_MS);
  if (raw === 0) return 0;
  return Number.isFinite(raw) && raw > 0 ? Math.max(1000, raw) : 300_000;
}

/**
 * Arm the streaming-body idle bound: cancel() fires after idleMs with no
 * reset() (reset on every upstream chunk), clear() disarms, 0 disables.
 * The timer is deliberately ref'd — an unref'd bound lets an otherwise
 * idle process drain before it fires, wedging the turn it was meant to
 * free; callers always clear() on settle.
 */
export function armGatewayStreamIdle(cancel, idleMs = gatewayBodyIdleMs()) {
  if (!idleMs) return { reset() {}, clear() {} };
  let timer = null;
  const arm = () => { clearTimeout(timer); timer = setTimeout(cancel, idleMs); };
  arm();
  return { reset: arm, clear: () => clearTimeout(timer) };
}

/**
 * Write one gateway chunk honoring backpressure. Resolves true when the
 * chunk is flushed (write accepted, or 'drain' after a full buffer) and
 * false when the client is gone ('close'/'error', write threw, response
 * already ended) or never drains within drainMs (default the stream idle
 * bound; 0 waits for drain/close only). Ignoring write()'s false return
 * buffers unboundedly in-process while a slow/dead client never reads —
 * at fleet scale that is an OOM and a wedged run slot, not a slow stream.
 * Callers treat false as terminal: cancel upstream, settle ambiguous.
 */
export function writeGatewayChunk(res, chunk, opts = {}) {
  const drainMs = opts.drainMs === undefined ? gatewayBodyIdleMs() : Math.max(0, Number(opts.drainMs) || 0);
  if (!res || res.writableEnded || res.destroyed) return Promise.resolve(false);
  let accepted;
  try { accepted = res.write(chunk); } catch { return Promise.resolve(false); }
  if (accepted !== false || typeof res.once !== 'function') return Promise.resolve(true);
  return new Promise((resolve) => {
    let timer = null;
    const done = (ok) => {
      clearTimeout(timer);
      res.removeListener?.('drain', onDrain);
      res.removeListener?.('close', onGone);
      res.removeListener?.('error', onGone);
      resolve(ok);
    };
    const onDrain = () => done(true);
    const onGone = () => done(false);
    res.once('drain', onDrain);
    res.once('close', onGone);
    res.once('error', onGone);
    if (drainMs) timer = setTimeout(() => done(false), drainMs);
  });
}

function withIdle(promise, idleMs, onTimeout) {
  if (!idleMs) return promise;
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      // Reject before cancelling: reader.cancel() resolves the pending
      // read as { done: true }, and that resolution would win the race
      // and disguise a stall as a clean EOF.
      reject(new Error('provider body idle timeout'));
      if (onTimeout) Promise.resolve().then(onTimeout).then(() => true, () => false);
    }, idleMs);
    // No unref: an unref'd bound lets an otherwise-idle process drain
    // before it fires; the timer is always cleared on settle.
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Read a provider response body with a hard byte cap, keeping the prefix
 * (error classification reads the head) and cancelling the stream past
 * the cap. Returns { text, truncated }. Body-less test doubles fall back
 * to text()/json() with the same cap applied to the result. Each chunk
 * wait is idle-bounded (opts.idleMs, default gatewayBodyIdleMs()); a
 * stall cancels the reader and throws so callers fail over / settle
 * ambiguous instead of hanging — never a fake-complete body.
 */
export async function readProviderBodyCapped(res, maxBytes, opts = {}) {
  const cap = Math.max(0, Math.floor(Number(maxBytes) || 0));
  const idleMs = opts.idleMs === undefined ? gatewayBodyIdleMs() : Math.max(0, Number(opts.idleMs) || 0);
  const body = res && res.body;
  if (!body || typeof body.getReader !== 'function') {
    let text = '';
    if (res && typeof res.text === 'function') text = String(await withIdle(res.text(), idleMs));
    if (!text && res && typeof res.json === 'function') text = JSON.stringify(await withIdle(res.json(), idleMs));
    return { text: text.slice(0, cap), truncated: text.length > cap };
  }
  const reader = body.getReader();
  const chunks = [];
  let total = 0;
  let truncated = false;
  try {
    for (;;) {
      const { done, value } = await withIdle(reader.read(), idleMs, () => reader.cancel().then(() => true, () => false));
      if (done) break;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      if (total + chunk.length > cap) {
        const keep = cap - total;
        if (keep > 0) chunks.push(chunk.subarray(0, keep));
        total = cap;
        truncated = true;
        await reader.cancel().then(() => true, () => false);
        break;
      }
      chunks.push(chunk);
      total += chunk.length;
    }
  } finally {
    try { reader.releaseLock(); } catch (e) { void e; /* lock already released after cancel */ }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return { text: new TextDecoder().decode(bytes), truncated };
}
