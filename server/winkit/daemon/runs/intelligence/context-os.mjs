// Context Operating System — virtual memory for LLM context.
//
// An LLM context window is RAM: small, expensive, and thrashed by naive
// "stuff everything in" assembly. This module treats context the way an OS
// treats memory:
//
//   pages        typed units of context (constraint / evidence / plan /
//                code / conversation), each backed by a physical frame
//   page table   id -> page entry (tier, value, pin, lineage, access bits)
//   working set  the hot pages actually resident at full fidelity
//   demand paging  query() faults relevant pages in on relevance, the way a
//                CPU faults pages in on access — nothing is loaded "just
//                in case"
//   eviction     LRU + value-density + type weight; pinned and constraint
//                pages are protected and are never evicted, demoted, or
//                compressed
//   swap tiers   hot (full, resident) -> warm (summary resident, full in
//                swap) -> cold (stub resident, full in swap) -> compressed
//                (lossy summary only, full dropped, lineage retained)
//   copy-on-write forks  fork() branches the page table sharing frames;
//                the first write to a shared frame copies it, so branches
//                diverge without paying for a full copy up front
//   TLB          query-translation cache, invalidated by generation bump
//                on any mutation
//   governor     memory-pressure policy: above the high watermark, demote /
//                evict / compress coldest low-value pages down to the low
//                watermark, and report honest overcommit when only pinned
//                pages remain
//
// Everything is deterministic: a logical tick clock (no Date.now, no
// Math.random), a documented token estimator, FNV-1a content hashes, and
// total-order tie-breaking on every selection. Same operations in, same
// state out — which is what makes snapshot/restore and branch diffs exact.
//
// Pure JS ESM, no dependencies.

export const PAGE_TYPES = Object.freeze([
  "constraint",
  "evidence",
  "plan",
  "code",
  "conversation",
]);

export const TIERS = Object.freeze(["hot", "warm", "cold", "compressed"]);

// Per-page framing cost charged on top of title + content, modelling the
// delimiters / role markers a page costs when rendered into a prompt.
export const PAGE_OVERHEAD_TOKENS = 4;
// A cold page keeps only a stub resident: its title plus this fixed stub.
export const COLD_STUB_TOKENS = 8;

const TYPE_WEIGHT = Object.freeze({
  constraint: 100,
  plan: 6,
  evidence: 4,
  code: 3,
  conversation: 1,
});

const TYPE_DEFAULT_VALUE = Object.freeze({
  constraint: 10,
  plan: 7,
  evidence: 6,
  code: 5,
  conversation: 3,
});

const STOPWORDS = new Set(
  (
    "a an the and or but if then else of at by for with about into through " +
    "after over between out against during without before under around among " +
    "is are was were be been being have has had do does did will would shall " +
    "should can could may might must i you he she it we they this that these " +
    "those as to in on from not no yes so than too very just"
  ).split(" "),
);

export class ContextOSError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ContextOSError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new ContextOSError(code, message);
}

// ---------------------------------------------------------------------------
// Deterministic primitives: token accounting, hashing, tokenization.
// ---------------------------------------------------------------------------

/**
 * Deterministic token estimator. Alphanumeric runs cost ceil(len / 4)
 * (the usual ~4 chars/token), every punctuation/symbol code point costs 1,
 * whitespace is free. Pure and monotonic: appending text never lowers the
 * count. This is an accounting unit for budgeting, not a claim about any
 * specific provider tokenizer — the point is that every page, summary, and
 * stub is charged by the same ruler, so budgets and eviction math are exact
 * with respect to that ruler.
 */
export function estimateTokens(text) {
  if (typeof text !== "string" || text.length === 0) return 0;
  let total = 0;
  for (const match of text.matchAll(/[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu)) {
    const token = match[0];
    const first = token.codePointAt(0);
    const isWord =
      (first >= 48 && first <= 57) || // 0-9
      (first >= 65 && first <= 90) || // A-Z
      (first >= 97 && first <= 122) || // a-z
      first > 127; // non-ASCII letter/digit (word runs only reach here)
    if (isWord && /^[\p{L}\p{N}]+$/u.test(token)) {
      // CJK scripts carry roughly a token per character, not per 4 chars.
      total += /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(token)
        ? [...token].length
        : Math.max(1, Math.ceil([...token].length / 4));
    } else {
      total += 1;
    }
  }
  return total;
}

/** FNV-1a 32-bit hash, hex. Deterministic content identity for frames. */
export function hashContent(text) {
  let hash = 0x811c9dc5;
  const str = String(text ?? "");
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** Lowercase content terms: alphanumeric runs of length >= 2, no stopwords. */
export function tokenize(text) {
  if (typeof text !== "string") return [];
  const terms = [];
  for (const match of text.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)) {
    const term = match[0];
    if (term.length >= 2 && !STOPWORDS.has(term)) terms.push(term);
  }
  return terms;
}

function termFrequencies(text) {
  const freq = new Map();
  for (const term of tokenize(text)) freq.set(term, (freq.get(term) ?? 0) + 1);
  return freq;
}

/**
 * Top keywords of a text by frequency, ties broken alphabetically so the
 * result is a total order. Returns [{ term, count }].
 */
export function extractKeywords(text, limit = 12) {
  const freq = termFrequencies(text);
  return [...freq.entries()]
    .map(([term, count]) => ({ term, count }))
    .sort((a, b) => b.count - a.count || (a.term < b.term ? -1 : 1))
    .slice(0, Math.max(0, limit));
}

function splitSentences(text) {
  const parts = String(text)
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : [String(text).trim()].filter(Boolean);
}

function truncateToTokens(text, maxTokens) {
  if (estimateTokens(text) <= maxTokens) return text;
  const words = text.split(/\s+/).filter(Boolean);
  const kept = [];
  let used = 0;
  for (const word of words) {
    const cost = estimateTokens(word);
    if (used + cost > maxTokens && kept.length > 0) break;
    kept.push(word);
    used += cost;
    if (used >= maxTokens) break;
  }
  return kept.join(" ");
}

/**
 * Deterministic extractive summary: score sentences by keyword density
 * (global term frequency, length-normalized, small lead bonus), keep the
 * best sentences that fit the token budget, emit them in original order.
 * No model call — compression must be reproducible and free.
 */
export function summarize(text, maxTokens) {
  const source = String(text ?? "").trim();
  if (!source) return "";
  const budget =
    maxTokens ??
    Math.min(120, Math.max(24, Math.ceil(estimateTokens(source) * 0.25)));
  if (estimateTokens(source) <= budget) return source;
  const freq = termFrequencies(source);
  const sentences = splitSentences(source);
  const scored = sentences.map((sentence, index) => {
    const terms = tokenize(sentence);
    let score = index === 0 ? 1.5 : 0;
    for (const term of terms) score += Math.log1p(freq.get(term) ?? 0);
    score /= Math.sqrt(Math.max(1, terms.length));
    return { sentence, index, score, tokens: estimateTokens(sentence) };
  });
  const ranked = [...scored].sort(
    (a, b) => b.score - a.score || a.index - b.index,
  );
  const chosen = [];
  let used = 0;
  for (const entry of ranked) {
    if (used + entry.tokens > budget) continue;
    chosen.push(entry);
    used += entry.tokens;
    if (used >= budget) break;
  }
  if (chosen.length === 0) return truncateToTokens(source, budget);
  chosen.sort((a, b) => a.index - b.index);
  return truncateToTokens(chosen.map((c) => c.sentence).join(" "), budget);
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

export const DEFAULT_CONFIG = Object.freeze({
  capacityTokens: 32768, // resident-token budget (the "RAM")
  highWatermark: 0.9, // pressure ratio that triggers the governor
  lowWatermark: 0.75, // governor demotes down to this ratio
  tlbSize: 64, // max cached query translations
  autoGovern: true, // run governor after adds / faults / updates
  summaryRatio: 0.25, // summary budget as a fraction of full tokens
  summaryMaxTokens: 160,
});

function normalizeConfig(input = {}) {
  const config = { ...DEFAULT_CONFIG, ...input };
  if (!Number.isFinite(config.capacityTokens) || config.capacityTokens <= 0) {
    fail("invalid-config", "capacityTokens must be a positive number");
  }
  config.capacityTokens = Math.floor(config.capacityTokens);
  for (const key of ["highWatermark", "lowWatermark"]) {
    if (!Number.isFinite(config[key]) || config[key] <= 0 || config[key] > 1) {
      fail("invalid-config", `${key} must be in (0, 1]`);
    }
  }
  if (config.lowWatermark >= config.highWatermark) {
    fail("invalid-config", "lowWatermark must be below highWatermark");
  }
  if (!Number.isInteger(config.tlbSize) || config.tlbSize < 0) {
    fail("invalid-config", "tlbSize must be a non-negative integer");
  }
  if (
    !Number.isFinite(config.summaryRatio) ||
    config.summaryRatio <= 0 ||
    config.summaryRatio >= 1
  ) {
    fail("invalid-config", "summaryRatio must be in (0, 1)");
  }
  if (!Number.isFinite(config.summaryMaxTokens) || config.summaryMaxTokens < 8) {
    fail("invalid-config", "summaryMaxTokens must be at least 8");
  }
  config.autoGovern = Boolean(config.autoGovern);
  return config;
}

function slug(text) {
  const s = String(text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || "branch";
}

function clampValue(value, type) {
  const v = value ?? TYPE_DEFAULT_VALUE[type];
  if (!Number.isFinite(v)) fail("invalid-page", "value must be a number");
  return Math.min(10, Math.max(0, v));
}

function normalizeTags(tags) {
  if (tags === undefined) return [];
  if (!Array.isArray(tags)) fail("invalid-page", "tags must be an array");
  const seen = new Set();
  const out = [];
  for (const tag of tags) {
    const t = String(tag).trim().toLowerCase();
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// ContextOS
// ---------------------------------------------------------------------------

export class ContextOS {
  constructor(config = {}) {
    this.config = normalizeConfig(config);
    this.branchName = config.branchName ? String(config.branchName) : "main";
    this.parentBranch = config.parentBranch ?? null;
    this._idPrefix = config.idPrefix ? slug(config.idPrefix) : "p";
    this._pages = new Map(); // page table: id -> page entry
    this._frames = new Map(); // physical frames: frameId -> frame
    this._tlb = new Map(); // query key -> { pageIds, generation, hits }
    this._tick = 0; // logical clock; every mutation/access advances it
    this._generation = 0; // bumped on any mutation; invalidates the TLB
    this._pageSeq = 0;
    this._frameSeq = 0;
    this._counters = {
      faults: 0,
      hits: 0,
      evictions: 0,
      demotions: 0,
      promotions: 0,
      compressions: 0,
      cowCopies: 0,
      cowShares: 0,
      forks: 0,
      tlbHits: 0,
      tlbMisses: 0,
      queries: 0,
      governRuns: 0,
      overcommitEvents: 0,
    };
  }

  // -- internal helpers -----------------------------------------------------

  _nextTick() {
    this._tick += 1;
    return this._tick;
  }

  _mutated() {
    this._generation += 1;
    this._tlb.clear();
  }

  _newFrame(content, summary = null) {
    this._frameSeq += 1;
    const frame = {
      id: `${this._idPrefix}f${String(this._frameSeq).padStart(6, "0")}`,
      content,
      summary,
      tokens: estimateTokens(content),
      summaryTokens: summary === null ? null : estimateTokens(summary),
      hash: hashContent(content),
      refCount: 1,
      compressed: false,
      originalTokens: null,
      originalHash: null,
    };
    this._frames.set(frame.id, frame);
    return frame;
  }

  _releaseFrame(frame) {
    frame.refCount -= 1;
    if (frame.refCount <= 0) this._frames.delete(frame.id);
  }

  /**
   * Copy-on-write: before mutating a frame, if another branch shares it,
   * copy it so the other branch keeps its view. Returns the writable frame.
   */
  _writableFrame(page) {
    const frame = this._frames.get(page.frameId);
    if (!frame) fail("corrupt", `page ${page.id} points at missing frame`);
    if (frame.refCount <= 1) return frame;
    this._releaseFrame(frame);
    const copy = {
      ...frame,
      id: `${this._idPrefix}f${String(++this._frameSeq).padStart(6, "0")}`,
      refCount: 1,
    };
    this._frames.set(copy.id, copy);
    page.frameId = copy.id;
    this._counters.cowCopies += 1;
    return copy;
  }

  _frameOf(page) {
    const frame = this._frames.get(page.frameId);
    if (!frame) fail("corrupt", `page ${page.id} points at missing frame`);
    return frame;
  }

  _requirePage(id) {
    const page = this._pages.get(id);
    if (!page) fail("not-found", `no page with id ${JSON.stringify(id)}`);
    return page;
  }

  _summaryBudget(frame) {
    return Math.min(
      this.config.summaryMaxTokens,
      Math.max(16, Math.ceil(frame.tokens * this.config.summaryRatio)),
    );
  }

  /** Ensure the frame has a summary (COW first — summaries mutate frames). */
  _ensureSummary(page) {
    const frame = this._frameOf(page);
    if (frame.summary !== null) return frame;
    const writable = this._writableFrame(page);
    writable.summary = summarize(writable.content, this._summaryBudget(writable));
    writable.summaryTokens = estimateTokens(writable.summary);
    page.lineage.summary = {
      method: "extractive-v1",
      derivedFrom: [page.id],
      originalHash: writable.hash,
      originalTokens: writable.tokens,
      summaryTokens: writable.summaryTokens,
      tick: this._tick,
    };
    return writable;
  }

  // -- token accounting -------------------------------------------------------

  /** Full-fidelity cost of a page rendered into a prompt. */
  pageTokens(page) {
    const frame = this._frameOf(page);
    const full = frame.compressed ? frame.originalTokens : frame.tokens;
    return full + estimateTokens(page.title) + PAGE_OVERHEAD_TOKENS;
  }

  /** Summary-fidelity cost (warm / compressed residency). */
  summaryPageTokens(page) {
    const frame = this._frameOf(page);
    const summaryTokens =
      frame.summaryTokens ?? Math.min(frame.tokens, this._summaryBudget(frame));
    return summaryTokens + estimateTokens(page.title) + PAGE_OVERHEAD_TOKENS;
  }

  /** What the page actually charges against the resident budget right now. */
  residentTokens(page) {
    switch (page.tier) {
      case "hot":
        return this.pageTokens(page);
      case "warm":
      case "compressed":
        return this.summaryPageTokens(page);
      case "cold":
        return estimateTokens(page.title) + COLD_STUB_TOKENS;
      default:
        return fail("corrupt", `unknown tier ${page.tier}`);
    }
  }

  /** Full content retained outside the resident budget (swap), if any. */
  swapTokens(page) {
    const frame = this._frameOf(page);
    if (page.tier === "warm" || page.tier === "cold") return frame.tokens;
    return 0;
  }

  totalResidentTokens() {
    let total = 0;
    for (const page of this._pages.values()) total += this.residentTokens(page);
    return total;
  }

  // -- page lifecycle ---------------------------------------------------------

  /**
   * Add a page. Constraints are protected and pinned by default (a rule the
   * model must never lose is not evictable); other types start hot unless a
   * tier is requested. Returns the public page view.
   */
  addPage(input = {}) {
    const { type, content } = input;
    if (!PAGE_TYPES.includes(type)) {
      fail("invalid-page", `type must be one of ${PAGE_TYPES.join(", ")}`);
    }
    if (typeof content !== "string" || content.trim().length === 0) {
      fail("invalid-page", "content must be a non-empty string");
    }
    const id = input.id !== undefined ? String(input.id) : this._allocPageId();
    if (!id) fail("invalid-page", "id must be non-empty");
    if (this._pages.has(id)) fail("duplicate", `page id ${id} already exists`);
    const tier = input.tier ?? "hot";
    if (!TIERS.includes(tier)) fail("invalid-page", `unknown tier ${tier}`);
    const isConstraint = type === "constraint";
    const pinned = input.pinned ?? isConstraint;
    if (pinned && tier !== "hot") {
      fail("invalid-page", "pinned pages must start hot");
    }
    if (isConstraint && tier !== "hot") {
      fail("invalid-page", "constraint pages are protected and must start hot");
    }
    const tick = this._nextTick();
    const title =
      input.title !== undefined
        ? String(input.title)
        : content.trim().split("\n")[0].slice(0, 80);
    const frame = this._newFrame(
      content,
      input.summary !== undefined ? String(input.summary) : null,
    );
    const page = {
      id,
      type,
      title,
      tags: normalizeTags(input.tags),
      frameId: frame.id,
      value: clampValue(input.value, type),
      pinned: Boolean(pinned),
      protected: isConstraint,
      tier,
      createdTick: tick,
      lastAccessTick: tick,
      accessCount: 0,
      faultCount: 0,
      evictionCount: 0,
      version: 1,
      lineage: {
        derivedFrom: Array.isArray(input.derivedFrom)
          ? input.derivedFrom.map(String)
          : [],
        forkedFrom: null,
        summary: null,
      },
    };
    if (tier === "compressed") {
      // Born compressed: keep only the summary, record what was lost.
      this._ensureSummary(page);
      this._compressFrame(page);
    } else if (tier === "warm") {
      this._ensureSummary(page);
    }
    this._pages.set(id, page);
    this._mutated();
    if (this.config.autoGovern) this._maybeGovern(new Set([id]));
    return this.peek(id);
  }

  _allocPageId() {
    let id;
    do {
      this._pageSeq += 1;
      id = `${this._idPrefix}${String(this._pageSeq).padStart(6, "0")}`;
    } while (this._pages.has(id));
    return id;
  }

  _compressFrame(page) {
    const frame = this._ensureSummary(page);
    const writable = this._writableFrame(page);
    writable.originalTokens = frame.compressed
      ? frame.originalTokens
      : frame.tokens;
    writable.originalHash = frame.compressed ? frame.originalHash : frame.hash;
    writable.content = writable.summary;
    writable.tokens = writable.summaryTokens;
    writable.hash = hashContent(writable.content);
    writable.compressed = true;
    page.tier = "compressed";
    page.lineage.compression = {
      method: "extractive-v1",
      originalHash: writable.originalHash,
      originalTokens: writable.originalTokens,
      summaryTokens: writable.summaryTokens,
      tick: this._tick,
    };
  }

  /**
   * Update a page in place (COW if its frame is shared with a branch).
   * Changing content invalidates the summary; changing type to constraint
   * protects and pins the page.
   */
  updatePage(id, patch = {}) {
    const page = this._requirePage(id);
    if (
      patch.type === "constraint" &&
      patch.content === undefined &&
      this._frameOf(page).compressed
    ) {
      fail("lossy", "a compressed page cannot become a constraint without new content");
    }
    if (patch.type !== undefined && !PAGE_TYPES.includes(patch.type)) {
      fail("invalid-page", `type must be one of ${PAGE_TYPES.join(", ")}`);
    }
    if (
      patch.content !== undefined &&
      (typeof patch.content !== "string" || patch.content.trim().length === 0)
    ) {
      fail("invalid-page", "content must be a non-empty string");
    }
    const tick = this._nextTick();
    if (patch.content !== undefined) {
      const frame = this._writableFrame(page);
      frame.content = patch.content;
      frame.tokens = estimateTokens(patch.content);
      frame.hash = hashContent(patch.content);
      frame.compressed = false;
      frame.originalTokens = null;
      frame.originalHash = null;
      frame.summary =
        patch.summary !== undefined ? String(patch.summary) : null;
      frame.summaryTokens =
        frame.summary === null ? null : estimateTokens(frame.summary);
      page.lineage.summary = null;
      page.lineage.compression = null;
      if (page.tier === "compressed") page.tier = "warm";
      if (page.tier === "warm") this._ensureSummary(page);
    } else if (patch.summary !== undefined) {
      const frame = this._writableFrame(page);
      frame.summary = String(patch.summary);
      frame.summaryTokens = estimateTokens(frame.summary);
    }
    if (patch.title !== undefined) page.title = String(patch.title);
    if (patch.tags !== undefined) page.tags = normalizeTags(patch.tags);
    if (patch.value !== undefined) page.value = clampValue(patch.value, page.type);
    if (patch.type !== undefined) {
      page.type = patch.type;
      if (patch.type === "constraint") {
        page.protected = true;
        page.pinned = true;
        page.tier = "hot";
      } else if (page.protected) {
        page.protected = false;
      }
    }
    page.version += 1;
    page.lastAccessTick = tick;
    page.accessCount += 1;
    this._mutated();
    if (this.config.autoGovern) this._maybeGovern(new Set([id]));
    return this.peek(id);
  }

  /** Remove a page, releasing its frame (shared frames survive). */
  removePage(id) {
    const page = this._requirePage(id);
    this._nextTick();
    this._releaseFrame(this._frameOf(page));
    this._pages.delete(id);
    this._mutated();
    return { removed: id };
  }

  has(id) {
    return this._pages.has(id);
  }

  get size() {
    return this._pages.size;
  }

  // -- views ------------------------------------------------------------------

  /** Public, detached view of a page. Never faults, never touches access bits. */
  peek(id, { includeContent = true } = {}) {
    const page = this._requirePage(id);
    const frame = this._frameOf(page);
    const tokens = this.pageTokens(page);
    return {
      id: page.id,
      type: page.type,
      title: page.title,
      tags: [...page.tags],
      tier: page.tier,
      pinned: page.pinned,
      protected: page.protected,
      value: page.value,
      valueDensity: page.value / Math.max(1, tokens),
      tokens,
      residentTokens: this.residentTokens(page),
      swapTokens: this.swapTokens(page),
      summaryTokens: frame.summaryTokens,
      content: includeContent ? frame.content : undefined,
      summary: frame.summary,
      lossy: frame.compressed,
      hash: frame.hash,
      shared: frame.refCount > 1,
      refCount: frame.refCount,
      version: page.version,
      accessCount: page.accessCount,
      faultCount: page.faultCount,
      evictionCount: page.evictionCount,
      createdTick: page.createdTick,
      lastAccessTick: page.lastAccessTick,
      lineage: structuredClone(page.lineage),
      keywords: extractKeywords(`${page.title} ${frame.content}`, 8).map(
        (k) => k.term,
      ),
    };
  }

  listPages({ type, tier, pinned } = {}) {
    return [...this._pages.values()]
      .filter(
        (p) =>
          (type === undefined || p.type === type) &&
          (tier === undefined || p.tier === tier) &&
          (pinned === undefined || p.pinned === pinned),
      )
      .sort((a, b) => a.createdTick - b.createdTick || (a.id < b.id ? -1 : 1))
      .map((p) => this.peek(p.id, { includeContent: false }));
  }

  /** The working set: hot pages at full fidelity, most recently used first. */
  workingSet() {
    return [...this._pages.values()]
      .filter((p) => p.tier === "hot")
      .sort(
        (a, b) =>
          b.lastAccessTick - a.lastAccessTick || (a.id < b.id ? -1 : 1),
      )
      .map((p) => this.peek(p.id, { includeContent: false }));
  }

  // -- pinning ----------------------------------------------------------------

  pin(id) {
    const page = this._requirePage(id);
    if (page.tier === "compressed") {
      fail("lossy", `page ${id} is compressed; its full content cannot be pinned resident`);
    }
    this._nextTick();
    page.pinned = true;
    if (page.tier !== "hot") this._promote(page, { countFault: false });
    this._mutated();
    if (this.config.autoGovern) this._maybeGovern(new Set([id]));
    return this.peek(id, { includeContent: false });
  }

  unpin(id) {
    const page = this._requirePage(id);
    if (page.protected) {
      fail("protected", `constraint page ${id} cannot be unpinned`);
    }
    this._nextTick();
    page.pinned = false;
    this._mutated();
    return this.peek(id, { includeContent: false });
  }

  // -- tier movement ----------------------------------------------------------

  _touch(page) {
    page.lastAccessTick = this._nextTick();
    page.accessCount += 1;
  }

  /**
   * Fault a page into the working set. Compressed pages have no full
   * fidelity left to fault in: the fault is counted, the summary is served,
   * and the tier stays compressed so the loss is never papered over.
   * Returns true when a real fault (tier change) happened.
   */
  _promote(page, { countFault = true } = {}) {
    if (page.tier === "hot") {
      if (countFault) this._counters.hits += 1;
      return false;
    }
    if (page.tier === "compressed") {
      page.faultCount += 1;
      if (countFault) this._counters.faults += 1;
      return true;
    }
    page.tier = "hot";
    page.faultCount += 1;
    this._counters.promotions += 1;
    if (countFault) this._counters.faults += 1;
    return true;
  }

  /** Explicitly fault a page in (demand paging by id). */
  faultIn(id) {
    const page = this._requirePage(id);
    const faulted = this._promote(page);
    this._touch(page);
    this._mutated();
    if (this.config.autoGovern) this._maybeGovern(new Set([id]));
    return { ...this.peek(id), faulted };
  }

  /**
   * Read a page the way the model would: faults it in if it is not hot,
   * updates access bits, returns full content (or the lossy summary for a
   * compressed page, flagged as such).
   */
  access(id) {
    return this.faultIn(id);
  }

  /**
   * Keep-score for eviction: higher survives. Combines value density
   * (value per kilotoken — a small, precious page beats a huge, mediocre
   * one), raw value, LRU recency, access frequency, and type weight.
   * Pinned/protected pages are not scored; they are simply ineligible.
   */
  keepScore(page) {
    const tokens = Math.max(1, this.pageTokens(page));
    const age = Math.max(0, this._tick - page.lastAccessTick);
    const recency = 1 / (1 + age / 10);
    return (
      (page.value / tokens) * 1000 +
      page.value * 2 +
      recency * 5 +
      Math.min(page.accessCount, 20) * 0.25 +
      TYPE_WEIGHT[page.type]
    );
  }

  _evictable(page, protect = new Set()) {
    return !page.pinned && !page.protected && !protect.has(page.id);
  }

  /**
   * Eviction candidates in victim order (first = evicted first), with the
   * score that condemned them. Only hot, unpinned, unprotected pages.
   */
  evictionCandidates(protect = new Set()) {
    return [...this._pages.values()]
      .filter((p) => p.tier === "hot" && this._evictable(p, protect))
      .map((p) => ({
        id: p.id,
        type: p.type,
        tokens: this.pageTokens(p),
        residentTokens: this.residentTokens(p),
        value: p.value,
        valueDensity: p.value / Math.max(1, this.pageTokens(p)),
        keepScore: this.keepScore(p),
        lastAccessTick: p.lastAccessTick,
        accessCount: p.accessCount,
      }))
      .sort(
        (a, b) =>
          a.keepScore - b.keepScore ||
          b.tokens - a.tokens ||
          a.lastAccessTick - b.lastAccessTick ||
          (a.id < b.id ? -1 : 1),
      );
  }

  /** Demote one step: hot -> warm -> cold -> compressed. */
  _demote(page) {
    if (page.tier === "hot") {
      this._ensureSummary(page);
      page.tier = "warm";
      page.evictionCount += 1;
      this._counters.evictions += 1;
      this._counters.demotions += 1;
      return "warm";
    }
    if (page.tier === "warm") {
      page.tier = "cold";
      this._counters.demotions += 1;
      return "cold";
    }
    if (page.tier === "cold") {
      this._compressFrame(page);
      this._counters.compressions += 1;
      this._counters.demotions += 1;
      return "compressed";
    }
    return null; // already compressed: terminal tier
  }

  /**
   * Evict hot pages to warm until resident tokens fit `targetTokens`
   * (default: the low watermark). Pinned/protected pages are never
   * touched; if they alone exceed the target the result says so honestly
   * via `overcommit: true` instead of silently breaking the pin contract.
   */
  evict({ targetTokens, protect = new Set() } = {}) {
    const target =
      targetTokens ?? Math.floor(this.config.capacityTokens * this.config.lowWatermark);
    const evicted = [];
    while (this.totalResidentTokens() > target) {
      const [victim] = this.evictionCandidates(protect);
      if (!victim) break;
      const page = this._requirePage(victim.id);
      const freed = this.residentTokens(page);
      this._demote(page);
      evicted.push({
        id: page.id,
        from: "hot",
        to: page.tier,
        freedTokens: freed - this.residentTokens(page),
        keepScore: victim.keepScore,
      });
    }
    if (evicted.length > 0) this._mutated();
    const resident = this.totalResidentTokens();
    return {
      evicted,
      residentTokens: resident,
      targetTokens: target,
      overcommit: resident > this.config.capacityTokens,
      unmetTarget: resident > target,
    };
  }

  /** Manually demote a page one tier (or to a named lower tier). */
  demote(id, toTier) {
    const page = this._requirePage(id);
    if (page.pinned || page.protected) {
      fail("protected", `page ${id} is pinned/protected and cannot be demoted`);
    }
    if (toTier !== undefined && !TIERS.includes(toTier)) {
      fail("invalid-page", `unknown tier ${toTier}`);
    }
    const from = page.tier;
    const targetIndex = toTier === undefined ? TIERS.indexOf(from) + 1 : TIERS.indexOf(toTier);
    if (targetIndex <= TIERS.indexOf(from)) {
      fail("invalid-page", `demote target must be below current tier ${from}`);
    }
    this._nextTick();
    while (TIERS.indexOf(page.tier) < targetIndex) {
      if (this._demote(page) === null) break;
    }
    this._mutated();
    return { id, from, to: page.tier, residentTokens: this.residentTokens(page) };
  }

  /** Lossily compress a page now: summary only, lineage records the loss. */
  compress(id) {
    return this.demote(id, "compressed");
  }

  // -- pressure governor ------------------------------------------------------

  pressure() {
    const resident = this.totalResidentTokens();
    const ratio = resident / this.config.capacityTokens;
    const level =
      ratio >= 0.95
        ? "critical"
        : ratio >= 0.85
            ? "high"
            : ratio >= 0.7
              ? "elevated"
              : "normal";
    return {
      residentTokens: resident,
      capacityTokens: this.config.capacityTokens,
      ratio,
      level,
      overcommit: ratio > 1,
      headroomTokens: this.config.capacityTokens - resident,
    };
  }

  _maybeGovern(protect = new Set()) {
    if (this.pressure().ratio > this.config.highWatermark) {
      return this.govern({ protect });
    }
    return null;
  }

  /**
   * Memory-pressure governor. Demotes the coldest, lowest-value pages one
   * tier at a time — hot victims first, then warm -> cold, then cold ->
   * compressed — until resident tokens reach the low watermark (or a given
   * target ratio). Stops at pinned/protected pages and reports overcommit
   * rather than violating a pin. Every action is returned for the log.
   */
  govern({ targetRatio, protect = new Set() } = {}) {
    const ratio = targetRatio ?? this.config.lowWatermark;
    if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 1) {
      fail("invalid-config", "targetRatio must be in (0, 1]");
    }
    const target = Math.floor(this.config.capacityTokens * ratio);
    const before = this.totalResidentTokens();
    const actions = [];
    this._counters.governRuns += 1;
    while (this.totalResidentTokens() > target) {
      const page = this._governorVictim(protect);
      if (!page) break;
      const from = page.tier;
      const residentBefore = this.residentTokens(page);
      this._demote(page);
      actions.push({
        id: page.id,
        from,
        to: page.tier,
        freedTokens: residentBefore - this.residentTokens(page),
        keepScore: this.keepScore(page),
      });
    }
    if (actions.length > 0) this._mutated();
    const resident = this.totalResidentTokens();
    const overcommit = resident > this.config.capacityTokens;
    if (overcommit) this._counters.overcommitEvents += 1;
    return {
      actions,
      residentBefore: before,
      residentTokens: resident,
      targetTokens: target,
      pressure: this.pressure(),
      overcommit,
      unmetTarget: resident > target,
    };
  }

  _governorVictim(protect) {
    // Prefer evicting hot pages; only squeeze warm/cold when no hot victim
    // exists. Within a tier, lowest keep-score goes first.
    for (const tier of ["hot", "warm", "cold"]) {
      const candidates = [...this._pages.values()]
        .filter((p) => p.tier === tier && this._evictable(p, protect))
        .sort(
          (a, b) =>
            this.keepScore(a) - this.keepScore(b) ||
            this.pageTokens(b) - this.pageTokens(a) ||
            a.lastAccessTick - b.lastAccessTick ||
            (a.id < b.id ? -1 : 1),
        );
      if (candidates.length > 0) return candidates[0];
    }
    return null;
  }

  // -- relevance search + demand paging ---------------------------------------

  /**
   * Score every page against a query without changing any state.
   * TF-IDF over title (x3), tags (x2), content and summary (x1), so a
   * match in a title outranks the same match buried in a transcript.
   * Total order: score, value, recency, id.
   */
  search(queryText, { types, limit } = {}) {
    const terms = [...new Set(tokenize(String(queryText ?? "")))];
    const pages = [...this._pages.values()].filter(
      (p) => types === undefined || types.includes(p.type),
    );
    if (terms.length === 0) return { terms, results: [] };
    const docFreq = new Map(terms.map((t) => [t, 0]));
    const perPage = new Map();
    for (const page of pages) {
      const frame = this._frameOf(page);
      const weighted = new Map();
      const add = (text, weight) => {
        for (const [term, count] of termFrequencies(text)) {
          if (docFreq.has(term)) {
            weighted.set(term, (weighted.get(term) ?? 0) + count * weight);
          }
        }
      };
      add(page.title, 3);
      add(page.tags.join(" "), 2);
      add(frame.content, 1);
      if (frame.summary) add(frame.summary, 1);
      for (const term of weighted.keys()) docFreq.set(term, docFreq.get(term) + 1);
      perPage.set(page.id, weighted);
    }
    const total = Math.max(1, pages.length);
    const results = [];
    for (const page of pages) {
      const weighted = perPage.get(page.id);
      let score = 0;
      const matchedTerms = [];
      for (const term of terms) {
        const tf = weighted.get(term);
        if (!tf) continue;
        const idf = Math.log(1 + total / (1 + docFreq.get(term)));
        score += (1 + Math.log(tf)) * idf;
        matchedTerms.push(term);
      }
      if (score > 0) {
        results.push({
          id: page.id,
          type: page.type,
          title: page.title,
          tier: page.tier,
          score,
          matchedTerms,
          tokens: this.pageTokens(page),
          value: page.value,
          lastAccessTick: page.lastAccessTick,
        });
      }
    }
    results.sort(
      (a, b) =>
        b.score - a.score ||
        b.value - a.value ||
        b.lastAccessTick - a.lastAccessTick ||
        (a.id < b.id ? -1 : 1),
    );
    return {
      terms,
      results: limit === undefined ? results : results.slice(0, Math.max(0, limit)),
    };
  }

  /**
   * Demand paging: fault in the pages relevant to a query and assemble
   * them into a context payload. Pinned constraints are always included
   * (they are the rules, not a relevance judgement). Selection respects an
   * optional token budget greedily in relevance order, skipping a page
   * that does not fit in favour of smaller relevant pages. Faulting in may
   * trigger the governor, which evicts other pages — never the ones just
   * selected, never pinned ones.
   *
   * Repeat queries with no intervening mutation are served from the TLB:
   * same page set, no new faults, `fromCache: true`.
   */
  query(queryText, options = {}) {
    const {
      limit = 8,
      budgetTokens,
      types,
      includeConstraints = true,
    } = options;
    this._counters.queries += 1;
    const cacheKey = JSON.stringify({
      q: tokenize(String(queryText ?? "")).join(" "),
      limit,
      budgetTokens: budgetTokens ?? null,
      types: types ? [...types].sort() : null,
      includeConstraints,
    });
    const cached = this._tlb.get(cacheKey);
    if (cached && cached.generation === this._generation && this.config.tlbSize > 0) {
      this._counters.tlbHits += 1;
      cached.hits += 1;
      // LRU refresh.
      this._tlb.delete(cacheKey);
      this._tlb.set(cacheKey, cached);
      return this._assembleResult(queryText, cached.pageIds, {
        scores: cached.scores,
        faults: [],
        fromCache: true,
      });
    }
    this._counters.tlbMisses += 1;

    const { terms, results } = this.search(queryText, { types });
    const scores = new Map(results.map((r) => [r.id, r.score]));
    const selected = [];
    const seen = new Set();
    if (includeConstraints) {
      const constraints = [...this._pages.values()]
        .filter((p) => p.type === "constraint" && p.pinned)
        .sort((a, b) => a.createdTick - b.createdTick || (a.id < b.id ? -1 : 1));
      for (const page of constraints) {
        selected.push(page.id);
        seen.add(page.id);
      }
    }
    const ranked =
      terms.length === 0
        ? // No usable terms: serve the working set by keep-score.
          [...this._pages.values()]
            .filter((p) => p.tier === "hot")
            .sort((a, b) => this.keepScore(b) - this.keepScore(a) || (a.id < b.id ? -1 : 1))
            .map((p) => ({ id: p.id }))
        : results;
    let spent = selected.reduce(
      (sum, id) => sum + this._servedTokens(this._requirePage(id)),
      0,
    );
    for (const entry of ranked) {
      if (seen.has(entry.id)) continue;
      if (selected.length >= limit) break;
      const page = this._requirePage(entry.id);
      const cost = this._servedTokens(page);
      if (budgetTokens !== undefined && spent + cost > budgetTokens) continue;
      selected.push(entry.id);
      seen.add(entry.id);
      spent += cost;
      if (selected.length >= limit) break;
    }

    const faults = [];
    for (const id of selected) {
      const page = this._requirePage(id);
      if (this._promote(page)) faults.push(id);
      this._touch(page);
    }
    // Faulting in is a mutation for TLB purposes only if tiers changed;
    // a pure-hit query leaves the generation (and TLB) intact so the next
    // identical query can hit the cache we are about to fill.
    if (faults.length > 0) this._mutated();
    if (this.config.autoGovern) this._maybeGovern(new Set(selected));
    if (this.config.tlbSize > 0) {
      this._tlb.set(cacheKey, {
        pageIds: [...selected],
        scores: Object.fromEntries(scores),
        generation: this._generation,
        hits: 0,
      });
      while (this._tlb.size > this.config.tlbSize) {
        this._tlb.delete(this._tlb.keys().next().value);
      }
    }
    return this._assembleResult(queryText, selected, {
      scores: Object.fromEntries(scores),
      faults,
      fromCache: false,
    });
  }

  _servedTokens(page) {
    // What serving this page costs in the assembled payload: full fidelity,
    // except compressed pages which can only serve their summary.
    return page.tier === "compressed"
      ? this.summaryPageTokens(page)
      : this.pageTokens(page);
  }

  _assembleResult(queryText, pageIds, { scores, faults, fromCache }) {
    const faultSet = new Set(faults);
    const pages = pageIds.map((id) => {
      const view = this.peek(id);
      return {
        id: view.id,
        type: view.type,
        title: view.title,
        tier: view.tier,
        content: view.content,
        summary: view.summary,
        tokens: this._servedTokens(this._requirePage(id)),
        residentTokens: view.residentTokens,
        score: scores[id] ?? 0,
        reason:
          view.type === "constraint" && view.pinned
            ? "pinned-constraint"
            : faultSet.has(id)
              ? "faulted-in"
              : "resident",
        faulted: faultSet.has(id),
        lossy: view.lossy,
      };
    });
    return {
      query: String(queryText ?? ""),
      pages,
      totalTokens: pages.reduce((sum, p) => sum + p.tokens, 0),
      faults: [...faults],
      hits: pageIds.filter((id) => !faultSet.has(id)),
      fromCache,
      generation: this._generation,
      pressure: this.pressure(),
    };
  }

  /**
   * Assemble the best context that fits a token budget with no query:
   * pinned constraints first, then value-density order, faulting selected
   * pages in. This is the "pack the window" path; query() is the
   * "answer this question" path.
   */
  assemble({ budgetTokens, limit = 64 } = {}) {
    const budget = budgetTokens ?? this.config.capacityTokens;
    const pages = [...this._pages.values()].sort((a, b) => {
      const pinDiff = Number(b.pinned) - Number(a.pinned);
      if (pinDiff !== 0) return pinDiff;
      const densityDiff =
        b.value / Math.max(1, this.pageTokens(b)) -
        a.value / Math.max(1, this.pageTokens(a));
      if (densityDiff !== 0) return densityDiff;
      return this.keepScore(b) - this.keepScore(a) || (a.id < b.id ? -1 : 1);
    });
    const selected = [];
    let spent = 0;
    for (const page of pages) {
      if (selected.length >= limit) break;
      const cost = this._servedTokens(page);
      if (!page.pinned && spent + cost > budget) continue;
      selected.push(page.id);
      spent += cost;
    }
    const faults = [];
    for (const id of selected) {
      const page = this._requirePage(id);
      if (this._promote(page)) faults.push(id);
      this._touch(page);
    }
    if (faults.length > 0) this._mutated();
    if (this.config.autoGovern) this._maybeGovern(new Set(selected));
    const result = this._assembleResult("", selected, {
      scores: {},
      faults,
      fromCache: false,
    });
    return { ...result, budgetTokens: budget, withinBudget: spent <= budget };
  }

  // -- copy-on-write forks ------------------------------------------------------

  /**
   * Branch the address space. The child shares every frame with the parent
   * (refcounts bumped, zero content copied); the first write, summary, or
   * compression on either side copies just that frame. Page ids are shared
   * identity across branches, so diff() can compare them directly; new
   * pages allocated in the child get a branch-prefixed id namespace.
   */
  fork(branchName) {
    const name = branchName ? String(branchName) : `${this.branchName}-fork`;
    const child = new ContextOS({
      ...this.config,
      branchName: name,
      parentBranch: this.branchName,
      idPrefix: slug(name),
    });
    child._tick = this._tick;
    child._generation = this._generation;
    child._pageSeq = this._pageSeq;
    child._frameSeq = this._frameSeq;
    child._counters = { ...this._counters };
    for (const [id, page] of this._pages) {
      const copy = structuredClone(page);
      copy.lineage.forkedFrom = this.branchName;
      child._pages.set(id, copy);
      const frame = this._frameOf(page);
      frame.refCount += 1;
      child._frames.set(frame.id, frame);
      child._counters.cowShares += 1;
    }
    child._counters.forks += 1;
    this._counters.forks += 1;
    return child;
  }

  /**
   * Diff this branch against another (typically its parent or sibling):
   * pages added here, removed here, changed (hash/title/type), and how
   * many frames are still shared copy-on-write.
   */
  diff(other) {
    if (!(other instanceof ContextOS)) fail("invalid-page", "diff expects a ContextOS");
    const added = [];
    const removed = [];
    const changed = [];
    let unchanged = 0;
    let sharedFrames = 0;
    for (const [id, page] of this._pages) {
      const theirs = other._pages.get(id);
      if (!theirs) {
        added.push(id);
        continue;
      }
      if (page.frameId === theirs.frameId) sharedFrames += 1;
      const mine = this._frameOf(page);
      const theirFrame = other._frameOf(theirs);
      if (
        mine.hash !== theirFrame.hash ||
        page.title !== theirs.title ||
        page.type !== theirs.type
      ) {
        changed.push(id);
      } else {
        unchanged += 1;
      }
    }
    for (const id of other._pages.keys()) {
      if (!this._pages.has(id)) removed.push(id);
    }
    added.sort();
    removed.sort();
    changed.sort();
    return {
      from: other.branchName,
      to: this.branchName,
      added,
      removed,
      changed,
      unchanged,
      sharedFrames,
    };
  }

  // -- stats + audit ------------------------------------------------------------

  stats() {
    const byType = Object.fromEntries(PAGE_TYPES.map((t) => [t, 0]));
    const byTier = Object.fromEntries(TIERS.map((t) => [t, 0]));
    let resident = 0;
    let hotTokens = 0;
    let swap = 0;
    let naive = 0;
    let pinnedTokens = 0;
    let pinnedCount = 0;
    for (const page of this._pages.values()) {
      byType[page.type] += 1;
      byTier[page.tier] += 1;
      resident += this.residentTokens(page);
      if (page.tier === "hot") hotTokens += this.residentTokens(page);
      swap += this.swapTokens(page);
      naive += this.pageTokens(page);
      if (page.pinned) {
        pinnedCount += 1;
        pinnedTokens += this.residentTokens(page);
      }
    }
    let sharedFrames = 0;
    for (const frame of this._frames.values()) {
      if (frame.refCount > 1) sharedFrames += 1;
    }
    return {
      branchName: this.branchName,
      parentBranch: this.parentBranch,
      pageCount: this._pages.size,
      frameCount: this._frames.size,
      sharedFrames,
      byType,
      byTier,
      workingSetSize: byTier.hot,
      residentTokens: resident,
      hotTokens,
      swapTokens: swap,
      naiveTokens: naive,
      // Tokens saved versus naively stuffing every page at full fidelity.
      savedTokens: naive - resident,
      savingsRatio: naive === 0 ? 0 : (naive - resident) / naive,
      pinnedCount,
      pinnedTokens,
      capacityTokens: this.config.capacityTokens,
      pressure: this.pressure(),
      tick: this._tick,
      generation: this._generation,
      tlb: {
        size: this._tlb.size,
        capacity: this.config.tlbSize,
        hits: this._counters.tlbHits,
        misses: this._counters.tlbMisses,
        hitRate:
          this._counters.tlbHits + this._counters.tlbMisses === 0
            ? 0
            : this._counters.tlbHits /
              (this._counters.tlbHits + this._counters.tlbMisses),
      },
      counters: { ...this._counters },
    };
  }

  /**
   * Verify internal invariants: frame refcounts match page references,
   * hashes and token counts match content, pinned/protected pages are hot,
   * tiers and types are valid. Returns { ok, errors } — never throws on
   * corrupt state, because reporting corruption is its whole job.
   */
  audit() {
    const errors = [];
    const refCounts = new Map();
    for (const page of this._pages.values()) {
      refCounts.set(page.frameId, (refCounts.get(page.frameId) ?? 0) + 1);
      if (!PAGE_TYPES.includes(page.type)) errors.push(`page ${page.id}: bad type`);
      if (!TIERS.includes(page.tier)) errors.push(`page ${page.id}: bad tier`);
      if ((page.pinned || page.protected) && page.tier !== "hot") {
        errors.push(`page ${page.id}: pinned/protected but tier=${page.tier}`);
      }
      const frame = this._frames.get(page.frameId);
      if (!frame) {
        errors.push(`page ${page.id}: missing frame ${page.frameId}`);
        continue;
      }
      if (frame.hash !== hashContent(frame.content)) {
        errors.push(`page ${page.id}: frame hash mismatch`);
      }
      if (frame.tokens !== estimateTokens(frame.content)) {
        errors.push(`page ${page.id}: frame token count mismatch`);
      }
      if (
        frame.summary !== null &&
        frame.summaryTokens !== estimateTokens(frame.summary)
      ) {
        errors.push(`page ${page.id}: summary token count mismatch`);
      }
      if (frame.compressed && page.tier !== "compressed") {
        // A compressed frame promoted by updatePage resets the flag, so a
        // live compressed frame must sit in the compressed tier.
        errors.push(`page ${page.id}: compressed frame outside compressed tier`);
      }
    }
    for (const frame of this._frames.values()) {
      const expected = refCounts.get(frame.id) ?? 0;
      // refCount may exceed local references when branches share the frame;
      // it may never be below them, and unreferenced frames must not linger
      // unless a sibling branch still holds them.
      if (frame.refCount < expected) {
        errors.push(`frame ${frame.id}: refCount ${frame.refCount} < local refs ${expected}`);
      }
      if (frame.refCount <= 0) errors.push(`frame ${frame.id}: refCount <= 0`);
    }
    return { ok: errors.length === 0, errors };
  }

  // -- snapshot / restore -------------------------------------------------------

  /**
   * Serializable snapshot. Frames are deduplicated (shared frames appear
   * once), ordering is deterministic, and the TLB is deliberately not
   * persisted — a restored OS starts with a cold TLB, like a reboot.
   */
  snapshot() {
    const frames = [...this._frames.values()]
      .filter((frame) =>
        [...this._pages.values()].some((p) => p.frameId === frame.id),
      )
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((frame) => ({ ...frame }));
    const pages = [...this._pages.values()]
      .sort((a, b) => a.createdTick - b.createdTick || (a.id < b.id ? -1 : 1))
      .map((page) => structuredClone(page));
    return {
      kind: "winkit-context-os",
      version: 1,
      branchName: this.branchName,
      parentBranch: this.parentBranch,
      idPrefix: this._idPrefix,
      config: { ...this.config },
      tick: this._tick,
      generation: this._generation,
      pageSeq: this._pageSeq,
      frameSeq: this._frameSeq,
      counters: { ...this._counters },
      frames,
      pages,
    };
  }

  snapshotJSON() {
    return JSON.stringify(this.snapshot());
  }

  /** Restore from a snapshot object or JSON string. Validates structure. */
  static restore(snapshot) {
    const data = typeof snapshot === "string" ? JSON.parse(snapshot) : snapshot;
    if (!data || typeof data !== "object") fail("invalid-snapshot", "snapshot must be an object");
    if (data.kind !== "winkit-context-os") fail("invalid-snapshot", "unknown snapshot kind");
    if (data.version !== 1) fail("invalid-snapshot", `unsupported snapshot version ${data.version}`);
    if (!Array.isArray(data.pages) || !Array.isArray(data.frames)) {
      fail("invalid-snapshot", "snapshot needs pages and frames arrays");
    }
    const os = new ContextOS({
      ...data.config,
      branchName: data.branchName,
      parentBranch: data.parentBranch,
      idPrefix: data.idPrefix,
    });
    os._tick = data.tick ?? 0;
    os._generation = data.generation ?? 0;
    os._pageSeq = data.pageSeq ?? 0;
    os._frameSeq = data.frameSeq ?? 0;
    if (data.counters) os._counters = { ...os._counters, ...data.counters };
    for (const raw of data.frames) {
      if (!raw.id || typeof raw.content !== "string") {
        fail("invalid-snapshot", "frame missing id/content");
      }
      os._frames.set(raw.id, {
        id: raw.id,
        content: raw.content,
        summary: raw.summary ?? null,
        tokens: estimateTokens(raw.content),
        summaryTokens:
          raw.summary == null ? null : estimateTokens(raw.summary),
        hash: hashContent(raw.content),
        refCount: 0, // recomputed from page references below
        compressed: Boolean(raw.compressed),
        originalTokens: raw.originalTokens ?? null,
        originalHash: raw.originalHash ?? null,
      });
    }
    for (const raw of data.pages) {
      if (!raw.id || !PAGE_TYPES.includes(raw.type) || !TIERS.includes(raw.tier)) {
        fail("invalid-snapshot", `page ${raw.id ?? "?"} has bad id/type/tier`);
      }
      if (os._pages.has(raw.id)) fail("invalid-snapshot", `duplicate page ${raw.id}`);
      const frame = os._frames.get(raw.frameId);
      if (!frame) fail("invalid-snapshot", `page ${raw.id} references missing frame`);
      frame.refCount += 1;
      os._pages.set(raw.id, structuredClone(raw));
    }
    // Drop frames no page references; they cannot be reached anyway.
    for (const [frameId, frame] of os._frames) {
      if (frame.refCount === 0) os._frames.delete(frameId);
    }
    const audit = os.audit();
    if (!audit.ok) {
      fail("invalid-snapshot", `restored state failed audit: ${audit.errors.join("; ")}`);
    }
    return os;
  }

  static fromSnapshot(snapshot) {
    return ContextOS.restore(snapshot);
  }
}

export function createContextOS(config = {}) {
  return new ContextOS(config);
}
