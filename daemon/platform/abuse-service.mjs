// Step 83 — abuse and rate-limiting core: token-bucket / fixed /
// sliding window limits, progressive penalties + lockout + appeal,
// quota-evasion signals, one-key-per-provider fingerprint registry,
// spam/scraping detection, allow/block lists, aggregate metrics.
//
// Gap this closes (measured on origin/main 5021668c): grep
// abuse/rateLimit/tokenBucket in server/winkit/daemon/platform/ = 1
// hit (the identity-service signup-throttle comment). Signup had a
// velocity throttle; run/share/import/scrape/api had no shared limit,
// penalty, evasion-signal, or provider-key-honesty machine.
//
// Design: deterministic, in-memory, injected clock. Subjects, actors,
// and accounts are stored only as sha256 hashes; fingerprints and
// content hashes must arrive pre-hashed (64-hex) — raw device ids,
// provider keys, and message text are refused, never stored. Denials
// are honest 429s with retryAfterMs and are counted, never silently
// dropped. Thin signal data is UNCERTAIN, never fake-green; a shared
// provider key is flagged UNCERTAIN, never an accusation. Snapshot
// integrity is HMAC-keyed (step-80 lesson: an unkeyed hash is
// forgeable) with full re-validation on restore.
//
// Honest limits: library-only, unwired, unpersisted (snapshot/restore
// is the persistence seam). Caller-auth contract: subject/actor must
// be derived from an authenticated session by the caller, never taken
// from request bodies; snapshot/restore and operatorOverride are
// operator authority. Fingerprints are caller-supplied hashes — this
// core cannot verify how they were derived. Metrics are aggregate
// only and opt-in: wiring must not export them without user consent.
// Capacity overflow fails closed (denied + counted), so a unique-
// subject spray can deny new subjects until windows expire; that is
// stated, not hidden. Bounds on every axis; hash-chained audit.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const ABUSE_LIMITS = Object.freeze({
  maxScopes: 10000,
  maxPoliciesPerScope: 6,
  maxBucketsPerScope: 10000,
  maxSubjectsPerScope: 10000,
  maxListingsPerScope: 10000,
  maxFingerprintsPerScope: 10000,
  maxAccountsPerFingerprint: 100,
  maxProviderKeysPerScope: 10000,
  maxContentHashesPerScope: 10000,
  maxSubjectsPerContent: 100,
  maxHitsPerBucket: 1000,
  maxScrapeHistory: 200,
  maxAuditEntries: 10000,
  maxIdempotencyEntries: 10000,
  maxLimit: 100000,
  maxSlidingLimit: 1000,
  minWindowMs: 100,
  maxWindowMs: 2592000000, // 30 days
  baseLockoutMs: 60000,
  maxLockoutMs: 604800000, // 7 days
  maxListingLifetimeMs: 7776000000, // 90 days: listings must expire
  maxSubjectChars: 256,
});

export const ABUSE_ACTIONS = Object.freeze(
  ["signup", "run", "share", "import", "scrape", "api"]);
const ALGORITHMS = new Set(["token_bucket", "fixed_window", "sliding_window"]);
const REASON_CODES = new Set(["spam", "scraping", "quota_evasion",
  "credential_stuffing", "harassment", "trusted", "operator",
  "false_positive", "other"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const HEX_RE = /^[a-f0-9]{64}$/;
const PROVIDER_RE = /^[a-z][a-z0-9-]{0,63}$/;
const SECRET_RE = /(sk-[A-Za-z0-9]|ghp_|github_pat_|AKIA[0-9A-Z]{16}|-----BEGIN|Bearer\s|password\s*=|api[_-]?key\s*=)/i;

export class AbuseError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "AbuseError";
    this.code = code;
  }
}

const hash = (s) => createHash("sha256").update(s).digest("hex");
const fail = (code, msg) => { throw new AbuseError(code, msg); };
const validId = (v) => typeof v === "string" && ID_RE.test(v)
  && v !== "__proto__" && v !== "constructor" && v !== "prototype";
const isInt = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi;
const validTime = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 4102444800000;
// A subject/actor/account label: bounded, no controls, never
// secret-shaped. Error messages never echo the offending value.
const validLabel = (v) => typeof v === "string" && v.length >= 1
  && v.length <= ABUSE_LIMITS.maxSubjectChars
  && !/[\u0000-\u001f\u007f]/.test(v) && !SECRET_RE.test(v);

function plainInput(input, allowedKeys, code) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    fail(code, "input must be an object");
  }
  const keys = Object.keys(input);
  if (keys.length > allowedKeys.size || keys.some((k) => !allowedKeys.has(k))) {
    fail(code, "input has unknown fields");
  }
  // Capture each field exactly once: a getter must not swap values
  // between validation and storage.
  const out = {};
  for (const k of allowedKeys) out[k] = input[k];
  return out;
}

const AUDIT_EVENTS = new Set(["policy.define", "penalty.report", "penalty.appeal",
  "penalty.override", "listing.add", "listing.remove", "provider_key.register",
  "snapshot.restore"]);
const AUDIT_KEYS = new Set(["at", "event", "prev", "hash", "actorHash", "action",
  "algorithm", "limit", "windowMs", "reasonCode", "strikes", "lockoutMs",
  "decision", "list", "provider", "duplicateAccounts", "policies"]);

export class AbuseService {
  #now;
  #scopes = new Map();
  #integrityKey;

  constructor({ now = () => Date.now(), integrityKey } = {}) {
    this.#now = now;
    if (integrityKey === undefined) this.#integrityKey = randomBytes(32);
    else if (typeof integrityKey === "string" && integrityKey.length >= 16) {
      this.#integrityKey = Buffer.from(integrityKey, "utf8");
    } else if (integrityKey instanceof Uint8Array && integrityKey.length >= 16) {
      this.#integrityKey = Buffer.from(integrityKey);
    } else fail("invalid_integrity_key", "integrityKey must be >=16 bytes");
  }

  #rawNow() {
    const t = typeof this.#now === "function" ? this.#now() : NaN;
    if (!Number.isFinite(t) || t < 0) fail("invalid_clock", "clock must return a finite timestamp");
    return Math.floor(t);
  }

  // Monotonic per scope: a backwards clock is clamped (no refill
  // windfall, no lockout shortening) and counted as skew.
  #tick(s) {
    const t = this.#rawNow();
    if (t < s.lastTick) { s.counters.clockSkew += 1; return s.lastTick; }
    s.lastTick = t;
    return t;
  }

  #peek(s) { return Math.max(this.#rawNow(), s ? s.lastTick : 0); }

  #scope(scopeId, create = false) {
    if (!validId(scopeId)) fail("invalid_scope", "scopeId must be a bounded id");
    let s = this.#scopes.get(scopeId);
    if (!s && create) {
      if (this.#scopes.size >= ABUSE_LIMITS.maxScopes) fail("capacity", "scope capacity");
      s = { policies: new Map(), buckets: new Map(), subjects: new Map(),
        listings: new Map(), fingerprints: new Map(), providerKeys: new Map(),
        accountProviders: new Map(), content: new Map(), scrape: new Map(),
        counters: { allowed: 0, denied: 0, overflow: 0, clockSkew: 0,
          lockouts: 0, appeals: 0, decided: 0, overturned: 0,
          byAction: Object.fromEntries(ABUSE_ACTIONS.map((a) => [a, { allowed: 0, denied: 0 }])) },
        idempotency: new Map(), audit: [], auditAnchor: "genesis", lastTick: 0 };
      this.#scopes.set(scopeId, s);
    }
    return s ?? null;
  }

  #audit(s, event, fields) {
    const prev = s.audit.length ? s.audit.at(-1).hash : s.auditAnchor;
    const entry = { at: this.#tick(s), event, ...fields, prev };
    entry.hash = hash(JSON.stringify(entry));
    s.audit.push(entry);
    if (s.audit.length > ABUSE_LIMITS.maxAuditEntries) {
      const dropped = s.audit.splice(0, s.audit.length - ABUSE_LIMITS.maxAuditEntries);
      s.auditAnchor = dropped.at(-1).hash;
    }
  }

  #idem(s, key, fingerprint) {
    if (key === undefined) return null;
    if (!validId(key)) fail("invalid_idempotency_key", "idempotencyKey must be a bounded id");
    const prior = s.idempotency.get(key);
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        fail("idempotency_conflict", "idempotencyKey reused with a different payload");
      }
      return { ...structuredClone(prior.result), duplicate: true };
    }
    return null;
  }

  #remember(s, key, fingerprint, result) {
    if (key === undefined) return;
    if (s.idempotency.size >= ABUSE_LIMITS.maxIdempotencyEntries) {
      s.idempotency.delete(s.idempotency.keys().next().value);
    }
    s.idempotency.set(key, { fingerprint, result: structuredClone(result) });
  }

  #subjectHash(scopeId, subject) { return hash(`${scopeId}:${subject}`); }

  definePolicy(scopeId, input) {
    const { action, algorithm, limit, windowMs, replace } = plainInput(input,
      new Set(["action", "algorithm", "limit", "windowMs", "replace"]), "invalid_policy");
    if (replace !== undefined && typeof replace !== "boolean") {
      fail("invalid_policy", "replace must be boolean");
    }
    if (!ABUSE_ACTIONS.includes(action) || !ALGORITHMS.has(algorithm)
        || !isInt(limit, 1, ABUSE_LIMITS.maxLimit)
        || (algorithm === "sliding_window" && limit > ABUSE_LIMITS.maxSlidingLimit)
        || !isInt(windowMs, ABUSE_LIMITS.minWindowMs, ABUSE_LIMITS.maxWindowMs)) {
      fail("invalid_policy", "policy needs a known action/algorithm and bounded limit/windowMs");
    }
    this.#rawNow(); // junk clock must not burn scope capacity either
    const s = this.#scope(scopeId, true);
    const existing = s.policies.get(action);
    if (existing) {
      if (existing.algorithm === algorithm && existing.limit === limit
          && existing.windowMs === windowMs) return { ...existing, duplicate: true };
      if (!replace) {
        fail("policy_conflict", "a different policy already exists for this action");
      }
      // Explicit replace (tighten mid-incident): live buckets are
      // clamped to the new limit so no bucket keeps spending the old
      // allowance and snapshots stay valid under the new policy.
      const rec = { action, algorithm, limit, windowMs };
      s.policies.set(action, rec);
      for (const b of s.buckets.values()) {
        if (b.action !== action) continue;
        // Proportional clamp: usage fraction carries over, so
        // tightening cannot hand back a fresh allowance.
        b.tokensMilli = Math.min(limit * 1000,
          Math.floor((b.tokensMilli * limit) / existing.limit));
        b.windowCount = Math.min(b.windowCount, limit);
        if (b.allowedAt && b.allowedAt.length > limit) {
          b.allowedAt = b.allowedAt.slice(-limit);
        }
      }
      this.#audit(s, "policy.define", { action, algorithm, limit, windowMs });
      return { ...rec, duplicate: false, replaced: true };
    }
    if (s.policies.size >= ABUSE_LIMITS.maxPoliciesPerScope) fail("capacity", "policy capacity");
    const rec = { action, algorithm, limit, windowMs };
    s.policies.set(action, rec);
    this.#audit(s, "policy.define", { action, algorithm, limit, windowMs });
    return { ...rec, duplicate: false };
  }

  #countOutcome(s, action, allowed) {
    if (allowed) { s.counters.allowed += 1; s.counters.byAction[action].allowed += 1; }
    else { s.counters.denied += 1; s.counters.byAction[action].denied += 1; }
  }

  #deny(s, action, reason, retryAfterMs, extra = {}) {
    this.#countOutcome(s, action, false);
    return { allowed: false, status: 429, state: "Verified", action, reason,
      retryAfterMs: Math.max(0, Math.ceil(retryAfterMs)), remaining: 0, ...extra };
  }

  check(scopeId, input, { idempotencyKey } = {}) {
    const { subject, action, cost = 1 } = plainInput(input,
      new Set(["subject", "action", "cost"]), "invalid_check");
    if (!validLabel(subject) || !ABUSE_ACTIONS.includes(action)
        || !isInt(cost, 1, ABUSE_LIMITS.maxLimit)) {
      fail("invalid_check", "check needs a bounded subject, known action, integer cost");
    }
    if (idempotencyKey !== undefined && !validId(idempotencyKey)) {
      fail("invalid_idempotency_key", "idempotencyKey must be a bounded id");
    }
    const s = this.#scope(scopeId);
    if (!s) { // unknown scope: no policy can exist; do not create state
      return { allowed: false, status: 429, state: "UNCERTAIN", action,
        reason: "no_policy", retryAfterMs: 0, remaining: null };
    }
    const subjHash = this.#subjectHash(scopeId, subject);
    const fp = hash(JSON.stringify({ op: "check", subjHash, action, cost }));
    const replay = this.#idem(s, idempotencyKey, fp);
    if (replay) return replay;
    const now = this.#tick(s);
    const finish = (result) => { this.#remember(s, idempotencyKey, fp, result); return result; };
    const policy = s.policies.get(action);
    if (!policy) {
      this.#countOutcome(s, action, false);
      return finish({ allowed: false, status: 429, state: "UNCERTAIN", action,
        reason: "no_policy", retryAfterMs: 0, remaining: null });
    }
    if (cost > policy.limit) fail("invalid_check", "cost exceeds the policy limit");
    const block = s.listings.get(`block:${subjHash}`);
    if (block && now < block.expiresAt) {
      return finish(this.#deny(s, action, "blocklisted", block.expiresAt - now,
        { limit: policy.limit }));
    }
    const subj = s.subjects.get(subjHash);
    if (subj && now < subj.lockoutUntil) {
      return finish(this.#deny(s, action, "lockout", subj.lockoutUntil - now,
        { limit: policy.limit, strikes: subj.strikes }));
    }
    const allow = s.listings.get(`allow:${subjHash}`);
    if (allow && now < allow.expiresAt) {
      this.#countOutcome(s, action, true);
      return finish({ allowed: true, status: 200, state: "Verified", action,
        reason: "allowlisted", retryAfterMs: 0, remaining: null, limit: policy.limit });
    }
    const key = `${action}:${subjHash}`;
    let bucket = s.buckets.get(key);
    if (!bucket) {
      if (s.buckets.size >= ABUSE_LIMITS.maxBucketsPerScope) {
        // Windows expire: evict buckets idle past their policy window
        // before failing closed, or a one-time spray bricks the scope.
        for (const [k, b] of s.buckets) {
          const pol = s.policies.get(b.action);
          const lastActivity = Math.max(b.lastRefill, b.hits.at(-1) ?? 0);
          if (!pol || now - lastActivity >= pol.windowMs) s.buckets.delete(k);
        }
      }
      if (s.buckets.size >= ABUSE_LIMITS.maxBucketsPerScope) {
        s.counters.overflow += 1; // fail closed, counted, never silent
        return finish(this.#deny(s, action, "capacity", policy.windowMs,
          { limit: policy.limit }));
      }
      bucket = { action, subjHash, tokensMilli: policy.limit * 1000,
        lastRefill: now, windowStart: Math.floor(now / policy.windowMs) * policy.windowMs,
        windowCount: 0, hits: [] };
      s.buckets.set(key, bucket);
    }
    bucket.hits.push(now);
    if (bucket.hits.length > ABUSE_LIMITS.maxHitsPerBucket) bucket.hits.shift();
    const verdict = this.#consume(policy, bucket, now, cost);
    if (!verdict.allowed) {
      return finish(this.#deny(s, action, "rate_limited", verdict.retryAfterMs,
        { limit: policy.limit, remaining: verdict.remaining }));
    }
    this.#countOutcome(s, action, true);
    return finish({ allowed: true, status: 200, state: "Verified", action,
      reason: "within_limit", retryAfterMs: 0, remaining: verdict.remaining,
      limit: policy.limit, resetAt: verdict.resetAt });
  }

  #consume(policy, bucket, now, cost) {
    const { algorithm, limit, windowMs } = policy;
    if (algorithm === "token_bucket") {
      const elapsed = Math.min(now - bucket.lastRefill, windowMs);
      if (elapsed > 0) {
        // Exact integer refill with a carried remainder: advancing
        // lastRefill by floor(add*window/rate) could advance 0ms while
        // still crediting milli-tokens, minting tokens at a fixed
        // timestamp on repeated checks. Carry preserves the fraction.
        const total = BigInt(bucket.refillCarry ?? 0)
          + BigInt(elapsed) * BigInt(limit) * 1000n;
        const add = Number(total / BigInt(windowMs));
        bucket.refillCarry = Number(total % BigInt(windowMs));
        bucket.tokensMilli = Math.min(limit * 1000, bucket.tokensMilli + add);
        if (bucket.tokensMilli >= limit * 1000) bucket.refillCarry = 0;
        bucket.lastRefill = now;
      }
      if (bucket.tokensMilli < cost * 1000) {
        const deficit = cost * 1000 - bucket.tokensMilli;
        return { allowed: false, remaining: Math.floor(bucket.tokensMilli / 1000),
          retryAfterMs: Math.ceil((deficit * windowMs) / (limit * 1000)) };
      }
      bucket.tokensMilli -= cost * 1000;
      return { allowed: true, remaining: Math.floor(bucket.tokensMilli / 1000),
        resetAt: now + Math.ceil(((limit * 1000 - bucket.tokensMilli) * windowMs) / (limit * 1000)) };
    }
    if (algorithm === "fixed_window") {
      const start = Math.floor(now / windowMs) * windowMs;
      if (bucket.windowStart !== start) { bucket.windowStart = start; bucket.windowCount = 0; }
      if (bucket.windowCount + cost > limit) {
        return { allowed: false, remaining: Math.max(0, limit - bucket.windowCount),
          retryAfterMs: start + windowMs - now };
      }
      bucket.windowCount += cost;
      return { allowed: true, remaining: limit - bucket.windowCount,
        resetAt: start + windowMs };
    }
    // sliding_window: hits[] holds attempts; count only allowed-weight
    // by tracking windowCount as allowed hits inside the window via
    // a parallel expiry scan of allowed timestamps stored in hits
    // after pruning attempts older than the window. Attempts that
    // were denied also occupy hits, so use allowedHits semantics:
    // bucket.windowCount is recomputed from bucket.allowedAt.
    bucket.allowedAt = (bucket.allowedAt ?? []).filter((at) => at > now - windowMs);
    if (bucket.allowedAt.length + cost > limit) {
      const freeing = bucket.allowedAt[bucket.allowedAt.length + cost - limit - 1];
      return { allowed: false, remaining: Math.max(0, limit - bucket.allowedAt.length),
        retryAfterMs: freeing + windowMs - now };
    }
    for (let i = 0; i < cost; i++) bucket.allowedAt.push(now);
    return { allowed: true, remaining: limit - bucket.allowedAt.length,
      resetAt: bucket.allowedAt[0] + windowMs };
  }

  #requireActor(actor) {
    if (!validLabel(actor)) fail("invalid_actor", "actor is required and must be a bounded label");
    return hash(`actor:${actor}`).slice(0, 32);
  }

  #subjectRecord(s, subjHash) {
    let rec = s.subjects.get(subjHash);
    if (!rec) {
      if (s.subjects.size >= ABUSE_LIMITS.maxSubjectsPerScope) {
        s.counters.overflow += 1;
        fail("capacity", "subject capacity");
      }
      rec = { subjHash, strikes: 0, lockoutUntil: 0, appealPending: false };
      s.subjects.set(subjHash, rec);
    }
    return rec;
  }

  reportAbuse(scopeId, input, { idempotencyKey } = {}) {
    const { subject, action, reasonCode, actor } = plainInput(input,
      new Set(["subject", "action", "reasonCode", "actor"]), "invalid_report");
    const actorHash = this.#requireActor(actor);
    if (!validLabel(subject) || !ABUSE_ACTIONS.includes(action) || !REASON_CODES.has(reasonCode)) {
      fail("invalid_report", "report needs bounded subject, known action and reason code");
    }
    const s = this.#scope(scopeId, true);
    const subjHash = this.#subjectHash(scopeId, subject);
    const fp = hash(JSON.stringify({ op: "report", subjHash, action, reasonCode, actorHash }));
    const replay = this.#idem(s, idempotencyKey, fp);
    if (replay) return replay;
    const now = this.#tick(s);
    const rec = this.#subjectRecord(s, subjHash);
    rec.strikes = Math.min(rec.strikes + 1, 1000000);
    const lockoutMs = Math.min(ABUSE_LIMITS.maxLockoutMs,
      ABUSE_LIMITS.baseLockoutMs * 2 ** Math.min(rec.strikes - 1, 10));
    rec.lockoutUntil = Math.max(rec.lockoutUntil, now + lockoutMs);
    s.counters.lockouts += 1;
    this.#audit(s, "penalty.report", { actorHash, action, reasonCode,
      strikes: rec.strikes, lockoutMs });
    const result = { strikes: rec.strikes, lockoutMs, lockoutUntil: rec.lockoutUntil,
      duplicate: false };
    this.#remember(s, idempotencyKey, fp, result);
    return result;
  }

  appeal(scopeId, input, { idempotencyKey } = {}) {
    const { subject, reasonCode, actor } = plainInput(input,
      new Set(["subject", "reasonCode", "actor"]), "invalid_appeal");
    const actorHash = this.#requireActor(actor);
    if (!validLabel(subject) || !REASON_CODES.has(reasonCode)) {
      fail("invalid_appeal", "appeal needs bounded subject and reason code");
    }
    const s = this.#scope(scopeId);
    const subjHash = this.#subjectHash(scopeId, subject);
    const fp = hash(JSON.stringify({ op: "appeal", subjHash, reasonCode, actorHash }));
    const replay = s ? this.#idem(s, idempotencyKey, fp) : null;
    if (replay) return replay;
    const rec = s?.subjects.get(subjHash);
    if (!rec || rec.strikes === 0) fail("no_penalty", "no penalty to appeal");
    if (rec.appealPending) return { appealPending: true, duplicate: true };
    rec.appealPending = true;
    s.counters.appeals += 1;
    this.#audit(s, "penalty.appeal", { actorHash, reasonCode, strikes: rec.strikes });
    const result = { appealPending: true, duplicate: false };
    this.#remember(s, idempotencyKey, fp, result);
    return result;
  }

  operatorOverride(scopeId, input, { idempotencyKey } = {}) {
    const { subject, actor, decision } = plainInput(input,
      new Set(["subject", "actor", "decision"]), "invalid_override");
    const actorHash = this.#requireActor(actor);
    if (!validLabel(subject) || !["overturn", "uphold"].includes(decision)) {
      fail("invalid_override", "override needs bounded subject and overturn/uphold decision");
    }
    const s = this.#scope(scopeId);
    const subjHash = this.#subjectHash(scopeId, subject);
    const fp = hash(JSON.stringify({ op: "override", subjHash, actorHash, decision }));
    const replay = s ? this.#idem(s, idempotencyKey, fp) : null;
    if (replay) return replay;
    const rec = s?.subjects.get(subjHash);
    if (!rec || !rec.appealPending) fail("no_appeal", "no pending appeal to decide");
    rec.appealPending = false;
    s.counters.decided += 1;
    let overturned = false;
    if (decision === "overturn") {
      overturned = true;
      s.counters.overturned += 1;
      rec.strikes = 0;
      rec.lockoutUntil = 0;
    }
    this.#audit(s, "penalty.override", { actorHash, decision, strikes: rec.strikes });
    const result = { decision, overturned, strikes: rec.strikes, duplicate: false };
    this.#remember(s, idempotencyKey, fp, result);
    return result;
  }

  falsePositiveRate(scopeId) {
    const s = this.#scope(scopeId);
    const decided = s ? s.counters.decided : 0;
    const overturned = s ? s.counters.overturned : 0;
    return { rate: decided === 0 ? null : overturned / decided, decided, overturned,
      state: decided === 0 ? "UNCERTAIN" : "Verified" };
  }

  listSubject(scopeId, input, { idempotencyKey } = {}) {
    const { subject, list, reasonCode, expiresAt, actor } = plainInput(input,
      new Set(["subject", "list", "reasonCode", "expiresAt", "actor"]), "invalid_listing");
    const actorHash = this.#requireActor(actor);
    const now = Math.max(this.#rawNow(), this.#scopes.get(scopeId)?.lastTick ?? 0);
    if (!validLabel(subject) || !["allow", "block"].includes(list)
        || !REASON_CODES.has(reasonCode) || !validTime(expiresAt)
        || expiresAt <= now || expiresAt > now + ABUSE_LIMITS.maxListingLifetimeMs) {
      fail("invalid_listing",
        "listing needs bounded subject, allow/block, reason code, and a real expiry");
    }
    const s = this.#scope(scopeId, true);
    const subjHash = this.#subjectHash(scopeId, subject);
    const fp = hash(JSON.stringify({ op: "list", subjHash, list, reasonCode, expiresAt, actorHash }));
    const replay = this.#idem(s, idempotencyKey, fp);
    if (replay) return replay;
    const key = `${list}:${subjHash}`;
    if (!s.listings.has(key) && s.listings.size >= ABUSE_LIMITS.maxListingsPerScope) {
      const tickNow = this.#tick(s);
      for (const [k, l] of s.listings) if (tickNow >= l.expiresAt) s.listings.delete(k);
    }
    if (!s.listings.has(key) && s.listings.size >= ABUSE_LIMITS.maxListingsPerScope) {
      s.counters.overflow += 1;
      fail("capacity", "listing capacity");
    }
    const rec = { list, subjHash, reasonCode, expiresAt, createdAt: this.#tick(s), actorHash };
    s.listings.set(key, rec);
    this.#audit(s, "listing.add", { actorHash, list, reasonCode });
    const result = { list, reasonCode, expiresAt, duplicate: false };
    this.#remember(s, idempotencyKey, fp, result);
    return result;
  }

  removeListing(scopeId, input) {
    const { subject, list, actor } = plainInput(input,
      new Set(["subject", "list", "actor"]), "invalid_listing");
    const actorHash = this.#requireActor(actor);
    if (!validLabel(subject) || !["allow", "block"].includes(list)) {
      fail("invalid_listing", "listing needs bounded subject and allow/block");
    }
    const s = this.#scope(scopeId);
    const key = `${list}:${this.#subjectHash(scopeId, subject)}`;
    if (!s?.listings.has(key)) return { removed: false, duplicate: true };
    s.listings.delete(key);
    this.#audit(s, "listing.remove", { actorHash, list });
    return { removed: true, duplicate: false };
  }

  staleListings(scopeId) {
    const s = this.#scope(scopeId);
    if (!s) return [];
    const now = this.#peek(s);
    return [...s.listings.values()].filter((l) => now >= l.expiresAt)
      .map((l) => ({ list: l.list, reasonCode: l.reasonCode, expiresAt: l.expiresAt,
        staleForMs: now - l.expiresAt }));
  }

  observeFingerprint(scopeId, input, { idempotencyKey } = {}) {
    const { account, fingerprintHash } = plainInput(input,
      new Set(["account", "fingerprintHash"]), "invalid_fingerprint");
    if (!validLabel(account) || typeof fingerprintHash !== "string" || !HEX_RE.test(fingerprintHash)) {
      fail("invalid_fingerprint", "fingerprintHash must be a pre-hashed 64-hex value");
    }
    const s = this.#scope(scopeId, true);
    const acctHash = hash(`${scopeId}:account:${account}`);
    const fp = hash(JSON.stringify({ op: "fingerprint", acctHash, fingerprintHash }));
    const replay = this.#idem(s, idempotencyKey, fp);
    if (replay) return replay;
    let rec = s.fingerprints.get(fingerprintHash);
    if (!rec) {
      if (s.fingerprints.size >= ABUSE_LIMITS.maxFingerprintsPerScope) {
        s.counters.overflow += 1;
        fail("capacity", "fingerprint capacity");
      }
      rec = { fingerprintHash, accounts: new Set(), observations: 0 };
      s.fingerprints.set(fingerprintHash, rec);
    }
    if (!rec.accounts.has(acctHash)
        && rec.accounts.size >= ABUSE_LIMITS.maxAccountsPerFingerprint) {
      s.counters.overflow += 1;
      fail("capacity", "accounts-per-fingerprint capacity");
    }
    rec.accounts.add(acctHash);
    rec.observations += 1;
    const result = { accounts: rec.accounts.size, observations: rec.observations, duplicate: false };
    this.#remember(s, idempotencyKey, fp, result);
    return result;
  }

  clusterVerdict(scopeId, input) {
    const { fingerprintHash, minAccounts = 3 } = plainInput(input,
      new Set(["fingerprintHash", "minAccounts"]), "invalid_fingerprint");
    if (typeof fingerprintHash !== "string" || !HEX_RE.test(fingerprintHash)
        || !isInt(minAccounts, 2, ABUSE_LIMITS.maxAccountsPerFingerprint)) {
      fail("invalid_fingerprint", "fingerprintHash must be 64-hex, minAccounts bounded");
    }
    const s = this.#scope(scopeId);
    const rec = s?.fingerprints.get(fingerprintHash);
    if (!rec) return { state: "UNCERTAIN", reason: "no_observations", accounts: 0, observations: 0 };
    if (rec.accounts.size >= minAccounts) {
      return { state: "Verified", reason: "multi_account_cluster",
        accounts: rec.accounts.size, observations: rec.observations };
    }
    if (rec.observations >= 10) {
      return { state: "Failed", reason: "no_cluster",
        accounts: rec.accounts.size, observations: rec.observations };
    }
    return { state: "UNCERTAIN", reason: "insufficient_data",
      accounts: rec.accounts.size, observations: rec.observations };
  }

  velocityAnomaly(scopeId, input) {
    const { subject, action, baselinePerWindow, multiplier = 3 } = plainInput(input,
      new Set(["subject", "action", "baselinePerWindow", "multiplier"]), "invalid_velocity");
    if (!validLabel(subject) || !ABUSE_ACTIONS.includes(action)
        || !isInt(baselinePerWindow, 1, ABUSE_LIMITS.maxLimit)
        || !isInt(multiplier, 2, 100)) {
      fail("invalid_velocity", "velocity needs bounded subject/action/baseline/multiplier");
    }
    const s = this.#scope(scopeId);
    const bucket = s?.buckets.get(`${action}:${this.#subjectHash(scopeId, subject)}`);
    const policy = s?.policies.get(action);
    if (!bucket || !policy) {
      return { state: "UNCERTAIN", reason: "no_observations", attempts: 0 };
    }
    const now = this.#peek(s);
    const attempts = bucket.hits.filter((at) => at > now - policy.windowMs).length;
    if (bucket.hits.length < 10) {
      return { state: "UNCERTAIN", reason: "insufficient_data", attempts };
    }
    return attempts > baselinePerWindow * multiplier
      ? { state: "Verified", reason: "velocity_anomaly", attempts }
      : { state: "Failed", reason: "within_baseline", attempts };
  }

  registerProviderKey(scopeId, input, { idempotencyKey } = {}) {
    const { account, provider, keyFingerprint } = plainInput(input,
      new Set(["account", "provider", "keyFingerprint"]), "invalid_fingerprint");
    if (!validLabel(account) || typeof provider !== "string" || !PROVIDER_RE.test(provider)
        || typeof keyFingerprint !== "string" || !HEX_RE.test(keyFingerprint)) {
      fail("invalid_fingerprint",
        "provider must be a slug and keyFingerprint a pre-hashed 64-hex value (never the key)");
    }
    const s = this.#scope(scopeId, true);
    const acctHash = hash(`${scopeId}:account:${account}`);
    const fp = hash(JSON.stringify({ op: "provider_key", acctHash, provider, keyFingerprint }));
    const replay = this.#idem(s, idempotencyKey, fp);
    if (replay) return replay;
    const acctKey = `${acctHash}:${provider}`;
    const priorFp = s.accountProviders.get(acctKey);
    const key = `${provider}:${keyFingerprint}`;
    let holders = s.providerKeys.get(key);
    if (priorFp === keyFingerprint && holders?.has(acctHash)) {
      const result = { provider, rotated: false,
        duplicateAccounts: holders.size - 1,
        state: holders.size > 1 ? "UNCERTAIN" : "Verified", duplicate: true };
      this.#remember(s, idempotencyKey, fp, result);
      return result;
    }
    // Capacity is proven BEFORE the old fingerprint is released: a
    // failed rotation must leave state untouched (releasing first
    // orphaned accountProviders and made snapshots unrestorable).
    if (!holders && s.providerKeys.size >= ABUSE_LIMITS.maxProviderKeysPerScope) {
      s.counters.overflow += 1;
      fail("capacity", "provider-key capacity");
    }
    if (holders && !holders.has(acctHash)
        && holders.size >= ABUSE_LIMITS.maxAccountsPerFingerprint) {
      s.counters.overflow += 1;
      fail("capacity", "accounts-per-key capacity");
    }
    let rotated = false;
    if (priorFp && priorFp !== keyFingerprint) {
      rotated = true; // rotation is legitimate: release the old fingerprint
      const old = s.providerKeys.get(`${provider}:${priorFp}`);
      if (old) { old.delete(acctHash); if (old.size === 0) s.providerKeys.delete(`${provider}:${priorFp}`); }
    }
    if (!holders) { holders = new Set(); s.providerKeys.set(key, holders); }
    holders.add(acctHash);
    s.accountProviders.set(acctKey, keyFingerprint);
    const duplicateAccounts = holders.size - 1;
    this.#audit(s, "provider_key.register", { provider, duplicateAccounts });
    const result = { provider, rotated, duplicateAccounts,
      // A shared key may be a household/team: flagged, never accused.
      state: duplicateAccounts > 0 ? "UNCERTAIN" : "Verified", duplicate: false };
    this.#remember(s, idempotencyKey, fp, result);
    return result;
  }

  observeContent(scopeId, input, { idempotencyKey } = {}) {
    const { subject, contentHash, threshold = 5, windowMs = 60000 } = plainInput(input,
      new Set(["subject", "contentHash", "threshold", "windowMs"]), "invalid_fingerprint");
    if (!validLabel(subject) || typeof contentHash !== "string" || !HEX_RE.test(contentHash)
        || !isInt(threshold, 2, 1000) || !isInt(windowMs, 100, ABUSE_LIMITS.maxWindowMs)) {
      fail("invalid_fingerprint", "contentHash must be a pre-hashed 64-hex value (never text)");
    }
    const s = this.#scope(scopeId, true);
    const subjHash = this.#subjectHash(scopeId, subject);
    const fp = hash(JSON.stringify({ op: "content", subjHash, contentHash, threshold, windowMs }));
    const replay = this.#idem(s, idempotencyKey, fp);
    if (replay) return replay;
    const now = this.#tick(s);
    let rec = s.content.get(contentHash);
    if (!rec) {
      if (s.content.size >= ABUSE_LIMITS.maxContentHashesPerScope) {
        s.counters.overflow += 1;
        fail("capacity", "content-hash capacity");
      }
      rec = { contentHash, hits: [], subjects: new Set() };
      s.content.set(contentHash, rec);
    }
    if (!rec.subjects.has(subjHash) && rec.subjects.size >= ABUSE_LIMITS.maxSubjectsPerContent) {
      s.counters.overflow += 1;
      fail("capacity", "subjects-per-content capacity");
    }
    rec.subjects.add(subjHash);
    rec.hits.push(now);
    if (rec.hits.length > ABUSE_LIMITS.maxHitsPerBucket) rec.hits.shift();
    const count = rec.hits.filter((at) => at > now - windowMs).length;
    const result = { count, distinctSubjects: rec.subjects.size,
      state: count >= threshold ? "Verified" : "UNCERTAIN",
      reason: count >= threshold ? "duplicate_burst" : "below_threshold", duplicate: false };
    this.#remember(s, idempotencyKey, fp, result);
    return result;
  }

  observeScrape(scopeId, input, { idempotencyKey } = {}) {
    const { subject, resourceSeq, threshold = 10 } = plainInput(input,
      new Set(["subject", "resourceSeq", "threshold"]), "invalid_scrape");
    if (!validLabel(subject) || !isInt(resourceSeq, 0, Number.MAX_SAFE_INTEGER - 1)
        || !isInt(threshold, 2, ABUSE_LIMITS.maxScrapeHistory)) {
      fail("invalid_scrape", "scrape observation needs bounded subject and integer resourceSeq");
    }
    const s = this.#scope(scopeId, true);
    const subjHash = this.#subjectHash(scopeId, subject);
    const fp = hash(JSON.stringify({ op: "scrape", subjHash, resourceSeq, threshold }));
    const replay = this.#idem(s, idempotencyKey, fp);
    if (replay) return replay;
    let rec = s.scrape.get(subjHash);
    if (!rec) {
      if (s.scrape.size >= ABUSE_LIMITS.maxSubjectsPerScope) {
        s.counters.overflow += 1;
        fail("capacity", "scrape capacity");
      }
      rec = { subjHash, seqs: [], runLength: 0, maxRun: 0 };
      s.scrape.set(subjHash, rec);
    }
    const last = rec.seqs.at(-1);
    rec.runLength = last !== undefined && resourceSeq === last + 1
      ? Math.min(rec.runLength + 1, ABUSE_LIMITS.maxScrapeHistory) : 1;
    rec.maxRun = Math.max(rec.maxRun, rec.runLength);
    rec.seqs.push(resourceSeq);
    if (rec.seqs.length > ABUSE_LIMITS.maxScrapeHistory) rec.seqs.shift();
    const result = { runLength: rec.runLength, maxRun: rec.maxRun,
      observations: rec.seqs.length,
      state: rec.runLength >= threshold ? "Verified" : "UNCERTAIN",
      reason: rec.runLength >= threshold ? "sequential_enumeration" : "below_threshold",
      duplicate: false };
    this.#remember(s, idempotencyKey, fp, result);
    return result;
  }

  metrics(scopeId) {
    const s = this.#scope(scopeId);
    const zero = Object.fromEntries(ABUSE_ACTIONS.map((a) => [a, { allowed: 0, denied: 0 }]));
    if (!s) {
      return { policies: 0, allowed: 0, denied: 0, overflow: 0, clockSkew: 0,
        lockouts: 0, appeals: 0, decided: 0, overturned: 0, falsePositiveRate: null,
        byAction: zero, tracked: 0, listings: 0, aggregateOnly: true, optInRequired: true };
    }
    return { policies: s.policies.size, allowed: s.counters.allowed,
      denied: s.counters.denied, overflow: s.counters.overflow,
      clockSkew: s.counters.clockSkew, lockouts: s.counters.lockouts,
      appeals: s.counters.appeals, decided: s.counters.decided,
      overturned: s.counters.overturned,
      falsePositiveRate: this.falsePositiveRate(scopeId).rate,
      byAction: structuredClone(s.counters.byAction),
      tracked: s.subjects.size, listings: s.listings.size,
      aggregateOnly: true, optInRequired: true };
  }

  auditLog(scopeId) {
    const s = this.#scope(scopeId);
    return s ? s.audit.map((e) => ({ ...e })) : [];
  }

  #mac(payload) {
    return createHmac("sha256", this.#integrityKey).update(payload).digest("hex");
  }

  snapshot(scopeId) {
    const s = this.#scope(scopeId);
    if (!s) fail("unknown_scope", "scope not found");
    const body = { version: 1, scopeId,
      policies: [...s.policies.values()].map((p) => ({ ...p })),
      buckets: [...s.buckets.values()].map((b) => ({ action: b.action, subjHash: b.subjHash,
        tokensMilli: b.tokensMilli, refillCarry: b.refillCarry ?? 0,
        lastRefill: b.lastRefill, windowStart: b.windowStart,
        windowCount: b.windowCount, hits: [...b.hits], allowedAt: [...(b.allowedAt ?? [])] })),
      subjects: [...s.subjects.values()].map((r) => ({ ...r })),
      listings: [...s.listings.values()].map((l) => ({ ...l })),
      fingerprints: [...s.fingerprints.values()].map((f) => ({ fingerprintHash: f.fingerprintHash,
        accounts: [...f.accounts], observations: f.observations })),
      providerKeys: [...s.providerKeys.entries()].map(([key, holders]) => {
        const [provider, keyFingerprint] = key.split(":");
        return { provider, keyFingerprint, accounts: [...holders] };
      }),
      accountProviders: [...s.accountProviders.entries()].map(([key, keyFingerprint]) => {
        const [acctHash, provider] = key.split(":");
        return { acctHash, provider, keyFingerprint };
      }),
      content: [...s.content.values()].map((c) => ({ contentHash: c.contentHash,
        hits: [...c.hits], subjects: [...c.subjects] })),
      scrape: [...s.scrape.values()].map((r) => ({ subjHash: r.subjHash,
        seqs: [...r.seqs], runLength: r.runLength, maxRun: r.maxRun })),
      counters: structuredClone(s.counters), lastTick: s.lastTick,
      audit: s.audit.map((e) => ({ ...e })), auditAnchor: s.auditAnchor };
    return { ...body, integrity: this.#mac(JSON.stringify(body)) };
  }

  restore(scopeId, snap) {
    if (!snap || typeof snap !== "object" || Array.isArray(snap)) {
      fail("snapshot_integrity", "snapshot must be an object");
    }
    try { snap = structuredClone(snap); } catch {
      fail("snapshot_integrity", "snapshot must be cloneable data");
    }
    if (snap.scopeId !== scopeId) fail("snapshot_scope", "snapshot belongs to a different scope");
    const { integrity, ...body } = snap;
    if (typeof integrity !== "string" || !HEX_RE.test(integrity)
        || !timingSafeEqual(Buffer.from(this.#mac(JSON.stringify(body)), "hex"),
          Buffer.from(integrity, "hex"))) {
      fail("snapshot_integrity", "snapshot integrity check failed");
    }
    const bad = (m) => fail("snapshot_integrity", m);
    const state = validateSnapshot(body, bad);
    const s = this.#scope(scopeId, true);
    Object.assign(s, state);
    s.idempotency = new Map(); // keys do not survive restore; state guards writes
    this.#audit(s, "snapshot.restore", { policies: s.policies.size });
    return { policies: s.policies.size, tracked: s.subjects.size, listings: s.listings.size };
  }
}

const SNAPSHOT_KEYS = new Set(["version", "scopeId", "policies", "buckets", "subjects",
  "listings", "fingerprints", "providerKeys", "accountProviders", "content", "scrape",
  "counters", "lastTick", "audit", "auditAnchor"]);
const hexArray = (v, max) => Array.isArray(v) && v.length <= max
  && v.every((x) => typeof x === "string" && HEX_RE.test(x))
  && new Set(v).size === v.length;
const timeArray = (v, max) => Array.isArray(v) && v.length <= max && v.every(validTime);

function validateSnapshot(body, bad) {
  if (Object.keys(body).some((k) => !SNAPSHOT_KEYS.has(k)) || body.version !== 1
      || !validTime(body.lastTick) || typeof body.auditAnchor !== "string"
      || body.auditAnchor.length > 64) bad("snapshot shape");
  for (const [field, max] of [["policies", ABUSE_LIMITS.maxPoliciesPerScope],
      ["buckets", ABUSE_LIMITS.maxBucketsPerScope],
      ["subjects", ABUSE_LIMITS.maxSubjectsPerScope],
      ["listings", ABUSE_LIMITS.maxListingsPerScope],
      ["fingerprints", ABUSE_LIMITS.maxFingerprintsPerScope],
      ["providerKeys", ABUSE_LIMITS.maxProviderKeysPerScope],
      ["accountProviders", ABUSE_LIMITS.maxProviderKeysPerScope],
      ["content", ABUSE_LIMITS.maxContentHashesPerScope],
      ["scrape", ABUSE_LIMITS.maxSubjectsPerScope],
      ["audit", ABUSE_LIMITS.maxAuditEntries]]) {
    if (!Array.isArray(body[field]) || body[field].length > max) bad("snapshot bounds");
  }
  const policies = new Map();
  for (const p of body.policies) {
    if (!p || !ABUSE_ACTIONS.includes(p.action) || policies.has(p.action)
        || !ALGORITHMS.has(p.algorithm) || !isInt(p.limit, 1, ABUSE_LIMITS.maxLimit)
        || (p.algorithm === "sliding_window" && p.limit > ABUSE_LIMITS.maxSlidingLimit)
        || !isInt(p.windowMs, ABUSE_LIMITS.minWindowMs, ABUSE_LIMITS.maxWindowMs)) bad("policy shape");
    policies.set(p.action, { action: p.action, algorithm: p.algorithm,
      limit: p.limit, windowMs: p.windowMs });
  }
  const buckets = new Map();
  for (const b of body.buckets) {
    const policy = b && policies.get(b.action);
    if (!policy || !HEX_RE.test(b.subjHash ?? "") || buckets.has(`${b.action}:${b.subjHash}`)
        || !isInt(b.tokensMilli, 0, policy.limit * 1000)
        || !isInt(b.refillCarry ?? 0, 0, policy.windowMs - 1)
        || !validTime(b.lastRefill) || b.lastRefill > body.lastTick
        || !validTime(b.windowStart) || b.windowStart > body.lastTick
        || !isInt(b.windowCount, 0, policy.limit)
        || !timeArray(b.hits, ABUSE_LIMITS.maxHitsPerBucket)
        || !timeArray(b.allowedAt, ABUSE_LIMITS.maxHitsPerBucket)) bad("bucket shape");
    buckets.set(`${b.action}:${b.subjHash}`, { action: b.action, subjHash: b.subjHash,
      tokensMilli: b.tokensMilli, refillCarry: b.refillCarry ?? 0,
      lastRefill: b.lastRefill, windowStart: b.windowStart,
      windowCount: b.windowCount, hits: [...b.hits], allowedAt: [...b.allowedAt] });
  }
  const subjects = new Map();
  for (const r of body.subjects) {
    if (!r || !HEX_RE.test(r.subjHash ?? "") || subjects.has(r.subjHash)
        || !isInt(r.strikes, 0, 1000000) || !validTime(r.lockoutUntil)
        || r.lockoutUntil > body.lastTick + ABUSE_LIMITS.maxLockoutMs
        || typeof r.appealPending !== "boolean"
        || (r.appealPending && r.strikes === 0)) bad("subject shape");
    subjects.set(r.subjHash, { subjHash: r.subjHash, strikes: r.strikes,
      lockoutUntil: r.lockoutUntil, appealPending: r.appealPending });
  }
  const listings = new Map();
  for (const l of body.listings) {
    if (!l || !["allow", "block"].includes(l.list) || !HEX_RE.test(l.subjHash ?? "")
        || listings.has(`${l.list}:${l.subjHash}`) || !REASON_CODES.has(l.reasonCode)
        || !validTime(l.expiresAt) || !validTime(l.createdAt)
        || l.createdAt > body.lastTick
        || l.expiresAt > l.createdAt + ABUSE_LIMITS.maxListingLifetimeMs
        || typeof l.actorHash !== "string" || !/^[a-f0-9]{32}$/.test(l.actorHash)) bad("listing shape");
    listings.set(`${l.list}:${l.subjHash}`, { list: l.list, subjHash: l.subjHash,
      reasonCode: l.reasonCode, expiresAt: l.expiresAt, createdAt: l.createdAt,
      actorHash: l.actorHash });
  }
  const fingerprints = new Map();
  for (const f of body.fingerprints) {
    if (!f || !HEX_RE.test(f.fingerprintHash ?? "") || fingerprints.has(f.fingerprintHash)
        || !hexArray(f.accounts, ABUSE_LIMITS.maxAccountsPerFingerprint)
        || !isInt(f.observations, f.accounts?.length ?? 0, Number.MAX_SAFE_INTEGER)) bad("fingerprint shape");
    fingerprints.set(f.fingerprintHash, { fingerprintHash: f.fingerprintHash,
      accounts: new Set(f.accounts), observations: f.observations });
  }
  const providerKeys = new Map();
  for (const p of body.providerKeys) {
    if (!p || !PROVIDER_RE.test(p.provider ?? "") || !HEX_RE.test(p.keyFingerprint ?? "")
        || providerKeys.has(`${p.provider}:${p.keyFingerprint}`)
        || !hexArray(p.accounts, ABUSE_LIMITS.maxAccountsPerFingerprint)
        || p.accounts.length === 0) bad("provider key shape");
    providerKeys.set(`${p.provider}:${p.keyFingerprint}`, new Set(p.accounts));
  }
  const accountProviders = new Map();
  for (const a of body.accountProviders) {
    if (!a || !HEX_RE.test(a.acctHash ?? "") || !PROVIDER_RE.test(a.provider ?? "")
        || !HEX_RE.test(a.keyFingerprint ?? "")
        || accountProviders.has(`${a.acctHash}:${a.provider}`)
        || !providerKeys.get(`${a.provider}:${a.keyFingerprint}`)?.has(a.acctHash)) {
      bad("account provider shape");
    }
    accountProviders.set(`${a.acctHash}:${a.provider}`, a.keyFingerprint);
  }
  let holderTotal = 0;
  for (const holders of providerKeys.values()) holderTotal += holders.size;
  if (holderTotal !== accountProviders.size) bad("provider key consistency");
  const content = new Map();
  for (const c of body.content) {
    if (!c || !HEX_RE.test(c.contentHash ?? "") || content.has(c.contentHash)
        || !timeArray(c.hits, ABUSE_LIMITS.maxHitsPerBucket)
        || !hexArray(c.subjects, ABUSE_LIMITS.maxSubjectsPerContent)) bad("content shape");
    content.set(c.contentHash, { contentHash: c.contentHash,
      hits: [...c.hits], subjects: new Set(c.subjects) });
  }
  const scrape = new Map();
  for (const r of body.scrape) {
    if (!r || !HEX_RE.test(r.subjHash ?? "") || scrape.has(r.subjHash)
        || !Array.isArray(r.seqs) || r.seqs.length > ABUSE_LIMITS.maxScrapeHistory
        || !r.seqs.every((x) => isInt(x, 0, Number.MAX_SAFE_INTEGER - 1))
        || !isInt(r.runLength, 0, ABUSE_LIMITS.maxScrapeHistory)
        || !isInt(r.maxRun, r.runLength, ABUSE_LIMITS.maxScrapeHistory)) bad("scrape shape");
    scrape.set(r.subjHash, { subjHash: r.subjHash, seqs: [...r.seqs],
      runLength: r.runLength, maxRun: r.maxRun });
  }
  const counters = validateCounters(body.counters, bad);
  let prev = body.auditAnchor;
  for (const e of body.audit) {
    if (!e || typeof e !== "object" || Array.isArray(e) || e.prev !== prev
        || typeof e.hash !== "string" || !AUDIT_EVENTS.has(e.event) || !validTime(e.at)
        || Object.keys(e).some((k) => !AUDIT_KEYS.has(k))
        || Object.values(e).some((v) => !(v === null || typeof v === "boolean"
             || (typeof v === "number" && Number.isFinite(v))
             || (typeof v === "string" && v.length <= 128)))) bad("audit chain");
    const { hash: h, ...rest } = e;
    if (hash(JSON.stringify(rest)) !== h) bad("audit chain");
    prev = h;
  }
  return { policies, buckets, subjects, listings, fingerprints, providerKeys,
    accountProviders, content, scrape, counters, lastTick: body.lastTick,
    audit: body.audit.map((e) => ({ ...e })), auditAnchor: body.auditAnchor };
}

function validateCounters(c, bad) {
  if (!c || typeof c !== "object" || Array.isArray(c)) bad("counters shape");
  const fields = ["allowed", "denied", "overflow", "clockSkew", "lockouts",
    "appeals", "decided", "overturned"];
  for (const f of fields) if (!isInt(c[f], 0, Number.MAX_SAFE_INTEGER)) bad("counters shape");
  if (c.overturned > c.decided || c.decided > c.appeals) bad("counters consistency");
  if (!c.byAction || typeof c.byAction !== "object") bad("counters shape");
  let allowed = 0, denied = 0;
  const byAction = {};
  for (const a of ABUSE_ACTIONS) {
    const v = c.byAction[a];
    if (!v || !isInt(v.allowed, 0, Number.MAX_SAFE_INTEGER)
        || !isInt(v.denied, 0, Number.MAX_SAFE_INTEGER)) bad("counters shape");
    byAction[a] = { allowed: v.allowed, denied: v.denied };
    allowed += v.allowed; denied += v.denied;
  }
  if (allowed !== c.allowed || denied !== c.denied) bad("counters consistency");
  return { allowed: c.allowed, denied: c.denied, overflow: c.overflow,
    clockSkew: c.clockSkew, lockouts: c.lockouts, appeals: c.appeals,
    decided: c.decided, overturned: c.overturned, byAction };
}
