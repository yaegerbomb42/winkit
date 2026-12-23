// Step 87 — caching & CDN scale core: TTL/SWR/stale-if-error cache with
// stale labeling, ETag validators, tag/generation invalidation,
// single-flight stampede protection, and a cache-control policy table
// for static/catalog/SEO/tools vs private surfaces.
//
// Gap this closes (measured on origin/main 0e08dd43): grep
// cacheService/CacheService/staleWhileRevalidate over
// server/winkit/daemon + tests = 0 hits; the only cache-control in the
// daemon was a hardcoded no-store in routes.mjs. There was no cache
// layer: no TTL freshness states, no stale labeling, no invalidation,
// no validators, no stampede protection, no hit-ratio accounting.
//
// Design: per-owner namespaced in-memory entries. Values are
// secret-redacted (../../shared/redact.mjs) BEFORE serialization, so a
// secret-shaped value is never stored or served verbatim. Freshness is
// always labeled: fresh, stale (inside the stale-while-revalidate
// window, stale:true + ageMs), expired (miss — never served as fresh),
// and stale-if-error (only via getOrLoad when the loader fails inside
// its window, labeled source:"stale-if-error"). ETags are content
// hashes; conditional gets answer notModified without the value.
// Invalidation is by key, by tag, or by namespace generation bump —
// counted and idempotent. getOrLoad coalesces concurrent same-key
// loads into one loader call (single-flight) and negative-caches
// NOT_FOUND results for a short TTL. Entry-count and byte caps evict
// least-recently-used entries, counted. Hit ratio is null until there
// are samples (UNCERTAIN, never a fake 0 or 1).
//
// Honest limits: in-memory library core, not HTTP-wired, no CDN is
// provisioned by this module — cacheControlFor() only builds the
// headers a wiring layer/CDN would send. snapshot()/restore() is the
// persistence seam. Snapshot integrity is HMAC-SHA256 when the caller
// supplies integrityKey (wiring must, from the vault); without a key
// it is a plain checksum, labeled forgeable:true in the snapshot.
// CALLER CONTRACT: ownerId must be derived from the authenticated
// session, never the request body; snapshot()/restore() are
// operator-only (they span every owner). Audit is metadata-only
// (hash-chained; owner/namespace/key hashed, no values).
import crypto from "node:crypto";
import { redactString, redactValue, isSecretKey } from "../../shared/redact.mjs";

export const CACHE_LIMITS = Object.freeze({
  maxOwners: 100000,
  maxNamespacesPerOwner: 256,
  maxEntriesPerOwner: 10000,
  maxBytesPerOwner: 64 * 1024 * 1024,
  maxValueBytes: 1024 * 1024,
  maxKeyChars: 256,
  maxNamespaceChars: 64,
  maxOwnerChars: 128,
  maxTagsPerEntry: 16,
  maxTagChars: 64,
  maxTtlMs: 30 * 24 * 60 * 60 * 1000,
  negativeTtlMs: 30000,
  maxAuditEntries: 10000,
  maxHeaderAgeSeconds: 31536000,
});

// Cache-control policy table. Public surfaces are CDN-cacheable with
// explicit stale windows; private surfaces are NEVER public — a caller
// asking for public/max-age on them gets no-store and downgraded:true.
export const CACHE_POLICIES = Object.freeze({
  "static-hashed": Object.freeze({
    visibility: "public", maxAgeSeconds: 31536000, immutable: true,
    staleWhileRevalidateSeconds: 0, staleIfErrorSeconds: 0,
  }),
  catalog: Object.freeze({
    visibility: "public", maxAgeSeconds: 300, immutable: false,
    staleWhileRevalidateSeconds: 3600, staleIfErrorSeconds: 86400,
  }),
  seo: Object.freeze({
    visibility: "public", maxAgeSeconds: 3600, immutable: false,
    staleWhileRevalidateSeconds: 86400, staleIfErrorSeconds: 604800,
  }),
  tools: Object.freeze({
    visibility: "public", maxAgeSeconds: 600, immutable: false,
    staleWhileRevalidateSeconds: 3600, staleIfErrorSeconds: 86400,
  }),
  private: Object.freeze({ visibility: "private", maxAgeSeconds: 0 }),
  "user-data": Object.freeze({ visibility: "private", maxAgeSeconds: 0 }),
  "run-data": Object.freeze({ visibility: "private", maxAgeSeconds: 0 }),
});

export class CacheError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "CacheError";
    this.code = code;
  }
}

const PROTO_IDS = new Set(["__proto__", "constructor", "prototype"]);
const OWNER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const NAMESPACE_RE = /^[a-z0-9][a-z0-9._-]*$/;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._~:/-]*$/;
const TAG_RE = /^[a-z0-9][a-z0-9._-]*$/;

function sha256Hex(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}
function clampAgeSeconds(v, fallback) {
  if (!Number.isFinite(v)) return fallback;
  return Math.max(0, Math.min(CACHE_LIMITS.maxHeaderAgeSeconds, Math.floor(v)));
}

/**
 * Build a Cache-Control header for a named surface. Private surfaces
 * ignore public/max-age requests (downgraded:true) — private data is
 * never labeled public by this builder.
 */
export function cacheControlFor(surface, opts = {}) {
  const policy = CACHE_POLICIES[surface];
  if (!policy) throw new CacheError("UNKNOWN_SURFACE", "unknown cache surface");
  if (!opts || typeof opts !== "object") opts = {};
  if (policy.visibility === "private") {
    const downgraded = opts.public === true || (Number.isFinite(opts.maxAgeSeconds) && opts.maxAgeSeconds > 0);
    return { surface, visibility: "private", header: "private, no-store", downgraded };
  }
  if (policy.immutable) {
    return {
      surface, visibility: "public", downgraded: false,
      header: `public, max-age=${policy.maxAgeSeconds}, immutable`,
    };
  }
  const maxAge = clampAgeSeconds(opts.maxAgeSeconds, policy.maxAgeSeconds);
  const swr = clampAgeSeconds(opts.staleWhileRevalidateSeconds, policy.staleWhileRevalidateSeconds);
  const sie = clampAgeSeconds(opts.staleIfErrorSeconds, policy.staleIfErrorSeconds);
  return {
    surface, visibility: "public", downgraded: false,
    header: `public, max-age=${maxAge}, stale-while-revalidate=${swr}, stale-if-error=${sie}`,
  };
}

export class CacheService {
  constructor({ now = () => Date.now(), integrityKey = null, limits = {},
    loaderTimeoutMs = 30000 } = {}) {
    if (typeof now !== "function") throw new CacheError("INVALID_CLOCK", "now must be a function");
    this.nowFn = now;
    if (integrityKey != null
        && (typeof integrityKey !== "string" || integrityKey.length < 16)) {
      throw new CacheError("INVALID_INTEGRITY_KEY", "integrityKey must be >=16 chars");
    }
    this.integrityKey = integrityKey;
    if (!Number.isInteger(loaderTimeoutMs) || loaderTimeoutMs < 1
        || loaderTimeoutMs > 300000) {
      throw new CacheError("INVALID_LOADER", "loaderTimeoutMs out of range");
    }
    this.loaderTimeoutMs = loaderTimeoutMs;
    if (!limits || typeof limits !== "object" || Array.isArray(limits)) {
      throw new CacheError("INVALID_LIMITS", "limits must be an object");
    }
    for (const [k, v] of Object.entries(limits)) {
      if (!(k in CACHE_LIMITS) || !Number.isInteger(v) || v < 1
          || v > CACHE_LIMITS[k]) {
        throw new CacheError("INVALID_LIMITS",
          `limit ${k} must be an integer within the default cap`);
      }
    }
    this.limits = { ...CACHE_LIMITS, ...limits };
    this.owners = new Map(); // owner -> {entries:Map, bytes, generations:Map}
    this.inflight = new Map(); // compound -> Promise (single-flight loads)
    this.background = new Set(); // SWR refresh promises, for drain()
    this.counters = {
      hits: 0, staleHits: 0, misses: 0, negativeHits: 0, sets: 0,
      loads: 0, coalesced: 0, loadErrors: 0, refreshes: 0,
      evictions: 0, invalidations: 0,
    };
    this.auditEntries = [];
    this.auditSeq = 0;
    this.auditDropped = 0;
    this.auditPrev = "0".repeat(64);
  }

  now() {
    const t = this.nowFn();
    if (!Number.isFinite(t) || t < 0 || t > 4102444800000) {
      throw new CacheError("INVALID_CLOCK", "now() must return epoch ms in range");
    }
    return t;
  }

  // ---- validation ---------------------------------------------------
  #checkOwner(owner) {
    if (typeof owner !== "string" || owner.length > this.limits.maxOwnerChars
      || !OWNER_RE.test(owner) || PROTO_IDS.has(owner)) {
      throw new CacheError("INVALID_OWNER", "owner id must be a bounded slug");
    }
    return owner;
  }
  #checkNamespace(ns) {
    if (typeof ns !== "string" || ns.length > this.limits.maxNamespaceChars
      || !NAMESPACE_RE.test(ns) || PROTO_IDS.has(ns)) {
      throw new CacheError("INVALID_NAMESPACE", "namespace must be a bounded lowercase slug");
    }
    return ns;
  }
  #checkKey(key) {
    if (typeof key !== "string" || key.length > this.limits.maxKeyChars
      || !KEY_RE.test(key) || PROTO_IDS.has(key) || key.includes("..")
      || isSecretKey(key) || redactString(key) !== key) {
      throw new CacheError("INVALID_KEY", "key must be a bounded slug and not secret-shaped");
    }
    return key;
  }
  #checkWindow(name, value, { required = false } = {}) {
    if (value === undefined) {
      if (required) throw new CacheError("INVALID_TTL", `${name} is required`);
      return 0;
    }
    if (!Number.isFinite(value) || value < 0 || value > this.limits.maxTtlMs
      || (required && value === 0)) {
      throw new CacheError("INVALID_TTL", `${name} must be within (0, ${this.limits.maxTtlMs}] ms`);
    }
    return Math.floor(value);
  }
  #checkTags(tags) {
    if (tags === undefined) return [];
    if (!Array.isArray(tags) || tags.length > this.limits.maxTagsPerEntry
      || tags.some((t) => typeof t !== "string" || t.length > this.limits.maxTagChars || !TAG_RE.test(t))) {
      throw new CacheError("INVALID_TAGS", `tags must be <= ${this.limits.maxTagsPerEntry} bounded slugs`);
    }
    return [...new Set(tags)];
  }

  #ownerState(owner, create = false) {
    let st = this.owners.get(owner);
    if (!st && create) {
      if (this.owners.size >= this.limits.maxOwners) {
        throw new CacheError("OWNER_LIMIT", "owner cap reached");
      }
      st = { entries: new Map(), bytes: 0, generations: new Map() };
      this.owners.set(owner, st);
    }
    return st;
  }
  #compound(ns, key) { return `${ns}\n${key}`; }
  #generationOf(st, ns) { return st?.generations.get(ns) ?? 0; }

  #audit(op, owner, ns, key) {
    const entry = {
      seq: ++this.auditSeq, at: this.now(), op,
      ownerHash: sha256Hex(String(owner)).slice(0, 16),
      namespaceHash: ns ? sha256Hex(ns).slice(0, 16) : null,
      keyHash: key ? sha256Hex(key).slice(0, 16) : null,
      prev: this.auditPrev,
    };
    entry.hash = sha256Hex(JSON.stringify(entry));
    this.auditPrev = entry.hash;
    this.auditEntries.push(entry);
    if (this.auditEntries.length > this.limits.maxAuditEntries) {
      const dropped = this.auditEntries.splice(0,
        this.auditEntries.length - this.limits.maxAuditEntries);
      this.auditDropped += dropped.length;
    }
  }
  audit() {
    return { entries: this.auditEntries.map((e) => ({ ...e })), dropped: this.auditDropped };
  }

  // Freshness of an entry at `at`: fresh | stale | stale-if-error | dead.
  #freshness(entry, at) {
    const age = at - entry.storedAt;
    if (entry.negative) return age <= entry.ttlMs ? "negative" : "dead";
    if (age <= entry.ttlMs) return "fresh";
    if (age <= entry.ttlMs + entry.swrMs) return "stale";
    if (age <= entry.ttlMs + entry.swrMs + entry.sieMs) return "stale-if-error";
    return "dead";
  }
  #remove(st, compound) {
    const entry = st.entries.get(compound);
    if (entry) { st.entries.delete(compound); st.bytes -= entry.bytes; }
    return entry;
  }
  #touch(st, compound, entry) {
    st.entries.delete(compound);
    st.entries.set(compound, entry); // Map order = LRU order
  }
  #evict(st) {
    while (st.entries.size > this.limits.maxEntriesPerOwner
      || st.bytes > this.limits.maxBytesPerOwner) {
      const oldest = st.entries.keys().next().value;
      if (oldest === undefined) break;
      this.#remove(st, oldest);
      this.counters.evictions += 1;
    }
  }

  // ---- core ---------------------------------------------------------
  set(owner, ns, key, value, opts = {}) {
    this.#checkOwner(owner); this.#checkNamespace(ns); this.#checkKey(key);
    const ttlMs = this.#checkWindow("ttlMs", opts.ttlMs, { required: true });
    const swrMs = this.#checkWindow("staleWhileRevalidateMs", opts.staleWhileRevalidateMs);
    const sieMs = this.#checkWindow("staleIfErrorMs", opts.staleIfErrorMs);
    const tags = this.#checkTags(opts.tags);
    if (value === undefined) throw new CacheError("INVALID_VALUE", "value must be JSON-serializable");
    let serialized;
    try {
      JSON.stringify(value); // cycle/BigInt check before redaction masks it
      serialized = JSON.stringify(redactValue(value));
    } catch {
      throw new CacheError("INVALID_VALUE", "value must be JSON-serializable");
    }
    if (typeof serialized !== "string") throw new CacheError("INVALID_VALUE", "value must be JSON-serializable");
    const bytes = Buffer.byteLength(serialized, "utf8");
    if (bytes > this.limits.maxValueBytes || bytes > this.limits.maxBytesPerOwner) {
      throw new CacheError("VALUE_TOO_LARGE", `value is ${bytes} bytes, cap ${this.limits.maxValueBytes}`);
    }
    const st = this.#ownerState(owner, true);
    if (!st.generations.has(ns) && st.generations.size >= this.limits.maxNamespacesPerOwner) {
      throw new CacheError("NAMESPACE_LIMIT", "namespace cap reached for owner");
    }
    if (!st.generations.has(ns)) st.generations.set(ns, 0);
    const compound = this.#compound(ns, key);
    this.#remove(st, compound);
    const entry = {
      ns, key, serialized, bytes, tags, negative: false,
      etag: `"${sha256Hex(serialized).slice(0, 32)}"`,
      storedAt: this.now(), ttlMs, swrMs, sieMs,
      generation: this.#generationOf(st, ns),
    };
    st.entries.set(compound, entry);
    st.bytes += bytes;
    this.#evict(st);
    this.counters.sets += 1;
    this.#audit("set", owner, ns, key);
    return {
      etag: entry.etag, bytes, storedAt: entry.storedAt,
      expiresAt: entry.storedAt + ttlMs, generation: entry.generation,
    };
  }

  #setNegative(owner, ns, key) {
    const st = this.#ownerState(owner, true);
    if (!st.generations.has(ns)) {
      if (st.generations.size >= this.limits.maxNamespacesPerOwner) return;
      st.generations.set(ns, 0);
    }
    const compound = this.#compound(ns, key);
    this.#remove(st, compound);
    const entry = {
      ns, key, serialized: null, bytes: 0, tags: [], negative: true,
      etag: null, storedAt: this.now(), ttlMs: this.limits.negativeTtlMs,
      swrMs: 0, sieMs: 0, generation: this.#generationOf(st, ns),
    };
    st.entries.set(compound, entry);
    this.#evict(st);
  }

  get(owner, ns, key, opts = {}) {
    this.#checkOwner(owner); this.#checkNamespace(ns); this.#checkKey(key);
    const st = this.#ownerState(owner);
    const compound = this.#compound(ns, key);
    const entry = st?.entries.get(compound);
    if (!entry || entry.generation !== this.#generationOf(st, ns)) {
      if (entry) this.#remove(st, compound);
      this.counters.misses += 1;
      this.#audit("get-miss", owner, ns, key);
      return { found: false, reason: "miss" };
    }
    const at = this.now();
    const state = this.#freshness(entry, at);
    if (state === "negative") {
      this.counters.negativeHits += 1;
      this.#touch(st, compound, entry);
      return { found: false, reason: "negative", negative: true };
    }
    if (state === "stale-if-error" || state === "dead") {
      // Retained only for getOrLoad's stale-if-error path; a plain get
      // is an honest expired miss, never a stale serve.
      if (state === "dead") this.#remove(st, compound);
      this.counters.misses += 1;
      return { found: false, reason: "expired" };
    }
    const stale = state === "stale";
    if (stale) this.counters.staleHits += 1; else this.counters.hits += 1;
    this.#audit(stale ? "get-stale" : "get-hit", owner, ns, key);
    this.#touch(st, compound, entry);
    const base = {
      found: true, stale, ageMs: at - entry.storedAt,
      etag: entry.etag, generation: entry.generation,
    };
    if (opts.ifNoneMatch === "*" || (opts.ifNoneMatch && opts.ifNoneMatch === entry.etag)) {
      return { ...base, notModified: true };
    }
    return { ...base, value: JSON.parse(entry.serialized) };
  }

  generation(owner, ns) {
    this.#checkOwner(owner); this.#checkNamespace(ns);
    return this.#generationOf(this.#ownerState(owner), ns);
  }

  invalidateKey(owner, ns, key) {
    this.#checkOwner(owner); this.#checkNamespace(ns); this.#checkKey(key);
    const st = this.#ownerState(owner);
    if (!st) return false;
    const removed = this.#remove(st, this.#compound(ns, key));
    if (removed) {
      this.counters.invalidations += 1;
      this.#audit("invalidate-key", owner, ns, key);
    }
    return Boolean(removed);
  }

  invalidateTag(owner, ns, tag) {
    this.#checkOwner(owner); this.#checkNamespace(ns);
    if (typeof tag !== "string" || tag.length > this.limits.maxTagChars || !TAG_RE.test(tag)) {
      throw new CacheError("INVALID_TAGS", "tag must be a bounded slug");
    }
    const st = this.#ownerState(owner);
    if (!st) return 0;
    let count = 0;
    for (const [compound, entry] of [...st.entries]) {
      if (entry.ns === ns && entry.tags.includes(tag)) {
        this.#remove(st, compound);
        count += 1;
      }
    }
    this.counters.invalidations += count;
    if (count) this.#audit("invalidate-tag", owner, ns, tag);
    return count;
  }

  bumpGeneration(owner, ns) {
    this.#checkOwner(owner); this.#checkNamespace(ns);
    const st = this.#ownerState(owner, true);
    const generation = this.#generationOf(st, ns) + 1;
    st.generations.set(ns, generation);
    let invalidated = 0;
    for (const [compound, entry] of [...st.entries]) {
      if (entry.ns === ns) { this.#remove(st, compound); invalidated += 1; }
    }
    this.counters.invalidations += invalidated;
    this.#audit("bump-generation", owner, ns, null);
    return { generation, invalidated };
  }

  // ---- loading: single-flight + SWR + stale-if-error + negative -----
  async getOrLoad(owner, ns, key, loader, opts = {}) {
    this.#checkOwner(owner); this.#checkNamespace(ns); this.#checkKey(key);
    if (typeof loader !== "function") throw new CacheError("INVALID_LOADER", "loader must be a function");
    const compound = `${owner}\n${ns}\n${key}`;
    const st = this.#ownerState(owner);
    const entry = st?.entries.get(this.#compound(ns, key));
    const at = this.now();
    if (entry && entry.generation === this.#generationOf(st, ns)) {
      const state = this.#freshness(entry, at);
      if (state === "fresh") {
        this.counters.hits += 1;
        this.#touch(st, this.#compound(ns, key), entry);
        return {
          found: true, source: "cache", stale: false, ageMs: at - entry.storedAt,
          etag: entry.etag, value: JSON.parse(entry.serialized),
        };
      }
      if (state === "negative") {
        this.counters.negativeHits += 1;
        return { found: false, negative: true, source: "negative-cache" };
      }
      if (state === "stale") {
        this.counters.staleHits += 1;
        this.#touch(st, this.#compound(ns, key), entry);
        this.#refresh(owner, ns, key, loader, opts, compound);
        return {
          found: true, source: "stale", stale: true, ageMs: at - entry.storedAt,
          etag: entry.etag, value: JSON.parse(entry.serialized),
        };
      }
    }
    if (this.inflight.has(compound)) {
      this.counters.coalesced += 1;
      return this.inflight.get(compound);
    }
    const promise = this.#load(owner, ns, key, loader, opts)
      .finally(() => { this.inflight.delete(compound); });
    this.inflight.set(compound, promise);
    return promise;
  }

  #refresh(owner, ns, key, loader, opts, compound) {
    if (this.inflight.has(compound)) return; // one refresh at a time
    this.counters.refreshes += 1;
    const promise = this.#load(owner, ns, key, loader, opts)
      .catch(() => null) // stale entry stays; error already counted
      .finally(() => { this.inflight.delete(compound); this.background.delete(promise); });
    this.inflight.set(compound, promise);
    this.background.add(promise);
  }

  async #load(owner, ns, key, loader, opts) {
    this.counters.loads += 1;
    // Invalidation guard: if the namespace generation bumps or the
    // entry is replaced/removed while the loader runs, the loaded
    // value is returned to its caller but never cached — invalidation
    // must not be resurrected by a slow loader.
    const guardState = this.#ownerState(owner);
    const guard = {
      generation: this.#generationOf(guardState, ns),
      entry: guardState?.entries.get(this.#compound(ns, key)) ?? null,
    };
    const stillCurrent = () => {
      const st = this.#ownerState(owner);
      return this.#generationOf(st, ns) === guard.generation
        && (st?.entries.get(this.#compound(ns, key)) ?? null) === guard.entry;
    };
    let value;
    try {
      let timer;
      value = await Promise.race([
        loader(),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            const err = new Error("loader timeout");
            err.code = "timeout";
            reject(err);
          }, this.loaderTimeoutMs);
          // No unref: a caller awaiting getOrLoad must observe the
          // timeout even if the hung loader holds no handles; the
          // finally below clears the timer on settle.
        }),
      ]).finally(() => clearTimeout(timer));
    } catch (err) {
      this.counters.loadErrors += 1;
      if (err && (err.code === "NOT_FOUND" || err.cacheNegative === true)) {
        if (stillCurrent()) {
          this.#setNegative(owner, ns, key);
          this.#audit("negative", owner, ns, key);
        }
        return { found: false, negative: true, source: "loaded" };
      }
      const st = this.#ownerState(owner);
      const entry = st?.entries.get(this.#compound(ns, key));
      const at = this.now();
      if (entry && !entry.negative
        && entry.generation === this.#generationOf(st, ns)
        && this.#freshness(entry, at) !== "dead") {
        this.counters.staleHits += 1;
        return {
          found: true, source: "stale-if-error", stale: true,
          ageMs: at - entry.storedAt, etag: entry.etag,
          value: JSON.parse(entry.serialized),
        };
      }
      if (entry && this.#freshness(entry, at) === "dead") {
        this.#remove(st, this.#compound(ns, key));
      }
      throw err; // honest error, never a fabricated value
    }
    const cleanValue = JSON.parse(JSON.stringify(redactValue(value)));
    if (!stillCurrent()) {
      return { found: true, source: "loaded", stale: false, ageMs: 0,
        etag: null, cached: false, value: cleanValue };
    }
    const stored = this.set(owner, ns, key, value, opts);
    return {
      found: true, source: "loaded", stale: false, ageMs: 0,
      etag: stored.etag, cached: true, value: cleanValue,
    };
  }

  /** Await all background SWR refreshes (tests/shutdown seam). */
  async drain() {
    while (this.background.size) await Promise.all([...this.background]);
  }

  stats(owner) {
    let entries = 0; let bytes = 0;
    const tally = (st) => { entries += st.entries.size; bytes += st.bytes; };
    if (owner !== undefined) {
      this.#checkOwner(owner);
      const st = this.#ownerState(owner);
      if (st) tally(st);
    } else {
      for (const st of this.owners.values()) tally(st);
    }
    const c = this.counters;
    const samples = c.hits + c.staleHits + c.misses;
    return {
      ...c, countersScope: "global", entries, bytes,
      hitRatio: samples === 0 ? null : (c.hits + c.staleHits) / samples,
    };
  }

  // ---- snapshot / restore (operator-only) ---------------------------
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
    const owners = [];
    for (const [owner, st] of this.owners) {
      const byNs = new Map();
      for (const entry of st.entries.values()) {
        if (!byNs.has(entry.ns)) byNs.set(entry.ns, []);
        byNs.get(entry.ns).push({
          key: entry.key,
          value: entry.negative ? null : JSON.parse(entry.serialized),
          negative: entry.negative, tags: [...entry.tags],
          storedAt: entry.storedAt, ttlMs: entry.ttlMs,
          swrMs: entry.swrMs, sieMs: entry.sieMs, generation: entry.generation,
        });
      }
      for (const ns of st.generations.keys()) {
        if (!byNs.has(ns)) byNs.set(ns, []);
      }
      owners.push({
        owner,
        namespaces: [...byNs].map(([ns, entries]) => ({
          ns, generation: this.#generationOf(st, ns), entries,
        })),
      });
    }
    const payload = { version: 1, createdAt: this.now(), owners };
    return { ...payload, integrity: this.#integrity(JSON.stringify(payload)) };
  }

  restore(snap) {
    if (!snap || typeof snap !== "object" || snap.version !== 1 || !Array.isArray(snap.owners)) {
      throw new CacheError("INVALID_SNAPSHOT", "snapshot shape not recognized");
    }
    try { snap = structuredClone(snap); } catch {
      throw new CacheError("INVALID_SNAPSHOT", "snapshot not cloneable");
    }
    const { integrity, ...payload } = snap;
    const expected = this.#integrity(JSON.stringify(payload));
    if (!integrity || integrity.alg !== expected.alg
      || typeof integrity.value !== "string"
      || integrity.value.length !== expected.value.length
      || !crypto.timingSafeEqual(Buffer.from(integrity.value), Buffer.from(expected.value))) {
      throw new CacheError("INTEGRITY", "snapshot integrity check failed");
    }
    // Build the replacement state fully, then swap — a bad snapshot
    // leaves the live cache untouched (atomic).
    const owners = new Map();
    for (const o of payload.owners) {
      if (!o || typeof o !== "object" || !Array.isArray(o.namespaces)) {
        throw new CacheError("INVALID_SNAPSHOT", "bad owner row");
      }
      this.#checkOwner(o.owner);
      if (owners.has(o.owner)) {
        throw new CacheError("INVALID_SNAPSHOT", "duplicate owner in snapshot");
      }
      if (owners.size >= this.limits.maxOwners) {
        throw new CacheError("INVALID_SNAPSHOT", "snapshot exceeds owner cap");
      }
      if (o.namespaces.length > this.limits.maxNamespacesPerOwner) {
        throw new CacheError("INVALID_SNAPSHOT", "snapshot exceeds namespace cap");
      }
      const st = { entries: new Map(), bytes: 0, generations: new Map() };
      for (const n of o.namespaces) {
        if (!n || typeof n !== "object" || !Array.isArray(n.entries)) {
          throw new CacheError("INVALID_SNAPSHOT", "bad namespace row");
        }
        this.#checkNamespace(n.ns);
        if (st.generations.has(n.ns)) {
          throw new CacheError("INVALID_SNAPSHOT", "duplicate namespace in snapshot");
        }
        if (!Number.isInteger(n.generation) || n.generation < 0) {
          throw new CacheError("INVALID_SNAPSHOT", "bad namespace generation");
        }
        st.generations.set(n.ns, n.generation);
        for (const e of n.entries) {
          if (!e || typeof e !== "object") {
            throw new CacheError("INVALID_SNAPSHOT", "bad entry row");
          }
          this.#checkKey(e.key);
          const tags = this.#checkTags(e.tags);
          const ttlMs = this.#checkWindow("ttlMs", e.ttlMs, { required: true });
          const swrMs = this.#checkWindow("staleWhileRevalidateMs", e.swrMs);
          const sieMs = this.#checkWindow("staleIfErrorMs", e.sieMs);
          if (!Number.isFinite(e.storedAt) || e.storedAt < 0
              || e.storedAt > this.now() + 60000) {
            throw new CacheError("INVALID_SNAPSHOT", "bad storedAt");
          }
          if (e.negative && ttlMs > this.limits.negativeTtlMs) {
            throw new CacheError("INVALID_SNAPSHOT", "negative entry ttl exceeds cap");
          }
          if (e.generation !== undefined && e.generation !== n.generation) {
            throw new CacheError("INVALID_SNAPSHOT", "entry generation mismatch");
          }
          let serialized = null; let bytes = 0; let etag = null;
          if (!e.negative) {
            serialized = JSON.stringify(redactValue(e.value)); // re-redact on restore
            if (typeof serialized !== "string") throw new CacheError("INVALID_SNAPSHOT", "bad value");
            bytes = Buffer.byteLength(serialized, "utf8");
            if (bytes > this.limits.maxValueBytes) {
              throw new CacheError("INVALID_SNAPSHOT", "entry exceeds value cap");
            }
            etag = `"${sha256Hex(serialized).slice(0, 32)}"`;
          }
          const compound = this.#compound(n.ns, e.key);
          if (st.entries.has(compound)) {
            throw new CacheError("INVALID_SNAPSHOT", "duplicate entry in snapshot");
          }
          st.entries.set(compound, {
            ns: n.ns, key: e.key, serialized, bytes, tags, etag,
            negative: Boolean(e.negative), storedAt: e.storedAt,
            ttlMs, swrMs, sieMs, generation: n.generation,
          });
          st.bytes += bytes;
        }
      }
      if (st.entries.size > this.limits.maxEntriesPerOwner
        || st.bytes > this.limits.maxBytesPerOwner) {
        throw new CacheError("INVALID_SNAPSHOT", "snapshot exceeds per-owner caps");
      }
      owners.set(o.owner, st);
    }
    this.owners = owners;
    this.#audit("restore", "operator", null, null);
  }
}
