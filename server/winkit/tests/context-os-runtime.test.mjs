// Context OS runtime services (invention lane B part 2).
import test from "node:test";
import assert from "node:assert/strict";
import { ContextOS, ContextSession, SwapStore }
  from "../daemon/runs/context-os.mjs";
import { GarbageCollector, TieredMemory, migrateSession,
  SharingRegistry, FaultJournal } from "../daemon/runs/context-os-runtime.mjs";

const body = (tag, chars = 4000) => `${tag} ` + "y".repeat(chars);

test("GC reclaims unreachable scratch, never pinned/keyed/goal", () => {
  const os = new ContextOS({ frameBudgetTokens: 20000 });
  os.alloc({ kind: "goal", text: "g", key: "goal" });
  const junk = os.alloc({ kind: "scratch", text: body("junk") });
  junk.lastAccessAt = Date.now() - 7_200_000;
  const gc = new GarbageCollector(os);
  const r = gc.collect();
  assert.ok(r.pagedOut + r.freed >= 1);
  assert.equal(os.access("goal").text, "g");
  os.assertInvariants();
});

test("tiered memory rebalances and archives cold pages", () => {
  const os = new ContextOS({ frameBudgetTokens: 3000 });
  os.alloc({ kind: "goal", text: "g", key: "goal" });
  for (let i = 0; i < 8; i++)
    os.alloc({ kind: "fact", text: body(`t${i}`), key: `t${i}` });
  const tiers = new TieredMemory(os, { archive: new SwapStore() });
  const r = tiers.rebalance();
  assert.ok(r.tiers["L1-frames"] >= 1);
  os.assertInvariants();
});

test("live migration shrink/grow is lossless, pinned identical", () => {
  const s = new ContextSession({
    os: new ContextOS({ frameBudgetTokens: 20000 }), runId: "mig" });
  s.ingestMessage({ role: "user", content: "goal: survive migration" });
  s.ingestToolResult("bash", body("big-output", 30000));
  s.recordFact("remember this", { key: "remember" });
  const shrunk = migrateSession(s, { budgetTokens: 2500 });
  assert.ok(shrunk.session.os.assemble().text.includes("survive migration"));
  assert.equal(shrunk.session.demandLoad("remember").text, "remember this");
  const grown = migrateSession(shrunk.session, { budgetTokens: 60000 });
  assert.equal(grown.report.toBudget, 60000);
  grown.session.os.assertInvariants();
  assert.throws(() => migrateSession(s, { budgetTokens: 0 }), /positive/);
});

test("sharing registry: capability gates export/import, import read-only", () => {
  const a = new ContextOS({ frameBudgetTokens: 8000, name: "a" });
  const b = new ContextOS({ frameBudgetTokens: 8000, name: "b" });
  a.alloc({ kind: "fact", text: "shared knowledge", key: "k" });
  const reg = new SharingRegistry();
  const { shareId, capability } = reg.exportPage(a, "k");
  assert.throws(() => reg.importPage(b, shareId, { capability: "wrong" }),
    /capability/);
  const imported = reg.importPage(b, shareId, { capability });
  assert.equal(imported.text, "shared knowledge");
  assert.throws(() => b.write(imported.id, "mutate"), /read-only/);
  assert.equal(a.access("k").text, "shared knowledge");
  assert.equal(reg.revoke(shareId), true);
});

test("fault journal records forgetting as auditable events", () => {
  const os = new ContextOS({ frameBudgetTokens: 2000 });
  const journal = new FaultJournal().attach(os);
  os.alloc({ kind: "goal", text: "g", key: "goal" });
  for (let i = 0; i < 8; i++)
    os.alloc({ kind: "tool-result", text: body(`j${i}`), key: `j${i}` });
  os.access("j0");
  const report = journal.forgettingReport();
  assert.ok(report.evictions > 0);
  assert.ok(report.faults >= 1);
});
