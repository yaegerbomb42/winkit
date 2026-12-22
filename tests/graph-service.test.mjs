/* Step 73 graph backend core: owner-scoped daemon graph service.
   Failing-first: server/winkit/daemon/platform/graph-service.mjs did not
   exist before this lane (browser entity graph had no daemon service).
   Run: node --test tests/graph-service.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { GraphService, GraphError, GRAPH_LIMITS } from "../server/winkit/daemon/platform/graph-service.mjs";

// Fake credentials concatenated so secret scanners do not flag this file.
const KEY = "sk-ant-" + "testsecret".repeat(3) + "1234";
const KEY2 = "sk-ant-" + "othersecret".repeat(3) + "5678";

const N = (id, kind = "model", extra = {}) => ({ id, kind, label: id, ...extra });
const code = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof GraphError, String(e)); return e.code; } assert.fail("expected throw"); };
function svc() { return new GraphService({ now: () => 1700000000000 }); }
function seed(s) {
  return s.putGraph("alice", "g1", {
    nodes: [N("a", "agent"), N("b", "provider"), N("c", "model"), N("d", "tool"), N("e", "skill")],
    edges: [
      { from: "a", to: "b", type: "uses" }, { from: "b", to: "c", type: "hosts" },
      { from: "c", to: "d" }, { from: "a", to: "e", type: "has" },
    ],
  });
}

test("limits frozen + put/get roundtrip sorted, defaults applied", () => {
  assert.ok(Object.isFrozen(GRAPH_LIMITS));
  assert.equal(GRAPH_LIMITS.shareNodes, 300);
  assert.equal(GRAPH_LIMITS.traversalDepth, 6);
  const s = svc();
  const r = seed(s);
  assert.deepEqual({ v: r.version, n: r.nodeCount, e: r.edgeCount, ch: r.changed }, { v: 1, n: 5, e: 4, ch: true });
  assert.match(r.contentHash, /^[0-9a-f]{64}$/);
  const g = s.getGraph("alice", "g1");
  assert.deepEqual(g.nodes.map((n) => n.id), ["a", "b", "c", "d", "e"]);
  assert.equal(g.edges.find((e) => e.from === "c").type, "related");
  assert.equal(g.role, "owner");
});

test("redaction: label/detail/meta secret key dropped, non-primitive meta dropped", () => {
  const s = svc();
  s.putGraph("alice", "g", { nodes: [N("a", "agent", {
    label: "key is " + KEY, detail: "tok " + KEY2,
    meta: { apiKey: KEY, region: "us", count: 3, ok: true, nested: { x: 1 }, note: "see " + KEY },
  })], edges: [] });
  const [n] = s.getGraph("alice", "g").nodes;
  const blob = JSON.stringify(n);
  assert.ok(!blob.includes(KEY) && !blob.includes(KEY2));
  assert.ok(!("apiKey" in n.meta) && !("nested" in n.meta));
  assert.deepEqual([n.meta.region, n.meta.count, n.meta.ok], ["us", 3, true]);
  assert.ok(n.label.includes("[redacted]") && n.meta.note.includes("[redacted]"));
});

test("secret-shaped node id remapped, edges follow, raw secret never stored", () => {
  const s = svc();
  s.putGraph("alice", "g", {
    nodes: [N(KEY, "provider"), N(KEY2, "provider"), N("plain", "model")],
    edges: [{ from: KEY, to: "plain" }, { from: KEY2, to: "plain" }],
  });
  const g = s.getGraph("alice", "g");
  const blob = JSON.stringify(g) + JSON.stringify(s.snapshot());
  assert.ok(!blob.includes(KEY) && !blob.includes(KEY2));
  const remapped = g.nodes.map((n) => n.id).filter((id) => id !== "plain");
  assert.equal(new Set(remapped).size, 2); // distinct secrets, distinct ids
  assert.ok(remapped.every((id) => id.startsWith("[redacted]:")));
  assert.ok(g.edges.every((e) => remapped.includes(e.from) && e.to === "plain"));
});

test("duplicate nodes rejected; dangling dropped+counted; duplicate edges deduped+counted", () => {
  const s = svc();
  assert.equal(code(() => s.putGraph("alice", "g", { nodes: [N("a"), N("a")], edges: [] })), "VALIDATION");
  assert.equal(code(() => s.putGraph("alice", "g", { nodes: [N("a", "bogus")], edges: [] })), "VALIDATION");
  const r = s.putGraph("alice", "g", {
    nodes: [N("a"), N("b")],
    edges: [{ from: "a", to: "b" }, { from: "a", to: "b" }, { from: "a", to: "ghost" }, { from: KEY, to: "b" }],
  });
  assert.deepEqual([r.edgeCount, r.droppedEdges, r.dedupedEdges], [1, 2, 1]);
  assert.ok(!JSON.stringify(s.getGraph("alice", "g")).includes(KEY));
});

test("caps: LIMIT and atomic (nothing stored, prior graph untouched)", () => {
  const s = svc(); seed(s);
  const many = Array.from({ length: GRAPH_LIMITS.nodesPerGraph + 1 }, (_, i) => N("n" + i));
  assert.equal(code(() => s.putGraph("alice", "big", { nodes: many, edges: [] })), "LIMIT");
  assert.equal(code(() => s.getGraph("alice", "big")), "NOT_FOUND");
  assert.equal(code(() => s.putGraph("alice", "g1", { nodes: many, edges: [] })), "LIMIT");
  assert.equal(s.getGraph("alice", "g1").version, 1);
  // edge cap after dedupe: 200 nodes give >30000 unique directed pairs
  const nodes = Array.from({ length: 200 }, (_, i) => N("n" + i));
  const edges = [];
  outer: for (let i = 0; i < 200; i++) for (let j = 0; j < 200; j++) {
    if (i !== j) { edges.push({ from: "n" + i, to: "n" + j }); if (edges.length > GRAPH_LIMITS.edgesPerGraph) break outer; }
  }
  assert.equal(code(() => s.putGraph("alice", "wide", { nodes, edges })), "LIMIT");
  // graphs per owner
  for (let i = 0; i < GRAPH_LIMITS.graphsPerOwner; i++) s.putGraph("bob", "bg" + i, { nodes: [], edges: [] });
  assert.equal(code(() => s.putGraph("bob", "one-more", { nodes: [], edges: [] })), "LIMIT");
});

test("idempotent re-put + CAS expectedVersion", () => {
  const s = svc(); const r1 = seed(s);
  const r2 = seed(s);
  assert.deepEqual([r2.version, r2.changed, r2.contentHash], [1, false, r1.contentHash]);
  assert.equal(code(() => s.putGraph("alice", "g1", { nodes: [N("x")], edges: [] }, { expectedVersion: 7 })), "VERSION_CONFLICT");
  const r3 = s.putGraph("alice", "g1", { nodes: [N("x")], edges: [] }, { expectedVersion: 1 });
  assert.deepEqual([r3.version, r3.changed], [2, true]);
});

test("permission matrix + no existence leak for strangers", () => {
  const s = svc(); seed(s);
  s.grant("alice", "g1", "vera", "viewer");
  s.grant("alice", "g1", "ed", "editor");
  assert.equal(s.getGraph("vera", "g1").role, "viewer");
  assert.equal(code(() => s.putGraph("vera", "g1", { nodes: [], edges: [] })), "FORBIDDEN");
  assert.equal(code(() => s.grant("vera", "g1", "x", "viewer")), "FORBIDDEN");
  assert.equal(code(() => s.deleteGraph("vera", "g1")), "FORBIDDEN");
  assert.equal(code(() => s.grant("ed", "g1", "x", "viewer")), "FORBIDDEN");
  assert.equal(code(() => s.deleteGraph("ed", "g1")), "FORBIDDEN");
  // editor put works, owner unchanged, grants survive replacement
  s.putGraph("ed", "g1", { nodes: [N("z")], edges: [] });
  const g = s.getGraph("alice", "g1");
  assert.equal(g.ownerId, "alice");
  assert.equal(s.getGraph("vera", "g1").nodeCount, 1);
  // stranger vs nonexistent: identical code+message shape
  const e1 = (() => { try { s.getGraph("mallory", "g1"); } catch (e) { return e; } })();
  const e2 = (() => { try { s.getGraph("mallory", "nope"); } catch (e) { return e; } })();
  assert.equal(e1.code, "NOT_FOUND"); assert.equal(e1.message, e2.message);
  assert.equal(code(() => s.putGraph("mallory", "g1", { nodes: [], edges: [] })), "NOT_FOUND");
  // revoke cuts access
  s.revoke("alice", "g1", "vera");
  assert.equal(code(() => s.getGraph("vera", "g1")), "NOT_FOUND");
  assert.equal(code(() => s.grant("alice", "g1", "x", "owner")), "VALIDATION");
});

test("traverse: depth, direction, kinds, pagination, truncated, unknown start", () => {
  const s = svc(); seed(s);
  const t1 = s.traverse("alice", "g1", "a", { depth: 1, direction: "out" });
  assert.deepEqual(t1.nodes.map((n) => n.id), ["a", "b", "e"]);
  assert.deepEqual(t1.nodes.map((n) => n.depth), [0, 1, 1]);
  const tIn = s.traverse("alice", "g1", "c", { depth: 2, direction: "in" });
  assert.deepEqual(tIn.nodes.map((n) => n.id), ["c", "b", "a"]);
  const tKind = s.traverse("alice", "g1", "a", { depth: 6, direction: "out", kinds: ["provider", "model"] });
  assert.deepEqual(tKind.nodes.map((n) => n.id), ["a", "b", "c"]); // e(tool branch via skill) pruned, d tool pruned
  const page1 = s.traverse("alice", "g1", "a", { depth: 6, direction: "out", limit: 2 });
  assert.deepEqual([page1.nodes.length, page1.totalNodes, page1.truncated, page1.nextOffset], [2, 5, true, 2]);
  const page3 = s.traverse("alice", "g1", "a", { depth: 6, direction: "out", limit: 2, offset: 4 });
  assert.deepEqual([page3.nodes.length, page3.truncated, page3.nextOffset], [1, false, null]);
  assert.ok(page1.edges.every((e) => page1.nodes.some((n) => n.id === e.from) && page1.nodes.some((n) => n.id === e.to)));
  assert.equal(code(() => s.traverse("alice", "g1", "ghost")), "NOT_FOUND");
  assert.equal(code(() => s.traverse("alice", "g1", "a", { direction: "sideways" })), "VALIDATION");
  // depth clamped to GRAPH_LIMITS.traversalDepth, not an error
  assert.equal(s.traverse("alice", "g1", "a", { depth: 99, direction: "out" }).totalNodes, 5);
});

test("shortestPath found / not-found / direction", () => {
  const s = svc(); seed(s);
  const p = s.shortestPath("alice", "g1", "a", "d", { direction: "out" });
  assert.deepEqual([p.found, p.path], [true, ["a", "b", "c", "d"]]);
  assert.equal(p.edges.length, 3);
  const none = s.shortestPath("alice", "g1", "d", "a", { direction: "out" });
  assert.deepEqual([none.found, none.path], [false, []]);
  assert.equal(s.shortestPath("alice", "g1", "d", "a", { direction: "both" }).found, true);
  assert.equal(code(() => s.shortestPath("alice", "g1", "a", "ghost")), "NOT_FOUND");
});

test("shareArtifact: caps, truncated, totals, no secrets, injectable clock", () => {
  const s = svc();
  const nodes = Array.from({ length: 400 }, (_, i) => N("n" + String(i).padStart(3, "0"), "model",
    i === 0 ? { label: "k " + KEY, meta: { apiKey: KEY, region: "us" } } : {}));
  const edges = Array.from({ length: 399 }, (_, i) => ({ from: nodes[i].id, to: nodes[i + 1].id }));
  s.putGraph("alice", "big", { nodes, edges });
  const art = s.shareArtifact("alice", "big");
  assert.equal(art.version, 1);
  assert.equal(art.nodes.length, GRAPH_LIMITS.shareNodes);
  assert.ok(art.edges.length <= GRAPH_LIMITS.shareEdges);
  assert.deepEqual([art.totals.nodes, art.totals.edges, art.truncated], [400, 399, true]);
  assert.equal(art.generatedAt, new Date(1700000000000).toISOString());
  assert.ok(!JSON.stringify(art).includes(KEY));
  const focused = s.shareArtifact("alice", "big", { focusId: "n000", depth: 2 });
  assert.deepEqual(focused.nodes.map((n) => n.id), ["n000", "n001", "n002"]);
  assert.equal(focused.truncated, false);
});

test("delete tombstone: stale CAS cannot resurrect, recreate continues version", () => {
  const s = svc(); seed(s);
  const del = s.deleteGraph("alice", "g1");
  assert.equal(code(() => s.getGraph("alice", "g1")), "NOT_FOUND");
  assert.equal(code(() => s.putGraph("alice", "g1", { nodes: [N("x")], edges: [] }, { expectedVersion: 1 })), "VERSION_CONFLICT");
  assert.equal(code(() => s.putGraph("mallory", "g1", { nodes: [], edges: [] })), "NOT_FOUND");
  const r = s.putGraph("alice", "g1", { nodes: [N("x")], edges: [] });
  assert.equal(r.version, del.version + 1);
  assert.ok(r.version > 1);
});

test("snapshot/restore roundtrip incl grants+tombstone; corrupt restore atomic", () => {
  const s = svc(); seed(s);
  s.grant("alice", "g1", "vera", "viewer");
  s.putGraph("alice", "gone", { nodes: [N("x")], edges: [] });
  s.deleteGraph("alice", "gone");
  const snap = s.snapshot();
  const s2 = svc(); s2.restore(JSON.stringify(snap));
  assert.equal(s2.getGraph("vera", "g1").nodeCount, 5);
  assert.equal(s2.getGraph("alice", "g1").contentHash, s.getGraph("alice", "g1").contentHash);
  assert.equal(code(() => s2.putGraph("alice", "gone", { nodes: [], edges: [] }, { expectedVersion: 1 })), "VERSION_CONFLICT");
  // corrupt inputs throw and leave state untouched
  for (const bad of ["{nope", { version: 99, graphs: [] }, { version: 1, graphs: [{ graphId: "x" }] },
                     { version: 1, graphs: [snap.graphs[0], snap.graphs[0]] }]) {
    assert.throws(() => s2.restore(bad));
    assert.equal(s2.getGraph("alice", "g1").nodeCount, 5);
  }
  // restore re-redacts: hand-poisoned snapshot label/meta
  const poisoned = JSON.parse(JSON.stringify(snap));
  poisoned.graphs.find((g) => g.graphId === "g1").nodes[0].label = "k " + KEY;
  poisoned.graphs.find((g) => g.graphId === "g1").nodes[0].meta = { apiKey: KEY };
  delete poisoned.graphs.find((g) => g.graphId === "g1").contentHash;
  const s3 = svc(); s3.restore(poisoned);
  assert.ok(!JSON.stringify(s3.getGraph("alice", "g1")).includes(KEY));
});

test("proto-pollution ids rejected everywhere; no Object.prototype damage", () => {
  const s = svc();
  for (const bad of ["__proto__", "constructor", "prototype"]) {
    assert.equal(code(() => s.putGraph(bad, "g", { nodes: [], edges: [] })), "VALIDATION");
    assert.equal(code(() => s.putGraph("alice", bad, { nodes: [], edges: [] })), "VALIDATION");
    assert.equal(code(() => s.putGraph("alice", "g", { nodes: [N(bad)], edges: [] })), "VALIDATION");
  }
  s.putGraph("alice", "g", { nodes: [N("a", "agent", { meta: JSON.parse('{"__proto__":{"polluted":1},"ok":1}') })], edges: [] });
  assert.equal({}.polluted, undefined);
  assert.equal(s.getGraph("alice", "g").nodes[0].meta.ok, 1);
  assert.equal(code(() => s.putGraph("", "g", { nodes: [], edges: [] })), "VALIDATION");
  assert.equal(code(() => s.putGraph("alice", "g", { nodes: [N("x".repeat(241))], edges: [] })), "VALIDATION");
});

test("returned copies mutation-safe; stats", () => {
  const s = svc(); seed(s);
  const g = s.getGraph("alice", "g1");
  g.nodes[0].label = "hacked"; g.nodes[0].meta.injected = 1; g.edges.length = 0; g.version = 99;
  const again = s.getGraph("alice", "g1");
  assert.notEqual(again.nodes[0].label, "hacked");
  assert.equal(again.edges.length, 4); assert.equal(again.version, 1);
  assert.deepEqual(s.stats("alice"), { ownerId: "alice", graphCount: 1, totalNodes: 5, totalEdges: 4 });
  assert.deepEqual(s.stats("nobody"), { ownerId: "nobody", graphCount: 0, totalNodes: 0, totalEdges: 0 });
});

test("meta key cap + label/detail truncation deterministic", () => {
  const s = svc();
  const meta = {}; for (let i = 0; i < 50; i++) meta["k" + String(i).padStart(2, "0")] = i;
  s.putGraph("alice", "g", { nodes: [N("a", "agent", { label: "L".repeat(500), detail: "D".repeat(900), meta })], edges: [] });
  const [n] = s.getGraph("alice", "g").nodes;
  assert.equal(n.label.length, GRAPH_LIMITS.label);
  assert.equal(n.detail.length, GRAPH_LIMITS.detail);
  assert.equal(Object.keys(n.meta).length, GRAPH_LIMITS.metaKeys);
  assert.equal(n.meta.k00, 0);
});

test("audit-fix: grants/raw-input/restore bounded; share focus totals true", () => {
  const s = svc(); seed(s);
  for (let i = 0; i < GRAPH_LIMITS.grantsPerGraph; i++) s.grant("alice", "g1", "u" + i, "viewer");
  assert.equal(code(() => s.grant("alice", "g1", "one-too-many", "viewer")), "LIMIT");
  s.grant("alice", "g1", "u0", "editor"); // re-grant existing still allowed

  // Raw edge flood rejected before dedupe/drop processing.
  assert.equal(code(() => s.putGraph("alice", "flood", {
    nodes: [N("a", "agent")],
    edges: Array.from({ length: GRAPH_LIMITS.rawEdges + 1 }, () => ({ from: "x", to: "y" })),
  })), "LIMIT");
  const meta = {}; for (let i = 0; i < GRAPH_LIMITS.metaRawKeys + 1; i++) meta["k" + i] = i;
  assert.equal(code(() => s.putGraph("alice", "metaflood", {
    nodes: [N("a", "agent", { meta })], edges: [],
  })), "LIMIT");

  // Restore bounds: total graphs, grants per graph, duplicate grants.
  assert.equal(code(() => s.restore({ version: 1, graphs: Array.from(
    { length: GRAPH_LIMITS.maxGraphs + 1 },
    (_, i) => ({ graphId: "r" + i, ownerId: "o" + i, version: 1, nodes: [], edges: [] })) })), "LIMIT");
  assert.equal(code(() => s.restore({ version: 1, graphs: [{
    graphId: "r", ownerId: "o", version: 1, nodes: [], edges: [],
    grants: Array.from({ length: GRAPH_LIMITS.grantsPerGraph + 1 },
      (_, i) => ({ granteeId: "u" + i, role: "viewer" })),
  }] })), "LIMIT");
  assert.equal(code(() => s.restore({ version: 1, graphs: [{
    graphId: "r", ownerId: "o", version: 1, nodes: [], edges: [],
    grants: [{ granteeId: "u", role: "viewer" }, { granteeId: "u", role: "editor" }],
  }] })), "VALIDATION");
  assert.equal(s.getGraph("alice", "g1").version, 1); // untouched

  // Share focus totals are the true neighborhood, not the traversal cap.
  const big = svc();
  const nodes = [N("hub", "agent")], edges = [];
  for (let i = 0; i < 2000; i++) { nodes.push(N("n" + i, "tool")); edges.push({ from: "hub", to: "n" + i, type: "uses" }); }
  big.putGraph("alice", "big", { nodes, edges });
  const share = big.shareArtifact("alice", "big", { focusId: "hub", depth: 1 });
  assert.deepEqual(share.totals, { nodes: 2001, edges: 2000 });
  assert.equal(share.nodes.length, GRAPH_LIMITS.shareNodes);
  assert.equal(share.truncated, true);
});
