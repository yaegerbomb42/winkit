// Context OS evidence + memory: five memories, provenance, protected
// constraints, dirty persist, reload, retrieval budget, auth-before-score.
import test from "node:test";
import assert from "node:assert/strict";
import { ContextOS, SwapStore, MEMORY_KINDS, contentHash }
  from "../daemon/runs/context-os.mjs";

const body = (tag, chars = 4000) => `${tag} ` + "x".repeat(chars);
const smallOS = (budget = 3000) => new ContextOS({ frameBudgetTokens: budget });

test("five memories allocate and report in stats", () => {
  const os = smallOS(20000);
  for (const memory of MEMORY_KINDS)
    os.alloc({ kind: memory === "evidence" ? "evidence" : "fact",
      memory, text: `${memory} payload`, key: memory, split: false });
  const stats = os.stats();
  for (const memory of MEMORY_KINDS)
    assert.equal(stats.memories[memory], 1, memory);
  os.assertInvariants();
});

test("page descriptor carries provenance, hash, validity, confidence, auth-scope", () => {
  const os = smallOS();
  const page = os.alloc({ kind: "evidence", text: "verified routing save",
    key: "ev", source: "tool:verify", confidence: 0.91, authScope: "workspace",
    provenance: { source: "tool:verify", origin: "run-9", method: "observe" },
    validity: { status: "valid", validUntil: Date.now() + 60_000 } });
  const d = page.descriptor();
  assert.equal(d.hash, contentHash(page.text));
  assert.equal(d.provenance.origin, "run-9");
  assert.equal(d.validity.status, "valid");
  assert.equal(d.confidence, 0.91);
  assert.equal(d.authScope, "workspace");
  assert.equal(d.memory, "evidence");
});

test("protected constraint pages never evict and refuse unpin", () => {
  const os = smallOS(1500);
  const c = os.alloc({ kind: "constraint", text: body("never-delete", 2000),
    key: "c" });
  assert.equal(c.protected, true);
  assert.equal(c.pinned, true);
  assert.throws(() => os.pin("c", false), /protected|pinned/);
  assert.throws(() => os.pageOut("c"), /pinned|protected/);
  for (let i = 0; i < 12; i++)
    os.alloc({ kind: "scratch", text: body(`s${i}`), key: `s${i}` });
  assert.equal(os.pages.get(os.byKey.get("c")).resident, true);
  os.assertInvariants();
});

test("dirty persist before evict reloads the written body", () => {
  const os = smallOS(1800);
  os.alloc({ kind: "fact", text: body("v1", 2400), key: "dirty", split: false });
  os.write("dirty", body("v2-written", 2400));
  assert.equal(os.access("dirty").dirty, true);
  for (let i = 0; i < 8; i++)
    os.alloc({ kind: "scratch", text: body(`fill-${i}`), key: `fill-${i}` });
  const page = os.pages.get(os.byKey.get("dirty"));
  if (page.resident) os.pageOut("dirty");
  const back = os.access("dirty");
  assert.equal(back.text, body("v2-written", 2400));
  assert.equal(back.hash, contentHash(back.text));
  os.assertInvariants();
});

test("reload from snapshot restores dirty writeback and evidence fields", () => {
  const swap = new SwapStore();
  const os = new ContextOS({ frameBudgetTokens: 2500, swap });
  os.alloc({ kind: "goal", text: "the goal", key: "goal" });
  os.alloc({ kind: "evidence", memory: "evidence", text: body("kept", 5000),
    key: "kept", split: false, confidence: 0.88, authScope: "workspace",
    source: "lab" });
  os.write("kept", body("kept-v2", 5000));
  for (let i = 0; i < 6; i++)
    os.alloc({ kind: "scratch", text: body(`x${i}`), key: `x${i}` });
  const restored = ContextOS.restore(os.snapshot(), { swap });
  const kept = restored.access("kept");
  assert.equal(kept.text, body("kept-v2", 5000));
  assert.equal(kept.memory, "evidence");
  assert.equal(kept.confidence, 0.88);
  assert.equal(kept.authScope, "workspace");
  assert.equal(kept.source, "lab");
  restored.assertInvariants();
});

test("eviction keeps resident tokens within budget", () => {
  const os = smallOS(2000);
  os.alloc({ kind: "goal", text: "stay", key: "goal" });
  for (let i = 0; i < 10; i++)
    os.alloc({ kind: "fact", text: body(`b${i}`, 2400), key: `b${i}`,
      split: false });
  os.assertInvariants();
  assert.ok(os.residentTokens <= os.budget,
    `${os.residentTokens} <= ${os.budget}`);
  assert.ok(os.stats().evictions > 0);
});

test("summarization retains the original page", () => {
  const os = smallOS(8000);
  const original = os.alloc({ kind: "fact",
    text: "Routing saves tokens. Pasta is food. Tokens matter for routing.",
    key: "src" });
  const hash = original.hash;
  const { summary, originalId } = os.summarizePage("src", { maxTokens: 40 });
  assert.equal(originalId, original.id);
  assert.equal(os.access("src").hash, hash);
  assert.equal(os.access("src").text.includes("Pasta"), true);
  assert.ok(summary.kind === "summary");
  assert.equal(summary.parentId, original.id);
  assert.ok(os.pages.has(original.id));
});

test("retrieval budget and redundancy penalty", () => {
  const os = smallOS(20000);
  os.alloc({ kind: "fact", text: "alpha routing tokens budget unique-one",
    key: "a", split: false });
  os.alloc({ kind: "fact", text: "alpha routing tokens budget unique-one copy",
    key: "b", split: false });
  os.alloc({ kind: "fact",
    text: "alpha routing tokens budget " + "pad ".repeat(400),
    key: "c", split: false });
  const tight = os.query("alpha routing tokens budget",
    { budgetTokens: 40, limit: 12 });
  assert.ok(tight.tokens <= 40 || tight.hits.every((h) => h.score >= 100));
  const wide = os.query("alpha routing tokens budget",
    { budgetTokens: 8000, limit: 12 });
  assert.ok(wide.hits.length >= 1);
  assert.ok(wide.droppedRedundant >= 1 ||
    wide.hits.some((h) => h.redundancy > 0));
});

test("auth filter runs before scoring", () => {
  const os = smallOS(8000);
  os.alloc({ kind: "fact", text: "visible routing tokens", key: "vis",
    authScope: "run", split: false });
  os.alloc({ kind: "fact",
    text: "visible routing tokens xyzzy-secret-marker", key: "sec",
    authScope: "user", split: false });
  const denied = os.query("xyzzy-secret-marker routing tokens",
    { authScopes: ["run"], budgetTokens: 4000 });
  assert.equal(denied.hits.some((h) => h.key === "sec"), false);
  assert.equal(denied.text.includes("xyzzy-secret-marker"), false);
  const allowed = os.query("xyzzy-secret-marker routing tokens",
    { authScopes: ["user"], budgetTokens: 4000 });
  assert.equal(allowed.hits.some((h) => h.key === "sec"), true);
  assert.equal(os.find("xyzzy", { authScopes: ["run"] }).length, 0);
});

test("refault and reuse telemetry", () => {
  const os = smallOS(1600);
  os.alloc({ kind: "fact", text: body("hot", 2000), key: "hot", split: false });
  os.access("hot");
  os.access("hot");
  assert.ok(os.stats().reuses >= 1);
  os.pageOut("hot");
  os.access("hot");
  const stats = os.stats();
  assert.ok(stats.refaults >= 1);
  assert.ok(stats.faults >= 1);
  os.assertInvariants();
});
