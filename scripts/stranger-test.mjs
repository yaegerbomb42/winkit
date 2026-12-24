#!/usr/bin/env node
// Winkit stranger test (P0 gate, headless): prove landing -> first task works
// end to end on a fresh machine profile, timed per step.
//
//   node scripts/stranger-test.mjs [--json] [--keep] [--timeout-ms N]
//
// What is REAL: helper hardware detect + model/VM recommendation (dry-run),
// the daemon (runner mode, free port, fresh WINKIT_HOME), pairing via a
// one-time #pair code exactly as the helper deep-link does, POST /runs,
// the daemon gateway translating Anthropic -> OpenAI-chat, run journal,
// saved-work library and replay endpoints.
//
// What is STUBBED (harness only, never product code): the Ollama server
// (no model download in CI) and the agent CLI binary (WINKIT_CLAUDE_BIN
// points at a tiny script that speaks the same stream-json + Messages API
// contract as the real harness). A stub success therefore proves wiring,
// not model quality, real Ollama pulls, Docker VM boot, or a real browser.
//
// Exit 0 only when every step passes inside the 2-minute budget
// (model download excluded by construction: the stub model is "present").

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
export const STRANGER_BUDGET_MS = 120_000;
export const STRANGER_STEPS = ["detect", "model", "boot", "pair", "first-task", "saved-work"];

/* ───────────────────────── stubs (harness only) ───────────────────────── */

/** Minimal Ollama-shaped server: /api/tags, /v1/models, /v1/chat/completions. */
export function startStubOllama(modelId) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://x");
    let body = "";
    for await (const c of req) body += c;
    calls.push({ method: req.method, path: url.pathname });
    const json = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (url.pathname === "/api/tags") return json(200, { models: [{ name: modelId, model: modelId }] });
    if (url.pathname === "/v1/models") return json(200, { object: "list", data: [{ id: modelId, object: "model" }] });
    if (url.pathname === "/v1/chat/completions" && req.method === "POST") {
      const parsed = JSON.parse(body || "{}");
      const text = `stub model ${parsed.model || modelId} answering: first task received`;
      if (parsed.stream) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const chunk = (delta, finish) => `data: ${JSON.stringify({ id: "chatcmpl-stub", object: "chat.completion.chunk", model: modelId, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
        res.end(chunk({ role: "assistant", content: text }, null) + chunk({}, "stop") + "data: [DONE]\n\n");
        return;
      }
      return json(200, {
        id: "chatcmpl-stub", object: "chat.completion", model: modelId,
        choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
        usage: { prompt_tokens: 12, completion_tokens: 9, total_tokens: 21 },
      });
    }
    return json(404, { error: "stub: not found" });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () =>
    resolve({ server, calls, url: `http://127.0.0.1:${server.address().port}` })));
}

/**
 * Stub agent CLI: same contract the daemon expects from the real harness —
 * prompt on stdin, stream-json events on stdout, model calls to
 * $ANTHROPIC_BASE_URL/v1/messages with $ANTHROPIC_API_KEY.
 */
export function writeStubAgentCli(dir) {
  const file = path.join(dir, "stub-agent.mjs");
  fs.writeFileSync(file, `#!/usr/bin/env node
if (process.argv.includes("--version")) { console.log("stub-agent 0.0.0"); process.exit(0); }
let prompt = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { prompt += d; });
process.stdin.on("end", async () => {
  const base = String(process.env.ANTHROPIC_BASE_URL || "").replace(/\\/+$/, "");
  const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
  out({ type: "system", subtype: "init", session_id: "stub-session", model: process.env.ANTHROPIC_MODEL || "stub" });
  try {
    const r = await fetch(base + "/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY || "", "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: process.env.ANTHROPIC_MODEL || "stub", max_tokens: 256, messages: [{ role: "user", content: prompt.slice(0, 4000) }] }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error("model gateway " + r.status + ": " + JSON.stringify(j).slice(0, 300));
    const text = (j.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
    if (!text) throw new Error("model gateway returned no text: " + JSON.stringify(j).slice(0, 300));
    out({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }], usage: j.usage || { input_tokens: 1, output_tokens: 1 } } });
    out({ type: "result", subtype: "success", result: text, session_id: "stub-session" });
  } catch (e) {
    console.error(String(e && e.message || e));
    process.exit(1);
  }
});
`, { mode: 0o755 });
  return file;
}

/* ───────────────────────── harness ───────────────────────── */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function freePort() {
  const s = http.createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  return port;
}

export async function runStrangerTest(opts = {}) {
  const timeoutMs = opts.timeoutMs || 90_000;
  // Fresh profile on the repo's filesystem: os.tmpdir() is often a small
  // tmpfs, which would make the helper's (correct) disk preflight fail for
  // a reason no real stranger's home directory would have.
  const tmp = fs.mkdtempSync(path.join(ROOT, ".stranger-tmp-"));
  const home = path.join(tmp, "home");
  const prefix = path.join(home, ".winkit");
  fs.mkdirSync(home, { recursive: true });
  const stubCli = writeStubAgentCli(tmp);
  const steps = [];
  const step = async (id, fn) => {
    const t0 = performance.now();
    try {
      const detail = await fn();
      steps.push({ id, ms: Math.round(performance.now() - t0), ok: true, detail });
      return detail;
    } catch (e) {
      steps.push({ id, ms: Math.round(performance.now() - t0), ok: false, detail: String(e?.message || e) });
      throw e;
    }
  };
  let daemon = null, ollama = null, daemonLog = "";
  const deadline = Date.now() + timeoutMs;
  const guard = () => { if (Date.now() > deadline) throw new Error(`stranger test exceeded ${timeoutMs}ms`); };
  try {
    // 1. detect: helper dry-run on a fresh HOME — hardware + recommendation.
    const plan = await step("detect", async () => {
      const r = spawnSync(process.execPath,
        [path.join(ROOT, "scripts/helper.mjs"), "--check", "--json", "--no-vm", "--prefix", prefix],
        { encoding: "utf8", timeout: 30_000, env: { ...process.env, HOME: home, WINKIT_CLAUDE_BIN: stubCli } });
      if (r.status !== 0) throw new Error(`helper --check exited ${r.status}: ${(r.stderr || r.stdout || "").slice(-600)}`);
      const j = JSON.parse(r.stdout);
      if (!j.plan?.model?.id) throw new Error("helper plan has no recommended model");
      // This harness passes --no-vm on purpose (no Docker in CI), so a null
      // preset is correct there — but only when the plan explains why. A
      // silent null would hide a broken recommendation.
      const preset = j.plan?.vmSize?.preset;
      if (!preset?.id && !/no.?vm|skipped/i.test(String(j.plan?.vmSize?.reason || ""))) {
        throw new Error("helper plan has neither a VM size recommendation nor a reason");
      }
      const vmPreset = preset?.id || "none";
      return { model: j.plan.model.id, vmPreset, plan: j.plan, detail: `${j.plan.hardware.ramGb}GB RAM -> ${j.plan.model.id}, VM ${vmPreset}` };
    });
    steps[steps.length - 1].detail = plan.detail;

    // 2. model: stub Ollama serves the recommended model (download excluded).
    ollama = await step("model", async () => {
      const stub = await startStubOllama(plan.model);
      const tags = await (await fetch(`${stub.url}/api/tags`)).json();
      if (!tags.models?.some((m) => m.name === plan.model)) throw new Error("stub Ollama does not list recommended model");
      return { ...stub, detail: `${plan.model} present at stub Ollama (download excluded)` };
    });
    steps[steps.length - 1].detail = ollama.detail;

    // 3. boot: real daemon, runner mode, fresh WINKIT_HOME, free port.
    const port = await freePort();
    const daemonUrl = `http://127.0.0.1:${port}`;
    await step("boot", async () => {
      daemon = spawn(process.execPath, [path.join(ROOT, "public/winkit.mjs"), "--no-open"], {
        cwd: ROOT,
        env: {
          ...process.env, HOME: home, WINKIT_HOME: prefix, WINKIT_PORT: String(port),
          WINKIT_HOST: "127.0.0.1", WINKIT_RUNNER: "1", WINKIT_CLAUDE_BIN: stubCli, WINKIT_ALLOW_LOCAL_PROVIDERS: "1",
          WINKIT_APP: "http://127.0.0.1:3000",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      daemon.stdout.setEncoding("utf8");
      daemon.stderr.setEncoding("utf8");
      daemon.stdout.on("data", (d) => { daemonLog = (daemonLog + d).slice(-8000); });
      daemon.stderr.on("data", (d) => { daemonLog = (daemonLog + d).slice(-8000); });
      for (let i = 0; i < 100; i++) {
        guard();
        try {
          const r = await fetch(`${daemonUrl}/health`, { signal: AbortSignal.timeout(1000) });
          if (r.ok) { const j = await r.json(); return `daemon healthy (${j.mode} mode) at ${daemonUrl}`; }
        } catch { /* not up yet */ }
        if (daemon.exitCode !== null) throw new Error(`daemon exited ${daemon.exitCode}: ${daemonLog.slice(-600)}`);
        await sleep(150);
      }
      throw new Error(`daemon did not become healthy: ${daemonLog.slice(-600)}`);
    });

    // 4. pair: operator requests a fresh code (helper does this), browser
    //    redeems it from the #pair deep link. No operator token as session.
    const session = await step("pair", async () => {
      const token = fs.readFileSync(path.join(prefix, "token"), "utf8").trim();
      if (!token) throw new Error("daemon wrote no operator token under fresh prefix");
      const before = daemonLog.length;
      const r = await fetch(`${daemonUrl}/auth/pair/new`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
      if (!r.ok) throw new Error(`/auth/pair/new -> ${r.status}`);
      let code = null;
      for (let i = 0; i < 40 && !code; i++) {
        code = daemonLog.slice(before).match(/#pair=([A-Za-z0-9._~-]+)/)?.[1] || null;
        if (!code) await sleep(100);
      }
      if (!code) throw new Error("pairing code never appeared in daemon log (helper deep-link would dead-end)");
      const pr = await fetch(`${daemonUrl}/auth/pair`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const j = await pr.json().catch(() => ({}));
      if (!pr.ok || !j.token) throw new Error(`/auth/pair -> ${pr.status}: ${JSON.stringify(j).slice(0, 200)}`);
      return { token: j.token, detail: `paired via one-time code (${j.method})` };
    });
    steps[steps.length - 1].detail = session.detail;
    const auth = { authorization: `Bearer ${session.token}`, "content-type": "application/json" };

    // 5. first task: detached run against the (stub) local model.
    const run = await step("first-task", async () => {
      const r = await fetch(`${daemonUrl}/runs`, {
        method: "POST", headers: auth,
        body: JSON.stringify({
          prompt: "Say hello and confirm you are working.",
          provider: { kind: "ollama", protocol: "openai-chat", baseUrl: `${ollama.url}/v1`, model: plan.model, apiKey: "ollama" },
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (r.status !== 202 || !j.runId) throw new Error(`POST /runs -> ${r.status}: ${JSON.stringify(j).slice(0, 300)}`);
      let status = null;
      for (let i = 0; i < 200; i++) {
        guard();
        const sr = await fetch(`${daemonUrl}/runs/${j.runId}/status`, { headers: auth });
        status = await sr.json().catch(() => null);
        if (status && (status.done || status.finishedAt || ["done", "error", "stopped", "completed", "failed"].includes(status.status))) break;
        await sleep(150);
      }
      // Replay endpoint where the daemon has it; older daemons expose the
      // same journal frames via the run stream. Either way the assertion is
      // on real journaled frames, never on the stub's say-so.
      let text = "";
      const rr = await fetch(`${daemonUrl}/runs/${j.runId}/replay`, { headers: auth });
      if (rr.ok) text = JSON.stringify(await rr.json().catch(() => ({})));
      else {
        try {
          const sr = await fetch(`${daemonUrl}/runs/${j.runId}/stream`, { headers: auth, signal: AbortSignal.timeout(3000) });
          text = await sr.text();
        } catch (e) { text = String(e?.message || e); }
      }
      if (!text.includes("first task received"))
        throw new Error(`agent never answered via model gateway; status=${JSON.stringify(status).slice(0, 200)} frames=${text.slice(0, 400)}`);
      if (!ollama.calls.some((c) => c.path === "/v1/chat/completions"))
        throw new Error("model endpoint was never called");
      return { runId: j.runId, detail: `agent answered via ${plan.model}; run ${j.runId.slice(0, 8)}…` };
    });
    steps[steps.length - 1].detail = run.detail;

    // 6. saved work: library lists it, replay returns its frames.
    await step("saved-work", async () => {
      const lr = await fetch(`${daemonUrl}/runs/library`, { headers: auth });
      if (lr.ok) {
        const lib = await lr.json().catch(() => ({}));
        const entry = (lib.runs || []).find((x) => x.runId === run.runId || x.id === run.runId);
        if (!entry) throw new Error(`run missing from saved-work library: ${JSON.stringify(lib).slice(0, 300)}`);
        const rr = await fetch(`${daemonUrl}/runs/${run.runId}/replay`, { headers: auth });
        if (!rr.ok) throw new Error(`/runs/:id/replay -> ${rr.status}`);
        return `library + replay contain the run (${entry.title || entry.status || "saved"})`;
      }
      // Daemon without the library/replay endpoints yet: the run must still
      // be saved and listed; say plainly that library/replay are absent.
      const rr = await fetch(`${daemonUrl}/runs`, { headers: auth });
      const listed = await rr.json().catch(() => ({}));
      const entry = (listed.runs || []).find((x) => x.runId === run.runId || x.id === run.runId);
      if (!entry) throw new Error(`run missing from saved runs list: ${JSON.stringify(listed).slice(0, 300)}`);
      return `run saved + listed (library/replay endpoints absent on this daemon)`;
    });

    const totalMs = steps.reduce((a, s) => a + s.ms, 0);
    return {
      ok: totalMs <= STRANGER_BUDGET_MS, totalMs, budgetMs: STRANGER_BUDGET_MS, steps,
      model: plan.model, vmPreset: plan.vmPreset, runId: run.runId,
      stubbed: ["ollama-server (model download excluded)", "agent-cli binary (stream-json/Messages contract only)"],
      unverified: ["real Ollama install/pull", "Docker VM boot", "real browser landing", "real model quality/tool-calling"],
    };
  } catch (e) {
    const totalMs = steps.reduce((a, s) => a + s.ms, 0);
    return { ok: false, totalMs, budgetMs: STRANGER_BUDGET_MS, steps, error: String(e?.message || e), daemonLogTail: daemonLog.slice(-800) };
  } finally {
    try { daemon?.kill("SIGTERM"); } catch {}
    try { ollama?.server?.close(); } catch {}
    if (!opts.keep) fs.rmSync(tmp, { recursive: true, force: true });
    else steps.push({ id: "keep", ms: 0, ok: true, detail: tmp });
  }
}

/* ───────────────────────── CLI ───────────────────────── */

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); }
  catch { return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
}

if (invokedDirectly()) {
  const json = process.argv.includes("--json");
  const keep = process.argv.includes("--keep");
  const result = await runStrangerTest({ keep });
  if (json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log("\nWinkit stranger test (fresh HOME, stub Ollama + stub agent CLI; real daemon/pair/run/library)\n");
    for (const s of result.steps) console.log(`  [${s.ok ? "ok  " : "FAIL"}] ${s.id.padEnd(12)} ${(s.ms / 1000).toFixed(2)}s  ${s.detail}`);
    console.log(`\n  total ${(result.totalMs / 1000).toFixed(2)}s / budget ${result.budgetMs / 1000}s (model download excluded)`);
    if (result.ok) console.log("  PASS: stranger wiring works end to end. Still unverified: " + result.unverified.join(", ") + "\n");
    else console.log(`  FAIL: ${result.error || "over budget"}\n`);
  }
  process.exitCode = result.ok ? 0 : 1;
}
