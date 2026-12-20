import test from "node:test";
import assert from "node:assert/strict";
import {
  ContextOS,
  ContextOSError,
  createContextOS,
  estimateTokens,
  extractKeywords,
  hashContent,
  summarize,
  tokenize,
  PAGE_OVERHEAD_TOKENS,
} from "../daemon/runs/intelligence/context-os.mjs";

// 4-letter words cost exactly 1 token each under the estimator, which makes
// page sizes in these tests exact rather than approximate.
const body = (word, n) => `${word} `.repeat(n).trim();
const make = (config = {}) =>
  createContextOS({ capacityTokens: 100000, autoGovern: false, ...config });
const codeOf = (fn) => {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof ContextOSError, `expected ContextOSError, got ${err}`);
    return err.code;
  }
  assert.fail("expected a throw");
};

test("estimateTokens: deterministic ruler, punctuation, CJK, monotonic", () => {
  assert.equal(estimateTokens(""), 0);
  assert.equal(estimateTokens(null), 0);
  assert.equal(estimateTokens("code"), 1);
  assert.equal(estimateTokens("abcdefgh"), 2);
  // hello=2, ","=1, world=2, "!"=1
  assert.equal(estimateTokens("hello, world!"), 6);
  assert.equal(estimateTokens("你好世界"), 4);
  assert.equal(estimateTokens("a  b\n\nc"), 3);
  let prev = 0;
  let text = "";
  for (const chunk of ["alpha ", "beta gamma ", "delta!", " epsilon zeta"]) {
    text += chunk;
    const now = estimateTokens(text);
    assert.ok(now >= prev, "appending never lowers the count");
    prev = now;
  }
  assert.equal(estimateTokens(text), estimateTokens(text));
});

test("hashContent / tokenize / extractKeywords are deterministic", () => {
  assert.equal(hashContent("winkit"), hashContent("winkit"));
  assert.notEqual(hashContent("winkit"), hashContent("winkiu"));
  assert.match(hashContent("x"), /^[0-9a-f]{8}$/);
  assert.deepEqual(tokenize("The Quick, brown FOX and the lazy dog"), [
    "quick",
    "brown",
    "fox",
    "lazy",
    "dog",
  ]);
  assert.deepEqual(extractKeywords("beta alpha beta gamma alpha beta", 2), [
    { term: "beta", count: 3 },
    { term: "alpha", count: 2 },
  ]);
  // Frequency ties break alphabetically: a total order, no run-to-run drift.
  assert.deepEqual(
    extractKeywords("zebra mango apple").map((k) => k.term),
    ["apple", "mango", "zebra"],
  );
});

test("summarize: extractive, budgeted, ordered, deterministic", () => {
  const text = [
    "Deployment uses the blue green rollout strategy for safety.",
    "The cafeteria menu changes every Tuesday at noon.",
    "Blue green rollout keeps the previous version warm for rollback.",
    "Someone left a bicycle near the loading dock entrance.",
    "Rollback during deployment restores the previous blue version.",
  ].join(" ");
  const summary = summarize(text, 30);
  assert.ok(estimateTokens(summary) <= 30);
  assert.equal(summary, summarize(text, 30));
  assert.match(summary, /blue|deployment|rollback/i);
  assert.equal(summarize("short text", 100), "short text");
  assert.equal(summarize("", 10), "");
  const huge = summarize(body("word", 1000), 40);
  assert.ok(estimateTokens(huge) <= 40);
});

test("addPage: typed pages, constraint protection, exact accounting", () => {
  const os = make();
  const rule = os.addPage({
    type: "constraint",
    title: "Rule",
    content: body("rule", 10),
  });
  assert.equal(rule.id, "p000001");
  assert.equal(rule.pinned, true);
  assert.equal(rule.protected, true);
  assert.equal(rule.tier, "hot");
  assert.equal(rule.tokens, 10 + estimateTokens("Rule") + PAGE_OVERHEAD_TOKENS);
  assert.equal(rule.residentTokens, rule.tokens);
  assert.equal(rule.value, 10);

  const code = os.addPage({ type: "code", title: "Auth", content: body("code", 50), tags: ["Auth", "auth", " login "] });
  assert.equal(code.id, "p000002");
  assert.equal(code.pinned, false);
  assert.deepEqual(code.tags, ["auth", "login"]);
  assert.equal(code.valueDensity, code.value / code.tokens);

  os.addPage({ type: "plan", title: "Plan", content: body("plan", 20) });
  os.addPage({ type: "evidence", title: "Log", content: body("logs", 20) });
  os.addPage({ type: "conversation", title: "Chat", content: body("chat", 20) });
  assert.equal(os.size, 5);
  assert.equal(os.listPages({ type: "code" }).length, 1);
  assert.equal(os.workingSet().length, 5);
  assert.equal(os.stats().byType.constraint, 1);
  assert.ok(os.audit().ok);
});

test("validation: bad config, type, content, duplicate, missing page", () => {
  assert.equal(codeOf(() => createContextOS({ capacityTokens: 0 })), "invalid-config");
  assert.equal(
    codeOf(() => createContextOS({ lowWatermark: 0.95, highWatermark: 0.9 })),
    "invalid-config",
  );
  const os = make();
  assert.equal(codeOf(() => os.addPage({ type: "memo", content: "x" })), "invalid-page");
  assert.equal(codeOf(() => os.addPage({ type: "code", content: "  " })), "invalid-page");
  assert.equal(
    codeOf(() => os.addPage({ type: "constraint", content: "rule", tier: "cold" })),
    "invalid-page",
  );
  os.addPage({ id: "fixed", type: "code", content: body("code", 5) });
  assert.equal(
    codeOf(() => os.addPage({ id: "fixed", type: "code", content: body("code", 5) })),
    "duplicate",
  );
  assert.equal(codeOf(() => os.peek("nope")), "not-found");
  assert.equal(codeOf(() => os.faultIn("nope")), "not-found");
});

test("pin/unpin: pinned pages fault in and refuse demotion; constraints refuse unpin", () => {
  const os = make();
  const page = os.addPage({ type: "evidence", title: "Log", content: body("logs", 80), tier: "warm" });
  assert.equal(page.tier, "warm");
  const pinned = os.pin(page.id);
  assert.equal(pinned.tier, "hot");
  assert.equal(codeOf(() => os.demote(page.id)), "protected");
  assert.equal(codeOf(() => os.compress(page.id)), "protected");
  os.unpin(page.id);
  assert.equal(os.demote(page.id).to, "warm");

  const rule = os.addPage({ type: "constraint", title: "Rule", content: body("rule", 5) });
  assert.equal(codeOf(() => os.unpin(rule.id)), "protected");
  assert.equal(codeOf(() => os.demote(rule.id)), "protected");
  assert.ok(os.audit().ok);
});

test("swap tiers: hot -> warm -> cold -> compressed, resident shrinks, lineage kept", () => {
  const os = make();
  const page = os.addPage({
    type: "conversation",
    title: "Chat",
    content: Array.from({ length: 40 }, (_, i) => `Sentence ${i} discusses deployment rollback safety checks.`).join(" "),
  });
  const hotResident = page.residentTokens;
  assert.equal(os.demote(page.id).to, "warm");
  let view = os.peek(page.id);
  assert.ok(view.summary && view.summaryTokens < view.tokens);
  assert.ok(view.residentTokens < hotResident);
  assert.equal(view.swapTokens, estimateTokens(view.content), "full text retained in swap");
  assert.equal(view.lineage.summary.method, "extractive-v1");
  assert.equal(view.lineage.summary.originalHash, view.hash);

  assert.equal(os.demote(page.id).to, "cold");
  view = os.peek(page.id);
  assert.equal(view.residentTokens, estimateTokens("Chat") + 8, "cold keeps only a stub");
  assert.ok(view.swapTokens > 0);

  assert.equal(os.demote(page.id).to, "compressed");
  view = os.peek(page.id);
  assert.equal(view.lossy, true);
  assert.equal(view.swapTokens, 0, "compressed drops the full text");
  assert.equal(view.content, view.summary);
  assert.ok(view.lineage.compression.originalTokens > view.lineage.compression.summaryTokens);
  assert.equal(view.tokens > view.residentTokens, true, "naive cost still remembers the original");
  assert.ok(os.audit().ok);

  // Faulting a compressed page serves the summary and stays honest about it.
  const served = os.access(page.id);
  assert.equal(served.faulted, true);
  assert.equal(served.tier, "compressed");
  assert.equal(served.lossy, true);
  assert.equal(codeOf(() => os.pin(page.id)), "lossy");
});

test("demand paging: query faults in relevant pages, always carries constraints", () => {
  const os = make();
  const rule = os.addPage({ type: "constraint", title: "Rule", content: "Never skip the approval gate." });
  const auth = os.addPage({
    type: "code",
    title: "Password login handler",
    content: "The login handler verifies the password hash and issues a session token.",
    tier: "cold",
  });
  os.addPage({
    type: "conversation",
    title: "Lunch chat",
    content: "We discussed sandwiches and the weather forecast for Saturday.",
  });
  const result = os.query("how does password login work");
  const ids = result.pages.map((p) => p.id);
  assert.ok(ids.includes(rule.id), "constraint always resident in the payload");
  assert.ok(ids.includes(auth.id));
  assert.deepEqual(result.faults, [auth.id]);
  assert.equal(os.peek(auth.id).tier, "hot", "faulted into the working set");
  assert.equal(result.pages.find((p) => p.id === auth.id).reason, "faulted-in");
  assert.equal(result.pages.find((p) => p.id === rule.id).reason, "pinned-constraint");
  assert.equal(result.totalTokens, result.pages.reduce((s, p) => s + p.tokens, 0));
  assert.ok(!ids.some((id) => os.peek(id).title === "Lunch chat"), "irrelevant page not loaded");

  const noMatch = os.query("quantum chromodynamics lattice");
  assert.deepEqual(noMatch.pages.map((p) => p.id), [rule.id]);
  assert.deepEqual(noMatch.faults, []);
});

test("query: title matches outrank body matches; limit and budget are honored", () => {
  const os = make();
  const titled = os.addPage({ type: "code", title: "Rollback procedure", content: body("misc", 30) });
  const buried = os.addPage({
    type: "conversation",
    title: "Chat",
    content: `we mentioned rollback once ${body("chat", 30)}`,
  });
  const { results } = os.search("rollback");
  assert.equal(results[0].id, titled.id);
  assert.ok(results[0].score > results.find((r) => r.id === buried.id).score);

  const limited = os.query("rollback", { limit: 1, includeConstraints: false });
  assert.equal(limited.pages.length, 1);
  assert.equal(limited.pages[0].id, titled.id);
});

test("query budget: an oversized relevant page is skipped for a smaller one", () => {
  const os = make();
  const rule = os.addPage({ type: "constraint", title: "Rule", content: body("rule", 4) });
  const big = os.addPage({
    type: "code",
    title: "Deploy deploy deploy",
    content: `deploy ${body("code", 400)}`,
  });
  const small = os.addPage({
    type: "plan",
    title: "Note",
    content: `deploy ${body("plan", 10)}`,
  });
  const budget = os.peek(rule.id).tokens + os.peek(small.id).tokens;
  const result = os.query("deploy", { budgetTokens: budget });
  const ids = result.pages.map((p) => p.id);
  assert.ok(!ids.includes(big.id));
  assert.ok(ids.includes(small.id));
  assert.ok(result.totalTokens <= budget);
});

test("TLB: repeat query hits cache, mutation invalidates, size 0 disables", () => {
  const os = make();
  os.addPage({ type: "code", title: "Auth", content: "password login session token handling", tier: "warm" });
  const first = os.query("password login");
  assert.equal(first.fromCache, false);
  assert.equal(first.faults.length, 1);
  const second = os.query("password login");
  assert.equal(second.fromCache, true);
  assert.deepEqual(second.faults, []);
  assert.deepEqual(second.pages.map((p) => p.id), first.pages.map((p) => p.id));
  assert.equal(os.stats().tlb.hits, 1);
  assert.equal(os.stats().tlb.hitRate, 0.5);

  os.addPage({ type: "plan", title: "Later", content: body("plan", 5) });
  const third = os.query("password login");
  assert.equal(third.fromCache, false, "mutation bumped the generation");

  const noTlb = make({ tlbSize: 0 });
  noTlb.addPage({ type: "code", title: "Auth", content: "password login session" });
  noTlb.query("password");
  assert.equal(noTlb.query("password").fromCache, false);
});

test("search is pure: no tick, generation, or tier changes", () => {
  const os = make();
  os.addPage({ type: "code", title: "Auth", content: "password login", tier: "cold" });
  const before = os.stats();
  const { results } = os.search("password", { types: ["code"] });
  assert.equal(results.length, 1);
  assert.equal(os.search("password", { types: ["plan"] }).results.length, 0);
  const after = os.stats();
  assert.equal(after.tick, before.tick);
  assert.equal(after.generation, before.generation);
  assert.equal(os.listPages()[0].tier, "cold");
});

test("eviction: LRU order among equals, value density beats recency, pins survive", () => {
  const os = make();
  const a = os.addPage({ type: "code", title: "Aaaa", content: body("aaaa", 100), value: 5 });
  const b = os.addPage({ type: "code", title: "Bbbb", content: body("bbbb", 100), value: 5 });
  const c = os.addPage({ type: "code", title: "Cccc", content: body("cccc", 100), value: 5 });
  os.access(a.id); // a is now most-recently used; b is the LRU page
  assert.equal(os.evictionCandidates()[0].id, b.id);
  const resident = os.stats().residentTokens;
  const result = os.evict({ targetTokens: resident - 10 });
  assert.deepEqual(result.evicted.map((e) => e.id), [b.id]);
  assert.equal(os.peek(b.id).tier, "warm");
  assert.equal(os.peek(a.id).tier, "hot");
  assert.equal(os.peek(c.id).tier, "hot");

  const os2 = make();
  const precious = os2.addPage({ type: "evidence", title: "Key", content: body("keys", 10), value: 10 });
  const bulky = os2.addPage({ type: "conversation", title: "Bulk", content: body("bulk", 500), value: 1 });
  os2.access(bulky.id); // bulky is fresher, but its value density is terrible
  assert.equal(os2.evictionCandidates()[0].id, bulky.id);
  os2.pin(precious.id);
  assert.ok(!os2.evictionCandidates().some((e) => e.id === precious.id));
});

test("governor: auto-demotes under pressure, protects pins and the new page", () => {
  const os = createContextOS({ capacityTokens: 300 }); // autoGovern on
  const rule = os.addPage({ type: "constraint", title: "Rule", content: body("rule", 10) });
  let last;
  for (let i = 0; i < 8; i++) {
    last = os.addPage({ type: "conversation", title: `Chat${i}`, content: body("chat", 100), value: 2 });
  }
  const stats = os.stats();
  assert.equal(os.peek(rule.id).tier, "hot");
  assert.equal(os.peek(last.id).tier, "hot", "just-added page is protected from its own governor run");
  assert.ok(stats.pressure.ratio <= 0.9, `pressure ${stats.pressure.ratio} should be governed down`);
  assert.ok(stats.counters.evictions > 0);
  assert.ok(stats.savedTokens > 0);
  assert.ok(os.audit().ok);
});

test("governor: honest overcommit when only pinned pages remain", () => {
  const os = make({ capacityTokens: 60 });
  const r1 = os.addPage({ type: "constraint", title: "R1", content: body("rule", 40) });
  const r2 = os.addPage({ type: "constraint", title: "R2", content: body("rule", 40) });
  const result = os.govern();
  assert.equal(result.overcommit, true);
  assert.equal(result.unmetTarget, true);
  assert.deepEqual(result.actions, [], "nothing evictable, nothing evicted");
  assert.equal(os.peek(r1.id).tier, "hot");
  assert.equal(os.peek(r2.id).tier, "hot");
  assert.equal(os.pressure().level, "critical");
  assert.equal(os.evict({ targetTokens: 0 }).overcommit, true);
});

test("governor squeezes warm -> cold -> compressed when no hot victims exist", () => {
  const os = make({ capacityTokens: 120 });
  const page = os.addPage({
    type: "conversation",
    title: "Chat",
    content: Array.from({ length: 30 }, (_, i) => `Message ${i} about deployment windows and rollback plans.`).join(" "),
    tier: "warm",
  });
  const result = os.govern({ targetRatio: 0.05 });
  assert.ok(result.actions.length >= 2);
  assert.equal(os.peek(page.id).tier, "compressed");
  assert.ok(os.audit().ok);
});

test("copy-on-write fork: shared frames, write copies, parent untouched", () => {
  const os = make();
  const a = os.addPage({ type: "code", title: "Auth", content: body("auth", 50) });
  const b = os.addPage({ type: "plan", title: "Plan", content: body("plan", 50) });
  const child = os.fork("experiment");
  assert.equal(child.branchName, "experiment");
  assert.equal(child.parentBranch, "main");
  assert.equal(child.peek(a.id).shared, true);
  assert.equal(child.stats().sharedFrames, 2);
  assert.equal(child.stats().counters.cowShares, 2);

  child.updatePage(a.id, { content: body("newx", 60) });
  assert.equal(child.peek(a.id).shared, false);
  assert.equal(child.stats().counters.cowCopies, 1);
  assert.equal(os.peek(a.id).content, body("auth", 50), "parent frame untouched");
  assert.equal(os.peek(a.id).shared, false, "refcount back to 1 after the copy");

  const added = child.addPage({ type: "evidence", title: "New", content: body("logs", 10) });
  assert.match(added.id, /^experiment/);
  const diff = child.diff(os);
  assert.deepEqual(diff.added, [added.id]);
  assert.deepEqual(diff.changed, [a.id]);
  assert.deepEqual(diff.removed, []);
  assert.equal(diff.unchanged, 1);
  assert.equal(diff.sharedFrames, 1, "plan frame still shared");
  assert.ok(os.audit().ok && child.audit().ok);
  assert.equal(os.peek(b.id).tier, "hot");
});

test("fork: demotion/compression/removal in child never leak into parent", () => {
  const os = make();
  const page = os.addPage({
    type: "conversation",
    title: "Chat",
    content: Array.from({ length: 30 }, (_, i) => `Turn ${i} covers caching tiers and eviction policy.`).join(" "),
  });
  const child = os.fork("branch-a");
  child.compress(page.id);
  assert.equal(child.peek(page.id).lossy, true);
  assert.equal(os.peek(page.id).tier, "hot");
  assert.equal(os.peek(page.id).lossy, false);
  assert.ok(os.peek(page.id).content.length > child.peek(page.id).content.length);

  const child2 = os.fork("branch-b");
  child2.removePage(page.id);
  assert.equal(child2.has(page.id), false);
  assert.equal(os.has(page.id), true);
  assert.ok(os.audit().ok && child.audit().ok && child2.audit().ok);
});

test("snapshot/restore: JSON round-trip preserves tiers, lineage, counters; cold TLB", () => {
  const os = make({ capacityTokens: 5000 });
  os.addPage({ type: "constraint", title: "Rule", content: "Never deploy without approval." });
  const warm = os.addPage({ type: "code", title: "Auth", content: body("auth", 200), tier: "warm" });
  const cold = os.addPage({ type: "evidence", title: "Log", content: body("logs", 200), tier: "cold" });
  const gone = os.addPage({
    type: "conversation",
    title: "Chat",
    content: Array.from({ length: 20 }, (_, i) => `Turn ${i} about release trains and freeze windows.`).join(" "),
  });
  os.compress(gone.id);
  os.query("approval");
  const before = os.stats();

  const restored = ContextOS.restore(os.snapshotJSON());
  const after = restored.stats();
  assert.equal(after.pageCount, before.pageCount);
  assert.deepEqual(after.byTier, before.byTier);
  assert.equal(after.residentTokens, before.residentTokens);
  assert.equal(after.naiveTokens, before.naiveTokens);
  assert.equal(restored.peek(warm.id).tier, "warm");
  assert.equal(restored.peek(cold.id).tier, "cold");
  assert.equal(restored.peek(gone.id).lossy, true);
  assert.ok(restored.peek(gone.id).lineage.compression.originalHash);
  assert.equal(after.tlb.size, 0, "TLB does not survive a reboot");
  assert.ok(restored.audit().ok);

  // Id allocation continues without colliding with restored pages.
  const fresh = restored.addPage({ type: "plan", title: "Next", content: body("plan", 5) });
  assert.ok(!before || fresh.id !== warm.id);
  assert.equal(restored.size, before.pageCount + 1);
});

test("snapshot: deterministic for identical histories; invalid snapshots rejected", () => {
  const build = () => {
    const os = make();
    os.addPage({ type: "constraint", title: "Rule", content: body("rule", 9) });
    const p = os.addPage({ type: "code", title: "Auth", content: body("auth", 90) });
    os.demote(p.id);
    os.query("auth");
    return os;
  };
  assert.deepEqual(build().snapshot(), build().snapshot());
  assert.equal(codeOf(() => ContextOS.restore("{}")), "invalid-snapshot");
  assert.equal(
    codeOf(() => ContextOS.restore({ kind: "winkit-context-os", version: 99, pages: [], frames: [] })),
    "invalid-snapshot",
  );
  const broken = build().snapshot();
  broken.pages[0].frameId = "missing";
  assert.equal(codeOf(() => ContextOS.restore(broken)), "invalid-snapshot");
});

test("assemble: pins first, then value density, within budget, faults selected in", () => {
  const os = make();
  const rule = os.addPage({ type: "constraint", title: "Rule", content: body("rule", 10) });
  const dense = os.addPage({ type: "evidence", title: "Key", content: body("keys", 20), value: 10, tier: "cold" });
  const bulky = os.addPage({ type: "conversation", title: "Bulk", content: body("bulk", 400), value: 1 });
  const budget = os.peek(rule.id).tokens + os.peek(dense.id).tokens + 5;
  const result = os.assemble({ budgetTokens: budget });
  const ids = result.pages.map((p) => p.id);
  assert.equal(ids[0], rule.id);
  assert.ok(ids.includes(dense.id));
  assert.ok(!ids.includes(bulky.id));
  assert.equal(result.withinBudget, true);
  assert.deepEqual(result.faults, [dense.id]);
  assert.equal(os.peek(dense.id).tier, "hot");
});

test("updatePage: content invalidates summary, type change protects, compressed revives", () => {
  const os = make();
  const page = os.addPage({ type: "code", title: "Auth", content: body("auth", 200), tier: "warm" });
  assert.ok(os.peek(page.id).summary);
  const updated = os.updatePage(page.id, { content: body("newx", 30) });
  assert.equal(updated.version, 2);
  assert.ok(updated.summary.includes("newx"), "summary regenerated for warm page");
  assert.ok(!updated.summary.includes("auth"));

  const promoted = os.updatePage(page.id, { type: "constraint" });
  assert.equal(promoted.protected, true);
  assert.equal(promoted.pinned, true);
  assert.equal(promoted.tier, "hot");

  const chat = os.addPage({
    type: "conversation",
    title: "Chat",
    content: Array.from({ length: 20 }, (_, i) => `Turn ${i} about oncall rotations and paging policy.`).join(" "),
  });
  os.compress(chat.id);
  assert.equal(
    codeOf(() => os.updatePage(chat.id, { type: "constraint" })),
    "lossy",
  );
  const revived = os.updatePage(chat.id, { content: body("fresh", 40) });
  assert.equal(revived.lossy, false);
  assert.equal(revived.tier, "warm");
  assert.ok(os.audit().ok);
});

test("access/faultIn counters: hits vs faults; removePage releases frames", () => {
  const os = make();
  const hot = os.addPage({ type: "code", title: "Hot", content: body("code", 20) });
  const cold = os.addPage({ type: "code", title: "Cold", content: body("code", 20), tier: "cold" });
  assert.equal(os.access(hot.id).faulted, false);
  assert.equal(os.access(cold.id).faulted, true);
  assert.equal(os.access(cold.id).faulted, false);
  const counters = os.stats().counters;
  assert.equal(counters.faults, 1);
  assert.equal(counters.hits, 2);
  assert.equal(os.peek(cold.id).faultCount, 1);
  assert.equal(os.peek(cold.id).accessCount, 2);

  const framesBefore = os.stats().frameCount;
  os.removePage(hot.id);
  assert.equal(os.stats().frameCount, framesBefore - 1);
  assert.equal(os.has(hot.id), false);
  assert.ok(os.audit().ok);
});

test("empty query serves the working set; stats accounting is exact", () => {
  const os = make();
  const a = os.addPage({ type: "code", title: "Aaaa", content: body("aaaa", 50) });
  os.addPage({ type: "code", title: "Bbbb", content: body("bbbb", 50), tier: "cold" });
  const result = os.query("");
  assert.deepEqual(result.pages.map((p) => p.id), [a.id]);

  const stats = os.stats();
  const naive = os.listPages().reduce((s, p) => s + p.tokens, 0);
  const resident = os.listPages().reduce((s, p) => s + p.residentTokens, 0);
  assert.equal(stats.naiveTokens, naive);
  assert.equal(stats.residentTokens, resident);
  assert.equal(stats.savedTokens, naive - resident);
  assert.ok(stats.savingsRatio > 0);
  assert.equal(stats.workingSetSize, 1);
  assert.equal(stats.pressure.level, "normal");
});

test("audit detects tampered state instead of trusting it", () => {
  const os = make();
  const rule = os.addPage({ type: "constraint", title: "Rule", content: body("rule", 10) });
  assert.ok(os.audit().ok);
  os._pages.get(rule.id).tier = "cold"; // white-box tamper
  const audit = os.audit();
  assert.equal(audit.ok, false);
  assert.match(audit.errors.join(" "), /pinned\/protected/);
});

test("determinism: identical histories produce identical decisions", () => {
  const run = () => {
    const os = createContextOS({ capacityTokens: 400 });
    os.addPage({ type: "constraint", title: "Rule", content: "Always run the gates before shipping." });
    for (let i = 0; i < 6; i++) {
      os.addPage({
        type: i % 2 ? "code" : "conversation",
        title: `Page${i}`,
        content: `deployment rollback page ${i} ${body("word", 60)}`,
        value: i + 1,
      });
    }
    const q = os.query("deployment rollback");
    return {
      tiers: os.listPages().map((p) => [p.id, p.tier]),
      queryIds: q.pages.map((p) => p.id),
      faults: q.faults,
      stats: os.stats(),
    };
  };
  assert.deepEqual(run(), run());
});
