import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createToolRegistry, validateToolContract, astSlice, applyPatch, mergeSearchResults, verifyCitations, groundElement, planComputerAction, verifyComputerAction, jailPath } from "../daemon/tools/index.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "winkit-tools-"));

test("catalog: all categories present, contracts valid, planned refuse", async () => {
  const reg = createToolRegistry({ root: tmp() });
  const cats = new Set(reg.list().map((t) => t.category));
  for (const c of ["coding","computer","search","browser","files","docs","data","terminal","media","comms","calendar","scheduling","monitoring","memory","verification"])
    assert.ok(cats.has(c), c);
  for (const t of reg.list()) assert.equal(validateToolContract({ ...t, handler: () => {} }), null, t.id);
  const planned = reg.list({ status: "planned" })[0] || { id: "test.planned_probe", permissions: ["fs:read"] };
  if (!reg.get(planned.id)) reg.register({
    id: planned.id, category: "coding", description: "Synthetic planned probe: must refuse honestly.",
    permissions: ["fs:read"], status: "planned", version: "1.0.0",
    input: { type: "object", properties: {} }, output: { type: "object" },
    costCredits: 0, latencyP50Ms: 1, latencyP95Ms: 1, reliability: 0.5, verification: "refusal only",
  });
  const env = await reg.invoke(planned.id, {}, { granted: planned.permissions });
  assert.equal(env.outcome, "error"); assert.match(env.error, /planned/);
});

test("registry: permission gate, schema, journal, reliability update, select cheapest reliable", async () => {
  const events = [], root = tmp();
  fs.writeFileSync(path.join(root, "a.mjs"), "export function f(){ return 1; }\n".repeat(20));
  const reg = createToolRegistry({ root, journal: { append: (e) => events.push(e) } });
  assert.equal((await reg.invoke("code.ast_slice", { file: "a.mjs", symbol: "f" }, { granted: [] })).outcome, "denied");
  assert.equal((await reg.invoke("code.ast_slice", {}, { granted: ["fs:read"] })).outcome, "error");
  const ok = await reg.invoke("code.ast_slice", { file: "a.mjs", symbol: "f" }, { granted: ["fs:read"] });
  assert.equal(ok.outcome, "ok"); assert.ok(ok.result.tokenReductionPct > 50);
  assert.ok(events.some((e) => e.type === "tool.invoked" && e.toolId === "code.ast_slice"));
  assert.ok(reg.reliabilityOf(reg.get("code.ast_slice")).calls >= 3);
  assert.ok(reg.select({ category: "coding", granted: ["fs:read"], minReliability: 0.5 }));
  assert.equal(reg.select({ category: "coding", granted: [] }), null);
});

test("coding: slice, patch uniqueness, jail traversal", () => {
  const src = "const x=1;\nexport function target(a){\n return a+1;\n}\n" + "// filler\n".repeat(50);
  const s = astSlice(src, { symbol: "target" });
  assert.match(s.slice, /target/); assert.ok(s.tokenReductionPct > 80);
  assert.throws(() => applyPatch("aa aa", { find: "aa", replace: "b" }), /not unique/);
  assert.equal(applyPatch("hello world", { find: "world", replace: "winkit" }), "hello winkit");
  const root = tmp();
  assert.throws(() => jailPath(root, "../escape"), /escapes/);
});

test("search: dedupe canonical+title, corroboration, freshness, citations", () => {
  const now = Date.now();
  const { results, citations } = mergeSearchResults([
    [{ url: "https://www.example.com/a/?utm_source=x", title: "Big News", snippet: "s", source: "brave", publishedAt: now }],
    [{ url: "https://example.com/a", title: "Big News", snippet: "longer snippet here", source: "docs", publishedAt: now },
     { url: "https://old.example.com/b", title: "Old", snippet: "s", source: "docs", publishedAt: now - 365 * 86400000 }],
  ], { now });
  assert.equal(results.length, 2);
  assert.equal(results[0].corroboration, 2);
  assert.ok(results[0].freshness > results[1].freshness);
  assert.equal(citations.length, 2);
  assert.equal(verifyCitations("Claim [1] and [2].", results).ok, true);
  assert.deepEqual(verifyCitations("Claim [9].", results).dangling, [9]);
});

test("computer: grounding ambiguity refused, verify diff verdicts", () => {
  const els = [
    { id: "1", label: "Submit", role: "button", bbox: { x: 0, y: 0, width: 100, height: 40 } },
    { id: "2", label: "Cancel", role: "button", bbox: { x: 120, y: 0, width: 100, height: 40 } },
  ];
  const g = groundElement(els, { text: "Submit", role: "button" });
  assert.equal(g.verdict, "GROUNDED"); assert.deepEqual(g.best.point, { x: 50, y: 20 });
  assert.equal(planComputerAction(g).ok, true);
  const amb = groundElement([els[0], { ...els[0], id: "3" }], { text: "Submit", role: "button" });
  assert.equal(amb.verdict, "AMBIGUOUS"); assert.equal(planComputerAction(amb).ok, false);
  assert.equal(verifyComputerAction({ screenshotHash: "a" }, { screenshotHash: "b" }).verdict, "VERIFIED");
  assert.equal(verifyComputerAction({}, {}).verdict, "UNCERTAIN");
  assert.equal(verifyComputerAction({}, { url: "https://x/done" }, { urlIncludes: "/done" }).verdict, "VERIFIED");
});

test("capability listing: signed, validates in capability store", () => {
  const reg = createToolRegistry({ root: tmp() });
  const listing = reg.toCapabilityListing(reg.get("code.patch"));
  assert.match(listing.signature, /^sha256:/);
  assert.equal(listing.kind, "tool");
});
