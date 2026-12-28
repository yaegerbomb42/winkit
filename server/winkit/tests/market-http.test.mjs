// The quote marketplace over HTTP: a real daemon and a scripted agent, no network.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const AGENT = `#!/usr/bin/env node
if (process.argv.includes("--help")) { console.log("--system-prompt-snapshot <on|off>"); process.exit(0); }
if (process.argv[process.argv.indexOf("--system-prompt-snapshot") + 1] !== "off") process.exit(9);
const say = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const use = (id, tokens, content = []) => say({ type: "assistant", message: { id, model: "m", usage: { input_tokens: tokens, output_tokens: 0 }, content } });
let task = ""; process.stdin.on("data", (d) => (task += d)); process.stdin.on("end", async () => {
  say({ type: "system", subtype: "init", session_id: "s-1234" });
  if (task.includes("PASS") || task.includes("SPEND")) {
    use("a", 1000, [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "npm test" } }]);
    say({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "1 passed" }] } });
  }
  if (task.includes("SPEND")) for (let i = 0; i < 200; i++) { use("s" + i, 100000); await new Promise((r) => setTimeout(r, 50)); }
  if (task.includes("HANG")) await new Promise((r) => setTimeout(r, 60000));
  if (task.includes("CRASH")) process.exit(3);
  say({ type: "result", subtype: "success", session_id: "s-1234", total_cost_usd: 0.12, result: "done" });
});`;
const CLAUDE = { id: "p-claude", owner: "local", label: "Claude", providerId: "anthropic", protocol: "anthropic", authScheme: "header", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-5-6", models: ["claude-sonnet-5-6"], enabled: true };

async function start(t, env = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "wk-mhttp-"));
  const bin = path.join(home, "agent.mjs"), port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
  fs.writeFileSync(bin, AGENT, { mode: 0o755 });
  fs.mkdirSync(path.join(home, "market"));
  fs.writeFileSync(path.join(home, "market", "prices.json"), JSON.stringify({ fetchedAt: Date.now(), models: { "anthropic/claude-sonnet-5.6": [2, 10, 0.2, 9] } }));
  fs.writeFileSync(path.join(home, "providers.json"), JSON.stringify({ v: 1, profiles: { [CLAUDE.id]: CLAUDE }, active: { local: CLAUDE.id } }));
  const all = { ...process.env, WINKIT_HOME: home, WINKIT_PORT: String(port), WINKIT_RUNNER: "1", WINKIT_CLAUDE_BIN: bin, WINKIT_VAULT_KEY: "11".repeat(32), IS_SANDBOX: "1", ...env };
  const put = spawn(process.execPath, ["-e", `import("./public/winkit.mjs").then((d)=>{d.vaultSet("local","profile:p-claude","test-key-value-000000");process.exit(0)})`], { env: all, stdio: "ignore" });
  await new Promise((r) => put.on("exit", r));
  let proc, log = "";
  const boot = async () => {
    proc = spawn(process.execPath, ["public/winkit.mjs", "--no-open"], { env: all, stdio: ["ignore", "pipe", "pipe"] });
    for (const s of [proc.stdout, proc.stderr]) s.on("data", (d) => (log += d));
    for (let i = 0; i < 150; i++) { if (await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false)) return; await new Promise((r) => setTimeout(r, 100)); }
    throw new Error("daemon did not start: " + log.slice(-800));
  };
  const kill = () => new Promise((r) => { proc.on("exit", r); proc.kill("SIGKILL"); });
  await boot();
  t.after(async () => { await kill(); fs.rmSync(home, { recursive: true, force: true }); });
  const token = fs.readFileSync(path.join(home, "token"), "utf8").trim();
  const call = async (method, p, body, headers = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { authorization: "Bearer " + token, "content-type": "application/json", ...headers }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const settled = async (id) => { for (let i = 0; i < 200; i++) { const { body } = await call("GET", "/market/quotes/" + id); if (body.state === "settled") return body.settlement; await new Promise((r) => setTimeout(r, 100)); } throw new Error("never settled: " + log.slice(-800)); };
  const quote = async (prompt, extra = {}) => (await call("POST", "/market/quotes", { prompt, ...extra })).body;
  const run = async (prompt, pick, customize = {}) => { const q = await quote(prompt), o = q.offers.find(pick); return { q, o, r: await call("POST", "/runs", { prompt, quote: { id: q.id, offerId: o.id, customize } }) }; };
  return { home, call, settled, quote, run, boot, kill, log: () => log };
}
const byok = (o) => o.mode === "byok", hosted = (o) => o.mode === "hosted";

test("own key: no Winkit fee, a receipt with predicted and actual, and no secret anywhere", async (t) => {
  const d = await start(t);
  const { q, o, r } = await d.run("PASS fix the bug", byok);
  assert.equal(r.status, 202);
  const s = await d.settled(q.id);
  assert.equal(s.outcome, "verified");
  assert.deepEqual([s.chargedUsd, s.priceUsd, s.actual.costUsd], [0, 0, 0.12]);
  assert.equal(s.predicted.costUsd, o.providerCostUsd);
  assert.equal(s.predicted.basis, "Heuristic estimate");
  assert.deepEqual(o.priceSource.source, "OpenRouter public list");
  const again = await d.call("POST", "/runs", { prompt: "PASS fix the bug", quote: { id: q.id, offerId: o.id } });
  assert.deepEqual([again.status, again.body.code], [409, "quote_used"]);
  assert.ok(!JSON.stringify([q, s]).includes("test-key-value"));
  assert.ok(!d.log().includes("test-key-value"));
});

test("hosted: credit is held, spent only on a pass, returned on a crash", async (t) => {
  const d = await start(t, { WINKIT_HOSTED_MODELS: "p-claude|claude-sonnet-5-6" });
  assert.match((await d.quote("PASS it")).offers.find(hosted).reason, /credit/);
  assert.equal((await d.call("POST", "/market/checkout", {})).status, 501);
  await d.call("POST", "/market/credits", { usd: 5, key: "grant-0001" });
  const ok = await d.run("PASS it", hosted), price = ok.o.priceUsd;
  assert.equal((await d.settled(ok.q.id)).chargedUsd, price);
  const bad = await d.run("CRASH it", hosted), s = await d.settled(bad.q.id);
  assert.deepEqual([s.outcome, s.chargedUsd, s.returnedUsd], ["failed", 0, price]);
  const { body } = await d.call("GET", "/market/account");
  assert.deepEqual([body.balanceUsd, body.heldUsd, body.entries.length], [5 - price, 0, 2]);
});

test("rails: spending stops the run at its cap and keeps the last good version", async (t) => {
  const d = await start(t);
  const { q } = await d.run("SPEND a lot", byok, { capUsd: 0.5 });
  const s = await d.settled(q.id);
  assert.equal(s.outcome, "best");
  assert.match(s.reason, /Spend cap reached/);
  assert.ok(s.actual.costUsd >= 0.5 && s.actual.costUsd < 1.5, "stopped near the cap, not after 200 turns ($40): " + s.actual.costUsd);
});

test("restart: a run cut off by a crash is uncertain, refunded and not started again", async (t) => {
  const d = await start(t, { WINKIT_HOSTED_MODELS: "p-claude|claude-sonnet-5-6" });
  await d.call("POST", "/market/credits", { usd: 5, key: "grant-0001" });
  const { q, r } = await d.run("HANG on", hosted);
  assert.equal(r.status, 202);
  assert.ok((await d.call("GET", "/market/account")).body.heldUsd > 0);
  await d.kill(); await d.boot();
  const s = await d.settled(q.id);
  assert.deepEqual([s.outcome, s.chargedUsd], ["uncertain", 0]);
  assert.deepEqual((await d.call("GET", "/market/account")).body.balanceUsd, 5);
});

test("ownership and input limits", async (t) => {
  const d = await start(t);
  const { id, offers } = await d.quote("PASS it"), other = { "x-winkit-workspace": "uabc123-main" };
  assert.equal((await d.call("GET", "/market/quotes/" + id, null, other)).status, 404);
  assert.equal((await d.call("POST", "/runs", { prompt: "PASS it", quote: { id, offerId: offers[0].id } }, other)).status, 404);
  const theirs = (await d.call("POST", "/market/quotes", { prompt: "PASS it", owner: "local", customize: { autonomy: "full" } }, other)).body;
  assert.ok(!theirs.offers.some((o) => o.mode === "byok"), "someone else's saved models are not offered");
  assert.ok(theirs.offers.every((o) => o.autonomy !== "full"));
  assert.equal((await d.call("POST", "/market/credits", { usd: 5, key: "grant-0001" }, other)).status, 403);
  assert.equal((await d.call("POST", "/market/quotes", { prompt: "a".repeat(40_000) })).status, 413);
  assert.equal((await d.call("POST", "/market/quotes", { prompt: " " })).status, 400);
  assert.equal((await d.call("POST", "/runs", { prompt: "HANG a different task", quote: { id, offerId: offers[0].id } })).status, 409);
});
