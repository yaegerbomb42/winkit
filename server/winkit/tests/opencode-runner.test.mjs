// OpenCode RunnerAdapter tests — fake subprocess, no real binary.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  detectOpencode, opencodeAuthStatus, opencodeCapabilities, runOpencode,
} from "../daemon/platform/opencode-runner.mjs";

const ROOT = "/srv/workspaces/acme";
const base = (over = {}) => ({
  prompt: "fix the failing test", workspaceRoot: ROOT,
  cwd: `${ROOT}/repo`, deadlineMs: 60_000, sandbox: "container", ...over,
});

function fakeChild({ lines = [], exitCode = 0, spawnError = null, hang = false } = {}) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => { child.emit("close", null, "SIGTERM"); };
  queueMicrotask(() => {
    if (spawnError) {
      const err = new Error("spawn ENOENT"); err.code = spawnError;
      child.emit("error", err); return;
    }
    for (const line of lines) child.stdout.emit("data", `${line}\n`);
    if (!hang) child.emit("close", exitCode, null);
  });
  return child;
}

test("capabilities: MIT, headless, external sandbox required, conformance passes", () => {
  const c = opencodeCapabilities();
  assert.equal(c.license, "MIT");
  assert.equal(c.headless, true);
  assert.equal(c.sandbox, "external-required");
  assert.equal(c.conformance.pass, true);
});

test("auth status: key names only, never values", () => {
  const s = opencodeAuthStatus({ GROQ_API_KEY: "secret-value-here", PATH: "/usr/bin" });
  assert.equal(s.authenticated, true);
  assert.deepEqual(s.providers, ["groq"]);
  assert.ok(!JSON.stringify(s).includes("secret-value-here"));
  assert.equal(opencodeAuthStatus({}).authenticated, false);
});

test("detect: version parsed; ENOENT is installed:false, never throws", async () => {
  const ok = await detectOpencode({
    spawnFn: () => fakeChild({ lines: ["opencode 1.2.3"] }),
  });
  assert.deepEqual({ ...ok }, { installed: true, version: "1.2.3", binary: "opencode" });
  const missing = await detectOpencode({
    spawnFn: () => fakeChild({ spawnError: "ENOENT" }),
  });
  assert.equal(missing.installed, false);
});

test("run: refuses without container sandbox (OpenCode has none built in)", async () => {
  await assert.rejects(
    runOpencode(base({ sandbox: undefined, spawnFn: () => fakeChild() })),
    (e) => e.code === "SANDBOX_REQUIRED");
});

test("run: headless JSONL streams into trajectory events, exit 0 unverified", async () => {
  const seen = [];
  let argvSeen = null;
  const r = await runOpencode(base({
    model: "groq/openai/gpt-oss-120b",
    onEvent: (e) => seen.push(e.type),
    spawnFn: (bin, args, opts) => {
      argvSeen = [bin, ...args];
      assert.equal(opts.shell, false);
      assert.equal(opts.cwd, `${ROOT}/repo`);
      return fakeChild({ lines: [
        JSON.stringify({ type: "text", part: { text: "working" } }),
        JSON.stringify({ type: "tool_use", id: "t1", part: { tool: "edit" } }),
        JSON.stringify({ type: "step_finish", tokens: { input: 10, output: 5 } }),
      ] });
    },
  }));
  assert.equal(r.state, "CompletedUnverified");
  assert.deepEqual(seen, ["message", "tool_call", "usage"]);
  assert.equal(argvSeen[0], "opencode");
  assert.ok(argvSeen.includes("--format") && argvSeen.includes("json"));
  assert.ok(argvSeen.includes("groq/openai/gpt-oss-120b"));
});

test("run: missing binary fails honest, nonzero exit fails, prompt inert argv", async () => {
  const missing = await runOpencode(base({
    spawnFn: () => fakeChild({ spawnError: "ENOENT" }),
  }));
  assert.equal(missing.state, "Failed");
  assert.equal(missing.spawnError, "ENOENT");
  const prompt = "x; rm -rf / $(whoami)";
  let argsSeen = null;
  const r = await runOpencode(base({
    prompt, spawnFn: (bin, args) => { argsSeen = args; return fakeChild({ exitCode: 2 }); },
  }));
  assert.equal(r.state, "Failed");
  assert.ok(argsSeen.includes(prompt), "prompt is one inert argv element");
});
