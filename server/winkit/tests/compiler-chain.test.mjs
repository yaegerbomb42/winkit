import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Readable } from "node:stream";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { RunJournal, journalFor } from "../daemon/runs/journal.mjs";
import { matchesContextBytes } from "../shared/context-receipt.mjs";
import { compilePromptContext, receiptForCompiled, verifyContextIdentity } from "../src/lib/contextEngine.ts";
import { TrajectoryProjector } from "../src/lib/trajectory.ts";
import * as daemon from "../public/winkit.mjs";

const fixture = {
  budget: 4000, task: "Deploy 🌎\n\nsecond paragraph", pinnedRules: ["Test first", "No stale data"],
  pinnedFiles: ["README.md"], summaries: ["Last release"],
  goals: [{ id: "g1", title: "review", text: "QA check" }, { id: "g2", title: "review", text: "QA check" }],
  turns: Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, role: i < 5 ? "system" : "tool", text: "repeat ".repeat(20) })),
};
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wk-chain-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("100 independent compilations: one hash, stable pins, full byte identity", () => {
  const hashes = new Set();
  for (let i = 0; i < 100; i++) {
    const input = structuredClone(fixture);
    const c = compilePromptContext(input);
    assert.deepEqual(input, fixture);
    assert.deepEqual(verifyContextIdentity(c), []);
    assert.equal(c.blocks.filter(b => b.tier === "live").length, 2);
    assert.equal(c.blocks.filter(b => b.bucket === "goals").length, 1);
    const receipt = receiptForCompiled(c);
    assert.ok(matchesContextBytes(receipt, c.promptText));
    hashes.add(`${receipt.digest}:${receipt.textDigest}`);
  }
  assert.equal(hashes.size, 1);
  const prefix = task => compilePromptContext({ ...fixture, task }).promptText.split("Task:")[0];
  assert.equal(prefix("a"), prefix("b"));
  assert.match(prefix("a"), /No stale data/);
});

function request() {
  const c = compilePromptContext(fixture);
  const compiled = receiptForCompiled(c);
  const brain = daemon.sanitizeBrainContext({ text: c.promptText, receipt: compiled });
  const assembled = daemon.assembledContextReceipt(brain);
  const system = daemon.brainContextPromptBlock(brain);
  const b = { model: "x", system, messages: [{ role: "user", content: "hi" }], max_tokens: 100 };
  return { b, receipts: { compiled, assembled }, canonical: daemon.fromAnthropicRequest(b, 100) };
}

test("adapter wire digest covers actual JSON; mutated context and forged block boundaries fail closed", () => {
  const { receipts, canonical } = request();
  for (const protocol of ["anthropic", "openai-chat", "openai-responses", "gemini-native"]) {
    const { body } = daemon.gatewayAdapters[protocol].buildRequest(canonical, { model: "x", baseUrl: "https://provider.invalid" });
    const wire = JSON.stringify(body);
    const verify = value => daemon.dispatchedContextReceipt(canonical, receipts.assembled, "r", { body: value, protocol, compiled: receipts.compiled, attemptId: "a" });
    assert.equal(verify(wire).wireDigest, createHash("sha256").update(wire).digest("hex"));
    assert.throws(() => verify(wire.replace("Test first", "Test later")), /mismatch/);
    receipts.compiled.blocks[0].bytes++;
    assert.throws(() => verify(wire), /mismatch/);
    receipts.compiled.blocks[0].bytes--;
  }
});

test("gateway mismatch returns 422 without a fetch or a dispatched receipt", async t => {
  const { b, receipts } = request();
  const w = { work: tmp(t), run: { runId: "r", contextReceipts: receipts } };
  const res = { on() {}, writeHead(status) { this.status = status; }, end() {} };
  const upstream = { protocol: "openai-chat", model: "x", baseUrl: "https://provider.invalid" };
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw Error("unexpected fetch"); });
  await daemon.gatewayMessages({}, res, { ...b, system: b.system.replace("Test first", "No test") }, upstream, w);
  assert.equal(res.status, 422);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(receipts.dispatched, undefined);
});

test("exclusive writer, reentrant delivery, restart and exact action projection", t => {
  const dir = tmp(t);
  const j = new RunJournal("r", { dir, capacity: 1, now: () => 101 });
  assert.throws(() => new RunJournal("r", { dir }), /EEXIST/);
  const live = new TrajectoryProjector();
  const events = [];
  j.replay(0, f => { if (f.seq === 1) j.append({ type: "winkit", event: "approval:pending", tool: "Read" }); });
  j.replay(0, f => { live.push("r", f); events.push(f); });
  j.append({ type: "assistant", message: { id: "m", content: [{ type: "tool_use", name: "Read", input: {}, id: "call" }] } });
  j.append({ type: "winkit", event: "approval:resolved", decision: "approve" });
  j.append({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "call", content: "🌐".repeat(30000) }] } });
  j.append({ type: "result", num_turns: 1 });
  j.finish("completed");
  assert.deepEqual(events.map(f => f.seq), [1, 2, 3, 4, 5, 6]); // + run:finished frame
  assert.equal(live.usage().tools, 1);
  assert.equal(live.entries.filter(e => e.tag === "approval").length, 2);
  const recovered = journalFor("r", dir);
  assert.deepEqual(recovered.exportVerified().frames, events);
  const replay = new TrajectoryProjector();
  recovered.replay(0, f => replay.push("r", f));
  assert.deepEqual(replay.entries, live.entries);
  assert.deepEqual(replay.ledger("r"), live.ledger("r"));
});

test("mutation, gap, reorder, missing tail and hash stripping invalidate export; replay keeps verified prefix + gap", t => {
  const dir = tmp(t);
  const j = new RunJournal("r", { dir });
  for (let i = 0; i < 3; i++) j.append({ type: "action", i });
  j.finish("completed");
  const [a,b,c] = fs.readFileSync(j.file, "utf8").trim().split("\n");
  // Replay returns the hash-verified prefix (original order) behind an
  // explicit journal-gap; only the unverified tail is withheld.
  const variants = [
    [[a,b.replace("action", "edit"),c], [1]], // mutation breaks chain at 2
    [[a,c], [1]], // missing middle breaks chain at 3
    [[b,a,c], [2,3]], // reorder: 1 is corrupt-dropped, 2-3 chain-verify, gap reported
    [[a,b], [1,2]], // missing tail vs terminal meta anchor
    [[a,b,c].map(s => JSON.stringify({ seq: JSON.parse(s).seq })), []], // hash stripping
  ];
  for (const [rows, prefixSeqs] of variants) {
    fs.writeFileSync(j.file, rows.join("\n") + "\n");
    const recovered = journalFor("r", dir);
    assert.throws(() => recovered.exportVerified(), /integrity/);
    const seen = [];
    recovered.replay(0, f => seen.push(f));
    assert.equal(seen[0].event, "journal-gap");
    assert.deepEqual(seen.slice(1).map(f => f.seq), prefixSeqs);
  }
});


test("native proxy checks the post-sampling bytes, with array system blocks and manual redirects", async t => {
  const { b, receipts } = request();
  const workspace = { run: { runId: "direct", contextReceipts: receipts } };
  const handler = daemon.createSecretProxyHandler({ workspace, getSecrets: () => ({ proxyToken: "fixture", anthropic: "fixture", sampling: { temperature: 0.2 } }) });
  const send = async system => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ ...b, system: [{ type: "text", text: system }] }))]), {
      method: "POST", headers: { "x-winkit-proxy-token": "fixture" }, url: "/anthropic/v1/messages",
    });
    const res = { on() {}, writeHead(status) { this.status = status; }, end() {} };
    await handler(req, res);
    return res.status;
  };
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null));
  assert.equal(await send(b.system.replace("Test first", "MUTATED")), 422);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(await send(b.system), 200);
  const [, options] = fetch.mock.calls[0].arguments;
  assert.equal(options.redirect, "manual");
  assert.equal(receipts.dispatched.wireDigest, createHash("sha256").update(options.body).digest("hex"));
});

test("clock-free retrieval applies exclusions before top-K and keeps inferred labels after editing", t => {
  t.mock.method(Date, "now", () => { throw Error("compiler consulted the clock"); });
  const memories = ["a", "b"].map(id => ({ id, text: `deploy configuration ${id}`, bucket: "project_facts", source: "auto:run", updatedAt: "2026-01-01T00:00:00Z" }));
  const c = compilePromptContext({ budget: 500, task: "deploy", memories, topK: 1,
    controls: { excludedRefs: ["a"], editedTexts: { b: "updated preference" } } });
  assert.match(c.promptText, /inferred\] updated preference/);
  assert.doesNotMatch(c.promptText, /configuration/);
});

test("a fast approval records pending and resolution once without copying notes or input", t => {
  const dir = tmp(t);
  const j = new RunJournal("approval-run", { dir });
  const w = { runDir: dir, run: { runId: j.runId, scoped: { seenApprovals: new Set() } } };
  daemon.runJournals.set(j.runId, j);
  t.after(() => daemon.runJournals.delete(j.runId));
  const id = "abcdef0123456789";
  fs.mkdirSync(path.join(dir, "approvals"));
  fs.writeFileSync(path.join(dir, "approvals", id + ".json"), JSON.stringify({ id, status: "pending", tool: "Read", input: "private input" }));
  daemon.resolveApproval(w, id, "deny", "private note");
  assert.throws(() => daemon.resolveApproval(w, id, "approve"), /already/);
  const { frames } = j.exportVerified();
  assert.deepEqual(frames.map(f => f.event), ["approval:pending", "approval:resolved"]);
  assert.equal(frames[1].decision, "deny");
  assert.doesNotMatch(JSON.stringify(frames), /private/);
});

test("crash recovery: unfinished chained journal replays frames (meta anchor lags disk)", t => {
  const dir = tmp(t);
  const j = new RunJournal("crash", { dir });
  j.append({ type: "winkit", event: "one" });
  j.append({ type: "winkit", event: "two" });
  // No finish(): meta on disk still head=genesis,lastSeq=0, status running.
  const recovered = journalFor("crash", dir);
  const events = [];
  recovered.replay(0, f => events.push(f.event));
  assert.deepEqual(events, ["one", "two"]);
  assert.equal(recovered.meta.status, "error");
});
