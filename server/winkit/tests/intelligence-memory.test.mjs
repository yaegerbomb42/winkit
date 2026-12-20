import test from "node:test";
import assert from "node:assert/strict";
import {
  MemoryGraph, tokenize, contentHash, factKey, evidenceConfidence,
  DEFAULT_HALF_LIVES_MS,
} from "../daemon/runs/intelligence/memory-graph.mjs";

const DAY = 24 * 60 * 60 * 1000;
const T0 = 1_700_000_000_000;
const graph = (opts = {}) => new MemoryGraph({ now: () => T0, ...opts });

test("tokenize dedupes, lowercases, drops short tokens", () => {
  assert.deepEqual(tokenize("The Deploy, deploy! A VPS-run"), ["the", "deploy", "vps", "run"]);
  assert.deepEqual(tokenize(""), []);
  assert.deepEqual(tokenize(null), []);
});

test("contentHash is stable and discriminating", () => {
  assert.equal(contentHash("winkit"), contentHash("winkit"));
  assert.notEqual(contentHash("winkit"), contentHash("winkit!"));
  assert.match(contentHash("x"), /^[0-9a-f]{8}$/);
});

test("evidenceConfidence is a noisy-OR", () => {
  assert.equal(evidenceConfidence([]), 0);
  assert.ok(Math.abs(evidenceConfidence([{ weight: 0.5 }, { weight: 0.5 }]) - 0.75) < 1e-9);
  assert.ok(evidenceConfidence([{ weight: 1 }]) <= 0.99);
});

test("addEpisode creates episodic node and linked semantic facts", () => {
  const g = graph();
  const ep = g.addEpisode({
    summary: "Deployed daemon to VPS",
    tags: ["Deploy", "vps"],
    facts: [{ subject: "daemon", predicate: "host", value: "oracle-vps" }],
    provenance: [{ source: "run-log", weight: 0.9 }],
    at: T0,
  });
  assert.equal(ep.type, "episodic");
  assert.deepEqual(ep.tags, ["deploy", "vps"]);
  assert.equal(ep.factIds.length, 1);
  const fact = g.getNode(ep.factIds[0]);
  assert.equal(fact.type, "semantic");
  assert.equal(fact.value, "oracle-vps");
  const derived = g.neighbors(fact.id, { type: "derived_from" });
  assert.equal(derived[0].node.id, ep.id);
});

test("addEpisode requires a summary", () => {
  assert.throws(() => graph().addEpisode({}), TypeError);
});

test("addFact dedupes identical facts and reinforces confidence", () => {
  const g = graph();
  const a = g.addFact({ subject: "model", predicate: "context", value: "128k",
    provenance: [{ source: "docs", weight: 0.5 }], at: T0 });
  const b = g.addFact({ subject: " Model ", predicate: "context", value: "128K",
    provenance: [{ source: "test", weight: 0.5 }], at: T0 + 1 });
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(b.reinforced, true);
  assert.equal(a.fact.id, b.fact.id);
  assert.ok(Math.abs(b.fact.confidence - 0.75) < 1e-9);
  assert.equal(b.fact.provenance.length, 2);
  assert.equal(g.nodesByType("semantic").length, 1);
});

test("addFact requires subject/predicate/value", () => {
  assert.throws(() => graph().addFact({ subject: "x" }), TypeError);
});

test("contradicting facts are linked and surfaced with a leader", () => {
  const g = graph();
  g.addFact({ subject: "daemon", predicate: "port", value: "8080",
    provenance: [{ source: "config", weight: 0.9 }], at: T0 });
  const r = g.addFact({ subject: "daemon", predicate: "port", value: "9090",
    provenance: [{ source: "guess", weight: 0.2 }], at: T0 });
  assert.equal(r.contradictions.length, 1);
  const cs = g.contradictions();
  assert.equal(cs.length, 1);
  assert.deepEqual(cs[0].values.sort(), ["8080", "9090"]);
  const winner = g.getNode(cs[0].leader);
  assert.equal(winner.value, "8080"); // stronger evidence leads
});

test("numeric values within tolerance do not contradict", () => {
  const g = graph();
  g.addFact({ subject: "pi", predicate: "approx", value: 3.1415926535, at: T0 });
  const r = g.addFact({ subject: "pi", predicate: "approx", value: 3.1415926536, at: T0 });
  // Different factKey (string form differs) but valuesEqual -> no contradiction edge.
  assert.equal(r.contradictions.length, 0);
  assert.equal(g.contradictions().length, 0);
});

test("resolveContradiction supersedes loser and excludes it from retrieval", () => {
  const g = graph();
  const a = g.addFact({ subject: "site", predicate: "color", value: "purple", at: T0 }).fact;
  const b = g.addFact({ subject: "site", predicate: "color", value: "orange", at: T0 }).fact;
  g.resolveContradiction(a.id, b.id, { reason: "brand guide", at: T0 });
  assert.equal(g.getNode(b.id).status, "superseded");
  assert.ok(g.getNode(b.id).confidence < 0.2);
  assert.equal(g.contradictions().length, 0);
  const hits = g.retrieve("site color orange", { at: T0 });
  assert.ok(!hits.some((h) => h.node.id === b.id));
  assert.ok(g.neighbors(a.id, { type: "supersedes" }).some((n) => n.node.id === b.id));
});

test("resolveAllContradictions picks evidence-weighted winners", () => {
  const g = graph();
  g.addFact({ subject: "a", predicate: "is", value: "1", provenance: [{ source: "s", weight: 0.9 }], at: T0 });
  g.addFact({ subject: "a", predicate: "is", value: "2", provenance: [{ source: "s", weight: 0.1 }], at: T0 });
  g.addFact({ subject: "b", predicate: "is", value: "x", provenance: [{ source: "s", weight: 0.1 }], at: T0 });
  g.addFact({ subject: "b", predicate: "is", value: "y", provenance: [{ source: "s", weight: 0.9 }], at: T0 });
  const resolved = g.resolveAllContradictions({ at: T0 });
  assert.equal(resolved.length, 2);
  const active = g.nodesByType("semantic").map((n) => n.value).sort();
  assert.deepEqual(active, ["1", "y"]);
});

test("procedures track Beta-posterior success rate", () => {
  const g = graph();
  const p = g.addProcedure({ name: "deploy daemon", steps: ["build", "rsync", "restart"], at: T0 });
  assert.equal(g.procedureSuccessRate(p.id), 0.5);
  g.recordProcedureOutcome(p.id, true, T0);
  g.recordProcedureOutcome(p.id, true, T0);
  g.recordProcedureOutcome(p.id, false, T0);
  assert.ok(Math.abs(g.procedureSuccessRate(p.id) - 3 / 5) < 1e-9);
  assert.equal(g.getNode(p.id).confidence, 3 / 5);
  // Re-adding same name updates steps instead of duplicating.
  const again = g.addProcedure({ name: "Deploy Daemon", steps: ["build", "ship"], at: T0 });
  assert.equal(again.id, p.id);
  assert.deepEqual(again.steps, ["build", "ship"]);
});

test("procedure requires steps; outcome requires procedural node", () => {
  const g = graph();
  assert.throws(() => g.addProcedure({ name: "x", steps: [] }), TypeError);
  const ep = g.addEpisode({ summary: "something happened", at: T0 });
  assert.throws(() => g.recordProcedureOutcome(ep.id, true), TypeError);
  assert.throws(() => g.recordProcedureOutcome("nope", true), TypeError);
});

test("decay follows per-type half-lives; importance protects", () => {
  const g = graph();
  const ep = g.addEpisode({ summary: "ordinary episode", importance: 0, at: T0 });
  const fact = g.addFact({ subject: "s", predicate: "p", value: "v", importance: 0, at: T0 }).fact;
  const later = T0 + DEFAULT_HALF_LIVES_MS.episodic;
  assert.ok(Math.abs(g.strengthAt(ep, later) - 0.5) < 0.01);
  assert.ok(g.strengthAt(fact, later) > 0.9); // semantic half-life is 90d
  const important = g.addEpisode({ summary: "critical episode", importance: 1, at: T0 });
  assert.ok(g.strengthAt(important, later) > g.strengthAt(ep, later));
});

test("access rehearsal slows decay", () => {
  const g = graph();
  const a = g.addEpisode({ summary: "alpha memory", importance: 0, at: T0 });
  const b = g.addEpisode({ summary: "beta memory", importance: 0, at: T0 });
  b.accessCount = 20;
  const later = T0 + 30 * DAY;
  assert.ok(g.strengthAt(b, later) > g.strengthAt(a, later));
});

test("decay() mutates and reports below-threshold nodes", () => {
  const g = graph();
  const ep = g.addEpisode({ summary: "old episode", importance: 0, at: T0 });
  const r = g.decay(T0 + 365 * DAY);
  assert.equal(r.decayed, 1);
  assert.deepEqual(r.belowThreshold, [ep.id]);
  assert.ok(g.getNode(ep.id).strength < 0.05);
});

test("forget leaves a tombstone blocking weak resurrection", () => {
  const g = graph();
  const input = { summary: "user prefers dark mode", provenance: [{ source: "chat", weight: 0.8 }], at: T0 };
  const ep = g.addEpisode(input);
  const tomb = g.forget(ep.id, { reason: "user asked", at: T0 });
  assert.equal(g.getNode(ep.id), null);
  assert.ok(g.isTombstoned(tomb.hash));
  // Same content, weaker evidence: blocked.
  assert.equal(g.addEpisode({ ...input, provenance: [{ source: "chat", weight: 0.3 }] }), null);
  // Stronger evidence may return.
  const back = g.addEpisode({ ...input, provenance: [{ source: "chat", weight: 0.95 }] });
  assert.ok(back);
  // Force overrides regardless.
  g.forget(back.id, { at: T0 });
  assert.ok(g.addEpisode({ ...input, provenance: [{ source: "x", weight: 0.1 }], force: true }));
});

test("forget removes incident edges", () => {
  const g = graph();
  const ep = g.addEpisode({ summary: "episode with fact",
    facts: [{ subject: "s", predicate: "p", value: "v" }], at: T0 });
  assert.equal(g.edges.size, 1);
  g.forget(ep.id, { at: T0 });
  assert.equal(g.edges.size, 0);
});

test("prune forgets decayed episodes but spares pinned/important/facts", () => {
  const g = graph();
  const stale = g.addEpisode({ summary: "stale episode", importance: 0, at: T0 });
  const pinned = g.addEpisode({ summary: "pinned episode", importance: 0, pinned: true, at: T0 });
  const important = g.addEpisode({ summary: "vital episode", importance: 0.95, at: T0 });
  const fact = g.addFact({ subject: "s", predicate: "p", value: "v", importance: 0, at: T0 }).fact;
  const dry = g.prune({ at: T0 + 365 * DAY, dryRun: true });
  assert.deepEqual(dry.candidates, [stale.id]);
  assert.ok(g.getNode(stale.id)); // dry run changes nothing
  const r = g.prune({ at: T0 + 365 * DAY });
  assert.deepEqual(r.forgotten, [stale.id]);
  assert.ok(g.getNode(pinned.id) && g.getNode(important.id) && g.getNode(fact.id));
  assert.equal(g.stats().tombstones, 1);
});

test("consolidation promotes facts supported by enough episodes", () => {
  const g = graph();
  const factInput = { subject: "user", predicate: "timezone", value: "America/Chicago" };
  for (let i = 0; i < 2; i++) {
    g.addEpisode({ summary: `scheduling chat ${i}`, facts: [factInput], at: T0 + i });
  }
  let r = g.consolidate({ at: T0 + 10 });
  assert.equal(r.promoted.length, 0); // only 2 episodes < 3
  g.addEpisode({ summary: "scheduling chat 2", facts: [factInput], at: T0 + 2 });
  r = g.consolidate({ at: T0 + 10 });
  assert.equal(r.promoted.length, 1);
  assert.equal(r.consolidatedEpisodes.length, 3);
  const fact = g.getNode(r.promoted[0]);
  assert.equal(fact.consolidated, true);
  assert.ok(fact.provenance.some((p) => p.source === "consolidation"));
  for (const epId of r.consolidatedEpisodes) {
    assert.equal(g.getNode(epId).status, "consolidated");
    assert.equal(g.getNode(epId).consolidatedInto, fact.id);
  }
  // Idempotent.
  assert.equal(g.consolidate({ at: T0 + 11 }).promoted.length, 0);
});

test("consolidated facts decay slower; consolidated episodes faster", () => {
  const g = graph();
  const factInput = { subject: "user", predicate: "editor", value: "vim" };
  const eps = [];
  for (let i = 0; i < 3; i++) eps.push(g.addEpisode({ summary: `editing session ${i}`, facts: [factInput], at: T0 }));
  const plain = g.addEpisode({ summary: "unrelated session", at: T0 });
  g.consolidate({ at: T0 });
  const fact = g.nodesByType("semantic")[0];
  const later = T0 + 30 * DAY;
  assert.ok(g.strengthAt(eps[0], later) < g.strengthAt(plain, later));
  const unconsolidated = graph().addFact({ ...factInput, at: T0 }).fact;
  assert.ok(g.strengthAt(fact, later) >= unconsolidated.strength * 0.9);
});

test("consolidation discovers recurring tag patterns once", () => {
  const g = graph();
  for (let i = 0; i < 3; i++) {
    g.addEpisode({ summary: `deploy failure ${i}`, tags: ["deploy", "failure"], at: T0 + i });
  }
  const r = g.consolidate({ at: T0 + 10 });
  assert.equal(r.patterns.length, 1);
  const pattern = g.getNode(r.patterns[0]);
  assert.equal(pattern.subject, "pattern");
  assert.equal(pattern.value, "deploy+failure");
  assert.equal(g.consolidate({ at: T0 + 11 }).patterns.length, 0);
});

test("retrieve ranks lexical matches and spreads activation over edges", () => {
  const g = graph();
  const ep = g.addEpisode({ summary: "daemon crashed on startup", tags: ["daemon"], at: T0,
    facts: [{ subject: "daemon", predicate: "failure-mode", value: "port-conflict" }] });
  g.addEpisode({ summary: "user asked about pricing", tags: ["billing"], at: T0 });
  const hits = g.retrieve("daemon crash", { at: T0 });
  assert.ok(hits.length >= 2);
  assert.equal(hits[0].node.id, ep.id);
  // The fact node shares "daemon" lexically and is also reachable by spread.
  const factHit = hits.find((h) => h.node.type === "semantic");
  assert.ok(factHit);
  assert.ok(factHit.breakdown.lexical > 0);
  assert.ok(hits[0].score > factHit.score);
});

test("retrieve finds neighbors with no lexical overlap via spreading", () => {
  const g = graph();
  const a = g.addEpisode({ summary: "kubernetes rollout finished", at: T0 });
  const b = g.addEpisode({ summary: "celebration dinner planned", at: T0 });
  g.link(a.id, b.id, "causes", { weight: 0.9, at: T0 });
  const hits = g.retrieve("kubernetes rollout", { at: T0 });
  const neighbor = hits.find((h) => h.node.id === b.id);
  assert.ok(neighbor, "spread should surface the linked episode");
  assert.equal(neighbor.breakdown.lexical, 0);
  assert.ok(neighbor.breakdown.activation > 0);
  assert.equal(neighbor.via, a.id);
});

test("retrieve does not spread across contradicts edges", () => {
  const g = graph();
  const a = g.addFact({ subject: "sky", predicate: "color", value: "blue", at: T0 }).fact;
  const b = g.addFact({ subject: "ocean", predicate: "depth", value: "deep", at: T0 }).fact;
  g.link(a.id, b.id, "contradicts", { weight: 1, at: T0 });
  const hits = g.retrieve("sky blue", { at: T0 });
  assert.ok(!hits.some((h) => h.node.id === b.id));
});

test("retrieve touches returned nodes unless touch:false", () => {
  const g = graph();
  const ep = g.addEpisode({ summary: "memorable deploy event", at: T0 });
  g.retrieve("memorable deploy", { at: T0 + 1000, touch: false });
  assert.equal(g.getNode(ep.id).accessCount, 0);
  g.retrieve("memorable deploy", { at: T0 + 2000 });
  assert.equal(g.getNode(ep.id).accessCount, 1);
  assert.equal(g.getNode(ep.id).lastAccessAt, T0 + 2000);
});

test("retrieve respects type filter, k, seeds, and empty queries", () => {
  const g = graph();
  g.addEpisode({ summary: "deploy episode one", at: T0 });
  g.addFact({ subject: "deploy", predicate: "target", value: "vps", at: T0 });
  g.addProcedure({ name: "deploy procedure", steps: ["deploy it"], at: T0 });
  const factsOnly = g.retrieve("deploy", { at: T0, types: ["semantic"] });
  assert.ok(factsOnly.every((h) => h.node.type === "semantic"));
  assert.equal(g.retrieve("deploy", { at: T0, k: 1 }).length, 1);
  assert.deepEqual(g.retrieve("", { at: T0 }), []);
  assert.deepEqual(g.retrieve("zzzqqq nonexistent", { at: T0 }), []);
  const ep = g.nodesByType("episodic")[0];
  const seeded = g.retrieve("unrelated words here", { at: T0, seedIds: [ep.id] });
  assert.ok(seeded.some((h) => h.node.id === ep.id));
});

test("rare terms outweigh common terms (IDF)", () => {
  const g = graph();
  for (let i = 0; i < 5; i++) g.addEpisode({ summary: `common topic number ${i}`, at: T0 });
  const rare = g.addEpisode({ summary: "common quixotic topic", at: T0 });
  const hits = g.retrieve("common quixotic", { at: T0 });
  assert.equal(hits[0].node.id, rare.id);
});

test("link validates type, endpoints, self-edges; re-link keeps max weight", () => {
  const g = graph();
  const a = g.addEpisode({ summary: "first thing", at: T0 });
  const b = g.addEpisode({ summary: "second thing", at: T0 });
  assert.throws(() => g.link(a.id, b.id, "bogus"), TypeError);
  assert.throws(() => g.link(a.id, "missing", "related"), TypeError);
  assert.throws(() => g.link(a.id, a.id, "related"), TypeError);
  g.link(a.id, b.id, "causes", { weight: 0.4, at: T0 });
  const e = g.link(a.id, b.id, "causes", { weight: 0.9, at: T0 });
  assert.equal(e.weight, 0.9);
  assert.equal(g.edges.size, 1);
  assert.equal(g.neighbors(a.id, { direction: "out" }).length, 1);
  assert.equal(g.neighbors(a.id, { direction: "in" }).length, 0);
});

test("episodes sharing a tag get related edges", () => {
  const g = graph();
  const a = g.addEpisode({ summary: "deploy alpha", tags: ["deploy"], at: T0 });
  const b = g.addEpisode({ summary: "deploy beta", tags: ["deploy"], at: T0 + 1 });
  assert.ok(g.neighbors(b.id, { type: "related" }).some((n) => n.node.id === a.id));
});

test("explain walks provenance through derived_from ancestors", () => {
  const g = graph();
  const ep = g.addEpisode({ summary: "observed the outage", at: T0,
    provenance: [{ source: "monitor", weight: 0.9 }],
    facts: [{ subject: "service", predicate: "state", value: "down" }] });
  const fact = g.getNode(ep.factIds[0]);
  const chain = g.explain(fact.id);
  assert.equal(chain.length, 2);
  assert.equal(chain[0].id, fact.id);
  assert.equal(chain[1].id, ep.id);
  assert.ok(chain[1].evidenceWeight > 0.8);
});

test("snapshot/restore round-trips nodes, edges, tombstones, seq", () => {
  const g = graph();
  const ep = g.addEpisode({ summary: "round trip episode", tags: ["x"], at: T0,
    facts: [{ subject: "s", predicate: "p", value: "v" }] });
  const dead = g.addEpisode({ summary: "soon forgotten", at: T0,
    provenance: [{ source: "chat", weight: 0.8 }] });
  g.forget(dead.id, { at: T0 });
  const snap = JSON.parse(JSON.stringify(g.snapshot()));
  const restored = MemoryGraph.restore(snap, { now: () => T0 });
  assert.equal(restored.nodes.size, g.nodes.size);
  assert.equal(restored.edges.size, g.edges.size);
  assert.equal(restored.tombstones.size, 1);
  assert.equal(restored.getNode(ep.id).label, "round trip episode");
  // New ids do not collide with restored ones.
  const fresh = restored.addEpisode({ summary: "brand new episode", at: T0 });
  assert.ok(![...g.nodes.keys()].includes(fresh.id) || fresh.id !== ep.id);
  // Tombstone still blocks after restore.
  assert.equal(restored.addEpisode({ summary: "soon forgotten",
    provenance: [{ source: "x", weight: 0.1 }], at: T0 }), null);
});

test("restore fails closed on bad version or malformed entries", () => {
  assert.throws(() => MemoryGraph.restore(null), TypeError);
  assert.throws(() => MemoryGraph.restore({ version: 99, nodes: [], edges: [], tombstones: [] }), TypeError);
  assert.throws(() => MemoryGraph.restore({ version: 1, nodes: [{ id: "x", type: "bogus" }], edges: [], tombstones: [] }), TypeError);
  assert.throws(() => MemoryGraph.restore({ version: 1, nodes: [],
    edges: [{ from: "a", to: "b", type: "related" }], tombstones: [] }), TypeError);
});

test("stats summarizes the graph", () => {
  const g = graph();
  g.addEpisode({ summary: "an episode", at: T0 });
  g.addFact({ subject: "s", predicate: "p", value: "v", at: T0 });
  g.addFact({ subject: "s", predicate: "p", value: "w", at: T0 });
  g.addProcedure({ name: "a procedure", steps: ["step"], at: T0 });
  const s = g.stats(T0);
  assert.equal(s.nodes, 4);
  assert.deepEqual(s.byType, { episodic: 1, semantic: 2, procedural: 1 });
  assert.equal(s.contradictions, 1);
  assert.ok(s.meanStrength > 0 && s.meanStrength <= 1);
});

test("factKey normalizes case and whitespace", () => {
  assert.equal(factKey(" Daemon ", "HOST", "VPS"), "daemon|host|vps");
});
