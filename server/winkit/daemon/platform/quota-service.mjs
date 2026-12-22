// Step 93 — provider quota management core: per-account, per-provider
// quota windows (requests/tokens, fixed + sliding, explicit resetAt),
// reserve-before-dispatch holds with settle/release, threshold alerts
// (80/95/100%, once per window instance), provider rate-limit header
// ingestion labeled provider-reported vs local-estimate (stale =
// UNCERTAIN), 429 exhaustion, burn-rate forecast (null on thin data),
// and one-key-per-provider enforcement — a second distinct key
// fingerprint for the same account+provider is refused and counted.
// There are deliberately NO pooling/rotation helpers: this service
// tracks the one key the user owns, it never helps evade a quota.
//
// Gap this closes (measured on origin/main f7eded61): grep
// quotaService/resetWindow/quotaAlert/timeToExhaustion/reserveQuota
// over server/winkit = 0 hits. Existing pieces compose, not duplicate:
// daemon/core/resource-ledger.mjs is the durable admission authority
// (rpm/rpd/tpm reservations), daemon/core/provider-quota-config.mjs
// resolves limit *config* from catalog/overrides/headers (limits only,
// no remaining/reset), daemon/platform/abuse-service.mjs (step 83)
// holds the one-key fingerprint registry for evasion signals. None of
// them gave the user a quota view: no monthly caps, no threshold
// alerts, no remaining/reset ingestion, no exhaustion forecast, no
// per-account status. That user-facing tracking/alerting layer is this
// module; when wired, admission still reserves in the ledger first.
//
// Design: deterministic, in-memory, injected clock. Accounts are stored
// only as sha256 hashes; key fingerprints must arrive pre-hashed
// (64-hex) — raw provider keys are refused, never stored. Usage is
// counts only (requests/tokens); no task text, prompts, or PII.
// Overage on settle is recorded honestly (used may exceed cap,
// percentUsed > 100, remaining floors at 0) — never clamped away.
// Denials and capacity refusals are counted, never silent. Snapshot
// integrity is HMAC-SHA256 when the caller supplies integrityKey
// (wiring must, from the vault); without a key it is a plain checksum
// labeled forgeable:true. Restore re-validates everything and swaps
// atomically. Audit is hash-chained and metadata-only.
//
// Honest limits: library-only, in-memory, unwired, unpersisted
// (snapshot/restore is the persistence seam). Holds here are advisory
// tracking holds, NOT the admission authority — the resource ledger
// remains that. Provider reports are caller-supplied headers; this
// core cannot verify a provider actually sent them. Sliding-window
// alert instances bucket by floor(now/windowMs), an approximation
// stated here rather than hidden. Capacity overflow fails closed
// (refused + counted). CALLER CONTRACT: account must be derived from
// the authenticated session, never the request body; snapshot/restore
// are operator-only (they span every account).
import crypto from "node:crypto";

export const QUOTA_LIMITS = Object.freeze({
  maxAccounts: 100000,
  maxProvidersPerAccount: 512,
  maxWindowsPerProvider: 8,
  maxEventsPerProvider: 10000,
  maxHoldsPerProvider: 1000,
  maxAlertsPerAccount: 1000,
  maxAuditEntries: 10000,
  maxIdempotencyEntries: 10000,
  maxCap: 10 ** 12,
  maxCount: 10 ** 9,
  minWindowMs: 1000,
  maxWindowMs: 366 * 24 * 60 * 60 * 1000,
  maxAccountChars: 256,
  maxProviderChars: 128,
  maxWindowIdChars: 64,
  maxIdempotencyKeyChars: 128,
  maxHoldTtlMs: 60 * 60 * 1000,
  defaultHoldTtlMs: 120000,
  clockSkewMs: 60000,
  providerReportStaleMs: 5 * 60 * 1000,
  maxRetryAfterMs: 86_400_000,
});

export const ALERT_THRESHOLDS = Object.freeze([80, 95, 100]);
const METRICS = new Set(["requests", "tokens"]);
const KINDS = new Set(["fixed", "sliding"]);
const PROTO_IDS = new Set(["__proto__", "constructor", "prototype"]);
const ACCOUNT_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]*$/;
const PROVIDER_RE = /^[a-z0-9][a-z0-9._-]*$/;
const WINDOW_ID_RE = /^[a-z0-9][a-z0-9._-]*$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const MAX_PLAIN_KEYS = 1024;
const REPORT_FIELDS = new Set([
  "requests.limit", "requests.remaining", "requests.reset",
  "tokens.limit", "tokens.remaining", "tokens.reset", "retryAfter",
]);

export class QuotaError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "QuotaError";
    this.code = code;
  }
}

const sha256Hex = (t) => crypto.createHash("sha256").update(t).digest("hex");

function plainObject(v, code = "INVALID_INPUT") {
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    throw new QuotaError(code, "expected a plain object");
  }
  // Bounded depth, bounded total key count (breadth is a DoS vector too:
  // a 1e6-entry windows/headers object must fail before we walk it all),
  // and no proto keys anywhere shallow enough to matter. Hostile getters
  // that throw on access are converted to a clean refusal.
  const seen = new Set();
  let keys = 0;
  const walk = (o, depth) => {
    if (depth > 6) throw new QuotaError(code, "input nested too deep");
    if (!o || typeof o !== "object") return;
    if (seen.has(o)) throw new QuotaError(code, "cyclic input");
    seen.add(o);
    for (const k of Object.keys(o)) {
      if (++keys > MAX_PLAIN_KEYS) throw new QuotaError(code, "input has too many keys");
      if (PROTO_IDS.has(k)) throw new QuotaError(code, "forbidden key");
      walk(o[k], depth + 1);
    }
    seen.delete(o);
  };
  try { walk(v, 0); } catch (e) {
    if (e instanceof QuotaError) throw e;
    throw new QuotaError(code, "input could not be inspected");
  }
  return v;
}

function checkCount(v, name, { required = false, max = QUOTA_LIMITS.maxCount } = {}) {
  if (v === undefined && !required) return 0;
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0 || v > max) {
    throw new QuotaError("INVALID_COUNT", `${name} must be an integer 0..${max}`);
  }
  return v;
}

// Header values must be strings/numbers. Anything else (objects with a
// throwing toString, arrays, symbols, booleans) is rejected per-field,
// never coerced through an unguarded String(raw).
function safeHeaderString(raw) {
  if (typeof raw === "string") return raw;
  if (typeof raw === "number" && Number.isFinite(raw)) return String(raw);
  return null;
}

function headerGetter(headers) {
  if (!headers) return () => null;
  if (typeof headers.get === "function") {
    return (name) => { try { return headers.get(name); } catch { return null; } };
  }
  if (typeof headers === "object") {
    // Map storage: a "__proto__"/"constructor" header name is inert data,
    // never a prototype write and never a throw. Bounded scan; hostile
    // getters degrade to "no headers" instead of crashing ingestion.
    const lower = new Map();
    try {
      let scanned = 0;
      for (const [k, v] of Object.entries(headers)) {
        if (++scanned > 512) break;
        if (typeof k === "string" && k.length <= 128) lower.set(k.toLowerCase(), v);
      }
    } catch { return () => null; }
    return (name) => lower.get(name) ?? null;
  }
  return () => null;
}

const HEADER_NAMES = {
  requests: {
    limit: ["x-ratelimit-limit-requests", "anthropic-ratelimit-requests-limit", "x-ratelimit-limit"],
    remaining: ["x-ratelimit-remaining-requests", "anthropic-ratelimit-requests-remaining", "x-ratelimit-remaining"],
    reset: ["x-ratelimit-reset-requests", "anthropic-ratelimit-requests-reset", "x-ratelimit-reset"],
  },
  tokens: {
    limit: ["x-ratelimit-limit-tokens", "anthropic-ratelimit-tokens-limit"],
    remaining: ["x-ratelimit-remaining-tokens", "anthropic-ratelimit-tokens-remaining"],
    reset: ["x-ratelimit-reset-tokens", "anthropic-ratelimit-tokens-reset"],
  },
};

function parseHeaderCount(raw) {
  if (raw == null) return undefined;
  const rawStr = safeHeaderString(raw);
  if (rawStr === null) return null;
  const s = rawStr.trim();
  if (!/^\d+(\.\d+)?$/.test(s) || s.length > 20) return null;
  const n = Math.floor(Number(s));
  return Number.isSafeInteger(n) && n >= 0 && n <= QUOTA_LIMITS.maxCap ? n : null;
}

function parseResetAt(raw, now) {
  if (raw == null) return undefined;
  const rawStr = safeHeaderString(raw);
  if (rawStr === null) return null;
  const s = rawStr.trim();
  if (s.length > 64) return null;
  const dur = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)$/.exec(s);
  if (dur) {
    const mult = { ms: 1, s: 1000, m: 60000, h: 3600000 }[dur[2]];
    const ms = Number(dur[1]) * mult;
    return Number.isFinite(ms) && ms <= QUOTA_LIMITS.maxWindowMs ? now + Math.floor(ms) : null;
  }
  if (!/^\d+(\.\d+)?$/.test(s)) {
    const t = Date.parse(s); // RFC3339 resets (anthropic-style)
    return Number.isFinite(t) && t > 0 && t < now + QUOTA_LIMITS.maxWindowMs ? t : null;
  }
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return null;
  // Heuristic, labeled by caller as provider-reported: >= 1e12 epoch ms,
  // >= 1e9 epoch s, otherwise seconds-from-now duration.
  if (n >= 1e12) return n < now + QUOTA_LIMITS.maxWindowMs ? Math.floor(n) : null;
  if (n >= 1e9) { const ms = n * 1000; return ms < now + QUOTA_LIMITS.maxWindowMs ? Math.floor(ms) : null; }
  return n * 1000 <= QUOTA_LIMITS.maxWindowMs ? now + Math.floor(n * 1000) : null;
}

/**
 * Parse provider rate-limit headers defensively. Each field stands or
 * falls alone: garbage lands in `rejected`, never poisons the rest.
 * Missing fields are null (unknown), never invented.
 */
export function parseRateLimitHeaders(headers, now = Date.now()) {
  if (!Number.isFinite(now)) now = Date.now();
  const get = headerGetter(headers);
  const out = {
    requests: { limit: null, remaining: null, resetAt: null },
    tokens: { limit: null, remaining: null, resetAt: null },
    retryAfterMs: null, parsed: [], rejected: [],
  };
  for (const metric of ["requests", "tokens"]) {
    for (const field of ["limit", "remaining", "reset"]) {
      let raw;
      for (const name of HEADER_NAMES[metric][field]) {
        raw = get(name);
        if (raw != null) break;
      }
      if (raw == null) continue;
      const value = field === "reset" ? parseResetAt(raw, now) : parseHeaderCount(raw);
      if (value == null) { out.rejected.push(`${metric}.${field}`); continue; }
      out[metric][field === "reset" ? "resetAt" : field] = value;
      out.parsed.push(`${metric}.${field}`);
    }
  }
  const retry = get("retry-after");
  if (retry != null) {
    const retryStr = safeHeaderString(retry);
    const s = retryStr === null ? "" : retryStr.trim();
    let ms = null;
    if (retryStr === null) ms = null;
    else if (/^\d+(\.\d+)?$/.test(s) && s.length <= 20) ms = Math.floor(Number(s) * 1000);
    else { const t = Date.parse(s); if (Number.isFinite(t)) ms = t - now; }
    if (ms == null || !Number.isFinite(ms)) out.rejected.push("retryAfter");
    else {
      out.retryAfterMs = Math.max(0, Math.min(QUOTA_LIMITS.maxRetryAfterMs, ms));
      out.parsed.push("retryAfter");
    }
  }
  return out;
}

export class QuotaService {
  constructor({ now = () => Date.now(), integrityKey = null, limits = {} } = {}) {
    if (typeof now !== "function") throw new QuotaError("INVALID_CLOCK", "now must be a function");
    this.nowFn = now;
    if (integrityKey != null && (typeof integrityKey !== "string" || integrityKey.length < 16)) {
      throw new QuotaError("INVALID_INTEGRITY_KEY", "integrityKey must be >=16 chars");
    }
    this.integrityKey = integrityKey;
    this.limits = { ...QUOTA_LIMITS };
    // Caller-supplied limits may only tighten, never raise past the
    // QUOTA_LIMITS ceilings (a maxAccounts of 1e12 would void every
    // capacity bound). Two keys have a different natural ceiling:
    // minWindowMs may rise up to maxWindowMs, defaultHoldTtlMs up to
    // maxHoldTtlMs.
    const ceilings = {
      ...QUOTA_LIMITS,
      minWindowMs: QUOTA_LIMITS.maxWindowMs,
      defaultHoldTtlMs: QUOTA_LIMITS.maxHoldTtlMs,
    };
    for (const [k, v] of Object.entries(plainObject(limits ?? {}))) {
      if (k in QUOTA_LIMITS && Number.isSafeInteger(v) && v > 0) {
        this.limits[k] = Math.min(v, ceilings[k]);
      }
    }
    this.limits.minWindowMs = Math.min(this.limits.minWindowMs, this.limits.maxWindowMs);
    this.limits.defaultHoldTtlMs = Math.min(this.limits.defaultHoldTtlMs, this.limits.maxHoldTtlMs);
    this.accounts = new Map(); // accountHash -> account state
    this.audit = [];
    this.auditHead = "0".repeat(64);
    this.auditSeq = 0; // monotonic, never reused after truncation
    this.auditAnchor = { seq: -1, hash: "0".repeat(64) }; // last truncated entry
    this.auditTruncated = 0;
    this.counters = {
      defined: 0, reserved: 0, denied: 0, settled: 0, released: 0,
      recorded: 0, alertsFired: 0, oneKeyViolations: 0,
      capacityRefused: 0, clockSkewClamped: 0, reportsIngested: 0,
      exhaustedReports: 0, eventsPruned: 0, holdsExpired: 0, settleConflicts: 0,
    };
  }

  #now() {
    const t = this.nowFn();
    if (!Number.isFinite(t)) throw new QuotaError("INVALID_CLOCK", "clock returned non-finite");
    return Math.floor(t);
  }

  #checkAccount(account) {
    if (typeof account !== "string" || account.length > this.limits.maxAccountChars
        || PROTO_IDS.has(account) || !ACCOUNT_RE.test(account)) {
      throw new QuotaError("INVALID_ACCOUNT", "invalid account id");
    }
    return sha256Hex(account);
  }

  #checkProvider(providerId) {
    if (typeof providerId !== "string" || providerId.length > this.limits.maxProviderChars
        || PROTO_IDS.has(providerId) || !PROVIDER_RE.test(providerId)) {
      throw new QuotaError("INVALID_PROVIDER", "invalid provider id");
    }
    return providerId;
  }

  #audit(op, accountHash, providerId, detail = "") {
    const entry = {
      seq: this.auditSeq++, at: this.#now(), op,
      account: accountHash ? accountHash.slice(0, 16) : null,
      provider: providerId ?? null, detail: String(detail).slice(0, 64),
      prev: this.auditHead,
    };
    entry.hash = sha256Hex(JSON.stringify(entry));
    this.auditHead = entry.hash;
    this.audit.push(entry);
    while (this.audit.length > this.limits.maxAuditEntries) {
      const removed = this.audit.shift();
      // Truncation anchor: the retained chain must start exactly after
      // this entry, so a truncated log is still verifiable end-to-end
      // and seq numbers are never reused.
      this.auditAnchor = { seq: removed.seq, hash: removed.hash };
      this.auditTruncated++;
    }
  }

  auditLog() { return structuredClone(this.audit); }

  auditAnchorInfo() {
    return { ...this.auditAnchor, truncated: this.auditTruncated, nextSeq: this.auditSeq };
  }

  verifyAudit() {
    let prev = this.auditAnchor.hash;
    let expectedSeq = this.auditAnchor.seq + 1;
    for (const e of this.audit) {
      const { hash, ...rest } = e;
      if (e.seq !== expectedSeq++) return false;
      if (e.prev !== prev) return false;
      if (sha256Hex(JSON.stringify(rest)) !== hash) return false;
      prev = hash;
    }
    return prev === this.auditHead;
  }

  #accountState(accountHash, create) {
    let st = this.accounts.get(accountHash);
    if (!st && create) {
      if (this.accounts.size >= this.limits.maxAccounts) {
        this.counters.capacityRefused++;
        throw new QuotaError("CAPACITY", "account capacity reached");
      }
      st = { providers: new Map(), alerts: [], idempotency: new Map() };
      this.accounts.set(accountHash, st);
    }
    return st ?? null;
  }

  #providerState(account, providerId, { create = false } = {}) {
    const hash = this.#checkAccount(account);
    this.#checkProvider(providerId);
    const st = this.#accountState(hash, create);
    const p = st?.providers.get(providerId) ?? null;
    if (!p && !create) throw new QuotaError("NOT_FOUND", "no quota for account+provider");
    return { hash, st, p };
  }

  #checkWindows(windows) {
    if (!Array.isArray(windows) || windows.length === 0
        || windows.length > this.limits.maxWindowsPerProvider) {
      throw new QuotaError("INVALID_WINDOWS", "windows must be a non-empty bounded array");
    }
    const ids = new Set();
    return windows.map((w, i) => {
      plainObject(w);
      if (!METRICS.has(w.metric)) throw new QuotaError("INVALID_WINDOWS", "metric must be requests|tokens");
      if (!KINDS.has(w.kind)) throw new QuotaError("INVALID_WINDOWS", "kind must be fixed|sliding");
      if (!Number.isSafeInteger(w.cap) || w.cap <= 0 || w.cap > this.limits.maxCap) {
        throw new QuotaError("INVALID_WINDOWS", "cap must be a positive bounded integer");
      }
      if (!Number.isSafeInteger(w.windowMs) || w.windowMs < this.limits.minWindowMs
          || w.windowMs > this.limits.maxWindowMs) {
        throw new QuotaError("INVALID_WINDOWS", "windowMs out of bounds");
      }
      const id = w.id ?? `${w.metric}-${w.windowMs}`;
      if (typeof id !== "string" || id.length > this.limits.maxWindowIdChars
          || PROTO_IDS.has(id) || !WINDOW_ID_RE.test(id)) {
        throw new QuotaError("INVALID_WINDOWS", "invalid window id");
      }
      if (ids.has(id)) throw new QuotaError("INVALID_WINDOWS", "duplicate window id");
      ids.add(id);
      let anchorAt = 0;
      if (w.anchorAt !== undefined) {
        // Bounded future: an anchor is a billing-cycle start, at most one
        // window ahead. An anchor years out would push resetAt years out
        // and make instance math meaningless. (Past anchors, incl. the
        // epoch default 0, are fine.)
        if (!Number.isSafeInteger(w.anchorAt) || w.anchorAt < 0
            || w.anchorAt > this.#now() + w.windowMs) {
          throw new QuotaError("INVALID_WINDOWS",
            "anchorAt must be a non-negative integer at most one window in the future");
        }
        anchorAt = w.anchorAt;
      }
      void i;
      return { id, metric: w.metric, cap: w.cap, windowMs: w.windowMs, kind: w.kind, anchorAt };
    });
  }

  // --- usage indexes (running sums) -------------------------------------
  // Events are kept sorted by `at` with parallel prefix-sum arrays, so a
  // window view is two binary searches + O(1) arithmetic instead of a
  // full scan per window per operation (which made filling the event
  // cap quadratic). `eventHead` is a prune watermark: events before it
  // are outside every window; prefix values stay cumulative-absolute
  // (base* = sum before events[0] after compaction) so range sums are
  // prefix[hi] - prefix[lo-1] regardless of the watermark. Per-metric
  // timestamp lists give oldest-positive / sample counts in O(log n).
  // Held totals are counters maintained on reserve/settle/release/expire.
  #rebuildIndexes(p) {
    p.events.sort((a, b) => a.at - b.at);
    p.eventHead = 0;
    p.baseRequests = 0; p.baseTokens = 0;
    p.prefixRequests = []; p.prefixTokens = [];
    p.metricAt = {
      requests: { list: [], head: 0 },
      tokens: { list: [], head: 0 },
    };
    let req = 0; let tok = 0;
    for (const e of p.events) {
      req += e.requests; tok += e.tokens;
      p.prefixRequests.push(req); p.prefixTokens.push(tok);
      if (e.requests > 0) p.metricAt.requests.list.push(e.at);
      if (e.tokens > 0) p.metricAt.tokens.list.push(e.at);
    }
    p.heldRequests = 0; p.heldTokens = 0;
    for (const h of p.holds.values()) {
      p.heldRequests += h.requests; p.heldTokens += h.tokens;
    }
    return p;
  }

  // First index in [lo, hi) with events[i].at >= at (lower) or > at (upper).
  #eventBound(p, at, upper) {
    let lo = p.eventHead; let hi = p.events.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (upper ? p.events[mid].at <= at : p.events[mid].at < at) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  #metricBound(m, at, upper) {
    let lo = m.head; let hi = m.list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (upper ? m.list[mid] <= at : m.list[mid] < at) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  // Sum of `metric` over events with index in [lo, hiExclusive).
  #rangeSum(p, metric, lo, hiExclusive) {
    if (lo >= hiExclusive) return 0;
    const prefix = metric === "requests" ? p.prefixRequests : p.prefixTokens;
    const base = metric === "requests" ? p.baseRequests : p.baseTokens;
    return prefix[hiExclusive - 1] - (lo > 0 ? prefix[lo - 1] : base);
  }

  #eventCount(p) { return p.events.length - p.eventHead; }

  defineQuota(account, input) {
    plainObject(input);
    const hash = this.#checkAccount(account);
    const providerId = this.#checkProvider(input.providerId);
    const windows = this.#checkWindows(input.windows);
    let fingerprint = null;
    if (input.keyFingerprintHash !== undefined && input.keyFingerprintHash !== null) {
      if (typeof input.keyFingerprintHash !== "string" || !HEX64_RE.test(input.keyFingerprintHash)) {
        throw new QuotaError("INVALID_FINGERPRINT",
          "keyFingerprintHash must be pre-hashed 64-hex; raw keys are refused");
      }
      fingerprint = input.keyFingerprintHash;
    }
    const st = this.#accountState(hash, true);
    let p = st.providers.get(providerId);
    if (p && fingerprint && p.keyFingerprintHash && fingerprint !== p.keyFingerprintHash) {
      this.counters.oneKeyViolations++;
      this.#audit("one-key-violation", hash, providerId);
      throw new QuotaError("ONE_KEY_VIOLATION",
        "second distinct key for same account+provider refused (one key per provider, no rotation)");
    }
    if (!p) {
      if (st.providers.size >= this.limits.maxProvidersPerAccount) {
        this.counters.capacityRefused++;
        throw new QuotaError("CAPACITY", "provider capacity reached for account");
      }
      p = this.#rebuildIndexes({
        providerId, keyFingerprintHash: fingerprint, windows,
        events: [], holds: new Map(), settledHolds: new Map(),
        alertsFired: new Set(), providerReport: null, exhaustedUntil: null,
      });
      st.providers.set(providerId, p);
    } else {
      // Re-define: new caps/windows, usage history kept, alerts re-armed
      // (thresholds mean something different under a new cap).
      p.windows = windows;
      if (fingerprint) p.keyFingerprintHash = fingerprint;
      p.alertsFired.clear();
    }
    this.counters.defined++;
    this.#audit("define", hash, providerId, `${windows.length}w`);
    return this.status(account, providerId);
  }

  #currentInstance(w, now) {
    return w.kind === "fixed"
      ? Math.floor((now - w.anchorAt) / w.windowMs)
      : Math.floor(now / w.windowMs);
  }

  #windowView(p, w, now) {
    let start; let resetAt; let instance;
    let lo; let hiExclusive;
    if (w.kind === "fixed") {
      instance = this.#currentInstance(w, now);
      start = w.anchorAt + instance * w.windowMs;
      resetAt = start + w.windowMs;
      lo = this.#eventBound(p, start, false);
      hiExclusive = this.#eventBound(p, start + w.windowMs, false);
    } else {
      start = now - w.windowMs;
      instance = this.#currentInstance(w, now);
      lo = this.#eventBound(p, start, true);
      hiExclusive = p.events.length;
      const m = p.metricAt[w.metric];
      const mi = this.#metricBound(m, start, true);
      let oldest = mi < m.list.length ? m.list[mi] : null;
      for (const h of p.holds.values()) {
        if (h.expiresAt > now && h[w.metric] > 0
            && (oldest === null || h.createdAt < oldest)) oldest = h.createdAt;
      }
      resetAt = oldest === null ? null : oldest + w.windowMs;
    }
    const used = this.#rangeSum(p, w.metric, lo, hiExclusive);
    // Held counters are maintained on reserve/settle/release and
    // corrected for expiry in #prune, which every public path runs
    // before viewing.
    const held = w.metric === "requests" ? p.heldRequests : p.heldTokens;
    const remaining = Math.max(0, w.cap - used - held);
    return {
      id: w.id, metric: w.metric, kind: w.kind, cap: w.cap, windowMs: w.windowMs,
      used, held, remaining,
      percentUsed: Math.round(((used + held) / w.cap) * 10000) / 100,
      resetAt, instance, source: "local-estimate",
    };
  }

  // alertsFired keys are per window-instance; without pruning the set
  // grows one entry per threshold per instance forever. Keep only the
  // current and previous instance per window (previous guards a small
  // backwards clock step re-firing), drop keys for windows that no
  // longer exist, and hard-cap the size.
  #pruneAlertsFired(p, now) {
    if (p.alertsFired.size === 0) return;
    const current = new Map(p.windows.map((w) => [w.id, this.#currentInstance(w, now)]));
    for (const key of p.alertsFired) {
      const parts = key.split("|");
      const inst = parts.length === 3 ? Number(parts[1]) : NaN;
      const cur = current.get(parts[0]);
      if (cur === undefined || !Number.isSafeInteger(inst) || inst < cur - 1) {
        p.alertsFired.delete(key);
      }
    }
    const cap = p.windows.length * ALERT_THRESHOLDS.length * 2;
    if (p.alertsFired.size > cap) {
      // Excess can only be far-future instances (clock jumps); drop the
      // furthest-out keys first.
      const keys = [...p.alertsFired].sort((a, b) =>
        Number(b.split("|")[1]) - Number(a.split("|")[1]));
      for (const key of keys.slice(0, p.alertsFired.size - cap)) p.alertsFired.delete(key);
    }
  }

  #prune(p, now) {
    const maxWindow = Math.max(...p.windows.map((w) => w.windowMs));
    const cutoff = now - maxWindow;
    const idx = this.#eventBound(p, cutoff, true);
    if (idx > p.eventHead) {
      this.counters.eventsPruned += idx - p.eventHead;
      p.eventHead = idx;
      if (p.eventHead >= 1024 && p.eventHead * 2 >= p.events.length) {
        p.baseRequests = p.prefixRequests[p.eventHead - 1];
        p.baseTokens = p.prefixTokens[p.eventHead - 1];
        p.events = p.events.slice(p.eventHead);
        p.prefixRequests = p.prefixRequests.slice(p.eventHead);
        p.prefixTokens = p.prefixTokens.slice(p.eventHead);
        p.eventHead = 0;
      }
    }
    for (const metric of ["requests", "tokens"]) {
      const m = p.metricAt[metric];
      m.head = this.#metricBound(m, cutoff, true);
      if (m.head >= 1024 && m.head * 2 >= m.list.length) {
        m.list = m.list.slice(m.head); m.head = 0;
      }
    }
    for (const [id, h] of p.holds) {
      if (h.expiresAt <= now) {
        p.holds.delete(id);
        p.heldRequests -= h.requests; p.heldTokens -= h.tokens;
        this.counters.holdsExpired++;
      }
    }
    this.#pruneAlertsFired(p, now);
  }

  #checkAlerts(st, p, now) {
    const fired = [];
    for (const w of p.windows) {
      const view = this.#windowView(p, w, now);
      for (const threshold of ALERT_THRESHOLDS) {
        const key = `${w.id}|${view.instance}|${threshold}`;
        if (view.percentUsed >= threshold && !p.alertsFired.has(key)) {
          p.alertsFired.add(key);
          const alert = {
            providerId: p.providerId, windowId: w.id, metric: w.metric,
            threshold, percentUsed: view.percentUsed, cap: w.cap,
            remaining: view.remaining, resetAt: view.resetAt, at: now,
          };
          st.alerts.push(alert);
          if (st.alerts.length > this.limits.maxAlertsPerAccount) st.alerts.shift();
          fired.push(alert);
          this.counters.alertsFired++;
        }
      }
    }
    // Clones: callers mutating newAlerts must not corrupt stored alerts.
    return structuredClone(fired);
  }

  #idemPrior(st, key, fingerprint) {
    if (key === undefined || key === null) return null;
    if (typeof key !== "string" || key.length === 0
        || key.length > this.limits.maxIdempotencyKeyChars || PROTO_IDS.has(key)) {
      throw new QuotaError("INVALID_IDEMPOTENCY_KEY", "invalid idempotency key");
    }
    const prior = st.idempotency.get(key);
    if (prior && prior.fingerprint !== fingerprint) {
      throw new QuotaError("IDEMPOTENCY_CONFLICT", "idempotency key reused with different payload");
    }
    return prior ?? null;
  }

  #idem(st, key, fingerprint) {
    const prior = this.#idemPrior(st, key, fingerprint);
    return prior ? structuredClone(prior.result) : null;
  }

  #remember(st, key, fingerprint, result) {
    if (key === undefined || key === null) return;
    if (st.idempotency.size >= this.limits.maxIdempotencyEntries) {
      st.idempotency.delete(st.idempotency.keys().next().value);
    }
    st.idempotency.set(key, { fingerprint, result: structuredClone(result) });
  }

  reserve(account, input) {
    plainObject(input);
    const { hash, st, p } = this.#providerState(account, input.providerId);
    const requests = checkCount(input.requests, "requests", { max: this.limits.maxCount });
    const tokens = checkCount(input.tokens, "tokens", { max: this.limits.maxCount });
    if (requests === 0 && tokens === 0) {
      throw new QuotaError("INVALID_COUNT", "reserve needs requests and/or tokens > 0");
    }
    let ttlMs = this.limits.defaultHoldTtlMs;
    if (input.ttlMs !== undefined) {
      if (!Number.isSafeInteger(input.ttlMs) || input.ttlMs <= 0 || input.ttlMs > this.limits.maxHoldTtlMs) {
        throw new QuotaError("INVALID_TTL", "ttlMs out of bounds");
      }
      ttlMs = input.ttlMs;
    }
    const fp = sha256Hex(JSON.stringify(["reserve", p.providerId, requests, tokens]));
    const prior = this.#idemPrior(st, input.idempotencyKey, fp);
    const now = this.#now();
    this.#prune(p, now);
    if (prior) {
      const prev = prior.result;
      // Replay only a still-live outcome. A replayed hold that has
      // expired/been released is dead — handing it back would let the
      // caller dispatch against nothing. A replayed denial must be
      // revalidated: the window may have reset since. Either way fall
      // through and evaluate fresh (denials have no side effect to
      // double-apply; a settled hold still replays, its settle does too).
      if (prev && prev.allowed === true && typeof prev.holdId === "string"
          && (p.holds.has(prev.holdId) || p.settledHolds.has(prev.holdId))) {
        return { ...structuredClone(prev), idempotentReplay: true };
      }
      st.idempotency.delete(input.idempotencyKey);
    }
    let result = null;
    // A metric with no window is unmetered, not unlimited: deny rather
    // than silently allow usage no cap covers.
    for (const [metric, amount] of [["requests", requests], ["tokens", tokens]]) {
      if (amount > 0 && !p.windows.some((w) => w.metric === metric)) {
        this.counters.denied++;
        result = {
          allowed: false, reason: "no-window-for-metric", providerId: p.providerId,
          windowId: null, metric, cap: null, remaining: 0, resetAt: null, retryAfterMs: null,
        };
        break;
      }
    }
    if (!result && p.exhaustedUntil !== null && p.exhaustedUntil > now) {
      this.counters.denied++;
      result = {
        allowed: false, reason: "provider-exhausted", providerId: p.providerId,
        retryAfterMs: p.exhaustedUntil - now, resetAt: p.exhaustedUntil,
      };
    } else if (!result && p.holds.size >= this.limits.maxHoldsPerProvider) {
      this.counters.capacityRefused++; this.counters.denied++;
      result = { allowed: false, reason: "capacity", providerId: p.providerId, retryAfterMs: null, resetAt: null };
    } else if (!result) {
      for (const w of p.windows) {
        const amount = w.metric === "requests" ? requests : tokens;
        if (amount === 0) continue;
        const view = this.#windowView(p, w, now);
        if (view.used + view.held + amount > w.cap) {
          this.counters.denied++;
          result = {
            allowed: false, reason: "quota-exceeded", providerId: p.providerId,
            windowId: w.id, metric: w.metric, cap: w.cap, remaining: view.remaining,
            resetAt: view.resetAt,
            retryAfterMs: view.resetAt === null ? null : Math.max(0, view.resetAt - now),
          };
          break;
        }
      }
      if (!result) {
        const holdId = crypto.randomUUID();
        p.holds.set(holdId, { holdId, requests, tokens, createdAt: now, expiresAt: now + ttlMs });
        p.heldRequests += requests; p.heldTokens += tokens;
        this.counters.reserved++;
        result = { allowed: true, providerId: p.providerId, holdId, expiresAt: now + ttlMs };
      }
    }
    this.#audit(result.allowed ? "reserve" : "reserve-denied", hash, p.providerId, result.reason ?? "");
    this.#remember(st, input.idempotencyKey, fp, result);
    return result;
  }

  settle(account, input) {
    plainObject(input);
    const { hash, st, p } = this.#providerState(account, input.providerId);
    const actualRequests = checkCount(input.actualRequests, "actualRequests",
      { required: true, max: this.limits.maxCount });
    const actualTokens = checkCount(input.actualTokens, "actualTokens",
      { required: true, max: this.limits.maxCount });
    if (typeof input.holdId !== "string" || input.holdId.length === 0 || input.holdId.length > 128) {
      throw new QuotaError("INVALID_HOLD", "invalid holdId");
    }
    const prior = p.settledHolds.get(input.holdId);
    if (prior) {
      // Same actuals = idempotent replay. Different actuals for an
      // already-settled hold is a conflict, never a silent replay of
      // the first numbers (that would misstate usage).
      if (prior.actualRequests !== actualRequests || prior.actualTokens !== actualTokens) {
        this.counters.settleConflicts++;
        this.#audit("settle-conflict", hash, p.providerId);
        throw new QuotaError("IDEMPOTENCY_CONFLICT",
          "hold already settled with different actuals");
      }
      return { ...structuredClone(prior), idempotentReplay: true };
    }
    if (!p.holds.has(input.holdId)) throw new QuotaError("NOT_FOUND", "unknown hold");
    const now = this.#now();
    this.#prune(p, now);
    const hold = p.holds.get(input.holdId);
    if (!hold) throw new QuotaError("NOT_FOUND", "hold expired before settle");
    // Capacity is checked BEFORE the hold is destroyed: at event
    // capacity the settle fails closed and the hold survives for a
    // retry after pruning, instead of vanishing with usage unrecorded.
    this.#assertEventCapacity(p);
    p.holds.delete(input.holdId);
    p.heldRequests -= hold.requests; p.heldTokens -= hold.tokens;
    this.#appendEvent(p, { at: now, requests: actualRequests, tokens: actualTokens },
      { capacityChecked: true });
    const overCap = p.windows.some((w) => this.#windowView(p, w, now).used > w.cap);
    const result = {
      settled: true, providerId: p.providerId, holdId: input.holdId,
      actualRequests, actualTokens,
      releasedRequests: Math.max(0, hold.requests - actualRequests),
      releasedTokens: Math.max(0, hold.tokens - actualTokens),
      overCap, newAlerts: this.#checkAlerts(st, p, now),
    };
    if (p.settledHolds.size >= this.limits.maxHoldsPerProvider) {
      p.settledHolds.delete(p.settledHolds.keys().next().value);
    }
    p.settledHolds.set(input.holdId, structuredClone(result));
    this.counters.settled++;
    this.#audit("settle", hash, p.providerId, overCap ? "over-cap" : "");
    return result;
  }

  release(account, input) {
    plainObject(input);
    const { hash, p } = this.#providerState(account, input.providerId);
    if (typeof input.holdId !== "string" || input.holdId.length === 0 || input.holdId.length > 128) {
      throw new QuotaError("INVALID_HOLD", "invalid holdId");
    }
    const hold = p.holds.get(input.holdId);
    const released = p.holds.delete(input.holdId);
    if (released) {
      p.heldRequests -= hold.requests; p.heldTokens -= hold.tokens;
      this.counters.released++;
    }
    this.#audit("release", hash, p.providerId, released ? "" : "unknown-hold");
    return { released, providerId: p.providerId, holdId: input.holdId };
  }

  #assertEventCapacity(p) {
    if (this.#eventCount(p) >= this.limits.maxEventsPerProvider) {
      this.counters.capacityRefused++;
      throw new QuotaError("CAPACITY", "usage event capacity reached for provider");
    }
  }

  #appendEvent(p, event, { capacityChecked = false } = {}) {
    if (!capacityChecked) this.#assertEventCapacity(p);
    // Sorted insert (append in the common at=now case, O(1)); prefix
    // sums are recomputed from the insertion point, which is one step
    // for appends and bounded by the event cap for past-dated inserts.
    const idx = this.#eventBound(p, event.at, true);
    p.events.splice(idx, 0, event);
    p.prefixRequests.splice(idx, 0, 0);
    p.prefixTokens.splice(idx, 0, 0);
    for (let i = idx; i < p.events.length; i++) {
      const prevReq = i > 0 ? p.prefixRequests[i - 1] : p.baseRequests;
      const prevTok = i > 0 ? p.prefixTokens[i - 1] : p.baseTokens;
      p.prefixRequests[i] = prevReq + p.events[i].requests;
      p.prefixTokens[i] = prevTok + p.events[i].tokens;
    }
    for (const metric of ["requests", "tokens"]) {
      if (event[metric] > 0) {
        const m = p.metricAt[metric];
        m.list.splice(this.#metricBound(m, event.at, true), 0, event.at);
      }
    }
  }

  recordUsage(account, input) {
    plainObject(input);
    const { hash, st, p } = this.#providerState(account, input.providerId);
    const requests = checkCount(input.requests, "requests", { max: this.limits.maxCount });
    const tokens = checkCount(input.tokens, "tokens", { max: this.limits.maxCount });
    if (requests === 0 && tokens === 0) {
      throw new QuotaError("INVALID_COUNT", "recordUsage needs requests and/or tokens > 0");
    }
    for (const [metric, amount] of [["requests", requests], ["tokens", tokens]]) {
      if (amount > 0 && !p.windows.some((w) => w.metric === metric)) {
        throw new QuotaError("NO_WINDOW_FOR_METRIC",
          `no ${metric} window defined; usage would be unmetered and invisible`);
      }
    }
    const fp = sha256Hex(JSON.stringify(["record", p.providerId, requests, tokens, input.at ?? null]));
    const replay = this.#idem(st, input.idempotencyKey, fp);
    if (replay) return { ...replay, idempotentReplay: true };
    const now = this.#now();
    let at = now; let clampedAt = false;
    if (input.at !== undefined) {
      if (!Number.isSafeInteger(input.at) || input.at < 0) {
        throw new QuotaError("INVALID_TIME", "at must be a non-negative integer ms epoch");
      }
      at = input.at;
      if (at > now + this.limits.clockSkewMs) {
        at = now; clampedAt = true; this.counters.clockSkewClamped++;
      }
    }
    this.#prune(p, now);
    this.#appendEvent(p, { at, requests, tokens });
    this.counters.recorded++;
    const result = {
      recorded: true, providerId: p.providerId, requests, tokens, at, clampedAt,
      newAlerts: this.#checkAlerts(st, p, now),
    };
    this.#audit("record", hash, p.providerId, clampedAt ? "skew-clamped" : "");
    this.#remember(st, input.idempotencyKey, fp, result);
    return result;
  }

  ingestProviderReport(account, input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new QuotaError("INVALID_INPUT", "expected a plain object");
    }
    // Headers are extracted before plainObject validation: a header
    // literally named "__proto__"/"constructor" is inert data for the
    // Map-based header reader, not a forbidden key that throws.
    let headers; let rest;
    try { ({ headers, ...rest } = input); } catch {
      throw new QuotaError("INVALID_INPUT", "input could not be inspected");
    }
    plainObject(rest);
    const { hash, p } = this.#providerState(account, rest.providerId);
    const now = this.#now();
    const parsed = parseRateLimitHeaders(headers ?? {}, now);
    let statusCode = null;
    if (rest.statusCode !== undefined) {
      if (!Number.isSafeInteger(rest.statusCode) || rest.statusCode < 100 || rest.statusCode > 599) {
        throw new QuotaError("INVALID_STATUS", "statusCode must be an HTTP status integer");
      }
      statusCode = rest.statusCode;
    }
    p.providerReport = structuredClone({ ...parsed, statusCode, observedAt: now });
    this.counters.reportsIngested++;
    const zeroMetrics = ["requests", "tokens"].filter((m) => parsed[m].remaining === 0);
    if (statusCode === 429 || zeroMetrics.length > 0) {
      // Exhaustion horizon: explicit retry-after wins; otherwise the
      // latest future reset among the exhausted metrics (429: either).
      // A past/absent reset or retry-after of 0 floors at 60s — a 429
      // whose reset already passed must not read as "not exhausted".
      let durationMs = 0;
      if (statusCode === 429 && parsed.retryAfterMs !== null) {
        durationMs = parsed.retryAfterMs;
      } else {
        const metrics = zeroMetrics.length > 0 ? zeroMetrics : ["requests", "tokens"];
        for (const m of metrics) {
          const resetAt = parsed[m].resetAt;
          if (resetAt !== null && resetAt > now) {
            durationMs = Math.max(durationMs, resetAt - now);
          }
        }
      }
      if (!(durationMs > 0)) durationMs = 60000;
      const until = now + durationMs;
      // Never shorten an existing longer exhaustion.
      if (p.exhaustedUntil === null || until > p.exhaustedUntil) p.exhaustedUntil = until;
      this.counters.exhaustedReports++;
    } else if (statusCode !== null && statusCode >= 200 && statusCode < 300
        && (parsed.requests.remaining > 0 || parsed.tokens.remaining > 0)) {
      // Fresh success with quota remaining clears a prior exhaustion
      // (remaining:0 above takes precedence and marks instead).
      p.exhaustedUntil = null;
    }
    this.#audit("provider-report", hash, p.providerId, statusCode === 429 ? "429" : "");
    return {
      providerId: p.providerId, statusCode, observedAt: now,
      requests: structuredClone(parsed.requests), tokens: structuredClone(parsed.tokens),
      retryAfterMs: parsed.retryAfterMs,
      parsed: [...parsed.parsed], rejected: [...parsed.rejected],
      exhaustedUntil: p.exhaustedUntil !== null && p.exhaustedUntil > now
        ? p.exhaustedUntil : null,
      certainty: "provider-reported",
    };
  }

  status(account, providerId) {
    const { p } = this.#providerState(account, providerId);
    const now = this.#now();
    this.#prune(p, now);
    const windows = p.windows.map((w) => {
      const { instance, ...view } = this.#windowView(p, w, now);
      void instance;
      return view;
    });
    let providerReport = null;
    if (p.providerReport) {
      const ageMs = Math.max(0, now - p.providerReport.observedAt);
      const stale = ageMs > this.limits.providerReportStaleMs;
      providerReport = {
        requests: structuredClone(p.providerReport.requests),
        tokens: structuredClone(p.providerReport.tokens),
        retryAfterMs: p.providerReport.retryAfterMs, statusCode: p.providerReport.statusCode,
        observedAt: p.providerReport.observedAt, ageMs, stale,
        certainty: stale ? "UNCERTAIN" : "provider-reported",
      };
    }
    const exhausted = (p.exhaustedUntil !== null && p.exhaustedUntil > now)
      || windows.some((w) => w.remaining === 0 && w.used + w.held >= w.cap);
    return {
      providerId: p.providerId, windows, providerReport, exhausted,
      exhaustedUntil: p.exhaustedUntil !== null && p.exhaustedUntil > now ? p.exhaustedUntil : null,
      hasKeyFingerprint: p.keyFingerprintHash !== null,
    };
  }

  forecast(account, providerId, windowId) {
    const { p } = this.#providerState(account, providerId);
    const w = windowId === undefined ? p.windows[0]
      : p.windows.find((x) => x.id === windowId);
    if (!w) throw new QuotaError("NOT_FOUND", "unknown window");
    const now = this.#now();
    this.#prune(p, now);
    const view = this.#windowView(p, w, now);
    const base = { providerId: p.providerId, windowId: w.id, metric: w.metric, remaining: view.remaining };
    if (view.remaining === 0) return { ...base, etaMs: 0, certainty: "local-estimate", samples: 0 };
    const horizon = Math.min(w.windowMs, 24 * 60 * 60 * 1000);
    const m = p.metricAt[w.metric];
    const mi = this.#metricBound(m, now - horizon, true);
    const samples = m.list.length - mi;
    const spanMs = samples ? now - m.list[mi] : 0;
    if (samples < 3 || spanMs < 60000) {
      return { ...base, etaMs: null, certainty: "UNCERTAIN", reason: "thin-data", samples };
    }
    const lo = this.#eventBound(p, now - horizon, true);
    const burned = this.#rangeSum(p, w.metric, lo, p.events.length);
    const ratePerMs = burned / spanMs;
    if (!(ratePerMs > 0)) {
      return { ...base, etaMs: null, certainty: "UNCERTAIN", reason: "no-burn", samples };
    }
    return {
      ...base, etaMs: Math.floor(view.remaining / ratePerMs),
      certainty: "local-estimate", samples, spanMs,
    };
  }

  listAlerts(account) {
    const hash = this.#checkAccount(account);
    const st = this.#accountState(hash, false);
    if (!st) throw new QuotaError("NOT_FOUND", "unknown account");
    return structuredClone(st.alerts);
  }

  stats() {
    let providers = 0;
    for (const st of this.accounts.values()) providers += st.providers.size;
    return {
      ...this.counters, accounts: this.accounts.size, providers, countersScope: "global",
      auditEntries: this.audit.length, auditTruncated: this.auditTruncated,
      auditAnchorSeq: this.auditAnchor.seq,
    };
  }

  #integrity(payloadJson) {
    if (this.integrityKey) {
      return {
        alg: "hmac-sha256", forgeable: false,
        value: crypto.createHmac("sha256", this.integrityKey).update(payloadJson).digest("hex"),
      };
    }
    return { alg: "sha256-checksum", forgeable: true, value: sha256Hex(payloadJson) };
  }

  snapshot() {
    const now = this.#now();
    const accounts = [];
    for (const [hash, st] of this.accounts) {
      accounts.push({
        accountHash: hash,
        alerts: structuredClone(st.alerts),
        // Idempotency + settled holds persist: without them a restart
        // would double-count replays and lose double-settle detection.
        idempotency: [...st.idempotency.entries()].map(([key, v]) => ({
          key, fingerprint: v.fingerprint, result: structuredClone(v.result),
        })),
        providers: [...st.providers.values()].map((p) => {
          this.#prune(p, now);
          return {
            providerId: p.providerId, keyFingerprintHash: p.keyFingerprintHash,
            windows: structuredClone(p.windows),
            events: structuredClone(p.events.slice(p.eventHead)),
            holds: structuredClone([...p.holds.values()]),
            settledHolds: [...p.settledHolds.entries()].map(([holdId, result]) => ({
              holdId, result: structuredClone(result),
            })),
            alertsFired: [...p.alertsFired],
            providerReport: structuredClone(p.providerReport),
            exhaustedUntil: p.exhaustedUntil,
          };
        }),
      });
    }
    const payload = { version: 1, createdAt: now, accounts };
    return { ...payload, integrity: this.#integrity(JSON.stringify(payload)) };
  }

  #snapFail(message) { throw new QuotaError("INVALID_SNAPSHOT", message); }

  // Field-by-field alert validation; returns a fresh object with only
  // known fields (nothing arbitrary rides through restore).
  #validateAlert(row, now) {
    plainObject(row, "INVALID_SNAPSHOT");
    const providerId = this.#checkProvider(row.providerId);
    if (typeof row.windowId !== "string" || row.windowId.length > this.limits.maxWindowIdChars
        || PROTO_IDS.has(row.windowId) || !WINDOW_ID_RE.test(row.windowId)
        || !METRICS.has(row.metric) || !ALERT_THRESHOLDS.includes(row.threshold)
        || typeof row.percentUsed !== "number" || !Number.isFinite(row.percentUsed)
        || row.percentUsed < 0 || row.percentUsed > 10 ** 16
        || !Number.isSafeInteger(row.cap) || row.cap <= 0 || row.cap > this.limits.maxCap
        || !Number.isSafeInteger(row.remaining) || row.remaining < 0
        || row.remaining > this.limits.maxCap
        || !(row.resetAt === null || (Number.isSafeInteger(row.resetAt) && row.resetAt >= 0
          && row.resetAt <= now + this.limits.maxWindowMs))
        || !Number.isSafeInteger(row.at) || row.at < 0
        || row.at > now + this.limits.clockSkewMs) {
      this.#snapFail("bad alert row");
    }
    return {
      providerId, windowId: row.windowId, metric: row.metric,
      threshold: row.threshold, percentUsed: row.percentUsed, cap: row.cap,
      remaining: row.remaining, resetAt: row.resetAt, at: row.at,
    };
  }

  #validateProviderReport(row, now) {
    if (row === null) return null;
    plainObject(row, "INVALID_SNAPSHOT");
    const metricRow = (m) => {
      plainObject(m, "INVALID_SNAPSHOT");
      for (const f of ["limit", "remaining"]) {
        if (!(m[f] === null || (Number.isSafeInteger(m[f]) && m[f] >= 0
            && m[f] <= this.limits.maxCap))) this.#snapFail("bad provider report count");
      }
      if (!(m.resetAt === null || (Number.isSafeInteger(m.resetAt) && m.resetAt >= 0
          && m.resetAt <= now + this.limits.maxWindowMs))) {
        this.#snapFail("bad provider report resetAt");
      }
      return { limit: m.limit, remaining: m.remaining, resetAt: m.resetAt };
    };
    const fieldList = (v) => {
      if (!Array.isArray(v) || v.length > REPORT_FIELDS.size
          || v.some((f) => !REPORT_FIELDS.has(f))) this.#snapFail("bad provider report fields");
      return [...v];
    };
    if (!(row.retryAfterMs === null || (Number.isSafeInteger(row.retryAfterMs)
          && row.retryAfterMs >= 0 && row.retryAfterMs <= this.limits.maxRetryAfterMs))
        || !(row.statusCode === null || (Number.isSafeInteger(row.statusCode)
          && row.statusCode >= 100 && row.statusCode <= 599))
        || !Number.isSafeInteger(row.observedAt) || row.observedAt < 0
        || row.observedAt > now + this.limits.clockSkewMs) {
      this.#snapFail("bad provider report row");
    }
    return {
      requests: metricRow(row.requests), tokens: metricRow(row.tokens),
      retryAfterMs: row.retryAfterMs, parsed: fieldList(row.parsed),
      rejected: fieldList(row.rejected),
      statusCode: row.statusCode, observedAt: row.observedAt,
    };
  }

  restore(snap) {
    if (!snap || typeof snap !== "object" || snap.version !== 1 || !Array.isArray(snap.accounts)) {
      throw new QuotaError("INVALID_SNAPSHOT", "snapshot shape not recognized");
    }
    try { snap = structuredClone(snap); } catch {
      throw new QuotaError("INVALID_SNAPSHOT", "snapshot not cloneable");
    }
    const { integrity, ...payload } = snap;
    let payloadJson;
    try { payloadJson = JSON.stringify(payload); } catch {
      throw new QuotaError("INVALID_SNAPSHOT", "snapshot not serializable");
    }
    const expected = this.#integrity(payloadJson);
    if (!integrity || integrity.alg !== expected.alg
        || typeof integrity.value !== "string"
        || integrity.value.length !== expected.value.length
        || !crypto.timingSafeEqual(Buffer.from(integrity.value), Buffer.from(expected.value))) {
      throw new QuotaError("INTEGRITY", "snapshot integrity check failed");
    }
    // Full re-validation into fresh state; swap only on success (atomic).
    // Integrity alone is not validation: a forgeable-checksum snapshot,
    // or one written by a buggy/older writer, must not smuggle in
    // unbounded times, malformed alerts, or oversized collections.
    const now = this.#now();
    if (payload.accounts.length > this.limits.maxAccounts
        || !Number.isSafeInteger(payload.createdAt) || payload.createdAt < 0
        || payload.createdAt > now + this.limits.maxWindowMs) {
      throw new QuotaError("INVALID_SNAPSHOT", "snapshot exceeds account cap or bad createdAt");
    }
    const accounts = new Map();
    try {
      for (const a of payload.accounts) {
        if (!a || typeof a !== "object" || Array.isArray(a)
            || typeof a.accountHash !== "string" || !HEX64_RE.test(a.accountHash)
            || accounts.has(a.accountHash) || !Array.isArray(a.providers)
            || a.providers.length > this.limits.maxProvidersPerAccount
            || !Array.isArray(a.alerts) || a.alerts.length > this.limits.maxAlertsPerAccount
            || !(a.idempotency === undefined || (Array.isArray(a.idempotency)
              && a.idempotency.length <= this.limits.maxIdempotencyEntries))) {
          this.#snapFail("bad account row");
        }
        const st = { providers: new Map(), alerts: [], idempotency: new Map() };
        for (const entry of a.idempotency ?? []) {
          plainObject(entry, "INVALID_SNAPSHOT");
          if (typeof entry.key !== "string" || entry.key.length === 0
              || entry.key.length > this.limits.maxIdempotencyKeyChars
              || PROTO_IDS.has(entry.key) || st.idempotency.has(entry.key)
              || typeof entry.fingerprint !== "string" || !HEX64_RE.test(entry.fingerprint)) {
            this.#snapFail("bad idempotency row");
          }
          plainObject(entry.result, "INVALID_SNAPSHOT");
          if (JSON.stringify(entry.result).length > 65536) {
            this.#snapFail("idempotency result too large");
          }
          st.idempotency.set(entry.key, {
            fingerprint: entry.fingerprint, result: structuredClone(entry.result),
          });
        }
        for (const row of a.providers) {
          if (!row || typeof row !== "object" || Array.isArray(row)) {
            this.#snapFail("bad provider row");
          }
          const providerId = this.#checkProvider(row.providerId);
          if (st.providers.has(providerId)) this.#snapFail("duplicate provider row");
          if (row.keyFingerprintHash !== null
              && (typeof row.keyFingerprintHash !== "string" || !HEX64_RE.test(row.keyFingerprintHash))) {
            this.#snapFail("bad fingerprint");
          }
          const windows = this.#checkWindows(row.windows);
          if (!Array.isArray(row.events) || row.events.length > this.limits.maxEventsPerProvider
              || !Array.isArray(row.holds) || row.holds.length > this.limits.maxHoldsPerProvider
              || !Array.isArray(row.alertsFired)
              || row.alertsFired.length > windows.length * ALERT_THRESHOLDS.length * 2
              || !(row.settledHolds === undefined || (Array.isArray(row.settledHolds)
                && row.settledHolds.length <= this.limits.maxHoldsPerProvider))) {
            this.#snapFail("bad provider collections");
          }
          const events = row.events.map((e) => {
            plainObject(e, "INVALID_SNAPSHOT");
            if (!Number.isSafeInteger(e.at) || e.at < 0 || e.at > now + this.limits.clockSkewMs) {
              this.#snapFail("bad event time");
            }
            return {
              at: e.at,
              requests: checkCount(e.requests, "requests",
                { required: true, max: this.limits.maxCount }),
              tokens: checkCount(e.tokens, "tokens",
                { required: true, max: this.limits.maxCount }),
            };
          });
          const holds = new Map();
          for (const h of row.holds) {
            plainObject(h, "INVALID_SNAPSHOT");
            const requests = checkCount(h.requests, "requests",
              { required: true, max: this.limits.maxCount });
            const tokens = checkCount(h.tokens, "tokens",
              { required: true, max: this.limits.maxCount });
            if (typeof h.holdId !== "string" || h.holdId.length === 0 || h.holdId.length > 128
                || holds.has(h.holdId) || requests + tokens === 0
                || !Number.isSafeInteger(h.createdAt) || h.createdAt < 0
                || h.createdAt > now + this.limits.clockSkewMs
                || !Number.isSafeInteger(h.expiresAt) || h.expiresAt < 0
                || h.expiresAt > now + this.limits.maxWindowMs) {
              this.#snapFail("bad hold row");
            }
            holds.set(h.holdId, {
              holdId: h.holdId, requests, tokens,
              createdAt: h.createdAt, expiresAt: h.expiresAt,
            });
          }
          const settledHolds = new Map();
          for (const entry of row.settledHolds ?? []) {
            plainObject(entry, "INVALID_SNAPSHOT");
            const r = entry.result;
            plainObject(r, "INVALID_SNAPSHOT");
            if (typeof entry.holdId !== "string" || entry.holdId.length === 0
                || entry.holdId.length > 128 || settledHolds.has(entry.holdId)
                || holds.has(entry.holdId)
                || r.settled !== true || r.providerId !== providerId
                || r.holdId !== entry.holdId || typeof r.overCap !== "boolean"
                || !Array.isArray(r.newAlerts)
                || r.newAlerts.length > windows.length * ALERT_THRESHOLDS.length) {
              this.#snapFail("bad settled hold row");
            }
            settledHolds.set(entry.holdId, {
              settled: true, providerId, holdId: entry.holdId,
              actualRequests: checkCount(r.actualRequests, "actualRequests",
                { required: true, max: this.limits.maxCount }),
              actualTokens: checkCount(r.actualTokens, "actualTokens",
                { required: true, max: this.limits.maxCount }),
              releasedRequests: checkCount(r.releasedRequests, "releasedRequests",
                { required: true, max: this.limits.maxCount }),
              releasedTokens: checkCount(r.releasedTokens, "releasedTokens",
                { required: true, max: this.limits.maxCount }),
              overCap: r.overCap,
              newAlerts: r.newAlerts.map((al) => this.#validateAlert(al, now)),
            });
          }
          const windowIds = new Set(windows.map((w) => w.id));
          const alertsFired = new Set();
          for (const key of row.alertsFired) {
            const parts = typeof key === "string" ? key.split("|") : [];
            if (parts.length !== 3 || !windowIds.has(parts[0])
                || !/^-?\d+$/.test(parts[1]) || !Number.isSafeInteger(Number(parts[1]))
                || !ALERT_THRESHOLDS.includes(Number(parts[2]))) {
              this.#snapFail("bad alertsFired row");
            }
            alertsFired.add(key);
          }
          if (!(row.exhaustedUntil === null || (Number.isSafeInteger(row.exhaustedUntil)
              && row.exhaustedUntil >= 0
              && row.exhaustedUntil <= now + this.limits.maxWindowMs))) {
            this.#snapFail("bad exhaustedUntil");
          }
          const p = this.#rebuildIndexes({
            providerId, keyFingerprintHash: row.keyFingerprintHash, windows,
            events, holds, settledHolds, alertsFired,
            providerReport: this.#validateProviderReport(row.providerReport, now),
            exhaustedUntil: row.exhaustedUntil,
          });
          this.#prune(p, now); // drops expired holds/old instances on entry
          st.providers.set(providerId, p);
        }
        for (const alert of a.alerts) {
          const validated = this.#validateAlert(alert, now);
          if (!st.providers.has(validated.providerId)) this.#snapFail("alert for unknown provider");
          st.alerts.push(validated);
        }
        accounts.set(a.accountHash, st);
      }
    } catch (e) {
      if (e instanceof QuotaError && e.code !== "INVALID_SNAPSHOT") {
        throw new QuotaError("INVALID_SNAPSHOT", e.message);
      }
      throw e;
    }
    this.accounts = accounts;
    this.#audit("restore", null, null, `${accounts.size} accounts`);
  }
}
