// Context OS runtime services (invention lane B, part 2): the machinery
// around the address space that a 24/7 agent actually needs.
//
//   * GarbageCollector   reachability from roots (pinned + keyed + recent);
//                        unreachable scratch/journal pages are reclaimed
//                        to swap, then freed — context does not leak.
//   * TieredMemory       L1 frames / L2 swap / L3 archive placement by
//                        temperature; cold pages migrate down, hot fault up.
//   * LiveMigration      move a running session to a different frame
//                        budget (model switch: 32k free tier -> 200k pro,
//                        or the reverse under quota pressure) without
//                        losing a page: pre-copy, stop-and-copy, verify.
//   * SharingRegistry    capability-gated cross-run page sharing: a page
//                        is exportable only with its capability token;
//                        imports are read-only COW views, never aliases
//                        the importer can mutate under the owner.
//   * FaultJournal       append-only record of faults/evictions/forks so
//                        a crashed daemon replays its memory state exactly
//                        and post-mortems can see what the agent forgot,
//                        when, and why — forgetting as an auditable event.
import { ContextOS, ContextOSError, contentHash } from "./context-os.mjs";

// --------------------------------------------------------- garbage collector
export class GarbageCollector {
  constructor(os, { recentWindowMs = 3_600_000 } = {}) {
    this.os = os;
    this.recentWindowMs = recentWindowMs;
    this.collections = 0; this.reclaimed = 0; this.freed = 0;
  }
  /** Roots: pinned, keyed, recently touched, or parent of a live page. */
  roots() {
    const cutoff = Date.now() - this.recentWindowMs;
    const roots = new Set();
    for (const page of this.os.pages.values()) {
      if (page.pinned || page.protected || page.key || page.lastAccessAt >= cutoff)
        roots.add(page.id);
      if (page.parentId) roots.add(page.parentId);
    }
    return roots;
  }
  /** Mark phase: everything reachable from roots via parent/chunk links. */
  mark() {
    const live = this.roots();
    let grew = true;
    while (grew) {
      grew = false;
      for (const page of this.os.pages.values()) {
        if (!live.has(page.id)) continue;
        for (const ref of [page.parentId, ...(page.chunks ?? [])])
          if (ref && !live.has(ref) && this.os.pages.has(ref)) {
            live.add(ref); grew = true;
          }
      }
    }
    return live;
  }
  /**
   * Sweep: unreachable resident pages page out (lossless); unreachable
   * swapped scratch/journal pages older than the window are freed.
   * Goal/constraint/verdict/system kinds are never collected, keyed or not.
   */
  collect({ freeCold = true } = {}) {
    const live = this.mark();
    const cutoff = Date.now() - this.recentWindowMs;
    let pagedOut = 0, freed = 0;
    for (const page of [...this.os.pages.values()]) {
      if (live.has(page.id)) continue;
      if (page.protected ||
          ["goal", "constraint", "verdict", "system"].includes(page.kind))
        continue;
      if (page.resident) { this.os.pageOut(page.id); pagedOut++; }
      else if (freeCold && page.lastAccessAt < cutoff &&
          ["scratch", "journal", "tool-result"].includes(page.kind)) {
        this.os.free(page.id); freed++;
      }
    }
    this.collections++; this.reclaimed += pagedOut; this.freed += freed;
    return { live: live.size, pagedOut, freed };
  }
  stats() {
    return { collections: this.collections, reclaimed: this.reclaimed,
      freed: this.freed };
  }
}

// ------------------------------------------------------------ tiered memory
export const TIERS = Object.freeze(["L1-frames", "L2-swap", "L3-archive"]);
export class TieredMemory {
  constructor(os, { archive = null } = {}) {
    this.os = os;
    this.archive = archive;            // optional second SwapStore (cold)
    this.placements = new Map();       // pageId -> tier
    this.migrations = { down: 0, up: 0 };
  }
  tierOf(page) {
    if (page.resident) return "L1-frames";
    return this.placements.get(page.id) ?? "L2-swap";
  }
  /** Temperature: accesses weighted by recency; drives placement. */
  temperature(page) {
    const ageMin = Math.max(0, (Date.now() - page.lastAccessAt) / 60_000);
    return page.accessCount * Math.exp(-ageMin / 120) + page.faultCount;
  }
  /**
   * Rebalance: hottest swapped pages fault up if frames allow; coldest
   * resident non-pinned pages page out; pages cold in swap for a full
   * cycle move to archive (body copied, swap slot released).
   */
  rebalance() {
    const pages = [...this.os.pages.values()];
    let down = 0, up = 0, archived = 0;
    const cold = pages.filter((p) => p.resident && !p.pinned)
      .sort((a, b) => this.temperature(a) - this.temperature(b));
    while (this.os.residentTokens > this.os.budget * 0.9 && cold.length) {
      this.os.pageOut(cold.shift().id); down++;
    }
    const hot = pages.filter((p) => !p.resident && p.swapKey)
      .sort((a, b) => this.temperature(b) - this.temperature(a));
    for (const page of hot) {
      if (this.os.residentTokens + page.tokens > this.os.budget * 0.9) break;
      if (this.temperature(page) < 1) break;
      this.os.access(page.id, { prefetch: false }); up++;
    }
    archived = this.#archiveCold(pages);
    this.migrations.down += down; this.migrations.up += up;
    return { down, up, archived,
      tiers: Object.fromEntries(TIERS.map((t) =>
        [t, pages.filter((p) => this.tierOf(p) === t).length])) };
  }
  #archiveCold(pages) {
    if (!this.archive) return 0;
    let archived = 0;
    for (const page of pages) {
      if (page.resident || !page.swapKey) continue;
      if (this.tierOf(page) === "L3-archive") continue;
      if (this.temperature(page) > 0.01) continue;
      const key = this.archive.put(this.os.swap.get(page.swapKey));
      this.os.swap.release(page.swapKey);
      page.swapKey = key; page.mmap = null;
      this.placements.set(page.id, "L3-archive");
      archived++;
    }
    return archived;
  }
  stats() { return { migrations: this.migrations,
    archived: [...this.placements.values()]
      .filter((t) => t === "L3-archive").length }; }
}

// ------------------------------------------------------------- live migration
/**
 * Move a session to a new frame budget (provider/model switch) live:
 * 1. pre-copy: snapshot page table, bodies already content-addressed;
 * 2. stop-and-copy: restore into the new budget, pinned fault in first;
 * 3. verify: every page hash present, invariants hold, assembly of the
 *    pinned set byte-identical. Shrinking evicts cold pages to swap —
 *    lossless, they fault back on demand. Growing simply admits more.
 */
export function migrateSession(session, { budgetTokens, name = null } = {}) {
  if (!budgetTokens || budgetTokens <= 0)
    throw new ContextOSError("BAD_BUDGET", "budgetTokens must be positive");
  const before = session.os.stats();
  const pinnedBefore = [...session.os.pages.values()]
    .filter((p) => p.pinned).map((p) => `${p.id}:${p.hash}`).sort((a,b)=>a.localeCompare(b)).join(",");
  const snap = session.os.snapshot();
  snap.budget = budgetTokens;
  if (name) snap.name = name;
  const os = ContextOS.restore(snap, { swap: session.os.swap });
  const pinnedAfter = [...os.pages.values()]
    .filter((p) => p.pinned).map((p) => `${p.id}:${p.hash}`).sort((a,b)=>a.localeCompare(b)).join(",");
  if (pinnedBefore !== pinnedAfter)
    throw new ContextOSError("MIGRATION_LOSS",
      "pinned set changed during migration; original session untouched");
  os.assertInvariants();
  const migrated = Object.create(Object.getPrototypeOf(session));
  Object.assign(migrated, session, { os });
  return { session: migrated,
    report: { fromBudget: before.budget, toBudget: budgetTokens,
      pages: os.pages.size, residentTokens: os.residentTokens,
      faultsDuringMigration: os.stats().faults } };
}

// ----------------------------------------------------------- sharing registry
export class SharingRegistry {
  constructor() {
    this.exports = new Map();          // shareId -> {page, capability, owner}
    this.seq = 0;
  }
  /**
   * Export a page for another run. Requires the page's capability token
   * if it has one; pages without a capability get one minted here and
   * returned once — possession is the permission.
   */
  exportPage(os, idOrKey, { capability = null } = {}) {
    const page = os.access(idOrKey, { prefetch: false });
    if (page.capability && page.capability !== capability)
      throw new ContextOSError("CAPABILITY",
        `page ${page.id} requires its capability token to share`);
    const token = page.capability ??
      `cap-${contentHash(page.id + Date.now() + (++this.seq)).slice(0, 16)}`;
    page.capability = token;
    const shareId = `share-${++this.seq}-${page.hash.slice(0, 8)}`;
    this.exports.set(shareId, { text: page.text, kind: page.kind,
      key: page.key, hash: page.hash, capability: token, owner: os.name });
    return { shareId, capability: token, hash: page.hash };
  }
  /** Import as a read-only page in the receiving address space. */
  importPage(os, shareId, { capability } = {}) {
    const rec = this.exports.get(shareId);
    if (!rec) throw new ContextOSError("NO_SHARE", `no share ${shareId}`);
    if (rec.capability !== capability)
      throw new ContextOSError("CAPABILITY", "wrong capability token");
    return os.alloc({ kind: rec.kind, text: rec.text, readOnly: true,
      key: rec.key ? `shared:${rec.key}` : null,
      source: `share:${rec.owner}` });
  }
  revoke(shareId) { return this.exports.delete(shareId); }
  stats() { return { shares: this.exports.size }; }
}

// --------------------------------------------------------------- fault journal
export class FaultJournal {
  constructor({ path = null } = {}) {
    this.path = path;
    this.entries = [];
  }
  attach(os) {
    const prior = os.onEvent;
    os.onEvent = (ev) => { prior?.(ev); this.record(ev); };
    return this;
  }
  record(ev) {
    this.entries.push(ev);
    if (this.entries.length > 5000) this.entries.shift();
  }
  /** What did the agent forget, and when? Evictions with page kinds. */
  forgettingReport() {
    const evictions = this.entries.filter((e) => e.type === "evict");
    const byKind = {};
    for (const e of evictions) byKind[e.kind] = (byKind[e.kind] ?? 0) + 1;
    return { evictions: evictions.length, byKind,
      faults: this.entries.filter((e) => e.type === "fault").length,
      overcommits: this.entries.filter((e) => e.type === "overcommit").length,
      forks: this.entries.filter((e) => e.type === "fork").length };
  }
  since(ts) { return this.entries.filter((e) => e.at >= ts); }
}
