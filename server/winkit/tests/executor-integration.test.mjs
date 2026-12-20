// Integration: ONE canonical Context OS + Brain/society default executor.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { ContextOS, extractKeywords, summarize } from "../daemon/runs/context-os.mjs";
import { ContextOS as BrainContextOS, createIntelligenceCore }
  from "../daemon/runs/intelligence/index.mjs";
import { prepareRun, brainEnabled } from "../daemon/runs/executor.mjs";
import { societyEnabled } from "../daemon/runs/society.mjs";

test("duplicate intelligence Context OS is deleted; one canonical class", () => {
  assert.equal(existsSync(new URL(
    "../daemon/runs/intelligence/context-os.mjs", import.meta.url)), false);
  assert.equal(BrainContextOS, ContextOS);
});

test("ported query/summarize/keywords work on canonical Context OS", () => {
  const os = new ContextOS({ frameBudgetTokens: 4000 });
  os.alloc({ kind: "goal", text: "ship winkit routing brain", pinned: true, key: "goal" });
  os.addPage({ type: "evidence", content: "routing brain verified outcome tokens saved",
    title: "evidence-1", tags: ["verified"] });
  os.alloc({ kind: "fact", text: "unrelated cooking recipe pasta" });
  const q = os.query("routing brain tokens", { budgetTokens: 2000 });
  assert.ok(q.hits.length >= 2 && q.text.includes("routing"));
  assert.ok(extractKeywords("tokens tokens routing").includes("tokens"));
  assert.ok(summarize("Routing saves tokens. Pasta is food. Tokens matter.", 50)
    .includes("tokens"));
});

test("brain executor is default: compiler+market+society+context", async () => {
  assert.equal(brainEnabled({}), true);
  assert.equal(societyEnabled({}), true);
  const r = await prepareRun({ task: "write update, verify 44/11",
    runId: "t-brain", models: [{ id: "m1" }], env: {} });
  assert.equal(r.mode, "brain");
  assert.match(r.promptSuffix, /winkit-brain/);
  assert.match(r.promptSuffix, /market allocation/);
  assert.match(r.promptSuffix, /society/);
  assert.match(r.promptSuffix, /context-os/);
  assert.ok(r.state.compiler.steps >= 1);
  assert.ok(r.state.society.metrics.members >= 5);
  assert.ok(r.state.context.pages >= 2);
});

test("legacy fallback flags leave prompt untouched", async () => {
  const off = await prepareRun({ task: "x", env: { WINKIT_BRAIN: "off" } });
  assert.equal(off.mode, "legacy"); assert.equal(off.promptSuffix, "");
  const noSociety = await prepareRun({ task: "write thing", runId: "t2",
    models: [{ id: "m1" }], env: { WINKIT_SOCIETY: "off" } });
  assert.equal(noSociety.mode, "brain");
  assert.equal(noSociety.state.society, null);
});

test("intelligence core runs on canonical context adapter", async () => {
  const core = createIntelligenceCore({ models: [{ id: "m1" }],
    executor: async () => ({ output: "44/11 = 4", success: true, tokens: 10 }) });
  const out = await core.run("compute 44/11");
  assert.ok(out.outputs.length >= 1);
  assert.ok(core.explain().context.pages >= 1);
});

test("uncertain step replans into a retry instead of ending empty", async () => {
  let calls = 0;
  const core = createIntelligenceCore({ models: [{ id: "m1" }],
    executor: async () => {
      calls++;
      if (calls === 1) throw new Error("socket reset");
      return { output: "recovered", tokens: 7 };
    } });
  const r = await core.run("task", { steps: [{ id: "a" }] });
  assert.equal(r.outputs.length, 1);
  assert.equal(r.outputs[0].output, "recovered");
  assert.equal(core.totals.replans, 1);
  assert.notEqual(r.status, "uncertain");
});

test("society decision reaches the brain: accepts verify, rejects do not", async () => {
  const making = (output) => createIntelligenceCore({ models: [{ id: "m1" }],
    executor: async () => ({ output, tokens: 10 }) });
  const good = await making({ assertions: [{ expression: "12 * 9", expected: 108 }] }).run("check 12*9");
  assert.equal(good.outputs[0].status, "verified");
  assert.equal(good.status, "verified-done");
  const wrong = await making({ assertions: [{ expression: "12 * 9", expected: 100 }] }).run("check 12*9");
  assert.equal(wrong.outputs[0].status, "unverified");
  assert.equal(wrong.status, "done-unverified");
  assert.ok(!Number.isNaN(wrong.outputs[0].confidence) && wrong.outputs[0].confidence >= 0);
});
