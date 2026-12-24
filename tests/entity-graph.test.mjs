/* Interconnected graph lane: providers/models/contexts/tools/connectors/
   skills/trajectory become one traversable entity graph built from real
   local state + catalog, with a shareable redacted artifact link.
   Failing-first: assets/entity-graph.js did not exist before this lane.
   Run: node --test tests/entity-graph.test.mjs */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import test from "node:test";

const require = createRequire(import.meta.url);
const G = require("../assets/entity-graph.js");
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

// Fake credential concatenated so secret scanners do not flag this file.
const KEY = "sk-ant-" + "testsecret".repeat(3) + "1234";

function fixture() {
  return G.buildGraph({
    providers: [
      { id: "groq", name: "Groq", connected: true, validated: true, primary: true,
        models: [{ id: "openai/gpt-oss-120b", name: "GPT-OSS 120B", ctx: 131072, in: 0, out: 0, free: true },
                 { id: "qwen/qwen3.8-27b", ctx: 262144 }] },
      { id: "gemini", name: "Gemini", connected: false,
        models: [{ id: "gemini-3.5-flash-lite", free: true }] },
      // catalog duplicate of groq must merge, not duplicate the node
      { id: "groq", name: "Groq", models: [{ id: "openai/gpt-oss-20b" }] },
    ],
    extensions: [
      { id: "github", kind: "connector", name: "GitHub", version: "1.0.0",
        state: { installed: true, enabled: true }, health: { status: "ready" },
        scopes: [{ id: "repo:read", label: "Read repositories", approval: "none" }] },
      { id: "code-review", kind: "skill", name: "Code review",
        state: { installed: true, enabled: true }, needs: ["github", "missing-dep"] },
      { id: "mcp-github", kind: "mcp", name: "GitHub MCP", state: { planned: true } },
    ],
    contexts: [
      { id: "repo", kind: "repo", enabled: true, pages: 12, residentTokens: 4000, budgetTokens: 8000, priority: 5 },
      { id: "chat", kind: "chat", enabled: false, pages: 3 },
    ],
    contextMode: "many", memoryMode: "project",
    runs: [{
      id: "run-1", task: "Fix it with " + KEY + " in /home/owner/repo", status: "done",
      model: "openai/gpt-oss-120b", engine: "this tab · Groq", verification: "verified",
      startedAt: 1700000000000, elapsedMs: 5000,
      checkpoint: { step: 2, providerId: "groq", model: "openai/gpt-oss-120b", notes: ["n"] },
      journal: [
        { seq: 1, kind: "start", text: "go", atMs: 0 },
        { seq: 2, kind: "step 1", text: "read " + KEY, atMs: 1000 },
      ],
    }],
  });
}

test("buildGraph: all entity kinds, merged duplicates, real edges", () => {
  const g = fixture();
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  for (const id of ["agent:winkit", "provider:groq", "provider:gemini",
    "model:groq/openai/gpt-oss-120b", "model:groq/openai/gpt-oss-20b",
    "connector:github", "skill:code-review", "tool:mcp-github",
    "context:repo", "context:chat", "run:run-1", "step:run-1/1",
    "step:run-1/2", "checkpoint:run-1"]) {
    assert.ok(byId.has(id), "node " + id);
  }
  assert.equal(g.nodes.filter((n) => n.id === "provider:groq").length, 1, "provider deduped");
  assert.equal(byId.get("provider:groq").meta.connected, true, "connected wins on merge");
  assert.equal(byId.get("tool:mcp-github").meta.subtype, "mcp");
  const rel = (from, to) => g.edges.find((e) => e.from === from && e.to === to)?.rel;
  assert.equal(rel("agent:winkit", "provider:groq"), "routes-to");
  assert.equal(rel("provider:groq", "model:groq/openai/gpt-oss-120b"), "offers");
  assert.equal(rel("agent:winkit", "connector:github"), "uses");
  assert.equal(rel("skill:code-review", "connector:github"), "needs");
  assert.equal(rel("agent:winkit", "context:repo"), "plugs");
  assert.equal(rel("run:run-1", "model:groq/openai/gpt-oss-120b"), "ran-on");
  assert.equal(rel("run:run-1", "step:run-1/1"), "has-step");
  assert.equal(rel("step:run-1/1", "step:run-1/2"), "next");
  assert.equal(rel("run:run-1", "checkpoint:run-1"), "checkpointed");
  // dangling dependency dropped, never a phantom node
  assert.ok(!byId.has("tool:missing-dep") && !g.edges.some((e) => e.to.includes("missing-dep")));
  assert.equal(g.counts.byKind.provider, 2);
  assert.ok(g.counts.totalEdges >= 12);
  // secrets / home paths never enter node text
  const all = JSON.stringify(g);
  assert.ok(!all.includes(KEY), "key redacted from graph");
  assert.ok(!all.includes("/home/owner"), "home path redacted from graph");
});

test("search + neighbors + traverse", () => {
  const g = fixture();
  assert.equal(G.searchGraph(g, "gpt-oss-120b")[0].id, "model:groq/openai/gpt-oss-120b");
  assert.equal(G.searchGraph(g, "github", { kind: "connector" })[0].id, "connector:github");
  assert.ok(G.searchGraph(g, "", { limit: 3 }).length === 3, "empty query is bounded");
  assert.equal(G.searchGraph(g, "no-such-thing-zzz").length, 0);
  const nb = G.neighbors(g, "provider:groq");
  assert.ok(nb.out.some((x) => x.node.id === "model:groq/openai/gpt-oss-20b"));
  assert.ok(nb.in.some((x) => x.node.id === "agent:winkit"));
  const walk = G.traverse(g, "run:run-1", 2);
  const ids = new Set(walk.nodes.map((n) => n.id));
  assert.ok(ids.has("model:groq/openai/gpt-oss-120b") && ids.has("provider:groq"), "run -> model -> provider");
  assert.ok(!ids.has("provider:gemini"), "depth bound respected");
  assert.equal(walk.depthById["provider:groq"], 1, "run routed-via provider directly");
  assert.equal(walk.depthById["agent:winkit"], 1);
  assert.equal(G.traverse(g, "provider:nope", 2).nodes.length, 0, "unknown start is empty, not a crash");
});

test("share artifact: redacted, bounded, round-trips through a link", () => {
  const g = fixture();
  const art = G.buildShareArtifact(g, { focusId: "run:run-1", depth: 2, title: "Run " + KEY });
  assert.equal(art.kind, "graph-artifact");
  assert.equal(art.redacted, true);
  assert.ok(!JSON.stringify(art).includes(KEY));
  assert.ok(art.nodes.length <= 300 && art.edges.length <= 600);
  const code = G.encodeShare(art);
  assert.match(code, /^[A-Za-z0-9_-]+$/);
  for (const input of [code, "#graph=" + code, "https://winkit.live/#graph=" + code]) {
    const back = G.decodeShare(input);
    assert.equal(back.focus, "run:run-1");
    assert.ok(back.nodes.some((n) => n.id === "provider:groq"));
    const graph = G.artifactToGraph(back);
    assert.equal(G.searchGraph(graph, "groq")[0].kind, "provider");
  }
});

test("import is untrusted: re-redacted, allowlisted, capped, fail-closed", () => {
  const evil = {
    app: "winkit", kind: "graph-artifact", version: 1, focus: "provider:x",
    nodes: [
      { id: "provider:x", kind: "provider", label: "X " + KEY, detail: "/Users/alice/secret",
        meta: { apiKey: KEY, connected: true, nested: { a: 1 } } },
      { id: "evil:1", kind: "script", label: "nope" },
      { id: "provider:x", kind: "provider", label: "dupe" },
    ],
    edges: [
      { from: "provider:x", to: "evil:1", rel: "offers" },
      { from: "provider:x", to: "provider:missing", rel: "offers" },
    ],
  };
  const back = G.decodeShare(G.encodeShare(evil));
  assert.equal(back.nodes.length, 1, "unknown kind + dupe dropped");
  assert.equal(back.edges.length, 0, "dangling edges dropped");
  assert.ok(!JSON.stringify(back).includes(KEY), "imported secret re-redacted");
  assert.ok(!JSON.stringify(back).includes("/Users/alice"));
  assert.equal(back.nodes[0].meta.connected, true);
  assert.ok(!("apiKey" in back.nodes[0].meta) && !("nested" in back.nodes[0].meta));
  assert.throws(() => G.decodeShare("not a graph!!!"), /not a Winkit graph/);
  assert.throws(() => G.decodeShare(G.encodeShare({ kind: "other", nodes: [] })), /not a Winkit graph/);
  assert.throws(() => G.decodeShare(""), /not a Winkit graph/);
});

test("share artifact redacts secret-shaped node ids, edges/focus remapped", () => {
  // A custom provider/extension id can embed a credential shape; the id is
  // part of the exported artifact, so it must be redacted like labels are.
  const art = {
    app: "winkit", kind: "graph-artifact", version: 1, focus: "provider:" + KEY,
    nodes: [
      { id: "provider:" + KEY, kind: "provider", label: "Custom" },
      { id: "model:custom/m1", kind: "model", label: "m1" },
    ],
    edges: [{ from: "provider:" + KEY, to: "model:custom/m1", rel: "offers" }],
  };
  const back = G.decodeShare(G.encodeShare(art));
  assert.ok(!JSON.stringify(back).includes(KEY), "secret in node id must not export");
  assert.equal(back.nodes.length, 2);
  assert.equal(back.edges.length, 1, "edge survives id redaction");
  assert.equal(back.edges[0].from, back.nodes[0].id);
  assert.equal(back.focus, back.nodes[0].id, "focus remapped to redacted id");
});

test("caps: huge catalogs and journals stay bounded and say so", () => {
  const providers = Array.from({ length: 5 }, (_, i) => ({
    id: "p" + i, name: "P" + i,
    models: Array.from({ length: 5000 }, (_, j) => ({ id: "m" + j })),
  }));
  const g = G.buildGraph({ providers, runs: [{ id: "r", task: "t",
    journal: Array.from({ length: 500 }, (_, i) => ({ seq: i + 1, kind: "step", text: "s" + i })) }] });
  assert.ok(g.counts.byKind.model <= 20000, "model cap");
  assert.ok(g.counts.byKind.step <= 80, "per-run step cap keeps the latest steps");
  assert.ok(g.nodes.some((n) => n.id === "step:r/500"), "latest step kept");
  assert.equal(g.truncated.steps, true);
});

test("wiring: Graph pane, search/traverse/share/import, script order", () => {
  const html = read("landing/index.html"), studio = read("assets/studio.js"), css = read("assets/studio.css");
  assert.ok(html.indexOf("entity-graph.js") > 0, "index loads entity-graph.js");
  assert.ok(html.indexOf("entity-graph.js") < html.indexOf("assets/studio.js"), "graph core loads before studio");
  assert.ok(html.includes('"#graph="') || html.includes("#graph="), "index routes #graph= links to the studio");
  for (const marker of ['g: ["Graph"', "content-g", "graph-search", "graph-results",
    "graph-detail", "graph-share", "graph-import", "WinkitGraph", "providers-catalog.json",
    "validateSnapshot", "extEntries()", "loadRuns"]) {
    assert.ok(studio.includes(marker), "studio wires " + marker);
  }
  // keys are passed as booleans only — the graph builder never sees key values
  assert.ok(!/buildGraph\([\s\S]{0,2000}settings\.keys\[/.test(studio.replace(/!!settings\.keys\[[^\]]+\]/g, "")),
    "no raw key value flows into buildGraph");
  assert.ok(css.includes(".graph-"), "graph styles present");
});
