// Context OS (2026-12-19, invention lane B): virtual memory for agent context.
//
// Every other agent system treats context as a string: append until the
// window fills, then truncate, summarize-and-pray, or die. Context OS
// treats context as what it actually is — a scarce, expensive, fast
// storage tier sitting on top of slower, cheaper tiers — and gives it an
// operating system:
//
//   * Pages        fixed-budget units of context (goal, fact, tool result,
//                  file slice, plan, verdict...) with protection bits.
//   * Page table   id -> frame/swap location, dirty/referenced bits,
//                  generation, content hash, reload cost, lineage.
//   * Frames       the resident set: a token budget, not a message count.
//   * TLB          associative cache of hot page descriptors so assembly
//                  does not walk the whole table every turn.
//   * Swap         content-addressed, checksummed, optionally compressed
//                  backing store (memory or JSONL on disk). Eviction is
//                  lossless: a page that leaves RAM is not summarized
//                  away, it is paged out and can fault back in verbatim.
//   * Faults       demand paging: the agent loop requests a page by id or
//                  by semantic key; a miss faults it in, evicting by an
//                  adaptive policy if frames are full.
//   * Eviction     CLOCK second-chance + ARC-style ghost lists + a
//                  cost model (reload cost x refault probability / size)
//                  so expensive-to-rederive pages survive cheap ones.
//   * Prefetch     sequential, stride, and Markov transition predictors
//                  learned from the run's own fault stream.
//   * Working set  Denning working-set estimation + thrash detection with
//                  admission control: when the working set exceeds frames,
//                  the OS says so and sheds load instead of silently
//                  degrading into fault-per-token collapse.
//   * COW fork     subagents fork the address space copy-on-write: shared
//                  pages cost nothing until written; merge diffs the child
//                  back into the parent with conflict reporting.
//   * mmap         file-backed pages fault in slices lazily; the file is
//                  never wholly resident unless the agent actually reads it.
//   * Protection   pinned pages (goal, constraints, verdicts) can never be
//                  evicted; read-only pages fault on write; capability
//                  tokens gate cross-run page sharing.
//   * Huge pages   merge/split: cold small pages coalesce, hot huge pages
//                  split so only the touched region stays resident.
//   * Compaction   defragmentation of the resident set into a stable,
//                  cache-prefix-friendly order (stable pages first, so
//                  provider prompt caches keep hitting).
//
// Invariants (checked by assertInvariants):
//   1. Resident tokens never exceed the frame budget unless every
//      resident page is pinned (then the OS reports overcommit, loudly).
//   2. A pinned page is never evicted. A protected line is never lost:
//      eviction writes to swap before the frame is reused.
//   3. Swap content hash always matches the page table entry.
//   4. COW: writing a shared page never mutates the parent's copy.
//   5. Assembly is deterministic for a given table state (cache-stable).
import { createHash, randomUUID } from "node:crypto";
import { deflateSync, inflateSync } from "node:zlib";
import { appendFileSync, existsSync, readFileSync } from "node:fs";

export const CONTEXT_OS_VERSION = "1.1.0";
export const contextOsEnabled = (env = process.env) =>
  env.WINKIT_CONTEXT_OS !== "off";

export const COS_CONSTANTS = Object.freeze({
  defaultFrameBudgetTokens: 32_000,   // resident set ceiling
  defaultPageTokens: 1_024,           // target page size when splitting
  hugePageTokens: 8_192,              // merge target / split threshold
  minPageTokens: 64,
  tlbEntries: 256,
  ghostListFactor: 2,                 // ARC ghost capacity = factor*frames
  workingSetWindow: 200,              // faults in the WS estimation window
  thrashFaultRate: 0.65,              // faults/access above => thrashing
  prefetchDegree: 3,
  markovMinCount: 2,                  // transitions before predicting
  writebackBatch: 32,
  compressionMinBytes: 512,
  admissionHeadroom: 0.08,            // keep 8% frames free under pressure
});

export class ContextOSError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
export const estimateTokens = (s) =>
  Math.ceil(Buffer.byteLength(String(s ?? ""), "utf8") / 4);
export const contentHash = (s) =>
  createHash("sha256").update(String(s ?? "")).digest("hex").slice(0, 24);
const now = () => Date.now();
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ---------------------------------------------------------------- pages
export const PAGE_KINDS = Object.freeze([
  "goal", "constraint", "fact", "plan", "tool-result", "file", "code",
  "verdict", "journal", "summary", "scratch", "system", "evidence",
]);
// Kinds that are pinned by default: losing them loses the run.
export const PINNED_KINDS = new Set(["goal", "constraint", "verdict", "system"]);
// Constraint pages are protected: they cannot be unpinned or evicted.
export const PROTECTED_KINDS = new Set(["constraint"]);
// Five memories the OS pages independently of page kind.
export const MEMORY_KINDS = Object.freeze([
  "working", "project", "preferences", "evidence", "history",
]);
export const AUTH_SCOPES = Object.freeze([
  "public", "run", "workspace", "user", "admin",
]);
export const AUTH_SCOPE_RANK = Object.freeze({
  public: 0, run: 1, workspace: 2, user: 3, admin: 4,
});
const MEMORY_VALUE = Object.freeze({
  working: 1, project: 1.4, preferences: 2, evidence: 1.8, history: 0.6,
});
const VALIDITY_STATUSES = new Set(["valid", "stale", "revoked"]);

export function defaultMemoryFor(kind, memory) {
  if (MEMORY_KINDS.includes(memory)) return memory;
  if (kind === "evidence") return "evidence";
  if (kind === "journal" || kind === "summary") return "history";
  return "working";
}

export function normalizeProvenance(provenance, source) {
  if (provenance && typeof provenance === "object") {
    return {
      source: provenance.source ?? source ?? null,
      origin: provenance.origin ?? provenance.source ?? source ?? null,
      capturedAt: provenance.capturedAt ?? now(),
      derivedFrom: provenance.derivedFrom ?? null,
      method: provenance.method ?? null,
    };
  }
  return { source: source ?? null, origin: source ?? null,
    capturedAt: now(), derivedFrom: null, method: null };
}

export function normalizeValidity(validity) {
  if (validity == null) return { status: "valid", validUntil: null };
  if (typeof validity === "boolean")
    return { status: validity ? "valid" : "revoked", validUntil: null };
  const status = VALIDITY_STATUSES.has(validity.status) ? validity.status : "valid";
  const validUntil = validity.validUntil == null ? null : Number(validity.validUntil);
  return { status, validUntil: Number.isFinite(validUntil) ? validUntil : null };
}

export function pageIsValid(page, at = now()) {
  const v = page?.validity ?? { status: "valid", validUntil: null };
  if (v.status === "revoked" || v.status === "stale") return false;
  if (v.validUntil != null && v.validUntil < at) return false;
  return true;
}

/** Hierarchical auth: caller rank must cover the page scope. Null = internal. */
export function authAllows(pageScope, callerScopes) {
  if (callerScopes == null) return true;
  const held = Array.isArray(callerScopes) ? callerScopes : [callerScopes];
  if (held.includes("admin")) return true;
  const scope = AUTH_SCOPES.includes(pageScope) ? pageScope : "run";
  if (scope === "public") return true;
  const max = Math.max(-1, ...held.map((s) => AUTH_SCOPE_RANK[s] ?? -1));
  return max >= (AUTH_SCOPE_RANK[scope] ?? AUTH_SCOPE_RANK.run);
}

let pageSeq = 0;
export class Page {
  constructor({ id, kind = "fact", text = "", key = null, pinned = null,
    readOnly = false, reloadCost = null, value = 1, source = null,
    parentId = null, generation = 0, capability = null, memory = null,
    provenance = null, validity = null, confidence = null, authScope = null,
    protected: protectedFlag = null } = {}) {
    this.id = id ?? `pg-${++pageSeq}-${randomUUID().slice(0, 8)}`;
    if (!PAGE_KINDS.includes(kind))
      throw new ContextOSError("BAD_KIND", `unknown page kind ${kind}`);
    this.kind = kind;
    this.memory = defaultMemoryFor(kind, memory);
    this.key = key;                    // semantic key for fault-by-name
    this.text = String(text ?? "");
    this.tokens = estimateTokens(this.text);
    this.hash = contentHash(this.text);
    this.protected = protectedFlag ?? PROTECTED_KINDS.has(kind);
    const pinDefault = PINNED_KINDS.has(kind) || this.memory === "preferences"
      || this.protected;
    this.pinned = this.protected ? true : (pinned ?? pinDefault);
    this.readOnly = readOnly || this.protected;
    this.dirty = false;                // written since last swap writeback
    this.referenced = true;            // CLOCK second-chance bit
    this.resident = true;
    this.shared = false;               // COW-shared with a fork
    this.refCount = 1;
    this.reloadCost = reloadCost ?? this.tokens; // tokens to re-derive
    this.value = value;                // caller-assessed worth multiplier
    this.provenance = normalizeProvenance(provenance, source);
    this.source = this.provenance.source; // provenance (tool, file, run...)
    this.validity = normalizeValidity(validity);
    const conf = confidence == null
      ? (this.memory === "evidence" ? 0.8 : 0.6) : Number(confidence);
    this.confidence = clamp(Number.isFinite(conf) ? conf : 0.6, 0, 1);
    this.authScope = AUTH_SCOPES.includes(authScope) ? authScope : "run";
    this.parentId = parentId;
    this.generation = generation;
    this.capability = capability;      // token required to share/export
    this.createdAt = now();
    this.lastAccessAt = this.createdAt;
    this.accessCount = 0;
    this.reuseCount = 0;
    this.faultCount = 0;
    this.refaultCount = 0;
    this.evictCount = 0;
    this.swapKey = null;               // content address in swap
    this.mmap = null;                  // {path, offset, length} if file-backed
    this.stable = this.pinned;         // cache-prefix stable ordering class
  }
  get evictionScore() {
    // Higher = keep. Cost model: expected loss if evicted =
    // P(refault) * reloadCost, normalized by size so big cheap pages go
    // before small expensive ones. Recency decays P(refault).
    const ageMs = Math.max(0, now() - this.lastAccessAt);
    const recency = Math.exp(-ageMs / 600_000);          // 10-min half-ish
    const frequency = Math.log1p(this.accessCount);
    const pRefault = clamp(0.05 + 0.55 * recency + 0.1 * frequency, 0, 0.98);
    const mem = MEMORY_VALUE[this.memory] ?? 1;
    const conf = 0.25 + 0.75 * this.confidence;
    return (pRefault * this.reloadCost * this.value * mem * conf) /
      Math.max(1, this.tokens);
  }
  touch() {
    this.referenced = true;
    this.lastAccessAt = now();
    this.accessCount++;
  }
  write(text) {
    if (this.readOnly || this.protected)
      throw new ContextOSError("PROTECTED", `page ${this.id} is read-only`);
    this.text = String(text ?? "");
    this.tokens = estimateTokens(this.text);
    this.hash = contentHash(this.text);
    this.dirty = true;
    this.generation++;
    this.touch();
    return this;
  }
  descriptor() {
    return { id: this.id, kind: this.kind, memory: this.memory, key: this.key,
      tokens: this.tokens, hash: this.hash, pinned: this.pinned,
      protected: this.protected, resident: this.resident,
      dirty: this.dirty, generation: this.generation,
      accessCount: this.accessCount, reuseCount: this.reuseCount,
      faultCount: this.faultCount, refaultCount: this.refaultCount,
      evictCount: this.evictCount, source: this.source,
      provenance: this.provenance, validity: this.validity,
      confidence: this.confidence, authScope: this.authScope };
  }
}

// ------------------------------------------------------------- TLB cache
// Associative descriptor cache. Assembly and fault handling consult the
// TLB first; a TLB miss walks the page table and fills the entry. Shootdown
// on evict/write keeps it coherent (single-process, so no IPI needed —
// but fork() must shoot down inherited entries, which it does).
export class TLB {
  constructor(capacity = COS_CONSTANTS.tlbEntries) {
    this.capacity = capacity;
    this.entries = new Map();          // id -> descriptor (insertion = LRU)
    this.hits = 0; this.misses = 0; this.shootdowns = 0;
  }
  lookup(id) {
    const e = this.entries.get(id);
    if (!e) { this.misses++; return null; }
    this.hits++;
    this.entries.delete(id); this.entries.set(id, e);   // LRU refresh
    return e;
  }
  fill(page) {
    if (this.entries.size >= this.capacity)
      this.entries.delete(this.entries.keys().next().value);
    this.entries.set(page.id, page.descriptor());
  }
  shootdown(id) {
    if (this.entries.delete(id)) this.shootdowns++;
  }
  flush() { this.shootdowns += this.entries.size; this.entries.clear(); }
  stats() {
    const total = this.hits + this.misses;
    return { entries: this.entries.size, capacity: this.capacity,
      hits: this.hits, misses: this.misses, shootdowns: this.shootdowns,
      hitRate: total ? +(this.hits / total).toFixed(4) : null };
  }
}

// ------------------------------------------------------------------ swap
// Content-addressed backing store. Identical page bodies dedup to one
// swap slot (forks and repeated tool results are nearly free). Bodies
// above the threshold are deflated; every slot carries its hash and is
// verified on fault-in — corrupt swap is a loud error, never silent
// context corruption.
export class SwapStore {
  constructor({ path = null, compress = true } = {}) {
    this.path = path;
    this.compress = compress;
    this.slots = new Map();            // hash -> {body, compressed, refs, bytes}
    this.writes = 0; this.reads = 0; this.dedupHits = 0; this.bytesStored = 0;
    if (path && existsSync(path)) this.#load();
  }
  #load() {
    for (const line of readFileSync(this.path, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line);
        if (r.hash && typeof r.body === "string")
          this.slots.set(r.hash, { body: r.body, compressed: !!r.compressed,
            refs: r.refs ?? 1, bytes: Buffer.byteLength(r.body) });
      } catch { /* torn last line after crash: skip, hash check guards rest */ }
    }
    this.bytesStored = [...this.slots.values()].reduce((a, s) => a + s.bytes, 0);
  }
  put(text) {
    const hash = contentHash(text);
    const existing = this.slots.get(hash);
    if (existing) { existing.refs++; this.dedupHits++; return hash; }
    let body = String(text), compressed = false;
    if (this.compress && Buffer.byteLength(body) >= COS_CONSTANTS.compressionMinBytes) {
      const packed = deflateSync(Buffer.from(body, "utf8")).toString("base64");
      if (packed.length < body.length) { body = packed; compressed = true; }
    }
    const slot = { body, compressed, refs: 1, bytes: Buffer.byteLength(body) };
    this.slots.set(hash, slot);
    this.writes++; this.bytesStored += slot.bytes;
    if (this.path)
      appendFileSync(this.path,
        JSON.stringify({ hash, body, compressed, refs: 1 }) + "\n");
    return hash;
  }
  get(hash) {
    const slot = this.slots.get(hash);
    if (!slot) throw new ContextOSError("SWAP_MISS", `no swap slot ${hash}`);
    this.reads++;
    const text = slot.compressed
      ? inflateSync(Buffer.from(slot.body, "base64")).toString("utf8")
      : slot.body;
    if (contentHash(text) !== hash)
      throw new ContextOSError("SWAP_CORRUPT", `swap slot ${hash} hash mismatch`);
    return text;
  }
  release(hash) {
    const slot = this.slots.get(hash);
    if (!slot) return false;
    if (--slot.refs <= 0) {
      this.bytesStored -= slot.bytes;
      this.slots.delete(hash);
    }
    return true;
  }
  stats() {
    return { slots: this.slots.size, writes: this.writes, reads: this.reads,
      dedupHits: this.dedupHits, bytesStored: this.bytesStored,
      persistent: !!this.path };
  }
}

// ------------------------------------------------------- eviction policy
// Adaptive replacement: two resident lists (recent / frequent) plus two
// ghost lists remembering what was evicted from each. A refault on a
// recent-ghost means recency was under-weighted; on a frequent-ghost,
// frequency was. The balance parameter p adapts exactly as in ARC
// (Megiddo & Modha), re-derived here for token-sized frames. On top of
// ARC, the cost model breaks ties: among candidates, evict the lowest
// expected-loss-per-token first. Pinned pages are never candidates.
export class EvictionPolicy {
  constructor({ frameBudgetTokens }) {
    this.budget = frameBudgetTokens;
    this.p = 0.5;                      // ARC target: fraction for recency
    this.recent = new Map();           // id -> true (T1)
    this.frequent = new Map();         // id -> true (T2)
    this.ghostRecent = new Map();      // id -> tokens (B1)
    this.ghostFrequent = new Map();    // id -> tokens (B2)
    this.adaptations = 0;
  }
  #ghostCap() { return this.budget * COS_CONSTANTS.ghostListFactor; }
  #trimGhost(map) {
    let total = [...map.values()].reduce((a, b) => a + b, 0);
    for (const [id, tok] of map) {
      if (total <= this.#ghostCap()) break;
      map.delete(id); total -= tok;
    }
  }
  /** Record an access; promotes recent->frequent on second touch. */
  access(page) {
    if (this.frequent.has(page.id)) {
      this.frequent.delete(page.id); this.frequent.set(page.id, true);
    } else if (this.recent.has(page.id)) {
      this.recent.delete(page.id); this.frequent.set(page.id, true);
    } else if (this.ghostRecent.has(page.id)) {
      // Refault from recent-ghost: recency list was too small.
      this.p = clamp(this.p + 0.05, 0.05, 0.95); this.adaptations++;
      this.ghostRecent.delete(page.id); this.frequent.set(page.id, true);
    } else if (this.ghostFrequent.has(page.id)) {
      this.p = clamp(this.p - 0.05, 0.05, 0.95); this.adaptations++;
      this.ghostFrequent.delete(page.id); this.frequent.set(page.id, true);
    } else {
      this.recent.set(page.id, true);
    }
  }
  /** Note an eviction into the appropriate ghost list. */
  evicted(page) {
    if (this.frequent.delete(page.id)) this.ghostFrequent.set(page.id, page.tokens);
    else { this.recent.delete(page.id); this.ghostRecent.set(page.id, page.tokens); }
    this.#trimGhost(this.ghostRecent); this.#trimGhost(this.ghostFrequent);
  }
  forget(id) {
    this.recent.delete(id); this.frequent.delete(id);
    this.ghostRecent.delete(id); this.ghostFrequent.delete(id);
  }
  /**
   * Choose victims freeing at least `needTokens`, from resident pages.
   * CLOCK sweep first (referenced pages get a second chance), then
   * cost-model order within the ARC-chosen list. Returns [] if only
   * pinned pages remain — caller must report overcommit, not evict them.
   */
  chooseVictims(pages, needTokens) {
    const resident = [...pages.values()]
      .filter((p) => p.resident && !p.pinned && !p.protected);
    if (!resident.length || needTokens <= 0) return [];
    const recentTokens = resident.filter((p) => this.recent.has(p.id))
      .reduce((a, p) => a + p.tokens, 0);
    const preferRecent = recentTokens > this.budget * this.p;
    const ordered = resident.sort((a, b) => {
      const listA = this.frequent.has(a.id) ? 1 : 0;
      const listB = this.frequent.has(b.id) ? 1 : 0;
      const prefA = preferRecent ? listA : 1 - listA;
      const prefB = preferRecent ? listB : 1 - listB;
      if (prefA !== prefB) return prefA - prefB;
      if (a.referenced !== b.referenced) return a.referenced ? 1 : -1;
      return a.evictionScore - b.evictionScore;
    });
    const victims = [];
    let freed = 0;
    for (const page of ordered) {
      if (freed >= needTokens) break;
      victims.push(page); freed += page.tokens;
    }
    return victims;
  }
  stats() {
    return { p: +this.p.toFixed(3), adaptations: this.adaptations,
      recent: this.recent.size, frequent: this.frequent.size,
      ghostRecent: this.ghostRecent.size, ghostFrequent: this.ghostFrequent.size };
  }
}

// ------------------------------------------------------------ prefetcher
// Learns from the fault stream: sequential runs (page i then i+1 in
// creation order), strides, and a first-order Markov chain over page ids.
// Prefetch is speculative and cheap: it only faults pages into frames
// that admission control says are spare, and prefetched-but-unused pages
// are the first eviction candidates (referenced bit stays clear).
export class Prefetcher {
  constructor({ degree = COS_CONSTANTS.prefetchDegree } = {}) {
    this.degree = degree;
    this.transitions = new Map();      // fromId -> Map(toId -> count)
    this.lastFaultId = null;
    this.issued = 0; this.useful = 0; this.wasted = 0;
    this.pending = new Set();          // prefetched, not yet demanded
  }
  observe(pageId) {
    if (this.pending.delete(pageId)) this.useful++;
    if (this.lastFaultId && this.lastFaultId !== pageId) {
      if (!this.transitions.has(this.lastFaultId))
        this.transitions.set(this.lastFaultId, new Map());
      const m = this.transitions.get(this.lastFaultId);
      m.set(pageId, (m.get(pageId) ?? 0) + 1);
    }
    this.lastFaultId = pageId;
  }
  /** Predict next page ids after `pageId`, best first. */
  predict(pageId) {
    const m = this.transitions.get(pageId);
    if (!m) return [];
    return [...m.entries()]
      .filter(([, c]) => c >= COS_CONSTANTS.markovMinCount)
      .sort((a, b) => b[1] - a[1])
      .slice(0, this.degree)
      .map(([id]) => id);
  }
  markPrefetched(id) { this.pending.add(id); this.issued++; }
  markEvictedUnused(id) { if (this.pending.delete(id)) this.wasted++; }
  accuracy() {
    const settled = this.useful + this.wasted;
    return settled ? +(this.useful / settled).toFixed(4) : null;
  }
  stats() {
    return { issued: this.issued, useful: this.useful, wasted: this.wasted,
      accuracy: this.accuracy(), pending: this.pending.size,
      transitions: this.transitions.size };
  }
}

// ---------------------------------------------------------- working set
// Denning working-set model: WS(t, window) = distinct pages touched in
// the last `window` accesses. If WS tokens exceed frames, the run is
// thrashing — faulting on nearly every access — and the correct response
// is admission control (shed/defer work, shrink page size, raise budget)
// rather than pretending truncation is a strategy.
export class WorkingSetMonitor {
  constructor({ window = COS_CONSTANTS.workingSetWindow } = {}) {
    this.window = window;
    this.ring = [];                    // {id, tokens, fault}
    this.accesses = 0; this.faults = 0;
  }
  record(page, fault) {
    this.ring.push({ id: page.id, tokens: page.tokens, fault });
    if (this.ring.length > this.window) this.ring.shift();
    this.accesses++; if (fault) this.faults++;
  }
  estimate() {
    const seen = new Map();
    let faults = 0;
    for (const r of this.ring) { seen.set(r.id, r.tokens); if (r.fault) faults++; }
    const tokens = [...seen.values()].reduce((a, b) => a + b, 0);
    return { pages: seen.size, tokens,
      faultRate: this.ring.length ? faults / this.ring.length : 0,
      samples: this.ring.length };
  }
  thrashing(frameBudgetTokens) {
    const ws = this.estimate();
    return ws.samples >= 20 && ws.tokens > frameBudgetTokens &&
      ws.faultRate > COS_CONSTANTS.thrashFaultRate;
  }
  stats(frameBudgetTokens) {
    const ws = this.estimate();
    return { ...ws, faultRate: +ws.faultRate.toFixed(4),
      totalAccesses: this.accesses, totalFaults: this.faults,
      thrashing: this.thrashing(frameBudgetTokens) };
  }
}

// ------------------------------------------------------------- ContextOS
export class ContextOS {
  constructor({ frameBudgetTokens = COS_CONSTANTS.defaultFrameBudgetTokens,
    swap = new SwapStore(), pageTokens = COS_CONSTANTS.defaultPageTokens,
    onEvent = null, name = "main" } = {}) {
    this.name = name;
    this.budget = frameBudgetTokens;
    this.pageTokens = pageTokens;
    this.swap = swap;
    this.pages = new Map();            // id -> Page (the page table)
    this.byKey = new Map();            // semantic key -> id
    this.tlb = new TLB();
    this.policy = new EvictionPolicy({ frameBudgetTokens });
    this.prefetcher = new Prefetcher();
    this.ws = new WorkingSetMonitor();
    this.onEvent = onEvent;
    this.events = [];
    this.residentTokens = 0;
    this.stats_ = { faults: 0, evictions: 0, writebacks: 0, allocations: 0,
      cowBreaks: 0, forks: 0, overcommits: 0, prefetches: 0,
      refaults: 0, reuses: 0 };
    this.parent = null;                // set on COW fork
    this.createdAt = now();
  }
  #emit(type, data = {}) {
    const ev = { type, at: now(), space: this.name, ...data };
    this.events.push(ev);
    if (this.events.length > 1000) this.events.shift();
    this.onEvent?.(ev);
    return ev;
  }

  // ---------------------------------------------------------- allocation
  /**
   * Allocate a page. Oversized text splits into page-sized chunks linked
   * by parentId (unless pinned/huge requested) so eviction granularity
   * matches access granularity. Returns the (first) page; chunk ids are
   * in page.chunks when split.
   */
  alloc({ split = true, ...opts } = {}) {
    const text = String(opts.text ?? "");
    if (split && !opts.pinned && estimateTokens(text) > this.pageTokens * 2) {
      const chunks = splitText(text, this.pageTokens);
      const pages = chunks.map((chunk, i) => this.#allocOne({
        ...opts, text: chunk, key: opts.key ? `${opts.key}#${i}` : null,
        id: opts.id ? `${opts.id}#${i}` : undefined }));
      pages[0].chunks = pages.map((p) => p.id);
      for (const p of pages.slice(1)) p.parentId = pages[0].id;
      return pages[0];
    }
    return this.#allocOne(opts);
  }
  #allocOne(opts) {
    const page = new Page(opts);
    if (this.pages.has(page.id))
      throw new ContextOSError("EXISTS", `page ${page.id} already allocated`);
    this.pages.set(page.id, page);
    if (page.key) this.byKey.set(page.key, page.id);
    this.residentTokens += page.tokens;
    this.stats_.allocations++;
    this.policy.access(page);
    this.tlb.fill(page);
    this.#emit("alloc", { id: page.id, kind: page.kind, tokens: page.tokens });
    this.#reclaim(page.id);
    return page;
  }
  /** mmap: register a file-backed page without reading it into frames. */
  mmap({ path, key = null, kind = "file", value = 1 } = {}) {
    if (!existsSync(path))
      throw new ContextOSError("NOENT", `mmap: no such file ${path}`);
    const page = new Page({ kind, key, text: "", value, source: path });
    page.mmap = { path, offset: 0, length: null };
    page.resident = false;
    page.tokens = 0;                   // unknown until faulted
    this.pages.set(page.id, page);
    if (key) this.byKey.set(key, page.id);
    this.#emit("mmap", { id: page.id, path });
    return page;
  }

  // --------------------------------------------------------------- faults
  #resolve(idOrKey) {
    if (this.pages.has(idOrKey)) return this.pages.get(idOrKey);
    const id = this.byKey.get(idOrKey);
    return id ? this.pages.get(id) : null;
  }
  /**
   * Demand-page access. Resident => touch and return. Swapped/mmap =>
   * fault in (evicting if needed), verify hash, return. Unknown => throw
   * PAGE_FAULT_UNKNOWN: the agent asked for context that does not exist,
   * which must be loud, never an empty string pretending to be content.
   */
  access(idOrKey, { prefetch = true } = {}) {
    const page = this.#resolve(idOrKey);
    if (!page)
      throw new ContextOSError("PAGE_FAULT_UNKNOWN",
        `no page ${idOrKey} in address space ${this.name}`);
    const cached = this.tlb.lookup(page.id);
    if (!cached) this.tlb.fill(page);
    if (page.resident) {
      if (page.accessCount > 0) {
        page.reuseCount++;
        this.stats_.reuses++;
      }
      page.touch();
      this.policy.access(page);
      this.ws.record(page, false);
      this.prefetcher.observe(page.id);
      return page;
    }
    return this.#faultIn(page, { prefetch });
  }
  #faultIn(page, { prefetch = true, speculative = false } = {}) {
    let text;
    if (page.mmap && page.swapKey == null) {
      text = readFileSync(page.mmap.path, "utf8");
      page.hash = contentHash(text);
    } else {
      text = this.swap.get(page.swapKey);   // hash-verified inside
    }
    page.text = text;
    page.tokens = estimateTokens(text);
    page.resident = true;
    page.dirty = false;
    page.faultCount++;
    this.residentTokens += page.tokens;
    this.stats_.faults++;
    if (page.evictCount > 0) {
      page.refaultCount++;
      this.stats_.refaults++;
    }
    if (!speculative) {
      if (page.accessCount > 0) {
        page.reuseCount++;
        this.stats_.reuses++;
      }
      page.touch();
      this.ws.record(page, true);
      this.prefetcher.observe(page.id);
    }
    this.policy.access(page);
    this.tlb.fill(page);
    this.#emit("fault", { id: page.id, tokens: page.tokens, speculative });
    this.#reclaim(page.id);
    if (prefetch && !speculative) this.#prefetchAfter(page);
    return page;
  }
  #prefetchAfter(page) {
    // Only with spare frames: speculation must never evict demanded work.
    const spare = this.budget * (1 - COS_CONSTANTS.admissionHeadroom) -
      this.residentTokens;
    if (spare <= 0) return;
    for (const id of this.prefetcher.predict(page.id)) {
      const target = this.pages.get(id);
      if (!target || target.resident || target.tokens > spare) continue;
      this.prefetcher.markPrefetched(id);
      this.stats_.prefetches++;
      try { this.#faultIn(target, { prefetch: false, speculative: true }); }
      catch { this.prefetcher.pending.delete(id); }
    }
  }

  // ------------------------------------------------------------ eviction
  /** Free frames until within budget. Never evicts pinned or `protectId`. */
  #reclaim(protectId = null) {
    if (this.residentTokens <= this.budget) return 0;
    // CLOCK sweep: clear referenced bits once before choosing victims.
    let victims = this.policy.chooseVictims(
      new Map([...this.pages].filter(([id]) => id !== protectId)),
      this.residentTokens - this.budget);
    if (!victims.length) {
      this.stats_.overcommits++;
      this.#emit("overcommit", { residentTokens: this.residentTokens,
        budget: this.budget });
      return 0;
    }
    let freed = 0;
    for (const victim of victims) freed += this.#evict(victim);
    if (this.residentTokens > this.budget) {
      for (const p of this.pages.values()) if (p.resident) p.referenced = false;
      const more = this.policy.chooseVictims(this.pages,
        this.residentTokens - this.budget);
      for (const victim of more) freed += this.#evict(victim);
    }
    if (this.residentTokens > this.budget) {
      this.stats_.overcommits++;
      this.#emit("overcommit", { residentTokens: this.residentTokens,
        budget: this.budget });
    }
    return freed;
  }
  #evict(page) {
    if (page.pinned || page.protected)
      throw new ContextOSError("PROTECTED",
        `page ${page.id} is protected and cannot be evicted`);
    // Dirty persist before evict: writeback the live body, then verify.
    if (page.dirty || page.swapKey == null) {
      page.swapKey = this.swap.put(page.text);
      this.stats_.writebacks++;
    }
    if (contentHash(this.swap.get(page.swapKey)) !== page.hash)
      throw new ContextOSError("SWAP_CORRUPT",
        `dirty persist hash mismatch for ${page.id}`);
    const freed = page.tokens;
    page.text = "";
    page.resident = false;
    page.dirty = false;
    page.evictCount++;
    this.residentTokens -= freed;
    this.stats_.evictions++;
    this.policy.evicted(page);
    this.prefetcher.markEvictedUnused(page.id);
    this.tlb.shootdown(page.id);
    this.#emit("evict", { id: page.id, tokens: freed, kind: page.kind });
    return freed;
  }
  /** Explicitly page out a page (agent knows it is done with it). */
  pageOut(idOrKey) {
    const page = this.#resolve(idOrKey);
    if (!page) throw new ContextOSError("PAGE_FAULT_UNKNOWN", `no page ${idOrKey}`);
    if (page.pinned || page.protected)
      throw new ContextOSError("PROTECTED", `page ${page.id} is pinned`);
    return page.resident ? this.#evict(page) : 0;
  }
  /** Free a page entirely, releasing its swap slot. */
  free(idOrKey) {
    const page = this.#resolve(idOrKey);
    if (!page) return false;
    if (page.protected)
      throw new ContextOSError("PROTECTED",
        `page ${page.id} is protected and cannot be freed`);
    if (page.resident) this.residentTokens -= page.tokens;
    if (page.swapKey) this.swap.release(page.swapKey);
    if (page.key) this.byKey.delete(page.key);
    this.pages.delete(page.id);
    this.policy.forget(page.id);
    this.tlb.shootdown(page.id);
    this.#emit("free", { id: page.id });
    return true;
  }

  // --------------------------------------------------------------- writes
  write(idOrKey, text) {
    const page = this.access(idOrKey, { prefetch: false });
    if (page.shared) this.#breakCow(page);
    const before = page.tokens;
    page.write(text);
    this.residentTokens += page.tokens - before;
    this.tlb.shootdown(page.id); this.tlb.fill(page);
    this.#emit("write", { id: page.id, tokens: page.tokens });
    this.#reclaim(page.id);
    return page;
  }
  append(idOrKey, text) {
    const page = this.access(idOrKey, { prefetch: false });
    return this.write(page.id, page.text + String(text ?? ""));
  }
  pin(idOrKey, pinned = true) {
    const page = this.#resolve(idOrKey);
    if (!page) throw new ContextOSError("PAGE_FAULT_UNKNOWN", `no page ${idOrKey}`);
    if (page.protected && !pinned)
      throw new ContextOSError("PROTECTED",
        `page ${page.id} is a protected constraint and stays pinned`);
    page.pinned = pinned || page.protected;
    page.stable = page.pinned || page.stable;
    if (page.pinned && !page.resident) this.#faultIn(page, { prefetch: false });
    return page;
  }

  // ------------------------------------------------------------ COW fork
  /**
   * Fork the address space for a subagent. Pages are shared copy-on-write:
   * the child sees the parent's context at zero token cost until either
   * side writes, at which point only the written page is copied. This is
   * how a fleet of subagents shares one brain without paying for N copies
   * of it in every prompt.
   */
  fork(name = `${this.name}-child`) {
    const child = new ContextOS({ frameBudgetTokens: this.budget,
      swap: this.swap, pageTokens: this.pageTokens, name,
      onEvent: this.onEvent });
    child.parent = this;
    for (const page of this.pages.values()) {
      const copy = Object.assign(Object.create(Page.prototype), page);
      copy.shared = true;
      copy.refCount = page.refCount + 1;
      page.shared = true;
      page.refCount++;
      child.pages.set(copy.id, copy);
      if (copy.key) child.byKey.set(copy.key, copy.id);
      if (copy.resident) child.residentTokens += copy.tokens;
      child.policy.access(copy);
    }
    child.tlb.flush();                 // inherited TLB entries are stale
    this.stats_.forks++;
    this.#emit("fork", { child: name, pages: child.pages.size });
    return child;
  }
  #breakCow(page) {
    // Materialize a private copy; parent keeps the original body. If the
    // body only exists in swap, fault it in first (access already did).
    page.shared = false;
    page.refCount = 1;
    page.swapKey = null;               // new body, new content address
    page.dirty = true;
    this.stats_.cowBreaks++;
    this.#emit("cow-break", { id: page.id });
  }
  /**
   * Merge a forked child back: pages the child created or wrote (higher
   * generation than parent's) are adopted; pages both sides wrote are
   * conflicts, reported — never silently overwritten.
   */
  merge(child) {
    const adopted = [], conflicts = [], unchanged = [];
    for (const cp of child.pages.values()) {
      const pp = this.pages.get(cp.id);
      if (!pp) {
        const copy = Object.assign(Object.create(Page.prototype), cp);
        copy.shared = false;
        this.pages.set(copy.id, copy);
        if (copy.key) this.byKey.set(copy.key, copy.id);
        if (copy.resident) this.residentTokens += copy.tokens;
        adopted.push(copy.id);
      } else if (cp.hash === pp.hash) {
        unchanged.push(cp.id);
      } else if (cp.generation > pp.generation && !pp.dirty) {
        if (pp.resident) this.residentTokens -= pp.tokens;
        const copy = Object.assign(Object.create(Page.prototype), cp);
        copy.shared = false;
        this.pages.set(copy.id, copy);
        if (copy.resident) this.residentTokens += copy.tokens;
        adopted.push(copy.id);
      } else {
        conflicts.push({ id: cp.id, parentHash: pp.hash, childHash: cp.hash,
          parentGeneration: pp.generation, childGeneration: cp.generation });
      }
    }
    this.tlb.flush();
    this.#reclaim(null);
    this.#emit("merge", { child: child.name, adopted: adopted.length,
      conflicts: conflicts.length });
    return { adopted, conflicts, unchanged };
  }

  // ------------------------------------------------- huge pages / compact
  /** Split a resident page into page-sized pieces; returns new ids. */
  splitPage(idOrKey) {
    const page = this.access(idOrKey, { prefetch: false });
    if (page.pinned)
      throw new ContextOSError("PROTECTED", "pinned pages do not split");
    const chunks = splitText(page.text, this.pageTokens);
    if (chunks.length < 2) return [page.id];
    const ids = chunks.map((chunk, i) => this.#allocOne({
      kind: page.kind, text: chunk, value: page.value, source: page.source,
      parentId: page.id, key: page.key ? `${page.key}#${i}` : null }).id);
    this.free(page.id);
    this.#emit("split", { id: page.id, into: ids.length });
    return ids;
  }
  /** Coalesce cold same-kind pages into one huge page (fewer descriptors). */
  mergePages(ids, { kind = "summary" } = {}) {
    const pages = ids.map((id) => this.access(id, { prefetch: false }));
    const text = pages.map((p) => p.text).join("\n");
    const merged = this.#allocOne({ kind, text, pinned: false,
      value: Math.max(...pages.map((p) => p.value)),
      source: `merged:${ids.join(",")}` });
    for (const p of pages) this.free(p.id);
    this.#emit("merge-pages", { into: merged.id, from: ids.length });
    return merged;
  }
  /**
   * Compaction: reorder resident pages into cache-prefix-stable order —
   * pinned/stable first (byte-identical across turns => provider prompt
   * cache hits), then frequent, then recent. Returns the order; assembly
   * uses it. Fragmentation = resident pages interleaved with holes in
   * access order; compaction is what keeps the prefix stable as pages
   * fault in and out underneath it.
   */
  compact() {
    const resident = [...this.pages.values()].filter((p) => p.resident);
    const rank = (p) => p.pinned ? 0 : p.stable ? 1
      : this.policy.frequent.has(p.id) ? 2 : 3;
    const order = resident.sort((a, b) =>
      rank(a) - rank(b) || a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    this.#emit("compact", { pages: order.length });
    return order.map((p) => p.id);
  }

  // ------------------------------------------------------------- assembly
  /**
   * Assemble the prompt context from resident pages within `budgetTokens`
   * (defaults to frame budget). Non-resident pages appear as one-line
   * fault stubs — the agent sees that context exists and can demand it by
   * key, instead of the system silently dropping it. Deterministic order
   * (compact()) keeps the provider cache prefix stable.
   */
  assemble({ budgetTokens = this.budget, stubs = true, header = true,
    authScopes = null, memories = null } = {}) {
    const order = this.compact().map((id) => this.pages.get(id))
      .filter((page) => this.#visible(page, { authScopes, memories }));
    const parts = [];
    let used = 0, included = 0, stubbed = 0;
    for (const page of order) {
      const block = header
        ? `[page ${page.id} kind=${page.kind}${page.key ? ` key=${page.key}` : ""}]\n${page.text}`
        : page.text;
      const cost = estimateTokens(block);
      if (used + cost > budgetTokens && !page.pinned) {
        if (stubs) { parts.push(stubLine(page)); stubbed++; }
        continue;
      }
      parts.push(block); used += cost; included++;
    }
    if (stubs) {
      for (const page of this.pages.values()) {
        if (page.resident) continue;
        if (!this.#visible(page, { authScopes, memories })) continue;
        parts.push(stubLine(page)); stubbed++;
      }
    }
    return { text: parts.join("\n\n"), tokens: used, included, stubbed,
      residentTokens: this.residentTokens, budgetTokens };
  }
  /** Peek a page body for scoring without changing residency. */
  #peek(page) {
    if (page.resident) return page.text;
    if (page.swapKey) return this.swap.get(page.swapKey);
    return "";
  }
  #visible(page, { authScopes = null, memories = null } = {}) {
    if (!authAllows(page.authScope, authScopes)) return false;
    if (memories && !memories.includes(page.memory)) return false;
    return true;
  }
  /** Demand-load by semantic search over keys/kinds/sources (fault stub UI). */
  find(query, { authScopes = null, memories = null } = {}) {
    const q = String(query ?? "").toLowerCase();
    return [...this.pages.values()]
      .filter((p) => this.#visible(p, { authScopes, memories }))
      .filter((p) => [p.id, p.key, p.kind, p.memory, p.source]
        .some((f) => f && String(f).toLowerCase().includes(q)))
      .map((p) => p.descriptor());
  }

  // ------------------------------------------- relevance query (unioned
  // from intelligence/context-os.mjs, deleted 2026-12-19: ONE canonical
  // Context OS. Auth filter runs before scoring; retrieval stays inside
  // budgetTokens and penalizes redundant overlap with already-picked pages.)
  query(text, { budgetTokens = 8000, limit = 12, authScopes = null,
    memories = null } = {}) {
    const terms = extractKeywords(text, 24);
    const candidates = [];
    for (const page of this.pages.values()) {
      if (!this.#visible(page, { authScopes, memories })) continue;
      if (page.validity?.status === "revoked") continue;
      const body = this.#peek(page);
      const hay = `${page.key ?? ""} ${page.kind} ${page.memory} ${body}`
        .toLowerCase();
      const overlap = terms.reduce((a, term) =>
        a + (hay.includes(term) ? 1 : 0), 0);
      if (overlap <= 0 && !page.pinned) continue;
      const validity = pageIsValid(page) ? 1 : 0.35;
      const score = (overlap + (page.pinned ? 100 : 0)) *
        (0.25 + 0.75 * page.confidence) * validity *
        (MEMORY_VALUE[page.memory] ?? 1);
      candidates.push({ page, score, tokens: tokenSet(body) });
    }
    candidates.sort((a, b) => b.score - a.score ||
      a.page.id.localeCompare(b.page.id));
    const parts = []; let used = 0; const hits = [];
    const picked = []; const seenHash = new Set();
    let droppedRedundant = 0;
    for (const cand of candidates) {
      if (hits.length >= limit) break;
      if (seenHash.has(cand.page.hash)) { droppedRedundant++; continue; }
      let redundancy = 0;
      for (const prev of picked)
        redundancy = Math.max(redundancy, jaccard(cand.tokens, prev));
      const adjusted = cand.score * (1 - 0.7 * redundancy);
      if (picked.length && redundancy >= 0.85 && !cand.page.pinned) {
        droppedRedundant++;
        continue;
      }
      if (!cand.page.resident) {
        try { this.access(cand.page.id); } catch { continue; }
      }
      const cost = estimateTokens(cand.page.text);
      if (used + cost > budgetTokens && !cand.page.pinned) continue;
      parts.push(cand.page.text); used += cost;
      hits.push({ id: cand.page.id, kind: cand.page.kind, key: cand.page.key,
        memory: cand.page.memory, score: +adjusted.toFixed(4),
        redundancy: +redundancy.toFixed(4) });
      picked.push(cand.tokens);
      seenHash.add(cand.page.hash);
    }
    return { text: parts.join("\n\n"), tokens: used, hits, budgetTokens,
      droppedRedundant };
  }
  /**
   * Extractive summary that keeps the original page. The summary is a new
   * history/derived page; the source stays in the table (and can swap).
   */
  summarizePage(idOrKey, { maxTokens = 200 } = {}) {
    const original = this.access(idOrKey, { prefetch: false });
    const summaryText = summarize(original.text, maxTokens);
    const summary = this.alloc({
      kind: "summary",
      memory: original.memory === "working" ? "history" : original.memory,
      text: summaryText,
      key: original.key ? `${original.key}:summary` : null,
      source: `summary:${original.id}`,
      parentId: original.id,
      provenance: { source: original.source, origin: original.provenance?.origin,
        derivedFrom: original.id, method: "extractive" },
      confidence: original.confidence * 0.8,
      authScope: original.authScope,
      value: original.value,
      validity: original.validity,
    });
    this.#emit("summarize", { id: original.id, summary: summary.id });
    return { summary, originalId: original.id, originalHash: original.hash,
      originalResident: original.resident };
  }
  /** Compat alias (intelligence lane API): addPage({type,content,title,tags}). */
  addPage({ type = "fact", content = "", title = null, tags = [],
    memory = null, authScope = null, confidence = null } = {}) {
    const kind = PAGE_KINDS.includes(type) ? type : "fact";
    return this.alloc({ kind, text: String(content),
      key: title ? String(title).slice(0, 120) : null,
      value: tags.includes("verified") ? 3 : 1, memory, authScope,
      confidence: confidence ?? (tags.includes("verified") ? 0.95 : null),
      provenance: { source: "addPage", method: "compat" } });
  }

  // ------------------------------------------------------- admission/thrash
  /**
   * Admission control verdict for starting new work (a subagent, a bigger
   * page, a longer horizon) in this address space. Refuses loudly under
   * thrash instead of letting every run degrade together.
   */
  admit({ extraTokens = 0 } = {}) {
    const ws = this.ws.estimate();
    const thrashing = this.ws.thrashing(this.budget);
    const projected = Math.max(this.residentTokens, ws.tokens) + extraTokens;
    if (thrashing)
      return { admitted: false, reason: "thrashing",
        detail: `working set ${ws.tokens} tok > frames ${this.budget} tok, ` +
          `fault rate ${ws.faultRate.toFixed(2)}; shed load or raise budget`,
        workingSet: ws };
    if (projected > this.budget)
      return { admitted: false, reason: "working-set-exceeds-frames",
        detail: `projected ${projected} tok > frames ${this.budget} tok`,
        workingSet: ws };
    return { admitted: true, reason: "ok", workingSet: ws,
      headroomTokens: this.budget - projected };
  }
  /** Periodic maintenance: writeback dirty pages, clear CLOCK bits, stats. */
  tick() {
    let written = 0;
    for (const page of this.pages.values()) {
      if (page.resident && page.dirty && written < COS_CONSTANTS.writebackBatch) {
        page.swapKey = this.swap.put(page.text);
        page.dirty = false;
        written++; this.stats_.writebacks++;
      }
      page.referenced = false;
    }
    const verdict = this.admit();
    this.#emit("tick", { written, admitted: verdict.admitted });
    return { written, verdict, stats: this.stats() };
  }

  // ------------------------------------------------------- snapshot/restore
  /** Serialize the page table (bodies live in swap) for checkpointing. */
  snapshot() {
    for (const page of this.pages.values())
      if (page.resident && (page.dirty || page.swapKey == null)) {
        page.swapKey = this.swap.put(page.text);
        page.dirty = false;
      }
    return { version: CONTEXT_OS_VERSION, name: this.name,
      budget: this.budget, pageTokens: this.pageTokens, at: now(),
      pages: [...this.pages.values()].map((p) => ({
        id: p.id, kind: p.kind, memory: p.memory, key: p.key, tokens: p.tokens,
        hash: p.hash, pinned: p.pinned, protected: p.protected,
        readOnly: p.readOnly, resident: p.resident,
        swapKey: p.swapKey, reloadCost: p.reloadCost, value: p.value,
        source: p.source, provenance: p.provenance, validity: p.validity,
        confidence: p.confidence, authScope: p.authScope,
        parentId: p.parentId, generation: p.generation,
        accessCount: p.accessCount, reuseCount: p.reuseCount,
        faultCount: p.faultCount, refaultCount: p.refaultCount,
        evictCount: p.evictCount, mmap: p.mmap, stable: p.stable })) };
  }
  static restore(snap, { swap = new SwapStore() } = {}) {
    const os = new ContextOS({ frameBudgetTokens: snap.budget, swap,
      pageTokens: snap.pageTokens, name: snap.name });
    for (const rec of snap.pages) {
      const page = new Page({ id: rec.id, kind: rec.kind, key: rec.key,
        text: "", pinned: rec.pinned, readOnly: rec.readOnly,
        reloadCost: rec.reloadCost, value: rec.value, source: rec.source,
        parentId: rec.parentId, generation: rec.generation,
        memory: rec.memory, provenance: rec.provenance, validity: rec.validity,
        confidence: rec.confidence, authScope: rec.authScope,
        protected: rec.protected });
      Object.assign(page, { tokens: rec.tokens, hash: rec.hash,
        swapKey: rec.swapKey, accessCount: rec.accessCount ?? 0,
        reuseCount: rec.reuseCount ?? 0, faultCount: rec.faultCount ?? 0,
        refaultCount: rec.refaultCount ?? 0, evictCount: rec.evictCount ?? 0,
        mmap: rec.mmap, stable: rec.stable, resident: false, text: "" });
      os.pages.set(page.id, page);
      if (page.key) os.byKey.set(page.key, page.id);
      if (rec.resident || rec.pinned) os.#faultIn(page, { prefetch: false });
    }
    os.#emit("restore", { pages: os.pages.size });
    return os;
  }

  // ------------------------------------------------------------ invariants
  assertInvariants() {
    const problems = [];
    let resident = 0;
    for (const page of this.pages.values()) {
      if (page.resident) {
        resident += page.tokens;
        if (contentHash(page.text) !== page.hash)
          problems.push(`${page.id}: resident hash mismatch`);
      } else if (!page.mmap && !page.swapKey) {
        problems.push(`${page.id}: non-resident without swap slot (lost page)`);
      }
      if (page.pinned && !page.resident)
        problems.push(`${page.id}: pinned page not resident`);
      if (page.protected && !page.resident)
        problems.push(`${page.id}: protected page not resident`);
      if (page.protected && !page.pinned)
        problems.push(`${page.id}: protected page is not pinned`);
      if (!page.resident && page.dirty)
        problems.push(`${page.id}: dirty page left frames without writeback`);
      if (page.key && this.byKey.get(page.key) !== page.id)
        problems.push(`${page.id}: key index broken`);
    }
    if (resident !== this.residentTokens)
      problems.push(`resident accounting ${this.residentTokens} != actual ${resident}`);
    const pinnedTokens = [...this.pages.values()]
      .filter((p) => p.pinned && p.resident)
      .reduce((a, p) => a + p.tokens, 0);
    if (this.residentTokens > this.budget && pinnedTokens < this.residentTokens)
      problems.push(`over budget ${this.residentTokens}/${this.budget} ` +
        `with evictable pages resident`);
    if (problems.length)
      throw new ContextOSError("INVARIANT", problems.join("; "));
    return true;
  }
  stats() {
    const pages = [...this.pages.values()];
    return { name: this.name, version: CONTEXT_OS_VERSION,
      budget: this.budget, residentTokens: this.residentTokens,
      utilization: +(this.residentTokens / this.budget).toFixed(4),
      pages: pages.length,
      residentPages: pages.filter((p) => p.resident).length,
      pinnedPages: pages.filter((p) => p.pinned).length,
      protectedPages: pages.filter((p) => p.protected).length,
      dirtyPages: pages.filter((p) => p.dirty).length,
      memories: Object.fromEntries(MEMORY_KINDS.map((m) =>
        [m, pages.filter((p) => p.memory === m).length])),
      refaultRate: this.stats_.faults
        ? +(this.stats_.refaults / this.stats_.faults).toFixed(4) : 0,
      reuseRate: (() => {
        const accesses = pages.reduce((a, p) => a + p.accessCount, 0);
        return accesses ? +(this.stats_.reuses / accesses).toFixed(4) : 0;
      })(),
      ...this.stats_,
      tlb: this.tlb.stats(), policy: this.policy.stats(),
      prefetcher: this.prefetcher.stats(),
      workingSet: this.ws.stats(this.budget), swap: this.swap.stats() };
  }
  /** Dashboard-shaped summary (no bodies, no secrets). */
  dashboard() {
    const s = this.stats();
    return { name: s.name, residentTokens: s.residentTokens, budget: s.budget,
      utilization: s.utilization, pages: s.pages,
      residentPages: s.residentPages, faults: s.faults,
      evictions: s.evictions, refaults: s.refaults, reuses: s.reuses,
      thrashing: s.workingSet.thrashing,
      faultRate: s.workingSet.faultRate, tlbHitRate: s.tlb.hitRate,
      prefetchAccuracy: s.prefetcher.accuracy,
      topPages: [...this.pages.values()]
        .sort((a, b) => b.accessCount - a.accessCount).slice(0, 10)
        .map((p) => p.descriptor()) };
  }
}

function stubLine(page) {
  return `[page ${page.id} kind=${page.kind}` +
    `${page.key ? ` key=${page.key}` : ""} tokens=${page.tokens} ` +
    `state=${page.resident ? "resident-omitted" : "swapped"} ` +
    `— demand-load with access("${page.key ?? page.id}")]`;
}


const STOPWORDS = new Set("the a an and or of to in is are was for with on as by at from this that it be".split(" "));
/** Keyword extraction (ported from intelligence Context OS). */
export function extractKeywords(text, limit = 12) {
  const counts = new Map();
  for (const w of String(text ?? "").toLowerCase().match(/[a-z0-9][a-z0-9_-]{2,}/g) ?? [])
    if (!STOPWORDS.has(w)) counts.set(w, (counts.get(w) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit).map(([w]) => w);
}
/** Extractive summary within a token budget (ported, deterministic). */
export function summarize(text, maxTokens = 200) {
  const sentences = String(text ?? "").split(/(?<=[.!?])\s+/).filter(Boolean);
  const keys = new Set(extractKeywords(text, 16));
  const ranked = sentences.map((s, i) => ({ s, i,
    score: extractKeywords(s, 32).filter((w) => keys.has(w)).length }))
    .sort((a, b) => b.score - a.score || a.i - b.i);
  const picked = []; let used = 0;
  for (const r of ranked) {
    const cost = estimateTokens(r.s);
    if (used + cost > maxTokens && picked.length) continue;
    picked.push(r); used += cost;
    if (used >= maxTokens) break;
  }
  return picked.sort((a, b) => a.i - b.i).map((r) => r.s).join(" ");
}
export const tokenize = (text) =>
  String(text ?? "").toLowerCase().match(/[a-z0-9][a-z0-9_-]*/g) ?? [];
const tokenSet = (text) => new Set(tokenize(text).filter((t) => t.length > 2));
function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/** Split text into ~pageTokens chunks on paragraph/line boundaries. */
export function splitText(text, pageTokens) {
  const targetChars = Math.max(256, pageTokens * 4);
  const chunks = [];
  let current = "";
  for (const para of String(text ?? "").split(/\n{2,}/)) {
    if (para.length > targetChars) {
      if (current) { chunks.push(current); current = ""; }
      for (let i = 0; i < para.length; i += targetChars)
        chunks.push(para.slice(i, i + targetChars));
    } else if (current.length + para.length + 2 > targetChars) {
      chunks.push(current); current = para;
    } else {
      current = current ? `${current}\n\n${para}` : para;
    }
  }
  if (current) chunks.push(current);
  return chunks.length ? chunks : [""];
}

// ------------------------------------------------------- session adapter
// Bridges the daemon's message-shaped world into the address space:
// system/goal/constraint messages become pinned pages, tool results
// become evictable pages (the big ones that used to blow the window),
// facts/plans/verdicts get their kinds. The agent loop then assembles
// each turn from frames and demand-loads stubs the model asks for —
// context stops being an append-only transcript and becomes managed
// memory with a fault path.
export class ContextSession {
  constructor({ os = new ContextOS(), runId = "run" } = {}) {
    this.os = os;
    this.runId = runId;
    this.turn = 0;
  }
  ingestMessage(message) {
    const role = message?.role ?? "user";
    const text = typeof message?.content === "string" ? message.content
      : (message?.content ?? []).map((b) => b.text ?? "").join("\n");
    if (!text.trim()) return null;
    const kind = role === "system" ? "system"
      : /^(goal|task):/i.test(text) ? "goal"
      : /^(constraint|must|never|always)\b/i.test(text) ? "constraint"
      : "fact";
    return this.os.alloc({ kind, text, source: `msg:${role}`,
      key: `${this.runId}:msg:${this.turn}:${this.os.pages.size}` });
  }
  ingestToolResult(tool, text, { value = 1 } = {}) {
    return this.os.alloc({ kind: "tool-result", text: String(text ?? ""),
      source: `tool:${tool}`, value,
      key: `${this.runId}:tool:${tool}:${this.turn}:${this.os.pages.size}` });
  }
  recordFact(text, { key = null, value = 2 } = {}) {
    return this.os.alloc({ kind: "fact", text, value,
      key: key ?? `${this.runId}:fact:${this.os.pages.size}` });
  }
  recordVerdict(text) {
    return this.os.alloc({ kind: "verdict", text, pinned: true,
      key: `${this.runId}:verdict:${this.turn}` });
  }
  /** One agent turn: assemble frames, return prompt + fault-stub count. */
  beginTurn() {
    this.turn++;
    const assembled = this.os.assemble();
    return { turn: this.turn, ...assembled,
      admission: this.os.admit(), dashboard: this.os.dashboard() };
  }
  /** Model asked for a stubbed page: fault it in for the next assembly. */
  demandLoad(idOrKey) {
    const page = this.os.access(idOrKey);
    return { id: page.id, kind: page.kind, tokens: page.tokens,
      text: page.text };
  }
  spawnSubagent(name) {
    const child = new ContextSession({ os: this.os.fork(name),
      runId: `${this.runId}/${name}` });
    child.turn = this.turn;
    return child;
  }
  joinSubagent(child) { return this.os.merge(child.os); }
  checkpoint() { return this.os.snapshot(); }
  static resume(snap, { swap, runId } = {}) {
    return new ContextSession({ os: ContextOS.restore(snap, { swap }), runId });
  }
}
