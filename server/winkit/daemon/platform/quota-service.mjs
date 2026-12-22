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
  // Bounded depth + no proto keys anywhere shallow enough to matter.
  const seen = new Set();
  const walk = (o, depth) => {
    if (depth > 6) throw new QuotaError(code, "input nested too deep");
    if (!o || typeof o !== "object") return;
    if (seen.has(o)) throw new QuotaError(code, "cyclic input");
    seen.add(o);
    for (const k of Object.keys(o)) {
      if (PROTO_IDS.has(k)) throw new QuotaError(code, "forbidden key");
      walk(o[k], depth + 1);
    }
    seen.delete(o);
  };
  walk(v, 0);
  return v;
}

function checkCount(v, name, { required = false } = {}) {
  if (v === undefined && !required) return 0;
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0 || v > QUOTA_LIMITS.maxCount) {
    throw new QuotaError("INVALID_COUNT", `${name} must be an integer 0..${QUOTA_LIMITS.maxCount}`);
  }
  return v;
}

function headerGetter(headers) {
  if (!headers) return () => null;
  if (typeof headers.get === "function") {
    return (name) => { try { return headers.get(name); } catch { return null; } };
  }
  if (typeof headers === "object") {
    const lower = new Map();
    for (const [k, v] of Object.entries(headers)) {
      if (typeof k === "string" && k.length <= 128) lower.set(k.toLowerCase(), v);
    }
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
  const s = String(raw).trim();
  if (!/^\d+(\.\d+)?$/.test(s) || s.length > 20) return null;
  const n = Math.floor(Number(s));
  return Number.isSafeInteger(n) && n >= 0 && n <= QUOTA_LIMITS.maxCap ? n : null;
}

function parseResetAt(raw, now) {
  if (raw == null) return undefined;
  const s = String(raw).trim();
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
    const s = String(retry).trim();
    let ms = null;
    if (/^\d+(\.\d+)?$/.test(s) && s.length <= 20) ms = Math.floor(Number(s) * 1000);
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
    for (const [k, v] of Object.entries(plainObject(limits ?? {}))) {
      if (k in QUOTA_LIMITS && Number.isSafeInteger(v) && v > 0) this.limits[k] = v;
    }
    this.accounts = new Map(); // accountHash -> account state
    this.audit = [];
    this.auditHead = "0".repeat(64);
    this.counters = {
      defined: 0, reserved: 0, denied: 0, settled: 0, released: 0,
      recorded: 0, alertsFired: 0, oneKeyViolations: 0,
      capacityRefused: 0, clockSkewClamped: 0, reportsIngested: 0,
      exhaustedReports: 0, eventsPruned: 0, holdsExpired: 0,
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
      seq: this.audit.length, at: this.#now(), op,
      account: accountHash ? accountHash.slice(0, 16) : null,
      provider: providerId ?? null, detail: String(detail).slice(0, 64),
      prev: this.auditHead,
    };
    entry.hash = sha256Hex(JSON.stringify(entry));
    this.auditHead = entry.hash;
    this.audit.push(entry);
    if (this.audit.length > this.limits.maxAuditEntries) this.audit.shift();
  }

  auditLog() { return structuredClone(this.audit); }

  verifyAudit() {
    let prev = null;
    for (const e of this.audit) {
      const { hash, ...rest } = e;
      if (sha256Hex(JSON.stringify(rest)) !== hash) return false;
      if (prev !== null && e.prev !== prev) return false;
      prev = hash;
    }
    return prev === null || prev === this.auditHead || this.audit.length >= this.limits.maxAuditEntries;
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
        if (!Number.isSafeInteger(w.anchorAt) || w.anchorAt < 0) {
          throw new QuotaError("INVALID_WINDOWS", "anchorAt must be a non-negative integer");
        }
        anchorAt = w.anchorAt;
      }
      void i;
      return { id, metric: w.metric, cap: w.cap, windowMs: w.windowMs, kind: w.kind, anchorAt };
    });
  }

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
      p = {
        providerId, keyFingerprintHash: fingerprint, windows,
        events: [], holds: new Map(), settledHolds: new Map(),
        alertsFired: new Set(), providerReport: null, exhaustedUntil: null,
      };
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

  #windowView(p, w, now) {
    let start; let resetAt; let instance;
    if (w.kind === "fixed") {
      const idx = Math.floor((now - w.anchorAt) / w.windowMs);
      start = w.anchorAt + idx * w.windowMs;
      resetAt = start + w.windowMs;
      instance = idx;
    } else {
      start = now - w.windowMs;
      instance = Math.floor(now / w.windowMs);
      let oldest = null;
      for (const e of p.events) {
        if (e.at > start && e[w.metric] > 0 && (oldest === null || e.at < oldest)) oldest = e.at;
      }
      for (const h of p.holds.values()) {
        if (h.expiresAt > now && h[w.metric] > 0
            && (oldest === null || h.createdAt < oldest)) oldest = h.createdAt;
      }
      resetAt = oldest === null ? null : oldest + w.windowMs;
    }
    let used = 0;
    for (const e of p.events) {
      const inWindow = w.kind === "fixed" ? (e.at >= start && e.at < start + w.windowMs) : e.at > start;
      if (inWindow) used += e[w.metric];
    }
    let held = 0;
    for (const h of p.holds.values()) {
      if (h.expiresAt > now) held += h[w.metric];
    }
    const remaining = Math.max(0, w.cap - used - held);
    return {
      id: w.id, metric: w.metric, kind: w.kind, cap: w.cap, windowMs: w.windowMs,
      used, held, remaining,
      percentUsed: Math.round(((used + held) / w.cap) * 10000) / 100,
      resetAt, instance, source: "local-estimate",
    };
  }

  #prune(p, now) {
    const maxWindow = Math.max(...p.windows.map((w) => w.windowMs));
    const before = p.events.length;
    p.events = p.events.filter((e) => e.at > now - maxWindow);
    this.counters.eventsPruned += before - p.events.length;
    for (const [id, h] of p.holds) {
      if (h.expiresAt <= now) { p.holds.delete(id); this.counters.holdsExpired++; }
    }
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
    return fired;
  }

  #idem(st, key, fingerprint) {
    if (key === undefined || key === null) return null;
    if (typeof key !== "string" || key.length === 0
        || key.length > this.limits.maxIdempotencyKeyChars || PROTO_IDS.has(key)) {
      throw new QuotaError("INVALID_IDEMPOTENCY_KEY", "invalid idempotency key");
    }
    const prior = st.idempotency.get(key);
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        throw new QuotaError("IDEMPOTENCY_CONFLICT", "idempotency key reused with different payload");
      }
      return structuredClone(prior.result);
    }
    return null;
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
    const requests = checkCount(input.requests);
    const tokens = checkCount(input.tokens);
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
    const replay = this.#idem(st, input.idempotencyKey, fp);
    if (replay) return { ...replay, idempotentReplay: true };
    const now = this.#now();
    this.#prune(p, now);
    let result;
    if (p.exhaustedUntil !== null && p.exhaustedUntil > now) {
      this.counters.denied++;
      result = {
        allowed: false, reason: "provider-exhausted", providerId: p.providerId,
        retryAfterMs: p.exhaustedUntil - now, resetAt: p.exhaustedUntil,
      };
    } else if (p.holds.size >= this.limits.maxHoldsPerProvider) {
      this.counters.capacityRefused++; this.counters.denied++;
      result = { allowed: false, reason: "capacity", providerId: p.providerId, retryAfterMs: null, resetAt: null };
    } else {
      result = null;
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
    const actualRequests = checkCount(input.actualRequests, "actualRequests", { required: true });
    const actualTokens = checkCount(input.actualTokens, "actualTokens", { required: true });
    if (typeof input.holdId !== "string" || input.holdId.length > 128) {
      throw new QuotaError("INVALID_HOLD", "invalid holdId");
    }
    const prior = p.settledHolds.get(input.holdId);
    if (prior) return { ...structuredClone(prior), idempotentReplay: true };
    const hold = p.holds.get(input.holdId);
    if (!hold) throw new QuotaError("NOT_FOUND", "unknown hold");
    const now = this.#now();
    this.#prune(p, now);
    if (!p.holds.has(input.holdId)) throw new QuotaError("NOT_FOUND", "hold expired before settle");
    p.holds.delete(input.holdId);
    this.#appendEvent(p, { at: now, requests: actualRequests, tokens: actualTokens });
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
    if (typeof input.holdId !== "string" || input.holdId.length > 128) {
      throw new QuotaError("INVALID_HOLD", "invalid holdId");
    }
    const released = p.holds.delete(input.holdId);
    if (released) this.counters.released++;
    this.#audit("release", hash, p.providerId, released ? "" : "unknown-hold");
    return { released, providerId: p.providerId, holdId: input.holdId };
  }

  #appendEvent(p, event) {
    if (p.events.length >= this.limits.maxEventsPerProvider) {
      this.counters.capacityRefused++;
      throw new QuotaError("CAPACITY", "usage event capacity reached for provider");
    }
    p.events.push(event);
  }

  recordUsage(account, input) {
    plainObject(input);
    const { hash, st, p } = this.#providerState(account, input.providerId);
    const requests = checkCount(input.requests);
    const tokens = checkCount(input.tokens);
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
    plainObject(input);
    const { hash, st, p } = this.#providerState(account, input.providerId);
    const now = this.#now();
    const parsed = parseRateLimitHeaders(input.headers ?? {}, now);
    let statusCode = null;
    if (input.statusCode !== undefined) {
      if (!Number.isSafeInteger(input.statusCode) || input.statusCode < 100 || input.statusCode > 599) {
        throw new QuotaError("INVALID_STATUS", "statusCode must be an HTTP status integer");
      }
      statusCode = input.statusCode;
    }
    p.providerReport = { ...parsed, statusCode, observedAt: now };
    this.counters.reportsIngested++;
    let exhaustedUntil = null;
    if (statusCode === 429) {
      const resetAt = parsed.requests.resetAt ?? parsed.tokens.resetAt;
      exhaustedUntil = now + (parsed.retryAfterMs ?? (resetAt ? Math.max(0, resetAt - now) : 60000));
      p.exhaustedUntil = exhaustedUntil;
      this.counters.exhaustedReports++;
    }
    this.#audit("provider-report", hash, p.providerId, statusCode === 429 ? "429" : "");
    void st;
    return {
      providerId: p.providerId, statusCode, observedAt: now,
      requests: parsed.requests, tokens: parsed.tokens,
      retryAfterMs: parsed.retryAfterMs, parsed: parsed.parsed, rejected: parsed.rejected,
      exhaustedUntil, certainty: "provider-reported",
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
        requests: p.providerReport.requests, tokens: p.providerReport.tokens,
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
    const events = p.events.filter((e) => e.at > now - horizon && e[w.metric] > 0);
    const spanMs = events.length ? now - Math.min(...events.map((e) => e.at)) : 0;
    if (events.length < 3 || spanMs < 60000) {
      return { ...base, etaMs: null, certainty: "UNCERTAIN", reason: "thin-data", samples: events.length };
    }
    const burned = events.reduce((sum, e) => sum + e[w.metric], 0);
    const ratePerMs = burned / spanMs;
    if (!(ratePerMs > 0)) {
      return { ...base, etaMs: null, certainty: "UNCERTAIN", reason: "no-burn", samples: events.length };
    }
    return {
      ...base, etaMs: Math.floor(view.remaining / ratePerMs),
      certainty: "local-estimate", samples: events.length, spanMs,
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
    return { ...this.counters, accounts: this.accounts.size, providers, countersScope: "global" };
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
    const accounts = [];
    for (const [hash, st] of this.accounts) {
      accounts.push({
        accountHash: hash,
        alerts: structuredClone(st.alerts),
        providers: [...st.providers.values()].map((p) => ({
          providerId: p.providerId, keyFingerprintHash: p.keyFingerprintHash,
          windows: structuredClone(p.windows), events: structuredClone(p.events),
          holds: [...p.holds.values()], alertsFired: [...p.alertsFired],
          providerReport: structuredClone(p.providerReport),
          exhaustedUntil: p.exhaustedUntil,
        })),
      });
    }
    const payload = { version: 1, createdAt: this.#now(), accounts };
    return { ...payload, integrity: this.#integrity(JSON.stringify(payload)) };
  }

  restore(snap) {
    if (!snap || typeof snap !== "object" || snap.version !== 1 || !Array.isArray(snap.accounts)) {
      throw new QuotaError("INVALID_SNAPSHOT", "snapshot shape not recognized");
    }
    try { snap = structuredClone(snap); } catch {
      throw new QuotaError("INVALID_SNAPSHOT", "snapshot not cloneable");
    }
    const { integrity, ...payload } = snap;
    const expected = this.#integrity(JSON.stringify(payload));
    if (!integrity || integrity.alg !== expected.alg
        || typeof integrity.value !== "string"
        || integrity.value.length !== expected.value.length
        || !crypto.timingSafeEqual(Buffer.from(integrity.value), Buffer.from(expected.value))) {
      throw new QuotaError("INTEGRITY", "snapshot integrity check failed");
    }
    // Full re-validation into fresh state; swap only on success (atomic).
    if (payload.accounts.length > this.limits.maxAccounts) {
      throw new QuotaError("INVALID_SNAPSHOT", "snapshot exceeds account cap");
    }
    const now = this.#now();
    const accounts = new Map();
    for (const a of payload.accounts) {
      plainObject(a, "INVALID_SNAPSHOT");
      if (typeof a.accountHash !== "string" || !HEX64_RE.test(a.accountHash)
          || accounts.has(a.accountHash) || !Array.isArray(a.providers)
          || a.providers.length > this.limits.maxProvidersPerAccount
          || !Array.isArray(a.alerts) || a.alerts.length > this.limits.maxAlertsPerAccount) {
        throw new QuotaError("INVALID_SNAPSHOT", "bad account row");
      }
      const st = { providers: new Map(), alerts: [], idempotency: new Map() };
      for (const alert of a.alerts) {
        plainObject(alert, "INVALID_SNAPSHOT");
        this.#checkProvider(alert.providerId);
        if (!ALERT_THRESHOLDS.includes(alert.threshold)) {
          throw new QuotaError("INVALID_SNAPSHOT", "bad alert row");
        }
        st.alerts.push(structuredClone(alert));
      }
      for (const row of a.providers) {
        plainObject(row, "INVALID_SNAPSHOT");
        const providerId = this.#checkProvider(row.providerId);
        if (st.providers.has(providerId)) {
          throw new QuotaError("INVALID_SNAPSHOT", "duplicate provider row");
        }
        if (row.keyFingerprintHash !== null
            && (typeof row.keyFingerprintHash !== "string" || !HEX64_RE.test(row.keyFingerprintHash))) {
          throw new QuotaError("INVALID_SNAPSHOT", "bad fingerprint");
        }
        const windows = this.#checkWindows(row.windows);
        if (!Array.isArray(row.events) || row.events.length > this.limits.maxEventsPerProvider
            || !Array.isArray(row.holds) || row.holds.length > this.limits.maxHoldsPerProvider
            || !Array.isArray(row.alertsFired)) {
          throw new QuotaError("INVALID_SNAPSHOT", "bad provider collections");
        }
        const events = row.events.map((e) => {
          plainObject(e, "INVALID_SNAPSHOT");
          if (!Number.isSafeInteger(e.at) || e.at < 0 || e.at > now + this.limits.clockSkewMs) {
            throw new QuotaError("INVALID_SNAPSHOT", "bad event time");
          }
          return {
            at: e.at,
            requests: checkCount(e.requests, "requests", { required: true }),
            tokens: checkCount(e.tokens, "tokens", { required: true }),
          };
        });
        const holds = new Map();
        for (const h of row.holds) {
          plainObject(h, "INVALID_SNAPSHOT");
          if (typeof h.holdId !== "string" || h.holdId.length > 128 || holds.has(h.holdId)
              || !Number.isSafeInteger(h.expiresAt)) {
            throw new QuotaError("INVALID_SNAPSHOT", "bad hold row");
          }
          holds.set(h.holdId, {
            holdId: h.holdId,
            requests: checkCount(h.requests, "requests", { required: true }),
            tokens: checkCount(h.tokens, "tokens", { required: true }),
            createdAt: Number.isSafeInteger(h.createdAt) ? h.createdAt : now,
            expiresAt: h.expiresAt,
          });
        }
        const alertsFired = new Set();
        for (const key of row.alertsFired) {
          if (typeof key !== "string" || key.length > 128) {
            throw new QuotaError("INVALID_SNAPSHOT", "bad alertsFired row");
          }
          alertsFired.add(key);
        }
        if (row.exhaustedUntil !== null && !Number.isSafeInteger(row.exhaustedUntil)) {
          throw new QuotaError("INVALID_SNAPSHOT", "bad exhaustedUntil");
        }
        st.providers.set(providerId, {
          providerId, keyFingerprintHash: row.keyFingerprintHash, windows,
          events, holds, settledHolds: new Map(), alertsFired,
          providerReport: row.providerReport === null ? null
            : structuredClone(plainObject(row.providerReport, "INVALID_SNAPSHOT")),
          exhaustedUntil: row.exhaustedUntil,
        });
      }
      accounts.set(a.accountHash, st);
    }
    this.accounts = accounts;
    this.#audit("restore", null, null, `${accounts.size} accounts`);
  }
}
