import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { classify, preflight, customizeCard, buildPathCards, refineWithLocalModel } from "../daemon/loop/preflight.mjs";
import { createRails, formatClock } from "../daemon/loop/rails.mjs";
import { compress, maskObservations, redactSecrets, gate, createLoopBreaker, frozenPrefix, isCheckCommand } from "../daemon/loop/harness.mjs";
import { buildReceipt, higherLane } from "../daemon/loop/receipt.mjs";
import { createShadowGit } from "../daemon/loop/shadow-git.mjs";
import { createReceiptStore } from "../daemon/loop/calibration.mjs";
import { createRunGovernor, resolvePath } from "../daemon/loop/governor.mjs";

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const clock = () => { let t = 0; const now = () => t; now.tick = (ms) => { t += ms; }; return now; };

test("classifier: task types and verifiable vs opinionated", () => {
  const cases = [
    ["Fix the failing unit test in src/auth.ts", "code", "verifiable"],
    ["Open the website and fill in the signup form", "browser", "verifiable"],
    ["Research and compare the pros and cons of SQLite vs Postgres sources", "research", "opinionated"],
    ["Plan a launch roadmap and brainstorm ideas", "planning", "opinionated"],
    ["Rename every file in the folder and convert csv to json", "file", "verifiable"],
  ];
  for (const [prompt, type, kind] of cases) {
    const c = classify(prompt);
    assert.equal(c.taskType, type, prompt);
    assert.equal(c.kind, kind, prompt);
  }
  assert.equal(classify("Deploy the site to production").autonomy, "external-ask");
  assert.equal(classify("Research database options").autonomy, "read-only");
});

test("pre-flight: five capped cards, heuristic labels, well under 300ms", () => {
  const t0 = performance.now();
  const { cards } = preflight("Fix the login bug and make the tests pass ".repeat(150));
  assert.ok(performance.now() - t0 < 300);
  assert.deepEqual(cards.map((c) => c.lane), ["scout", "fast", "balanced", "thorough", "max"]);
  assert.equal(cards.filter((c) => c.recommended).length, 1);
  for (const c of cards) {
    assert.ok(c.capUsd >= c.costRange[1], c.lane);
    assert.ok(c.deadlineSec > 0);
    assert.equal(c.confidenceLabel, "Heuristic estimate");
  }
  assert.equal(cards[0].autonomy, "read-only");
});

test("pre-flight: customise clamps, calibration replaces heuristics only with enough samples", () => {
  const c = classify("Fix the bug");
  const card = buildPathCards(c)[2];
  const custom = customizeCard(card, { capUsd: -4, deadlineSec: 1, autonomy: "root", onTimeout: "pause" });
  assert.equal(custom.capUsd, 0);
  assert.equal(custom.deadlineSec, 10);
  assert.equal(custom.autonomy, card.autonomy);
  assert.equal(custom.onTimeout, "pause");
  const few = buildPathCards(c, { calibration: { "code:balanced": { n: 3, passRate: 1 } } })[2];
  assert.equal(few.confidenceBasis, "heuristic");
  const many = buildPathCards(c, { calibration: { "code:balanced": { n: 40, passRate: 0.5, costP50: 0.1, costP90: 0.2 } } })[2];
  assert.equal(many.confidence, 50);
  assert.deepEqual(many.costRange, [0.1, 0.2]);
});

test("local-model refinement falls back to rules on timeout", async () => {
  const base = classify("Fix the bug");
  const slow = (_u, { signal }) => new Promise((_r, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
  const keep = setTimeout(() => {}, 1000);
  const out = await refineWithLocalModel("Fix the bug", base, { fetchImpl: slow, baseUrl: "http://x", model: "m", timeoutMs: 20 });
  clearTimeout(keep);
  assert.equal(out, base);
});

test("hard stop: deadline fires and keeps the best green checkpoint", () => {
  const now = clock();
  const rails = createRails({ capUsd: 1, deadlineMs: 60_000, now });
  const stops = [];
  rails.onStop((s) => stops.push(s.reason));
  now.tick(20_000);
  rails.checkpoint({ green: false, label: "red" });
  assert.equal(rails.best(), null);
  rails.checkpoint({ green: true, label: "tests" });
  now.tick(40_000);
  assert.equal(rails.check().reason, "deadline");
  rails.check();
  assert.deepEqual(stops, ["deadline"]);
  assert.equal(rails.outcome(), "best_checkpoint");
  assert.equal(formatClock(rails.best().atMs), "0:20");
});

test("hard stop: spend cap refuses the step before it is taken", () => {
  const rails = createRails({ capUsd: 0.1, onTimeout: "pause" });
  assert.equal(rails.canSpend(0.05), true);
  rails.charge(0.05);
  assert.equal(rails.canSpend(0.06), false);
  assert.equal(rails.spent(), 0.05);
  assert.equal(rails.stopped().reason, "budget");
  assert.equal(rails.outcome(), "needs_input");
  assert.equal(rails.canSpend(0), false);
});

test("compressor strips ANSI and repeated noise, keeps the error", () => {
  const noisy = "\u001b[32mok\u001b[0m\n".repeat(400) + "Error: expected 2 got 3\n" + "progress 10%\rprogress 100%\n";
  const out = compress(noisy);
  assert.ok(out.sentChars < out.rawChars / 4);
  assert.ok(out.savedTokens > 0);
  assert.match(out.text, /Error: expected 2 got 3/);
  assert.doesNotMatch(out.text, /\u001b|progress 10%$/m);
});

test("observation masking keeps the latest tool results", () => {
  const messages = [1, 2, 3, 4, 5].map((i) => ({ role: "tool", name: "read", content: String(i).repeat(500) }));
  const { messages: out, savedTokens } = maskObservations(messages, { keepLast: 2 });
  assert.match(out[0].content, /masked, 500 chars from read/);
  assert.equal(out[4].content, messages[4].content);
  assert.ok(savedTokens > 0);
});

test("secrets are redacted and the gate is deterministic", () => {
  const { text, count } = redactSecrets("key sk-abcdefghijklmnopqrstuv and password=hunter2hunter2");
  assert.equal(count, 2);
  assert.doesNotMatch(text, /abcdefghij|hunter2/);
  assert.equal(gate({ tool: "Bash", input: { command: "git clean -fdx" } }).verdict, "deny");
  assert.equal(gate({ tool: "Bash", input: { command: "rm -rf /" } }).verdict, "deny");
  assert.equal(gate({ tool: "Bash", input: { command: "git push origin main" } }).verdict, "ask");
  assert.equal(gate({ tool: "Bash", input: { command: "npm test" } }).verdict, "allow");
  assert.equal(gate({ tool: "Write", input: {} }, { autonomy: "read-only" }).verdict, "deny");
  assert.equal(frozenPrefix({ system: "s", tools: [{ b: 1, a: 2 }] }).hash, frozenPrefix({ system: "s", tools: [{ a: 2, b: 1 }] }).hash);
  assert.ok(isCheckCommand("cd x && npm run lint"));
  assert.ok(!isCheckCommand("cat tests/a.js"));
  for (const masked of ["npm test || true", "npm test | tail -5", "npm test; echo done"]) assert.ok(!isCheckCommand(masked), masked);
  assert.ok(isCheckCommand("set -o pipefail; npm test 2>&1 | tee log"));
  assert.ok(isCheckCommand("npm test 2>&1"));
  assert.equal(gate({ tool: "Bash", input: { command: "git checkout -b feature" } }).verdict, "allow");
  assert.equal(gate({ tool: "Bash", input: { command: "rm -rf node_modules" } }).verdict, "allow");
  assert.equal(gate({ tool: "Bash", input: { command: "rm -rf src" } }).verdict, "ask");
});

test("loop breaker trips on the second identical failure with a 5-line brief", () => {
  const b = createLoopBreaker();
  const call = { tool: "Bash", input: { command: "npm test" }, ok: false, error: "TypeError at line 12" };
  assert.equal(b.record(call).tripped, false);
  const second = b.record({ ...call, error: "TypeError at line 14" });
  assert.equal(second.tripped, true);
  assert.equal(second.brief.length, 5);
  b.record({ ...call, ok: true });
  assert.equal(b.record(call).tripped, false);
});

test("shadow checkpoints: rollback restores without git clean and can be undone", async () => {
  const work = tmp("wk-work-");
  execFileSync("git", ["init", "-q"], { cwd: work });
  const write = (f, v) => { fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true }); fs.writeFileSync(path.join(work, f), v); };
  const read = (f) => fs.readFileSync(path.join(work, f), "utf8");
  write(".gitignore", "local.db\n");
  write("a.txt", "good");
  write("local.db", "precious");
  write(".env", "SECRET=1");
  const gitDir = tmp("wk-shadow-") + "/git";
  const shadow = createShadowGit({ workTree: work, gitDir, runId: "r1" });
  const green = await shadow.snapshot("green");
  assert.equal(green.ref, "refs/agent/ckpt/r1/1");
  write("a.txt", "broken");
  write("new/junk.txt", "junk");
  const result = await shadow.rollback(green.ref);
  assert.equal(read("a.txt"), "good");
  assert.equal(fs.existsSync(path.join(work, "new")), false);
  assert.equal(read("local.db"), "precious");
  assert.equal(read(".env"), "SECRET=1");
  assert.equal(execFileSync("git", ["for-each-ref"], { cwd: work }).toString(), "");
  await shadow.rollback(result.undo);
  assert.equal(read("new/junk.txt"), "junk");
  await assert.rejects(shadow.rollback("refs/heads/main"), /not a checkpoint/);
});

const base = { runId: "r", card: preflight("Fix the bug").cards[2], classification: classify("Fix the bug") };

test("receipt status is never Verified without a passing check", () => {
  assert.equal(buildReceipt(base).statusLabel, "Needs Input");
  assert.equal(buildReceipt({ ...base, checks: { passed: 1, failed: 0, lastPassed: true } }).statusLabel, "Verified Pass");
  assert.equal(buildReceipt({ ...base, exit: "error" }).statusLabel, "Failed");
  assert.equal(buildReceipt({ ...base, stop: "deadline", best: { label: "t", atMs: 1 } }).statusLabel, "Best Checkpoint");
  assert.equal(buildReceipt({ ...base, stop: "deadline", onTimeout: "pause", best: { label: "t", atMs: 1 } }).statusLabel, "Needs Input");
  const r = buildReceipt(base);
  assert.equal(r.actual.costUsd, null);
  assert.equal(r.savedTokens, null);
  assert.equal(higherLane("balanced"), "thorough");
});

test("receipt store computes CPST, pass^k and recovery, and refuses samples", () => {
  const store = createReceiptStore(":memory:");
  const mk = (runId, pass, rollbacks = 0) => buildReceipt({ ...base, runId, costUsd: 0.1, rollbacks, ttsMs: 1000, checks: { passed: pass ? 1 : 0, failed: pass ? 0 : 1, lastPassed: pass } });
  assert.equal(store.save({ ...mk("s", true), sample: true }), false);
  store.save(mk("1", true, 1));
  store.save(mk("2", false, 1));
  const { total } = store.metrics({ k: 2 });
  assert.equal(total.n, 2);
  assert.ok(Math.abs(total.cpst - 0.2) < 1e-9);
  assert.equal(total.passK, 0.25);
  assert.equal(total.recovery, 0.5);
  assert.equal(total.ttsP50, 1000);
  assert.deepEqual(store.calibration(), {});
  assert.equal(store.metrics({ allow: () => false }).total.n, 0);
  store.close();
});

const use = (id, command) => ({ type: "assistant", message: { id: "m" + id, content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } });
const res = (id, isError, content = "boom") => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: isError, content }] } });

test("governor: loop stops the run, rolls back to green and writes a receipt", async () => {
  const work = tmp("wk-gov-");
  fs.writeFileSync(path.join(work, "a.txt"), "v1");
  const shadow = createShadowGit({ workTree: work, gitDir: tmp("wk-gov-git-") + "/g", runId: "g1" });
  const { card, classification } = resolvePath("Fix the bug", { lane: "balanced" });
  const stops = [];
  const frames = [];
  const gov = createRunGovernor({ runId: "g1", card, classification, shadow, stopRun: (c) => stops.push(c), emit: (f) => frames.push(f) });
  await new Promise((r) => setTimeout(r, 300));
  gov.observe(use("1", "npm test"));
  gov.observe(res("1", false, "ok"));
  await new Promise((r) => setTimeout(r, 300));
  fs.writeFileSync(path.join(work, "a.txt"), "broken");
  for (const id of ["2", "3"]) { gov.observe(use(id, "npm run lint")); gov.observe(res(id, true)); }
  const receipt = await gov.finalize("stopped");
  assert.deepEqual(stops, ["loop"]);
  assert.equal(receipt.rollbacks, 1);
  assert.equal(receipt.statusLabel, "Best Checkpoint");
  assert.equal(receipt.brief.length, 5);
  assert.equal(fs.readFileSync(path.join(work, "a.txt"), "utf8"), "v1");
  assert.ok(frames.some((f) => f.event === "path:receipt"));
});

test("governor: deadline timer and token-estimate budget both stop the run", async () => {
  const { card, classification } = resolvePath("Fix the bug", { lane: "fast", deadlineSec: 10, capUsd: 0.01 });
  let fire;
  const now = clock();
  const stops = [];
  const gov = createRunGovernor({ runId: "d", card, classification, now, stopRun: (c) => stops.push(c), setTimer: (fn) => { fire = fn; return {}; }, clearTimer: () => {} });
  now.tick(10_001);
  fire();
  assert.deepEqual(stops, ["deadline"]);
  const gov2 = createRunGovernor({ runId: "b", card, classification, stopRun: (c) => stops.push(c), setTimer: () => ({}), clearTimer: () => {} });
  gov2.observe({ type: "assistant", message: { id: "x", usage: { input_tokens: 10_000, output_tokens: 10_000 }, content: [] } });
  assert.deepEqual(stops, ["deadline", "budget"]);
  const receipt = await gov2.finalize("stopped");
  assert.equal(receipt.actual.costBasis, "estimated from tokens");
  await gov.finalize("stopped");
});

test("governor: a gated command stops the run and needs input", async () => {
  const { card, classification } = resolvePath("Fix the bug", { lane: "balanced" });
  const stops = [];
  const gov = createRunGovernor({ runId: "x", card, classification, stopRun: (c) => stops.push(c) });
  gov.observe(use("1", "git push origin main"));
  const receipt = await gov.finalize("stopped");
  assert.deepEqual(stops, ["gate"]);
  assert.equal(receipt.statusLabel, "Needs Input");
  assert.equal(resolvePath("x", { lane: "nope" }), null);
});

test("static site mirror matches the daemon modules", () => {
  const script = new URL("../../../ops/scripts/sync-loop.mjs", import.meta.url);
  if (fs.existsSync(script)) execFileSync(process.execPath, [script.pathname, "--check"]);
});
