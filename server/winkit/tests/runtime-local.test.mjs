import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  probeOllama, resolveOllamaAuto, ensureContextModel, pullOllamaModel,
  contextModelName, normalizeOllamaHost, detectContainerRuntimes,
} from "../daemon/runs/local-first.mjs";
import { runClaudeTask, createClaudeRoutes, UserSessionStore, effectiveClaudeEnv } from "../daemon/runs/claude-code.mjs";
import { createClaudeMercAdapter } from "../daemon/runs/claude-engine-adapters.mjs";

function fakeOllama({ version = "0.14.2", models = ["qwen3:8b"], failCreate = false } = {}) {
  const calls = [];
  const fetchFn = async (url, opts = {}) => {
    const u = new URL(url);
    calls.push([opts.method || "GET", u.pathname, opts.body ? JSON.parse(opts.body) : null]);
    const json = (obj, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(obj) });
    if (u.pathname === "/api/version") return json({ version });
    if (u.pathname === "/api/tags") return json({ models: models.map((name) => ({ name })) });
    if (u.pathname === "/api/create") return failCreate ? json({ error: "nope" }, 500) : json({ status: "success" });
    if (u.pathname === "/api/pull") return json({ status: "success" });
    return json({ error: "nf" }, 404);
  };
  return { fetchFn, calls };
}

test("ollama host policy: https or loopback only", () => {
  assert.equal(normalizeOllamaHost("http://127.0.0.1:11434/"), "http://127.0.0.1:11434");
  assert.throws(() => normalizeOllamaHost("http://example.com:11434"), /https/);
  assert.throws(() => normalizeOllamaHost("https://user:pass@example.com"), /credentials/);
});

test("probe + auto resolve: installed model, 64K derived via num_ctx", async () => {
  const { fetchFn, calls } = fakeOllama();
  const probe = await probeOllama({ fetchFn });
  assert.equal(probe.online, true);
  assert.deepEqual(probe.models, ["qwen3:8b"]);
  const r = await resolveOllamaAuto({ env: { WINKIT_OLLAMA_AUTO: "1" }, fetchFn, ramGiB: 16 });
  assert.equal(r.ok, true);
  assert.equal(r.baseModel, "qwen3:8b");
  assert.equal(r.model, contextModelName("qwen3:8b"));
  assert.equal(r.contextVerified, true);
  assert.equal(r.env.ANTHROPIC_MODEL, r.model);
  const create = calls.find((c) => c[1] === "/api/create");
  assert.equal(create[2].parameters.num_ctx, 65536);
  assert.equal(create[2].from, "qwen3:8b");
});

test("auto resolve honest failures: down, too old, needs pull, create refused", async () => {
  const down = await resolveOllamaAuto({ env: { WINKIT_OLLAMA_MODEL: "auto" }, fetchFn: async () => { throw new Error("ECONNREFUSED"); }, ramGiB: 16 });
  assert.equal(down.ok, false);
  assert.match(down.nextStep, /ollama serve/);
  const old = await resolveOllamaAuto({ env: { WINKIT_OLLAMA_AUTO: "1" }, fetchFn: fakeOllama({ version: "0.10.0" }).fetchFn, ramGiB: 16 });
  assert.match(old.error, /< 0\.14/);
  const pull = await resolveOllamaAuto({ env: { WINKIT_OLLAMA_AUTO: "1" }, fetchFn: fakeOllama({ models: [] }).fetchFn, ramGiB: 16 });
  assert.equal(pull.ok, false);
  assert.equal(pull.needsPull, "qwen3:8b");
  assert.ok(pull.downloadGB > 0);
  const refused = await ensureContextModel({ baseModel: "qwen3:8b", installed: [], fetchFn: fakeOllama({ failCreate: true }).fetchFn });
  assert.equal(refused.contextVerified, false);
  assert.equal(refused.model, "qwen3:8b");
});

test("pull is catalog-only; auto env never spawns as model=auto", async () => {
  const { fetchFn } = fakeOllama();
  await assert.rejects(() => pullOllamaModel({ model: "evil/model:latest", fetchFn }), /catalog/);
  await assert.rejects(() => pullOllamaModel({ model: "qwen2.5-coder:7b", fetchFn }), /64K/);
  assert.equal((await pullOllamaModel({ model: "qwen3:8b", fetchFn })).model, "qwen3:8b");
  assert.throws(() => effectiveClaudeEnv({ WINKIT_OLLAMA_MODEL: "auto" }), /resolveOllamaAuto/);
});

test("container runtime detection feeds the license-safe plan", () => {
  const which = (b) => (b === "colima" ? "/usr/bin/colima" : null);
  const d = detectContainerRuntimes({ whichFn: which, platform: "darwin" });
  assert.deepEqual(d.available, ["colima"]);
  assert.equal(d.plan.runtime, "colima");
  assert.equal(detectContainerRuntimes({ whichFn: () => null, platform: "linux" }).plan.runtime, "native-sandbox");
});

test("claude-merc: plaintext remote endpoint refused, missing launcher honest", () => {
  const a = createClaudeMercAdapter();
  assert.throws(
    () => a.buildInvocation({ prompt: "x", env: { WINKIT_CLAUDE_MERC_ENDPOINT: "http://example.com/v1", WINKIT_CLAUDE_MERC_MODEL: "m" } }),
    /https unless it is loopback/,
  );
  const st = a.status({ env: { WINKIT_CLAUDE_MERC_ENDPOINT: "http://127.0.0.1:8788/v1", WINKIT_CLAUDE_MERC_MODEL: "m", WINKIT_CLAUDE_MERC_BIN: "/nope/claude-merc" } });
  assert.equal(st.available, false);
  assert.match(st.reason, /not found/);
});

test("stale resume retries fresh once; takeover is idempotent", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-runtime-"));
  const fake = path.join(dir, "claude");
  fs.writeFileSync(fake, `#!/bin/sh
for a in "$@"; do if [ "$a" = "--resume" ]; then echo "No conversation found with session ID: stale" >&2; exit 1; fi; done
echo '{"type":"system","subtype":"init","session_id":"fresh-1","model":"m","tools":[]}'
echo '{"type":"result","subtype":"success","session_id":"fresh-1","result":"ok","usage":{"input_tokens":1,"output_tokens":1}}'
`, { mode: 0o755 });
  const run = runClaudeTask({ prompt: "hi", workspaceDir: dir, sessionId: "stale", env: { ...process.env, WINKIT_CLAUDE_BIN: fake } });
  assert.equal(run.pause(), "paused");
  assert.equal(run.pause(), "paused", "pause idempotent");
  assert.equal(run.resume(), "running");
  assert.equal(run.resume(), "running", "resume idempotent");
  const r = await run.promise;
  assert.equal(r.ok, true);
  assert.equal(r.sessionReset, true);
  assert.equal(r.sessionId, "fresh-1");
  assert.ok(r.records.some((x) => x.kind === "session-reset"));
  assert.equal(run.getState(), "done");
  assert.equal(run.stop(), "done", "stop after done is a no-op");
});

test("routes: ollama auto run wires derived model; pull route validates", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-runtime-routes-"));
  const fake = path.join(dir, "claude");
  const envLog = path.join(dir, "env.log");
  fs.writeFileSync(fake, `#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.0.0"; exit 0; fi
printf '%s %s\\n' "$ANTHROPIC_BASE_URL" "$ANTHROPIC_MODEL" >> "${envLog}"
echo '{"type":"result","subtype":"success","session_id":"s1","result":"ok","usage":{"input_tokens":1,"output_tokens":1}}'
`, { mode: 0o755 });
  const { fetchFn } = fakeOllama();
  const routes = createClaudeRoutes({
    store: new UserSessionStore(path.join(dir, "sessions")),
    workspaceFor: () => path.join(dir, "work"),
    env: { ...process.env, WINKIT_CLAUDE_BIN: fake, WINKIT_OLLAMA_AUTO: "1" },
    fetchFn,
  });
  let r = await routes.handle({ method: "GET", pathname: "/claude/state", userId: "alice" });
  assert.equal(r.body.ollama.mode, "auto");
  assert.equal(r.body.ollama.online, true);
  r = await routes.handle({ method: "POST", pathname: "/claude/ollama/pull", userId: "alice", body: { model: "evil:latest" } });
  assert.equal(r.status, 400);
  r = await routes.handle({ method: "POST", pathname: "/claude/run", userId: "alice", body: { prompt: "hi" } });
  assert.equal(r.status, 202);
  assert.equal(r.body.ollama.model, contextModelName("qwen3:8b"));
  assert.equal(r.body.ollama.contextVerified, true);
  for (let i = 0; i < 50 && routes.live.has("alice"); i++) await new Promise((res) => setTimeout(res, 50));
  assert.match(fs.readFileSync(envLog, "utf8"), /127\.0\.0\.1:11434 qwen3-8b-winkit64k/);
});
