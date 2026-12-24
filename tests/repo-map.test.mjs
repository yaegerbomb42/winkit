/* Step 67 repo-map: PageRank-ranked, token-budgeted symbol map.
   Failing-first: written against the module contract before it existed. */
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRepoMap, extractSymbols, extractReferences, pageRank, estimateTokens,
} from "../daemon/runs/repo-map.mjs";

const hub = { path: "src/hub.mjs", content:
  "export function alpha(x) { return x; }\nexport class Beta {}\nexport const gamma = 3;\n" };
const leaf = (n) => ({ path: `src/leaf${n}.mjs`, content:
  `import { alpha } from "./hub.mjs";\nexport function leaf${n}() { return alpha(${n}); }\n` });

test("hub imported by many files outranks leaves and unreferenced files", () => {
  const entries = [hub, leaf(1), leaf(2), leaf(3), leaf(4),
    { path: "src/orphan.mjs", content: "export function alone() {}\n" }];
  const map = buildRepoMap(entries, { tokenBudget: 4096 });
  assert.equal(map.files[0].path, "src/hub.mjs");
  const orphan = map.files.find((f) => f.path === "src/orphan.mjs");
  const leaf1 = map.files.find((f) => f.path === "src/leaf1.mjs");
  assert.ok(map.files[0].score > leaf1.score && leaf1.score >= orphan.score);
  assert.ok(map.text.indexOf("src/hub.mjs") < map.text.indexOf("src/orphan.mjs"));
});

test("token budget is a hard cap and omission is reported, never silent", () => {
  const entries = [hub, ...Array.from({ length: 60 }, (_, i) => leaf(i))];
  for (const budget of [64, 128, 256, 1024]) {
    const map = buildRepoMap(entries, { tokenBudget: budget });
    assert.ok(map.tokens <= budget, `tokens ${map.tokens} > budget ${budget}`);
    assert.equal(estimateTokens(map.text), map.tokens);
    assert.equal(map.includedFiles + map.omittedFiles, map.totalFiles);
    if (map.omittedFiles > 0) assert.match(map.text, /omitted/);
  }
  const tiny = buildRepoMap(entries, { tokenBudget: 16 });
  assert.ok(tiny.tokens <= 16);
});

test("symbol extraction: JS/TS + Python, exported first, no bodies/secrets", () => {
  const js = extractSymbols("a.ts", [
    "export async function fetchUser(id: string) { return secretBody(); }",
    "class Internal {}",
    "export interface User { id: string }",
    "export const API_KEY = 'sk-live-1234567890abcdef';",
    "const helper = (a, b) => a + b;",
    "export type Id = string;",
  ].join("\n"));
  const names = js.map((s) => s.name);
  for (const n of ["fetchUser", "Internal", "User", "API_KEY", "helper", "Id"])
    assert.ok(names.includes(n), `missing ${n}`);
  assert.equal(js.find((s) => s.name === "fetchUser").exported, true);
  assert.equal(js.find((s) => s.name === "Internal").exported, false);
  const rendered = JSON.stringify(js);
  assert.ok(!rendered.includes("sk-live"), "secret value leaked into symbol record");
  assert.ok(!rendered.includes("secretBody"), "function body leaked");
  const py = extractSymbols("m.py",
    "def run_job(x, y=2):\n    pass\nclass Worker:\n    def start(self): pass\n");
  assert.deepEqual(py.map((s) => s.name).sort(), ["Worker", "run_job", "start"]);
});

test("references: relative imports resolve, bare specifiers are external", () => {
  const refs = extractReferences("src/a.mjs",
    'import { alpha, Beta as B } from "./hub.mjs";\nimport fs from "node:fs";\nconst x = require("./util");\n');
  assert.equal(refs.length, 3);
  assert.deepEqual(refs[0].names.sort(), ["Beta", "alpha"]);
  assert.equal(refs[1].external, true);
  assert.equal(refs[2].specifier, "./util");
  const map = buildRepoMap([hub, leaf(1),
    { path: "src/util.mjs", content: "export const u = 1;\n" },
    { path: "src/a.mjs", content: 'const x = require("./util");\n' }],
    { tokenBudget: 4096 });
  assert.ok(map.graph.edges >= 2, `edges ${map.graph.edges}`);
});

test("hostile inputs are bounded and reported", () => {
  const big = "export function f0() {}\n" + "x".repeat(2_000_000);
  const map = buildRepoMap([
    { path: "big.mjs", content: big },
    { path: "bin.mjs", content: "export function b() {}\u0000\u0001\u0002" },
    { path: "../escape.mjs", content: "export function e() {}" },
    { path: "/abs.mjs", content: "export function a() {}" },
    { path: "dup.mjs", content: "export function first() {}" },
    { path: "dup.mjs", content: "export function second() {}" },
    { path: "empty.mjs", content: "" },
    { path: "min.mjs", content: "export function m(){};" + "a();".repeat(50_000) },
    null, { path: 42, content: "x" }, { path: "nocontent.mjs" },
  ], { tokenBudget: 2048 });
  assert.ok(map.tokens <= 2048);
  assert.ok(map.skippedCount >= 4, `skipped ${map.skippedCount}`); // binary, escape, abs, malformed
  assert.ok(map.truncated.oversizeFiles >= 1 || map.truncated.longLines >= 1);
  assert.ok(!map.text.includes("escape.mjs") && !map.text.includes("/abs.mjs"));
  assert.ok(map.text.includes("first") && !map.text.includes("second"), "dup: first wins");
  assert.ok(map.text.length < 20_000, "output bounded regardless of input size");
});

test("deterministic: input order does not change output", () => {
  const entries = [hub, leaf(1), leaf(2), leaf(3),
    { path: "z.py", content: "def zed(): pass\n" }];
  const a = buildRepoMap(entries, { tokenBudget: 512 });
  const b = buildRepoMap([...entries].reverse(), { tokenBudget: 512 });
  assert.equal(a.text, b.text);
  assert.deepEqual(a.files.map((f) => f.path), b.files.map((f) => f.path));
});

test("pageRank: dangling nodes and cycles converge, scores sum to ~1", () => {
  const scores = pageRank(["a", "b", "c"], [
    { from: "a", to: "b", weight: 1 }, { from: "b", to: "a", weight: 1 },
    // c is dangling (no out-edges), nobody links to c
  ]);
  const sum = [...scores.values()].reduce((s, v) => s + v, 0);
  assert.ok(Math.abs(sum - 1) < 1e-6, `sum ${sum}`);
  assert.ok(scores.get("a") > scores.get("c"));
  assert.equal(pageRank([], []).size, 0);
});

test("focus paths bias ranking toward the working set", () => {
  const entries = [hub, leaf(1), leaf(2), leaf(3),
    { path: "src/focus.mjs", content: "export function focused() {}\n" }];
  const plain = buildRepoMap(entries, { tokenBudget: 4096 });
  const focused = buildRepoMap(entries,
    { tokenBudget: 4096, focusPaths: ["src/focus.mjs"] });
  const rankOf = (m, p) => m.files.findIndex((f) => f.path === p);
  assert.ok(rankOf(focused, "src/focus.mjs") < rankOf(plain, "src/focus.mjs"));
});

test("empty and non-array input are honest empty maps", () => {
  for (const bad of [[], null, undefined, "nope"]) {
    const map = buildRepoMap(bad, { tokenBudget: 256 });
    assert.equal(map.totalFiles, 0);
    assert.ok(map.tokens <= 256);
  }
});
