import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

const daemon = await import("../public/winkit.mjs");
const { planHelper, runHelper } = await import("../scripts/helper.mjs");
const { doctorChecks } = await import("../scripts/doctor.mjs");
const { runStrangerTest, STRANGER_STEPS } = await import("../scripts/stranger-test.mjs");

/* ── runner proxy auth: the regression the stranger test caught ── */

async function proxyStatus(headers) {
  const handler = daemon.createSecretProxyHandler({
    getSecrets: () => ({ proxyToken: "proxy-tok", translator: { protocol: "openai-chat" } }),
    translator: (req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end("{}"); },
  });
  const server = http.createServer((req, res) => handler(req, res));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/anthropic/v1/messages`, {
      method: "POST", headers: { "content-type": "application/json", ...headers }, body: "{}",
    });
    return r.status;
  } finally { server.close(); }
}

test("secret proxy: VM bridge header, runner x-api-key and Bearer all authenticate the same token", async () => {
  assert.equal(await proxyStatus({ "x-winkit-proxy-token": "proxy-tok" }), 200);
  // Runner-mode agent: ANTHROPIC_API_KEY is the proxy token, sent as x-api-key.
  assert.equal(await proxyStatus({ "x-api-key": "proxy-tok" }), 200);
  assert.equal(await proxyStatus({ authorization: "Bearer proxy-tok" }), 200);
  assert.equal(await proxyStatus({ "x-api-key": "wrong" }), 401);
  assert.equal(await proxyStatus({}), 401);
});

/* ── helper preflight: fail fast, before the model download ── */

const hw = { cpuModel: "Test CPU", cpuCores: 8, ramGb: 32, gpus: [], vramGb: 0, diskFreeGb: 200 };
const ollamaUp = { binary: true, online: true, models: ["qwen2.5-coder:14b"] };

test("helper plan: no Docker warns in plan with the --no-vm alternative named", () => {
  const plan = planHelper({ platform: "linux", hardware: hw, ollama: ollamaUp, hasDocker: false, hasAgentCli: true });
  assert.equal(plan.steps.find((s) => s.id === "vm-prereq").status, "warn");
  assert.match(plan.steps.find((s) => s.id === "vm-prereq").detail, /--no-vm/);
  const ok = planHelper({ platform: "linux", hardware: hw, ollama: ollamaUp, hasDocker: true, hasAgentCli: false });
  assert.equal(ok.ok, true, "VM mode does not need a host agent CLI");
});

test("helper plan: --no-vm without agent CLI fails fast; unprobed prerequisites are not guessed", () => {
  const plan = planHelper({ platform: "linux", hardware: hw, ollama: ollamaUp, vm: false, hasDocker: false, hasAgentCli: false });
  assert.equal(plan.steps.find((s) => s.id === "agent-cli").status, "warn");
  assert.match(plan.steps.find((s) => s.id === "agent-cli").detail, /WINKIT_CLAUDE_BIN/);
  const unprobed = planHelper({ platform: "linux", hardware: hw, ollama: ollamaUp });
  assert.equal(unprobed.ok, true);
  assert.equal(unprobed.steps.some((s) => s.id === "vm-prereq" || s.id === "agent-cli"), false);
});

test("helper plan: disk too small for the pull fails before downloading; present model skips it", () => {
  const tight = { ...hw, diskFreeGb: 1 };
  const plan = planHelper({ platform: "linux", hardware: tight, ollama: { binary: true, online: true, models: [] }, hasDocker: true });
  assert.equal(plan.steps.find((s) => s.id === "disk").status, "warn");
  assert.match(plan.steps.find((s) => s.id === "disk").detail, /free space or pick a smaller/);
  const present = planHelper({ platform: "linux", hardware: tight, ollama: ollamaUp, hasDocker: true, model: "qwen2.5-coder:14b" });
  assert.equal(present.steps.some((s) => s.id === "disk"), false);
});

test("helper run: missing Docker stops before any download, naming the step", async () => {
  let pulls = 0;
  const r = await runHelper(
    { prefix: "/tmp/winkit-stranger-preflight", model: null, vm: true, open: false, dryRun: false, check: false, json: true, skipOllamaInstall: false },
    {
      platform: "linux", log: () => {}, hardware: hw, ollama: { binary: true, online: true, models: [] },
      hasDocker: false, hasAgentCli: true,
      exec: (cmd, args) => { if (args?.[0] === "pull") pulls++; return { ok: true, status: 0, stdout: "", stderr: "" }; },
    },
  );
  assert.equal(r.code, 1);
  assert.equal(r.result.failedStep, "vm-prereq");
  assert.equal(pulls, 0, "no model download before preflight passes");
});

/* ── doctor: local-model lane + agent CLI + next step ── */

const doctorBase = {
  platform: "linux", nodeVersion: "24.0.0", prefix: "/tmp/.winkit",
  daemonUrl: "http://127.0.0.1:7777", webUrl: null, tokenProvided: true,
  ping: { ok: true, json: { winkit: true, version: "0.2.0" } },
  health: { ok: true, json: { runner: true } },
  providers: { ok: true, json: { profiles: [] } },
  ports: { daemon: true }, disk: { freeGb: 50 }, prefixMode: 0o700, webVersion: "0.2.0",
  docker: { ok: true, cpus: 8, memGiB: 16 },
};

test("doctor: ollama down / no models / ready, and missing agent CLI, each name the fix", () => {
  const byId = (r) => Object.fromEntries(r.checks.map((c) => [c.id, c]));
  let c = byId(doctorChecks({ ...doctorBase, ollama: { online: false, models: [] }, agentCli: { ok: false, bin: "claude" } }));
  assert.equal(c.ollama.status, "warn");
  assert.match(c.ollama.detail, /helper/);
  assert.equal(c["agent-cli"].status, "warn");
  assert.match(c["agent-cli"].detail, /WINKIT_CLAUDE_BIN/);
  c = byId(doctorChecks({ ...doctorBase, ollama: { online: true, models: [] }, agentCli: { ok: true, bin: "claude" } }));
  assert.match(c.ollama.detail, /no models/);
  assert.equal(c["agent-cli"].status, "ok");
  c = byId(doctorChecks({ ...doctorBase, ollama: { online: true, models: ["qwen2.5-coder:7b"] }, agentCli: { ok: true, bin: "claude" } }));
  assert.equal(c.ollama.status, "ok");
  // Unprobed (older callers) stays skip, never fake-ok.
  c = byId(doctorChecks({ ...doctorBase }));
  assert.equal(c.ollama.status, "skip");
  assert.equal(c["agent-cli"].status, "skip");
});

test("doctor: daemon unreachable names the start command", () => {
  const r = doctorChecks({ ...doctorBase, ping: { ok: false, error: "fetch failed" }, health: null, providers: null, ports: { daemon: false } });
  assert.match(r.checks.find((x) => x.id === "daemon").detail, /helper|winkit.*start/);
});

/* ── full stranger run: fresh HOME -> first task -> saved work ── */

test("stranger test: fresh profile pairs, runs first task via stub model, lands in library+replay, under budget", { timeout: 120_000 }, async () => {
  const result = await runStrangerTest({});
  assert.deepEqual(result.steps.map((s) => s.id), STRANGER_STEPS, JSON.stringify(result.steps, null, 2));
  assert.equal(result.ok, true, result.error || JSON.stringify(result.steps));
  assert.ok(result.totalMs <= result.budgetMs, `${result.totalMs}ms > ${result.budgetMs}ms`);
  assert.ok(result.model, "recommended model recorded");
  assert.ok(result.runId, "run id recorded");
});
