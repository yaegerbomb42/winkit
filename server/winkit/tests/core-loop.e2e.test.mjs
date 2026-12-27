// E2E smoke: real daemon process + HTTP + rails + SQLite receipts. Only the
// agent engine is scripted (no model is called), via WINKIT_CLAUDE_BIN.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { tmp, freePort } from "./helpers.mjs";

const PORT = await freePort();
const BASE = "http://127.0.0.1:" + PORT;
const HOME = tmp("winkit-loop-home-");
const BIN = path.join(tmp("winkit-loop-bin-"), "fake-claude.mjs");

fs.writeFileSync(BIN, `#!/usr/bin/env node
import fs from "node:fs";
let input = "";
if (!process.stdin.isTTY) { for await (const c of process.stdin) input += c; }
const all = process.argv.join(" ") + input;
const say = (o) => console.log(JSON.stringify(o));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;
async function bash(command, isError, output) {
  const id = "t" + (++n);
  say({ type: "assistant", message: { id: "m" + n, content: [{ type: "tool_use", id, name: "Bash", input: { command } }], usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 900 } } });
  await wait(150);
  say({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: isError, content: output }] } });
  await wait(150);
}
say({ type: "system", subtype: "init", session_id: "s1" });
fs.writeFileSync("work.txt", "good\\n");
await bash("npm test", false, "ok");
await wait(400);
if (all.includes("E2E-LOOP")) {
  fs.writeFileSync("work.txt", "broken\\n");
  await bash("npm run lint", true, "SyntaxError: bad");
  await bash("npm run lint", true, "SyntaxError: bad");
  await wait(30000);
}
if (all.includes("E2E-SLOW")) await wait(30000);
say({ type: "result", subtype: "success", total_cost_usd: 0.031, result: "done", usage: {} });
`, { mode: 0o755 });

let child;
let auth;
let output = "";

test.before(async () => {
  child = spawn(process.execPath, ["public/winkit.mjs", "http://localhost:3000", "--no-open"], {
    env: { ...process.env, WINKIT_HOME: HOME, WINKIT_PORT: String(PORT), WINKIT_NO_AUTO_DOCKER: "1", WINKIT_RUNNER: "1", WINKIT_CLAUDE_BIN: BIN, ANTHROPIC_API_KEY: "sk-ant-test-not-a-real-key", OPENAI_API_KEY: "", GROQ_API_KEY: "", OPENROUTER_API_KEY: "", OLLAMA_HOST: "", WINKIT_PREFLIGHT_MODEL: "" },
    cwd: new URL("..", import.meta.url),
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => (output += d));
  child.stderr.on("data", (d) => (output += d));
  let code;
  for (let i = 0; i < 150 && !code; i++) {
    await new Promise((r) => setTimeout(r, 100));
    code = [...output.matchAll(/pair=([A-Za-z0-9_-]+)/g)].at(-1)?.[1];
  }
  assert.ok(code, "daemon did not print a pairing code:\n" + output.slice(-2000));
  const res = await fetch(BASE + "/auth/pair", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000" }, body: JSON.stringify({ code }) });
  auth = { authorization: "Bearer " + (await res.json()).token, "content-type": "application/json" };
});

test.after(() => child?.kill("SIGTERM"));

const post = (p, body) => fetch(BASE + p, { method: "POST", headers: auth, body: JSON.stringify(body) });
const get = (p) => fetch(BASE + p, { headers: auth });

async function run(prompt, pathChoice, baseUrl = "https://api.openai.com/v1") {
  const res = await post("/runs", { prompt, path: pathChoice, provider: { apiKey: "sk-test-not-a-real-key", baseUrl, protocol: "openai-chat", model: "scripted" } });
  const body = await res.json();
  assert.ok(body.runId, "run start failed: " + res.status + " " + JSON.stringify(body));
  for (let i = 0; i < 300; i++) {
    const r = await get("/loop/receipt?runId=" + body.runId);
    assert.equal(r.status, 200);
    const { receipt } = await r.json();
    if (receipt) return { runId: body.runId, receipt };
    await new Promise((s) => setTimeout(s, 100));
  }
  assert.fail("no receipt\n" + output.slice(-2000));
}
const idle = () => new Promise((r) => setTimeout(r, 1200));

test("preflight returns five cards under 300ms", async () => {
  const res = await post("/loop/preflight", { prompt: "Fix the failing test" });
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.cards.length, 5);
  assert.ok(body.ms < 300);
});

test("unknown lane is rejected before anything runs", async () => {
  assert.equal((await post("/runs", { prompt: "x", path: { lane: "free-money" } })).status, 400);
});

test("choose → execute → Verified Pass receipt", async () => {
  const { receipt } = await run("Fix the failing test E2E-OK", { lane: "balanced" });
  assert.equal(receipt.statusLabel, "Verified Pass");
  assert.equal(receipt.actual.costUsd, 0.031);
  assert.equal(receipt.actual.costBasis, "provider reported");
  assert.equal(receipt.cachePct, 90);
  assert.ok(receipt.best.ref.startsWith("refs/agent/ckpt/"));
  await idle();
});

test("loop breaker stops, rolls back to green; revert needs confirm", async () => {
  const { runId, receipt } = await run("Fix the build E2E-LOOP", { lane: "balanced" });
  assert.equal(receipt.statusLabel, "Best Checkpoint");
  assert.equal(receipt.rollbacks, 1);
  assert.equal(receipt.brief.length, 5);
  await idle();
  const ask = await (await post("/stream/command", { input: "/revert2checkpoint", runId })).json();
  assert.equal(ask.needsConfirm, true, JSON.stringify(ask));
  const done = await (await post("/stream/command", { input: "/revert2checkpoint 1", runId, confirm: true })).json();
  assert.match(done.line, /reverted to refs\/agent\/ckpt\//);
});

test("deadline is a hard stop", async () => {
  const t0 = Date.now();
  const { receipt } = await run("Fix it E2E-SLOW", { lane: "fast", deadlineSec: 10 });
  assert.ok(Date.now() - t0 < 25_000);
  assert.equal(receipt.stop, "deadline");
  assert.equal(receipt.statusLabel, "Best Checkpoint");
});

test("metrics come from the logged receipts", async () => {
  const { metrics } = await (await get("/loop/metrics")).json();
  assert.equal(metrics.total.n, 3);
  assert.equal(metrics.total.recovery, 0);
  assert.ok(fs.existsSync(path.join(HOME, "loop", "receipts.sqlite")));
});
