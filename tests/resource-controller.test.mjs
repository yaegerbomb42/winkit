import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compileTrajectory, normalizeQuotas, trajectoryPrompt, ResourceController }
  from "../daemon/runs/resource-controller.mjs";
import { runClaudeTask, createClaudeRoutes, UserSessionStore } from "../daemon/runs/claude-code.mjs";

// --- compile: exact splits, protected reserve, deterministic digest
const plan = compileTrajectory({ deadlineMs: 3_600_000, effort: "balanced", quotas: { tokens: 100_000, costUsd: 5, toolCalls: 200 } });
assert.equal(plan.phases.reduce((a, p) => a + p.budgetMs, 0), 3_600_000);
assert.equal(plan.phases.reduce((a, p) => a + p.budgetTokens, 0), 100_000);
assert.equal(plan.verifyReserveMs, 540_000);
assert.equal(plan.verifyStartsAtMs, 3_060_000);
assert.equal(plan.stallMs, 600_000);
assert.equal(plan.digest, compileTrajectory({ deadlineMs: 3_600_000, quotas: { tokens: 100_000 } }).digest);
assert.match(trajectoryPrompt(plan), /verification reserve/);
const untilDone = compileTrajectory({});
assert.equal(untilDone.deadlineMs, null); assert.equal(untilDone.verifyStartsAtMs, null);
assert.deepEqual(normalizeQuotas({ tokens: -5, costUsd: "x", toolCalls: 10 ** 9 }),
  { tokens: null, costUsd: null, toolCalls: 100_000 });

// --- controller: verify window entered once, deadline terminal exactly-once
let c = new ResourceController(plan, { startedAt: 0 });
assert.equal(c.check(1_000).action, "continue");
c.observe({ kind: "tool" }, 3_000_000);
assert.equal(c.check(3_060_000).action, "verify-now");
assert.equal(c.phase, "verify");
assert.equal(c.check(3_100_000).action, "continue", "verify entered once only");
assert.equal(c.check(3_600_000).reason, "deadline");
assert.equal(c.check(9_999_999).reason, "deadline", "terminal decision is exactly-once");

// --- token reserve: implementation cannot spend verify tokens
c = new ResourceController(plan, { startedAt: 0 });
c.observe({ kind: "usage", inputTokens: 84_999, outputTokens: 0 }, 1_000);
assert.equal(c.check(1_000).action, "continue");
c.observe({ kind: "usage", inputTokens: 1, outputTokens: 0 }, 2_000);
const d = c.check(2_000);
assert.equal(d.action, "verify-now"); assert.equal(d.reason, "quota-tokens-reserve");
c.observe({ kind: "usage", inputTokens: 15_000, outputTokens: 0 }, 3_000);
assert.equal(c.check(3_000).reason, "quota-tokens", "full quota hard-stops in verify");
// result usage is cumulative, never double-counted with per-message usage
c = new ResourceController(plan, { startedAt: 0 });
c.observe({ kind: "usage", inputTokens: 60, outputTokens: 40 }, 1);
c.observe({ kind: "result", inputTokens: 60, outputTokens: 40, costUsd: 0.5 }, 2);
assert.equal(c.tokensUsed, 100);

// --- stall recovery bounded, then honest stalled stop; pause freezes clock
const stallPlan = compileTrajectory({ deadlineMs: 3_600_000, stallMs: 60_000, maxRecoveries: 2 });
c = new ResourceController(stallPlan, { startedAt: 0 });
assert.equal(c.check(60_000).action, "recover");
assert.equal(c.check(120_000).action, "recover");
assert.equal(c.check(180_000).reason, "stalled");
c = new ResourceController(stallPlan, { startedAt: 0 });
c.pause(10_000);
assert.equal(c.check(10_000_000).reason, "paused");
c.resume(10_000_000);
assert.equal(c.check(10_030_000).action, "continue", "paused time does not burn deadline/stall");
// burn projection
c = new ResourceController(plan, { startedAt: 0 });
c.observe({ kind: "usage", inputTokens: 10_000, outputTokens: 0 }, 600_000);
const snap = c.snapshot(600_000);
assert.equal(snap.tokensPerMin, 1000);
assert.equal(snap.projectedTokensAtDeadline, 60_000);

// --- live adapter: stall -> resume-recovery attempt -> done (fake claude)
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-rc-"));
const fake = path.join(dir, "claude");
const countFile = path.join(dir, "count");
fs.writeFileSync(fake, `#!/bin/sh
n=$(cat ${countFile} 2>/dev/null || echo 0); n=$((n+1)); echo $n > ${countFile}
echo '{"type":"system","subtype":"init","session_id":"sess-rc","model":"m","tools":[]}'
if [ "$n" = "1" ]; then sleep 30; fi
echo '{"type":"result","subtype":"success","session_id":"sess-rc","result":"recovered","usage":{"input_tokens":5,"output_tokens":5}}'
`, { mode: 0o755 });
const env = { ...process.env, WINKIT_CLAUDE_BIN: fake };
let r = await runClaudeTask({
  prompt: "task", workspaceDir: dir, env, tickMs: 25, killGraceMs: 200,
  resourcePlan: compileTrajectory({ deadlineMs: 60_000, stallMs: 300, maxRecoveries: 1 }),
}).promise;
assert.equal(r.outcome, "done"); assert.equal(r.attempts, 2);
assert.ok(r.decisions.some((x) => x.action === "recover" && x.reason === "stall"));
assert.ok(r.records.some((x) => x.kind === "resource-plan"));
assert.equal(r.resource.recoveries, 1);

// --- live adapter: token quota stops run, outcome quota (never done)
fs.writeFileSync(fake, `#!/bin/sh
echo '{"type":"system","subtype":"init","session_id":"s2","model":"m","tools":[]}'
echo '{"type":"assistant","message":{"usage":{"input_tokens":900,"output_tokens":200},"content":[{"type":"text","text":"hi"}]}}'
sleep 30
`, { mode: 0o755 });
r = await runClaudeTask({
  prompt: "task", workspaceDir: dir, env, tickMs: 25, killGraceMs: 200,
  resourcePlan: compileTrajectory({ quotas: { tokens: 1000 } }),
}).promise;
assert.equal(r.ok, false); assert.equal(r.outcome, "quota");

// --- live adapter: deadline stops run even with no telemetry after init
r = await runClaudeTask({
  prompt: "task", workspaceDir: dir, env, tickMs: 25, killGraceMs: 200,
  resourcePlan: compileTrajectory({ deadlineMs: 400, stallMs: 60_000, maxRecoveries: 0 }),
}).promise;
assert.equal(r.ok, false); assert.ok(["deadline", "quota"].includes(r.outcome));

// --- live adapter: verify reserve window interrupts implementation, resumes verify
fs.writeFileSync(countFile, "0");
fs.writeFileSync(fake, `#!/bin/sh
n=$(cat ${countFile} 2>/dev/null || echo 0); n=$((n+1)); echo $n > ${countFile}
echo '{"type":"system","subtype":"init","session_id":"sess-v","model":"m","tools":[]}'
if [ "$n" = "1" ]; then sleep 30; fi
echo '{"type":"result","subtype":"success","session_id":"sess-v","result":"verified","usage":{"input_tokens":5,"output_tokens":5}}'
`, { mode: 0o755 });
r = await runClaudeTask({
  prompt: "task", workspaceDir: dir, env, tickMs: 25, killGraceMs: 200,
  resourcePlan: compileTrajectory({ deadlineMs: 1000, stallMs: 60_000 }),
}).promise;
assert.equal(r.outcome, "done"); assert.equal(r.attempts, 2);
assert.ok(r.decisions.some((x) => x.action === "verify-now" && x.reason === "verify-window"));

// --- routes: quotas compiled into plan, returned + persisted
fs.writeFileSync(fake, `#!/bin/sh
echo '{"type":"system","subtype":"init","session_id":"s3","model":"m","tools":[]}'
echo '{"type":"result","subtype":"success","session_id":"s3","result":"ok","usage":{"input_tokens":3,"output_tokens":2}}'
`, { mode: 0o755 });
const routes = createClaudeRoutes({ store: new UserSessionStore(path.join(dir, "sess")), workspaceFor: () => path.join(dir, "work"), env });
let res = await routes.handle({ method: "POST", pathname: "/claude/run", userId: "alice",
  body: { prompt: "hi", quotas: { tokens: 50_000, toolCalls: 25 } } });
assert.equal(res.status, 202);
assert.equal(res.body.plan.quotas.tokens, 50_000);
assert.equal(res.body.plan.verifyReserveTokens, 7_500);
for (let i = 0; i < 50 && routes.live.has("alice"); i++) await new Promise((x) => setTimeout(x, 50));
res = await routes.handle({ method: "GET", pathname: "/claude/replay", userId: "alice" });
assert.equal(res.body.session.lastOutcome, "done");
assert.equal(res.body.session.lastPlan.quotas.toolCalls, 25);
assert.equal(res.body.session.lastResource.tokensUsed, 5);


// --- cost hard stop: pause-and-ask at cap, absolute ceiling at 2x
const costPlan = compileTrajectory({ quotas: { costUsd: 1 } });
assert.equal(costPlan.costCeilingUsd, 2, "absolute ceiling is 2x configured cap");
c = new ResourceController(costPlan, { startedAt: 0 });
c.observe({ kind: "usage", inputTokens: 100_000, outputTokens: 10_000, model: "claude-sonnet-4-5" }, 1_000);
assert.ok(c.snapshot(1_000).costUsd > 0.4 && c.snapshot(1_000).costUsd < 0.5, "mid-run cost estimated from provider-reported tokens");
assert.equal(c.check(1_000).action, "continue");
c.observe({ kind: "usage", inputTokens: 200_000, outputTokens: 0, model: "claude-sonnet-4-5" }, 2_000);
let cd = c.check(2_000);
assert.equal(cd.action, "stop"); assert.equal(cd.reason, "quota-cost", "crossing cap pauses and asks");
assert.equal(cd.costCapUsd, 1); assert.equal(cd.costCeilingUsd, 2);
c = new ResourceController(costPlan, { startedAt: 0 });
c.observe({ kind: "usage", inputTokens: 1_000_000, outputTokens: 0, model: "claude-sonnet-4-5" }, 1_000);
cd = c.check(1_000);
assert.equal(cd.reason, "quota-cost-ceiling", "single jump past 2x is the absolute stop");
// provider-reported total overrides estimate when it arrives
c = new ResourceController(costPlan, { startedAt: 0 });
c.observe({ kind: "result", inputTokens: 10, outputTokens: 10, costUsd: 1.5 }, 1_000);
assert.equal(c.check(1_000).reason, "quota-cost");
assert.equal(c.snapshot(1_000).costSource, "provider");

// --- live run: cap crossing stops child, outcome UNCERTAIN (pause-and-ask)
fs.writeFileSync(fake, `#!/bin/sh
echo '{"type":"system","subtype":"init","session_id":"s-cost","model":"claude-sonnet-4-5","tools":[]}'
echo '{"type":"assistant","message":{"model":"claude-sonnet-4-5","content":[{"type":"text","text":"working"}],"usage":{"input_tokens":400000,"output_tokens":0}}}'
sleep 30
`, { mode: 0o755 });
r = await runClaudeTask({ prompt: "task", workspaceDir: dir, env, tickMs: 25, killGraceMs: 200,
  resourcePlan: compileTrajectory({ quotas: { costUsd: 1 } }) }).promise;
assert.equal(r.outcome, "uncertain", "cap stop is pause-and-ask UNCERTAIN, never done/quota-dressed");
assert.match(r.error, /cap/i);
assert.ok(r.decisions.some((x) => x.reason === "quota-cost"));

// --- route: UI maxBudgetUsd wires into quotas; invalid cap refused
res = await routes.handle({ method: "POST", pathname: "/claude/run", userId: "bob",
  body: { prompt: "hi", maxBudgetUsd: -1 } });
assert.equal(res.status, 400, "invalid USD cap refused, not silently ignored");
fs.writeFileSync(fake, `#!/bin/sh
echo '{"type":"system","subtype":"init","session_id":"s4","model":"m","tools":[]}'
echo '{"type":"result","subtype":"success","session_id":"s4","result":"ok","usage":{"input_tokens":3,"output_tokens":2}}'
`, { mode: 0o755 });
res = await routes.handle({ method: "POST", pathname: "/claude/run", userId: "bob",
  body: { prompt: "hi", maxBudgetUsd: 2.5 } });
assert.equal(res.status, 202);
assert.equal(res.body.plan.quotas.costUsd, 2.5, "maxBudgetUsd reaches the resource plan");
assert.equal(res.body.plan.costCeilingUsd, 5);
for (let i = 0; i < 50 && routes.live.has("bob"); i++) await new Promise((x) => setTimeout(x, 50));
res = await routes.handle({ method: "GET", pathname: "/claude/state", userId: "bob" });
assert.equal(res.body.costCap, true, "daemon advertises cost-cap support to the UI");

console.log("resource-controller.test.mjs OK");
