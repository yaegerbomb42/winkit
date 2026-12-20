import assert from "node:assert";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { telemetryFromClaudeEvent, summarizeTelemetry, UserSessionStore, runClaudeTask, createClaudeRoutes } from "../daemon/runs/claude-code.mjs";
import { createClaudeMercAdapter } from "../daemon/runs/claude-engine-adapters.mjs";

// Parser: tool/file/command/usage/result normalization
const recs = [
  ...telemetryFromClaudeEvent({ type: "system", subtype: "init", session_id: "s1", model: "m", tools: ["Bash"] }),
  ...telemetryFromClaudeEvent({ type: "assistant", message: { usage: { input_tokens: 10, output_tokens: 5 }, content: [
    { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } },
    { type: "tool_use", id: "t2", name: "Edit", input: { file_path: "/w/a.js" } },
  ] } }),
  ...telemetryFromClaudeEvent({ type: "result", subtype: "success", session_id: "s1", result: "done", total_cost_usd: 0.42, usage: { input_tokens: 100, output_tokens: 50 } }),
];
const sum = summarizeTelemetry(recs);
assert.equal(sum.toolCalls, 2); assert.equal(sum.commands, 1);
assert.deepEqual(sum.filesTouched, ["/w/a.js"]);
assert.equal(sum.costUsd, 0.42); assert.equal(sum.outcome, "done");
assert.equal(sum.inputTokens, 100);
assert.equal(telemetryFromClaudeEvent({ type: "system", subtype: "init", session_id: "s2" }, { engine: "claude-merc" })[0].engine, "claude-merc");

// Fake claude binary end-to-end + session persistence + routes + takeover
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-cc-"));
const fake = path.join(dir, "claude");
fs.writeFileSync(fake, `#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.0.0 (Claude Code)"; exit 0; fi
echo '{"type":"system","subtype":"init","session_id":"sess-9","model":"m","tools":[]}'
echo '{"type":"assistant","message":{"usage":{"input_tokens":3,"output_tokens":2},"content":[{"type":"tool_use","id":"t1","name":"Write","input":{"file_path":"out.txt"}}]}}'
echo '{"type":"result","subtype":"success","session_id":"sess-9","result":"ok","total_cost_usd":0.01,"usage":{"input_tokens":3,"output_tokens":2}}'
`, { mode: 0o755 });
const env = { ...process.env, WINKIT_CLAUDE_BIN: fake };
const store = new UserSessionStore(path.join(dir, "sessions"));
const routes = createClaudeRoutes({ store, workspaceFor: () => path.join(dir, "work"), env });
let r = await routes.handle({ method: "GET", pathname: "/claude/state", userId: "alice" });
assert.equal(r.body.claude.available, true);
assert.equal(r.body.localPowered, true);
r = await routes.handle({ method: "POST", pathname: "/claude/run", userId: "alice", body: { prompt: "hi", config: { power: "claude-sub", vm: "off", tools: "approve-each", effort: "bogus" } } });
assert.equal(r.status, 202);
assert.equal(r.body.config.power, "claude-sub");
assert.equal(r.body.config.effort, "balanced", "invalid effort normalized");
for (let i = 0; i < 50 && routes.live.has("alice"); i++) await new Promise((res) => setTimeout(res, 50));
r = await routes.handle({ method: "GET", pathname: "/claude/replay", userId: "alice" });
assert.equal(r.body.session.claudeSessionId, "sess-9");
assert.equal(r.body.session.summary.outcome, "done");
assert.ok(r.body.session.journal.some((j) => j.kind === "file"));
assert.equal(r.body.session.runConfig.tools, "approve-each", "run config persisted");
// Other user sees own empty session, not alice's (per-user isolation)
r = await routes.handle({ method: "GET", pathname: "/claude/replay", userId: "bob" });
assert.equal(r.body.session.journal.length, 0);
// Missing binary is honest unavailable, never fake success
const bad = runClaudeTask({ prompt: "x", workspaceDir: dir, env: { ...process.env, WINKIT_CLAUDE_BIN: path.join(dir, "nope") } });
const br = await bad.promise;
assert.equal(br.ok, false); assert.equal(br.outcome, "unavailable");

const controlChild = new EventEmitter();
controlChild.pid = 12345;
controlChild.stdout = new PassThrough();
controlChild.stderr = new PassThrough();
const childSignals = [];
controlChild.kill = (signal) => childSignals.push(["child", signal]);
const processSignals = [];
const originalProcessKill = process.kill;
let controlSpawnOptions;
process.kill = (pid, signal) => processSignals.push([pid, signal]);
try {
  const control = runClaudeTask({
    prompt: "controls", workspaceDir: dir,
    env: process.env,
    adapter: { id: "fake", buildInvocation: () => ({ command: "fake", args: [], env: process.env }) },
    spawnFn: (_command, _args, options) => { controlSpawnOptions = options; return controlChild; },
  });
  control.pause();
  control.resume();
  control.stop();
  controlChild.emit("close", 1);
  await control.promise;
} finally {
  process.kill = originalProcessKill;
}
assert.equal(controlSpawnOptions.detached, process.platform !== "win32");
if (process.platform !== "win32") {
  assert.deepEqual(processSignals, [[-12345, "SIGSTOP"], [-12345, "SIGCONT"], [-12345, "SIGTERM"]]);
  assert.deepEqual(childSignals, []);
} else {
  assert.deepEqual(childSignals, [["child", "SIGSTOP"], ["child", "SIGCONT"], ["child", "SIGTERM"]]);
}

const mercBin = path.join(dir, "fake-claude-merc");
const argsLog = path.join(dir, "merc-args.log");
fs.writeFileSync(mercBin, `#!/bin/sh
[ "$CLAUDE_CC_BASE_URL" = "http://127.0.0.1:8788/v1" ] || exit 21
[ "$CLAUDE_CC_MODEL" = "qwen2.5" ] || exit 22
[ "$CLAUDE_BIN" = "/usr/bin/claude" ] || exit 23
printf '%s\\n' "$*" >> "$FAKE_ARGS_LOG"
echo '{"type":"system","subtype":"init","session_id":"merc-sess-1","model":"claude-sonnet-4-5","tools":[]}'
echo '{"type":"result","subtype":"success","session_id":"merc-sess-1","result":"ok","usage":{"input_tokens":2,"output_tokens":1}}'
`, { mode: 0o755 });
const mercEnv = {
  ...process.env,
  WINKIT_CLAUDE_ENGINE: "claude-merc",
  WINKIT_CLAUDE_MERC_BIN: mercBin,
  WINKIT_CLAUDE_REAL_BIN: "/usr/bin/claude",
  WINKIT_CLAUDE_MERC_ENDPOINT: "http://127.0.0.1:8788/v1/",
  WINKIT_CLAUDE_MERC_MODEL: "qwen2.5",
  CLAUDE_CC_API_KEY: "test-key-not-for-network-1234567890",
  FAKE_ARGS_LOG: argsLog,
};
const mercRoutes = createClaudeRoutes({
  store: new UserSessionStore(path.join(dir, "merc-sessions")),
  workspaceFor: () => path.join(dir, "merc-work"),
  env: mercEnv,
});
r = await mercRoutes.handle({ method: "GET", pathname: "/claude/state", userId: "alice" });
assert.equal(r.body.engine, "claude-merc");
assert.equal(r.body.claude.configured, true);
assert.equal(r.body.claude.available, null);
for (let run = 0; run < 2; run++) {
  r = await mercRoutes.handle({ method: "POST", pathname: "/claude/run", userId: "alice", body: { prompt: "hi" } });
  assert.equal(r.status, 202);
  for (let i = 0; i < 50 && mercRoutes.live.has("alice"); i++) await new Promise((res) => setTimeout(res, 50));
  assert.equal(mercRoutes.live.has("alice"), false);
}
const invocationArgs = fs.readFileSync(argsLog, "utf8").split("\n").filter((l) => l.startsWith("-p "));
assert.equal(invocationArgs.length, 2);
const fullArgsLog = fs.readFileSync(argsLog, "utf8");
assert.equal((fullArgsLog.match(/--resume merc-sess-1/g) || []).length, 1);
const mercReplay = await mercRoutes.handle({ method: "GET", pathname: "/claude/replay", userId: "alice" });
assert.equal(mercReplay.body.session.claudeSessionId, "merc-sess-1");
assert.ok(mercReplay.body.session.journal.every((record) => record.engine === "claude-merc"));
assert.doesNotMatch(JSON.stringify(mercReplay.body.session), /test-key-not-for-network/);
const mercAdapter = createClaudeMercAdapter();
assert.equal(mercAdapter.status({ env: {} }).available, false);
assert.throws(
  () => mercAdapter.buildInvocation({ prompt: "hi", env: { WINKIT_CLAUDE_MERC_ENDPOINT: "https://user:pass@example.com/v1", WINKIT_CLAUDE_MERC_MODEL: "model" } }),
  /without credentials/,
);
console.log("claude-code.test.mjs OK");
