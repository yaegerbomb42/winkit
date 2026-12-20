import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { telemetryFromClaudeEvent, summarizeTelemetry, UserSessionStore, runClaudeTask, createClaudeRoutes } from "../daemon/runs/claude-code.mjs";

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
console.log("claude-code.test.mjs OK");
