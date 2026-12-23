// Multi-context manager (2026-12-21): plug/play contexts under ONE hard
// per-turn token cap. Context OS (context-os.mjs) pages a single address
// space; this coordinates many of them (repo, docs, chat, tools, memory,
// web, custom sources) so a turn never needs hundreds of thousands of
// tokens: protected recall first, then priority water-filling, cross-
// context dedupe + summary memoization, and frequent small compaction
// instead of rare giant summarize-and-pray.
import { ContextOS, SwapStore, estimateTokens, contentHash, summarize,
  extractKeywords, PAGE_KINDS, PINNED_KINDS } from "./context-os.mjs";

/** Hard-budget summary: extractive, but never over budget (no-punctuation
 *  text makes plain summarize() return the whole body). */
export function compactSummary(text, maxTokens = 160) {
  const budgetChars = Math.max(64, maxTokens * 4);
  const keys = extractKeywords(text, 12).join(" ");
  const head = `[compacted; keys: ${keys}] `;
  const extract = summarize(text, maxTokens);
  const body = extract.length <= budgetChars ? extract
    : String(text).slice(0, budgetChars);
  return (head + body).slice(0, budgetChars);
}

export const MULTI_CONTEXT_VERSION = "1.0.0";
export const TURN_CAP = Object.freeze({
  defaultTokens: 32_000,   // a turn is a working set, not an archive dump
  maxTokens: 64_000,       // hard ceiling unless caller explicitly overrides
  minTokens: 1_000,
});
export const PLUG_KINDS = Object.freeze(
  ["task", "repo", "docs", "chat", "tools", "memory", "web", "custom"]);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export class MultiContextError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/** Resolve a turn cap: default 32k, clamped to 64k unless allowLarge.
 *  Non-finite requests (Infinity/NaN/garbage) fall back to the default:
 *  an infinite cap is not a cap (measured: allowLarge+Infinity -> Infinity). */
export function resolveTurnCap(requested, { allowLarge = false } = {}) {
  const n = Number(requested);
  const want = Number.isFinite(n) && n > 0 ? n : TURN_CAP.defaultTokens;
  const cap = allowLarge ? want : Math.min(want, TURN_CAP.maxTokens);
  return Math.max(TURN_CAP.minTokens, Math.floor(cap));
}

/** Would ContextOS pin/protect a page ingested from this item? Mirrors
 *  Page: constraints are protected; goal/verdict/system and preferences
 *  memory pin by default unless the caller explicitly unpins. */
function isProtectedClass(item) {
  const kind = item?.kind ?? "fact";
  if (kind === "constraint") return true;
  if (item?.pinned != null) return item.pinned === true;
  return PINNED_KINDS.has(kind) || item?.memory === "preferences";
}

class Plug {
  constructor({ id, kind = "custom", priority = 5, budgetTokens = 32_000,
    loader = null, enabled = true }) {
    if (!id || typeof id !== "string")
      throw new MultiContextError("BAD_PLUG", "plug id required");
    this.id = id;
    this.kind = PLUG_KINDS.includes(kind) ? kind : "custom";
    // Priority 0 is a real priority (lowest), not "unset" (measured:
    // `Number(0) || 5` silently promoted it to the default 5).
    const prio = Number(priority);
    this.priority = clamp(Number.isFinite(prio) ? prio : 5, 0, 10);
    this.enabled = enabled !== false;
    this.loader = typeof loader === "function" ? loader : null;
    const budget = Number(budgetTokens);
    this.os = new ContextOS({
      frameBudgetTokens: Number.isFinite(budget) && budget > 0
        ? Math.floor(budget) : 32_000,
      name: id, swap: new SwapStore() });
    this.hashClass = new Map(); // item hash -> protected-class copy held?
    this.ingestedTokens = 0;
    this.dedupedTokens = 0;
    this.lastRefreshAt = null;
  }
}

export class MultiContextManager {
  constructor({ turnCapTokens = TURN_CAP.defaultTokens, allowLarge = false,
    compactEveryTurns = 4, compactAtRatio = 0.7, compactBatch = 8,
    summaryTokens = 160 } = {}) {
    this.turnCap = resolveTurnCap(turnCapTokens, { allowLarge });
    this.compactEveryTurns = Math.max(1, compactEveryTurns);
    this.compactAtRatio = clamp(compactAtRatio, 0.1, 0.99);
    this.compactBatch = Math.max(1, compactBatch);
    this.summaryTokens = summaryTokens;
    this.plugs = new Map();          // id -> Plug (plug/play registry)
    this.hashOwner = new Map();      // content hash -> plug id (global dedupe)
    this.summaryMemo = new Map();    // content hash -> summary text (memo)
    this.turn = 0;
    this.turnTokens = [];            // per-turn assembled tokens (telemetry)
    this.stats = { ingested: 0, deduped: 0, dedupedTokens: 0,
      compactions: 0, compactedPages: 0, compactionSavedTokens: 0,
      memoHits: 0, protectedOverflows: 0 };
  }

  // ---------------------------------------------------------- plug/play
  /** Plug a context in. loader: async () => [{kind,text,key,...}] refreshable. */
  plug(opts) {
    const plug = new Plug(opts);
    if (this.plugs.has(plug.id))
      throw new MultiContextError("EXISTS", `context ${plug.id} already plugged`);
    this.plugs.set(plug.id, plug);
    return this.#plugView(plug);
  }
  unplug(id) {
    if (!this.plugs.delete(id)) return false;
    // Release this plug's dedupe ownership, or replugging identical
    // content dedupes against the dead plug and the content is lost
    // (measured: re-ingest added=0 deduped=1, absent from the turn).
    // Constraint copies bypass dedupe, so a surviving plug may still
    // hold a released hash — transfer ownership to it instead of
    // freeing the hash and storing a duplicate later.
    const released = new Set();
    for (const [hash, owner] of this.hashOwner)
      if (owner === id) { this.hashOwner.delete(hash); released.add(hash); }
    if (released.size)
      for (const plug of this.plugs.values()) {
        // Item hashes first: split pages carry chunk hashes, not the
        // ingested item hash, so page scan alone misses large copies.
        for (const hash of plug.hashClass.keys())
          if (released.has(hash) && !this.hashOwner.has(hash))
            this.hashOwner.set(hash, plug.id);
        for (const page of plug.os.pages.values())
          if (released.has(page.hash) && !this.hashOwner.has(page.hash))
            this.hashOwner.set(page.hash, plug.id);
      }
    return true;
  }
  setEnabled(id, enabled) {
    const plug = this.#need(id); plug.enabled = enabled !== false;
    return this.#plugView(plug);
  }
  setPriority(id, priority) {
    const plug = this.#need(id);
    plug.priority = clamp(Number(priority) || 0, 0, 10);
    return this.#plugView(plug);
  }
  #need(id) {
    const plug = this.plugs.get(id);
    if (!plug) throw new MultiContextError("NO_PLUG", `no context plugged: ${id}`);
    return plug;
  }
  #plugView(plug) {
    return { id: plug.id, kind: plug.kind, priority: plug.priority,
      enabled: plug.enabled, pages: plug.os.pages.size,
      residentTokens: plug.os.residentTokens, budgetTokens: plug.os.budget,
      ingestedTokens: plug.ingestedTokens, dedupedTokens: plug.dedupedTokens,
      lastRefreshAt: plug.lastRefreshAt };
  }
  /** Refresh a plug from its loader (plug/play source). Dedupes globally. */
  async refresh(id) {
    const plug = this.#need(id);
    if (!plug.loader)
      throw new MultiContextError("NO_LOADER", `context ${id} has no loader`);
    const items = await plug.loader();
    plug.lastRefreshAt = Date.now();
    return this.ingest(id, items ?? []);
  }

  // -------------------------------------------------------------- ingest
  /**
   * Ingest items into a plug. Identical content already held by ANY plug
   * is not stored twice (global dedupe); the saved tokens are counted.
   */
  ingest(id, items) {
    const plug = this.#need(id);
    if (items != null && !Array.isArray(items))
      throw new MultiContextError("BAD_ITEMS", "items must be an array");
    const batch = items ?? [];
    // Validate the whole batch before mutating anything: an unknown kind
    // mid-batch used to leave earlier items ingested, stats counted, and
    // the rejected item's hash registered as owned — so retrying that
    // content as a valid kind deduped against a page that never existed
    // and the content was silently lost (measured).
    for (const item of batch) {
      const kind = item?.kind ?? "fact";
      if (!PAGE_KINDS.includes(kind))
        throw new MultiContextError("BAD_KIND", `unknown page kind ${kind}`);
    }
    let added = 0, deduped = 0;
    for (const item of batch) {
      const text = String(item?.text ?? item?.content ?? "");
      if (!text) continue;
      const hash = contentHash(text);
      const tokens = estimateTokens(text);
      plug.ingestedTokens += tokens;
      this.stats.ingested++;
      const protectedClass = isProtectedClass(item);
      const held = plug.hashClass.get(hash);
      // Dedupe ownership (step 66): ordinary content is stored once
      // globally, but protected-class content (pinned/constraint/goal/
      // verdict/system/preferences) gets a copy in EACH plug that
      // ingests it — single-owner dedupe meant disabling the owner plug
      // silently dropped pinned recall another enabled plug had also
      // ingested (measured). Same-plug re-ingest dedupes instead of
      // stacking copies (measured: 50 refreshes -> 50 constraint pages),
      // except a fact copy upgraded to protected class, which stores
      // the protected copy alongside.
      if ((held !== undefined && (held || !protectedClass)) ||
          (held === undefined && this.hashOwner.has(hash) &&
            !protectedClass)) {
        deduped++; plug.dedupedTokens += tokens;
        this.stats.deduped++; this.stats.dedupedTokens += tokens;
        continue;
      }
      plug.os.alloc({ kind: item.kind ?? "fact", text, key: item.key ?? null,
        pinned: item.pinned ?? null, value: item.value ?? 1,
        source: item.source ?? id, memory: item.memory ?? null,
        confidence: item.confidence ?? null });
      plug.hashClass.set(hash, protectedClass || held === true);
      if (!this.hashOwner.has(hash)) this.hashOwner.set(hash, id);
      added++;
    }
    return { plug: id, added, deduped };
  }

  // ------------------------------------------------- frequent compaction
  /**
   * Small, frequent compaction: summarize a few cold large pages and page
   * the originals out (lossless — swap keeps them, summaries keep source).
   * Summary text is memoized by content hash, so identical content in any
   * context is summarized once ever. Runs every N turns or under pressure,
   * never as one giant blocking pass. Protected/pinned never compacted.
   */
  maybeCompact({ force = false } = {}) {
    const due = force || this.turn % this.compactEveryTurns === 0;
    let pages = 0, saved = 0;
    for (const plug of this.plugs.values()) {
      if (!plug.enabled) continue;
      const pressure = plug.os.residentTokens / plug.os.budget;
      if (!due && pressure < this.compactAtRatio) continue;
      const cold = [...plug.os.pages.values()]
        .filter((p) => p.resident && !p.pinned && !p.protected &&
          p.kind !== "summary" && p.tokens > 512)
        .sort((a, b) => a.accessCount - b.accessCount || b.tokens - a.tokens)
        .slice(0, this.compactBatch);
      for (const page of cold) {
        let summaryText = this.summaryMemo.get(page.hash);
        if (summaryText) this.stats.memoHits++;
        else {
          summaryText = compactSummary(page.text, this.summaryTokens);
          this.summaryMemo.set(page.hash, summaryText);
        }
        const before = page.tokens;
        const existingSummary = [...plug.os.pages.values()].find((p) =>
          p.kind === "summary" && (p.parentId === page.id ||
            (page.key && p.key === `${page.key}:summary`)));
        if (!existingSummary) {
          plug.os.alloc({ kind: "summary", text: summaryText,
            key: page.key ? `${page.key}:summary` : null,
            source: `summary:${page.id}`, parentId: page.id,
            value: page.value, memory: "history" });
        }
        try { plug.os.pageOut(page.id); } catch { /* raced pinned: keep */ }
        pages++; saved += Math.max(0, before - estimateTokens(summaryText));
      }
      plug.os.compact();
    }
    if (pages) {
      this.stats.compactions++;
      this.stats.compactedPages += pages;
      this.stats.compactionSavedTokens += saved;
    }
    return { compactedPages: pages, savedTokens: saved };
  }

  // --------------------------------------------------------- turn assembly
  /**
   * Assemble one turn under the hard cap. Hierarchy: protected/pinned
   * recall first (never dropped; overflow is loud), remaining budget is
   * water-filled across enabled plugs by priority, each plug relevance-
   * queries its own pages, results merge deduped by content hash.
   * Total tokens <= cap unless protected alone exceeds it.
   */
  assembleTurn(task = "", { capTokens = null, allowLarge = false } = {}) {
    this.turn++;
    const cap = capTokens == null ? this.turnCap
      : resolveTurnCap(capTokens, { allowLarge });
    const compaction = this.maybeCompact();
    const enabled = [...this.plugs.values()].filter((p) => p.enabled)
      .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));

    // Token accounting is over the EXACT assembled text — per-part
    // "[context ...]" headers and "\n\n" separators included. Counting
    // bodies only under-reported a measured turn by 607 tokens (570
    // reported vs 1177 assembled) and hid a protected cap breach.
    // estimateTokens is ceil(utf8Bytes/4), so track bytes and attribute
    // each part's incremental token delta to its plug: per-plug tokens
    // then sum exactly to the turn total.
    const parts = []; const seen = new Set();
    let usedBytes = 0, used = 0;
    const perPlug = {};
    const partFor = (plug, page, body) =>
      `[context ${plug.id} ${page.kind}${page.key ? ` ${page.key}` : ""}]\n${body}`;
    const projectedTokens = (part) => Math.ceil(
      (usedBytes + (parts.length ? 2 : 0) +
        Buffer.byteLength(part, "utf8")) / 4);
    const addPart = (plug, part) => {
      const next = projectedTokens(part);
      usedBytes += (parts.length ? 2 : 0) + Buffer.byteLength(part, "utf8");
      perPlug[plug.id].tokens += next - used;
      perPlug[plug.id].included++;
      used = next;
      parts.push(part);
    };

    // 1. Protected recall: pinned/protected pages from every plug.
    for (const plug of enabled) {
      perPlug[plug.id] = { tokens: 0, included: 0, deduped: 0,
        omitted: 0, omittedTokens: 0 };
      for (const page of plug.os.pages.values()) {
        if (!page.pinned && !page.protected) continue;
        if (seen.has(page.hash)) { perPlug[plug.id].deduped++; continue; }
        const body = page.resident ? page.text
          : plug.os.access(page.id, { prefetch: false }).text;
        seen.add(page.hash);
        addPart(plug, partFor(plug, page, body));
      }
    }
    const protectedTokens = used;
    const protectedOverflow = protectedTokens > cap;
    if (protectedOverflow) this.stats.protectedOverflows++;

    // 2. Water-fill the rest by priority weight, then redistribute cap
    //    that high-priority plugs left unused. Shares alone silently
    //    dropped relevant needles while most of the cap sat empty
    //    (measured: needle lost at 10/4000 tokens; 3/20 pages kept at
    //    608/4000). Redistribution passes keep priority order and only
    //    spend leftover cap; admission stays on the exact assembled
    //    estimate, so the cap still cannot be exceeded.
    const dedupedCounted = new Set();
    const fillPlug = (plug, queryBudget, limit) => {
      if (queryBudget <= 0 || used >= cap) return 0;
      const q = plug.os.query(String(task),
        { budgetTokens: queryBudget, limit });
      let added = 0;
      for (const hit of q.hits) {
        const page = plug.os.pages.get(hit.id);
        if (!page || page.pinned || page.protected) continue;
        if (seen.has(page.hash)) {
          const mark = `${plug.id}:${page.hash}`;
          if (!dedupedCounted.has(mark)) {
            dedupedCounted.add(mark);
            perPlug[plug.id].deduped++;
          }
          continue;
        }
        const part = partFor(plug, page, page.text);
        if (projectedTokens(part) > cap) continue;
        seen.add(page.hash);
        addPart(plug, part);
        added++;
      }
      return added;
    };
    const remaining = Math.max(0, cap - used);
    const weight = enabled.reduce((s, p) => s + p.priority + 1, 0) || 1;
    for (const plug of enabled) {
      if (used >= cap) break;
      const share = Math.floor(remaining * (plug.priority + 1) / weight);
      fillPlug(plug, Math.min(share, cap - used), 24);
    }
    // Query budget adds back this plug's already-included tokens: query()
    // re-picks included pages and charges them against its budget, which
    // would otherwise stall redistribution before the cap is reached.
    for (let pass = 0; used < cap && pass < 3; pass++) {
      let progress = false;
      for (const plug of enabled) {
        if (used >= cap) break;
        if (fillPlug(plug, cap - used + perPlug[plug.id].tokens, 128))
          progress = true;
      }
      if (!progress) break;
    }

    // 3. Cap honesty: relevant pages left out of the turn are counted,
    //    never silent. Relevance mirrors query(): any task term in
    //    key/kind/memory/body (swapped bodies read back from swap).
    const terms = extractKeywords(String(task), 24);
    let omittedRelevant = 0, omittedTokens = 0;
    if (terms.length)
      for (const plug of enabled)
        for (const page of plug.os.pages.values()) {
          if (page.pinned || page.protected || seen.has(page.hash))
            continue;
          const body = page.resident ? page.text
            : page.swapKey && plug.os.swap.slots.has(page.swapKey)
              ? plug.os.swap.get(page.swapKey) : "";
          const hay = `${page.key ?? ""} ${page.kind} ${page.memory} ${body}`
            .toLowerCase();
          if (!terms.some((term) => hay.includes(term))) continue;
          perPlug[plug.id].omitted++;
          perPlug[plug.id].omittedTokens += page.tokens;
          omittedRelevant++;
          omittedTokens += page.tokens;
        }
    this.turnTokens.push(used);
    if (this.turnTokens.length > 500) this.turnTokens.shift();
    return { text: parts.join("\n\n"), tokens: used, capTokens: cap,
      capUnusedTokens: Math.max(0, cap - used),
      omittedRelevant, omittedTokens,
      protectedTokens, protectedOverflow, perPlug, compaction,
      turn: this.turn };
  }

  // ------------------------------------------------------------ telemetry
  telemetry() {
    const turns = this.turnTokens;
    const naive = [...this.plugs.values()]
      .reduce((s, p) => s + p.ingestedTokens, 0);
    return {
      version: MULTI_CONTEXT_VERSION, turn: this.turn, turnCap: this.turnCap,
      plugs: [...this.plugs.values()].map((p) => this.#plugView(p)),
      stats: { ...this.stats, summaryMemoEntries: this.summaryMemo.size },
      turnTokens: turns.length ? {
        last: turns.at(-1), max: Math.max(...turns),
        avg: Math.round(turns.reduce((a, b) => a + b, 0) / turns.length),
      } : null,
      naiveIngestedTokens: naive,
      savedVsNaivePct: naive && turns.length
        ? Math.round(1000 * (1 - turns.at(-1) / naive)) / 10 : null,
    };
  }
  /** UI-ready view: plug cards + cap meter + savings (no bodies). */
  view() {
    const t = this.telemetry();
    return { ...t, capUsedPct: t.turnTokens
      ? Math.round(1000 * t.turnTokens.last / t.turnCap) / 10 : 0 };
  }
}

/**
 * Deterministic synthetic benchmark: many contexts, heavy duplication,
 * protected constraints, relevant needles. Reports managed turn tokens vs
 * naive dump-everything, and whether protected + needle recall survived.
 * Synthetic only — real-run savings must be measured on real runs.
 */
export function benchmarkMultiContext({ contexts = 6, itemsPerContext = 60,
  itemWords = 220, capTokens = TURN_CAP.defaultTokens } = {}) {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const words = "gateway daemon checkpoint token budget prompt tool file render proxy vault auth compute preview scheduler memory".split(" ");
  const body = (tag) => `${tag} ` + Array.from({ length: itemWords },
    () => words[Math.floor(rnd() * words.length)]).join(" ");
  const mgr = new MultiContextManager({ turnCapTokens: capTokens });
  const shared = body("shared boilerplate license header");
  let naive = 0;
  for (let c = 0; c < contexts; c++) {
    const id = `ctx-${c}`;
    mgr.plug({ id, kind: PLUG_KINDS[c % PLUG_KINDS.length],
      priority: 10 - c, budgetTokens: 64_000 });
    const items = [{ kind: "constraint", key: `rule-${c}`,
      text: `NEVER break rule ${c} for the gateway checkpoint.` }];
    for (let i = 0; i < itemsPerContext; i++) {
      const text = i % 5 === 0 ? shared : body(`${id} item ${i}`);
      items.push({ kind: "fact", key: `${id}-${i}`, text });
      naive += estimateTokens(text);
    }
    items.push({ kind: "fact", key: `${id}-needle`,
      text: `needle-${c}: the gateway checkpoint token budget answer is ${c * 111}.` });
    mgr.ingest(id, items);
  }
  const turn = mgr.assembleTurn("gateway checkpoint token budget needle");
  const protectedKept = Array.from({ length: contexts },
    (_, c) => turn.text.includes(`NEVER break rule ${c}`)).every(Boolean);
  const needlesKept = Array.from({ length: contexts },
    (_, c) => turn.text.includes(`needle-${c}`)).filter(Boolean).length;
  return { synthetic: true, contexts, itemsPerContext, naiveTokens: naive,
    turnTokens: turn.tokens, capTokens: turn.capTokens,
    savedPct: Math.round(1000 * (1 - turn.tokens / naive)) / 10,
    protectedKept, needlesKept, telemetry: mgr.telemetry() };
}
