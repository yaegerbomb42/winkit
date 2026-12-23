import assert from "node:assert";
import { runConfigPrompt, normalizeRunConfig } from "../daemon/runs/run-config.mjs";
import { compileTrajectory, trajectoryPrompt } from "../daemon/runs/resource-controller.mjs";
import { estimateTokens, assembleClaudePrompt, TOKEN_DISCIPLINE } from "../daemon/runs/claude-context.mjs";

// Measured 2026-12-22 on main 52f654d5: default boilerplate was
// runConfigPrompt 1008 chars (~252 tok) + trajectoryPrompt 411 (~104 tok)
// = ~356 tok, repeated verbatim on every resumed run.
const plan = compileTrajectory({ deadlineMs: 3_600_000, effort: "balanced", quotas: { tokens: 200_000, toolCalls: 200 } });
const cfg = runConfigPrompt({});
const traj = trajectoryPrompt(plan);
assert.ok(estimateTokens(cfg) <= 90, `default runConfigPrompt ${estimateTokens(cfg)} tok > 90`);
assert.ok(estimateTokens(traj) <= 60, `trajectoryPrompt ${estimateTokens(traj)} tok > 60`);
assert.match(traj, /verification reserve/);
// Load-bearing non-default instructions survive compaction.
assert.match(runConfigPrompt({ tools: "off" }), /Tools and connectors are OFF/);
assert.match(runConfigPrompt({ tools: "approve-each" }), /STOP and report the exact action needing approval/);
assert.match(runConfigPrompt({ contexts: "many" }), /parallel contexts/);
assert.match(runConfigPrompt({ vm: "off" }), /Local VM is off/);
assert.match(runConfigPrompt({ mode: "agent-decides" }), /Agent decides/);
assert.match(runConfigPrompt({ mode: "random", seed: "abc123" }), /random seed=abc123/);
// Non-default values are named; defaults are not restated.
const custom = runConfigPrompt({ effort: "max", style: "concise" });
assert.match(custom, /effort=max/); assert.match(custom, /style=concise/);
assert.ok(!/power=free/.test(cfg), "defaults restated");

// Fresh session: boilerplate + token discipline once. Resumed session with
// unchanged boilerplate digest: delta only, saving >=80% of boilerplate.
const fresh = assembleClaudePrompt({ configPrompt: cfg, task: "Fix the bug", resumed: false, priorDigest: null });
assert.match(fresh.prompt, /Fix the bug/);
assert.ok(fresh.prompt.includes(TOKEN_DISCIPLINE));
assert.ok(fresh.digest);
const resumed = assembleClaudePrompt({ configPrompt: cfg, task: "Next task", resumed: true, priorDigest: fresh.digest });
assert.match(resumed.prompt, /Next task/);
assert.ok(!resumed.prompt.includes(TOKEN_DISCIPLINE), "discipline repeated on resume");
assert.ok(estimateTokens(resumed.prompt) < estimateTokens(fresh.prompt) * 0.5,
  `resumed ${estimateTokens(resumed.prompt)} vs fresh ${estimateTokens(fresh.prompt)}`);
// Changed config on resume re-sends boilerplate (never silently stale).
const changed = assembleClaudePrompt({ configPrompt: runConfigPrompt({ effort: "max" }), task: "T", resumed: true, priorDigest: fresh.digest });
assert.match(changed.prompt, /effort=max/);
assert.notEqual(changed.digest, fresh.digest);
// Discipline covers working-with-tests: targeted first, summarized output.
assert.match(TOKEN_DISCIPLINE, /targeted tests first/);
assert.match(TOKEN_DISCIPLINE, /summarize/);
assert.ok(estimateTokens(TOKEN_DISCIPLINE) <= 60, "discipline itself must be cheap");
console.log(`claude-token-context OK cfg=${estimateTokens(cfg)}tok traj=${estimateTokens(traj)}tok fresh=${estimateTokens(fresh.prompt)}tok resumed=${estimateTokens(resumed.prompt)}tok`);
