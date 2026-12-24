// Context OS (invention lane B): virtual memory for agent context.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContextOS, ContextSession, SwapStore, TLB, Page,
  splitText, estimateTokens } from "../daemon/runs/context-os.mjs";
import { CONTEXT_OS_TOOLS, dispatchContextTool, joinContextChild }
  from "../daemon/runs/context-os-tools.mjs";
import { createContextSession } from "../daemon/runs/wiring.mjs";

const body = (tag, chars = 4000) => `${tag} ` + "x".repeat(chars);
const smallOS = (budget = 3000) => new ContextOS({ frameBudgetTokens: budget });

test("alloc + access + assemble within budget, pinned goal survives", () => {
  const os = smallOS();
  os.alloc({ kind: "goal", text: "ship winkit", key: "goal" });
  for (let i = 0; i < 10; i++)
    os.alloc({ kind: "tool-result", text: body(`result-${i}`), key: `r${i}` });
  os.assertInvariants();
  assert.ok(os.residentTokens <= os.budget, `${os.residentTokens} <= ${os.budget}`);
  assert.equal(os.access("goal").text, "ship winkit");
  const a = os.assemble();
  assert.ok(a.text.includes("ship winkit"));
  assert.ok(a.stubbed > 0, "evicted pages appear as fault stubs, not silence");
  assert.ok(a.text.includes("demand-load"));
});

test("eviction is lossless: fault-in returns verbatim body", () => {
  const os = smallOS(2000);
  const original = body("precious", 6000);
  os.alloc({ kind: "fact", text: original, key: "precious", split: false });
  for (let i = 0; i < 8; i++)
    os.alloc({ kind: "scratch", text: body(`filler-${i}`), key: `f${i}` });
  const page = os.access("precious");
  assert.equal(page.text, original);
  assert.ok(page.faultCount >= 1);
  os.assertInvariants();
});

test("unknown page fault is loud, never empty-string content", () => {
  const os = smallOS();
  assert.throws(() => os.access("nope"), /no page/);
  assert.throws(() => os.pageOut("nope"), /no page/);
});

test("pinned pages refuse page-out and are never evicted", () => {
  const os = smallOS(1500);
  os.alloc({ kind: "constraint", text: body("never-delete", 2000), key: "c" });
  assert.throws(() => os.pageOut("c"), /pinned/);
  for (let i = 0; i < 10; i++)
    os.alloc({ kind: "scratch", text: body(`s${i}`), key: `s${i}` });
  assert.equal(os.pages.get(os.byKey.get("c")).resident, true);
  os.assertInvariants();
});

test("read-only protection faults on write", () => {
  const os = smallOS();
  os.alloc({ kind: "system", text: "rules", key: "sys", readOnly: true });
  assert.throws(() => os.write("sys", "hacked"), /read-only/);
});

test("swap dedups identical bodies and verifies hashes", () => {
  const swap = new SwapStore();
  const h1 = swap.put(body("same", 2000));
  const h2 = swap.put(body("same", 2000));
  assert.equal(h1, h2);
  assert.equal(swap.stats().dedupHits, 1);
  assert.equal(swap.get(h1), body("same", 2000));
  swap.slots.get(h1).body = "tampered";
  assert.throws(() => swap.get(h1), /hash mismatch|incorrect|invalid/i);
});

test("swap persists to JSONL and reloads", () => {
  const dir = mkdtempSync(join(tmpdir(), "cos-"));
  const path = join(dir, "swap.jsonl");
  const a = new SwapStore({ path });
  const h = a.put(body("durable", 3000));
  const b = new SwapStore({ path });
  assert.equal(b.get(h), body("durable", 3000));
});

test("COW fork: child writes never mutate parent; merge adopts + conflicts", () => {
  const os = smallOS(8000);
  os.alloc({ kind: "fact", text: "shared truth", key: "truth" });
  os.alloc({ kind: "plan", text: "parent plan", key: "plan" });
  const child = os.fork("sub");
  child.write("truth", "child truth");
  assert.equal(os.access("truth").text, "shared truth");
  child.alloc({ kind: "fact", text: "child discovery", key: "disc" });
  os.write("plan", "parent plan v2");
  child.write("plan", "child plan v2");
  const merged = os.merge(child);
  assert.ok(merged.adopted.length >= 1);
  assert.equal(os.access("disc").text, "child discovery");
  os.assertInvariants();
});

test("mmap faults file content in lazily", () => {
  const dir = mkdtempSync(join(tmpdir(), "cos-"));
  const path = join(dir, "notes.txt");
  writeFileSync(path, body("file-body", 3000));
  const os = smallOS(8000);
  const page = os.mmap({ path, key: "notes" });
  assert.equal(page.resident, false);
  assert.equal(os.residentTokens, 0);
  assert.ok(os.access("notes").text.startsWith("file-body"));
  assert.throws(() => os.mmap({ path: join(dir, "missing") }), /no such file/);
});

test("oversized alloc splits; split/merge pages round-trip", () => {
  const os = smallOS(20000);
  const big = os.alloc({ kind: "tool-result", text: body("big", 40000), key: "big" });
  assert.ok(big.chunks.length > 2);
  const merged = os.mergePages(big.chunks.slice(0, 3));
  assert.ok(merged.tokens > 0);
  os.assertInvariants();
  assert.ok(splitText("a\n\nb", 1024).length >= 1);
});

test("working set + admission control refuse under thrash", () => {
  const os = smallOS(1200);
  for (let i = 0; i < 12; i++)
    os.alloc({ kind: "fact", text: body(`w${i}`, 2400), key: `w${i}`, split: false });
  for (let round = 0; round < 6; round++)
    for (let i = 0; i < 12; i++) os.access(`w${i}`, { prefetch: false });
  const verdict = os.admit({ extraTokens: 5000 });
  assert.equal(verdict.admitted, false);
  assert.ok(["thrashing", "working-set-exceeds-frames"].includes(verdict.reason));
});

test("prefetcher learns transitions and reports accuracy", () => {
  const os = smallOS(20000);
  for (const k of ["a", "b", "c"])
    os.alloc({ kind: "fact", text: body(k, 800), key: k });
  for (let i = 0; i < 4; i++) { os.access("a"); os.access("b"); os.access("c"); }
  assert.ok(os.prefetcher.predict(os.byKey.get("a")).length >= 1);
  assert.ok(os.stats().prefetcher.transitions >= 2);
});

test("snapshot/restore preserves table, pinned resident, bodies via swap", () => {
  const swap = new SwapStore();
  const os = new ContextOS({ frameBudgetTokens: 2500, swap });
  os.alloc({ kind: "goal", text: "the goal", key: "goal" });
  os.alloc({ kind: "fact", text: body("kept", 5000), key: "kept", split: false });
  for (let i = 0; i < 6; i++)
    os.alloc({ kind: "scratch", text: body(`x${i}`), key: `x${i}` });
  const restored = ContextOS.restore(os.snapshot(), { swap });
  assert.equal(restored.access("goal").text, "the goal");
  assert.equal(restored.access("kept").text, body("kept", 5000));
  restored.assertInvariants();
});

test("TLB hits, shootdown on evict", () => {
  const tlb = new TLB(4);
  const p = new Page({ kind: "fact", text: "hi" });
  tlb.fill(p);
  assert.ok(tlb.lookup(p.id));
  assert.equal(tlb.stats().hits, 1);
  tlb.shootdown(p.id);
  assert.equal(tlb.lookup(p.id), null);
});

test("session adapter: ingest, turn assembly, demand load, subagent join", () => {
  const s = new ContextSession({ os: smallOS(4000), runId: "t1" });
  s.ingestMessage({ role: "system", content: "be honest" });
  s.ingestMessage({ role: "user", content: "goal: ship it" });
  s.ingestToolResult("bash", body("output", 12000));
  s.recordFact("api is at /winkit", { key: "api" });
  const turn = s.beginTurn();
  assert.ok(turn.text.includes("ship it"));
  assert.equal(s.demandLoad("api").text, "api is at /winkit");
  const child = s.spawnSubagent("helper");
  child.recordFact("found it", { key: "found" });
  const joined = s.joinSubagent(child);
  assert.ok(joined.adopted.length >= 1);
  s.os.assertInvariants();
});

test("agent tools dispatch: map/store/load/page-out/admit/fork/join", () => {
  const s = new ContextSession({ os: smallOS(6000), runId: "t2" });
  const children = new Map();
  assert.ok(CONTEXT_OS_TOOLS.length >= 8);
  const stored = dispatchContextTool(s, "context_store",
    { text: body("stored", 3000), key: "stored" }, children);
  assert.equal(stored.ok, true);
  assert.equal(dispatchContextTool(s, "context_map", {}, children).ok, true);
  assert.ok(dispatchContextTool(s, "context_load",
    { page: "stored" }, children).text.startsWith("stored"));
  assert.equal(dispatchContextTool(s, "context_page_out",
    { page: "stored" }, children).ok, true);
  assert.equal(dispatchContextTool(s, "context_admit", {}, children).ok, true);
  assert.equal(dispatchContextTool(s, "context_fork",
    { name: "kid" }, children).ok, true);
  assert.equal(joinContextChild(s, "kid", children).ok, true);
  assert.equal(dispatchContextTool(s, "bogus", {}, children).ok, false);
  assert.equal(dispatchContextTool(s, "context_load",
    { page: "missing" }, children).ok, false);
});

test("wiring factory honors flag", () => {
  assert.ok(createContextSession({ runId: "x", env: {} }));
  assert.equal(createContextSession({ runId: "x",
    env: { WINKIT_CONTEXT_OS: "off" } }), null);
});

test("assembly deterministic for same state (cache-prefix stable)", () => {
  const os = smallOS(8000);
  os.alloc({ kind: "goal", text: "g", key: "goal" });
  for (let i = 0; i < 5; i++)
    os.alloc({ kind: "fact", text: body(`d${i}`, 1000), key: `d${i}` });
  assert.equal(os.assemble().text, os.assemble().text);
  assert.ok(estimateTokens("abcd") >= 1);
});
