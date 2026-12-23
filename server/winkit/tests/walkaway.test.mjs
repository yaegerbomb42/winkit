import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { walkawayPlan, shouldNotify, createWalkawayTracker, deliveryReceipt } from "../daemon/runs/walkaway.mjs";
import { createClaudeRoutes, UserSessionStore } from "../daemon/runs/claude-code.mjs";
import { NotificationHub } from "../daemon/runs/continuity.mjs";
import { claudeRecordToTelemetry } from "../daemon/platform/telemetry-bridge.mjs";

// Plan: overnight/until-done + autonomous = unattended walk-away.
const plan = walkawayPlan({ oversight: "overnight", autonomy: "overnight", checkins: "hourly", notifications: "milestones" });
assert.equal(plan.unattended, true);
assert.equal(plan.oversightMs, 43_200_000);
assert.equal(plan.checkinIntervalMs, 3_600_000);
assert.equal(plan.approvalPolicy, "consequential-only");
assert.equal(plan.machineMustStayAwake, true, "honest limit kept");
assert.equal(walkawayPlan({ tools: "approve-each" }).approvalPolicy, "approve-state-changes");

// Notification matrix: silent is silent, approvals-only only approvals.
assert.equal(shouldNotify({ notifications: "silent" }, "finish"), false);
assert.equal(shouldNotify({ notifications: "silent" }, "approval"), false);
assert.equal(shouldNotify({ notifications: "approvals" }, "approval"), true);
assert.equal(shouldNotify({ notifications: "approvals" }, "finish"), false);
assert.equal(shouldNotify({ notifications: "milestones" }, "checkin"), true);
assert.equal(shouldNotify({ notifications: "frequent" }, "recovery"), true);
assert.equal(shouldNotify({ notifications: "milestones" }, "recovery"), false);

// Tracker: milestone check-ins, consequential flagging, recovery reporting.
let now = 1_000_000;
const tracker = createWalkawayTracker(
  { checkins: "frequent", notifications: "frequent", oversight: "until-done" },
  { startedAt: now, now: () => now, runId: "r1" },
);
let derived = [];
for (let i = 0; i < 5; i++) derived.push(...tracker.observe({ kind: "file", tool: "Edit", file: `f${i}.js`, at: now += 1000 }));
assert.ok(derived.some((d) => d.kind === "checkin"), "milestone check-in emitted");
derived = tracker.observe({ kind: "command", tool: "Bash", command: "rm -rf build && deploy to production", at: now += 1000 });
assert.ok(derived.some((d) => d.kind === "approval-needed"), "consequential action flagged");
derived = tracker.observe({ kind: "command", tool: "Bash", command: "ls -la", at: now += 1000 });
assert.ok(!derived.some((d) => d.kind === "approval-needed"), "read-only command not flagged");
derived = tracker.observe({ kind: "resource-decision", action: "stall-recovery", at: now += 1000 });
assert.ok(derived.some((d) => d.kind === "recovery"), "recovery reported, not silent");
now += 900_000;
derived = tracker.observe({ kind: "message", text: "working", at: now });
assert.ok(derived.some((d) => d.kind === "checkin" && d.reason === "interval"), "frequent interval check-in");

// Delivery receipt: verified needs evidence; unknown stays uncertain.
assert.equal(deliveryReceipt({ outcome: "done" }, [{ kind: "result", ok: true, text: "all done" }]).delivery, "unverified");
assert.equal(deliveryReceipt({ outcome: "done" }, [
  { kind: "resource-decision", action: "verify-now" },
  { kind: "result", ok: true, text: "done" },
]).delivery, "verified");
assert.equal(deliveryReceipt({ outcome: "done" }, [{ kind: "result", ok: true, text: "tests passed" }]).delivery, "verified");
assert.equal(deliveryReceipt({ outcome: "uncertain" }, []).delivery, "uncertain");
assert.equal(deliveryReceipt({ outcome: "deadline" }, []).delivery, "failed");

// Negated verification claims never round up to "verified": the agent
// saying it could NOT verify is evidence against, not for. Any explicit
// negation vetoes the stated claim and a verify-phase decision alike;
// the safe direction is "unverified", never a false verified receipt.
for (const text of [
  "done, but not verified",
  "done, not yet verified",
  "result was never verified",
  "isn't verified yet",
  "could not verify the output",
  "unable to verify; shipping as-is",
  "verification failed, done anyway",
  "verified: false",
  "no tests passed",
  "tests passed: false",
  "unit tests passed but integration not verified",
]) {
  const r = deliveryReceipt({ outcome: "done" }, [{ kind: "result", ok: true, text }]);
  assert.equal(r.delivery, "unverified", `negated claim must not verify: ${text}`);
  assert.equal(r.evidence.statedVerified, false, `statedVerified false: ${text}`);
  assert.equal(r.evidence.negatedVerification, true, `negation recorded: ${text}`);
}
assert.equal(deliveryReceipt({ outcome: "done" }, [
  { kind: "resource-decision", action: "verify-now" },
  { kind: "result", ok: true, text: "done, but not verified" },
]).delivery, "unverified", "explicit negation vetoes verify-phase evidence");
// Positive claims still verify, and benign negations elsewhere do not veto.
for (const text of ["verified", "all checks green", "no regressions; tests passed", "not a refactor; verified against prod"]) {
  assert.equal(deliveryReceipt({ outcome: "done" }, [{ kind: "result", ok: true, text }]).delivery, "verified", `positive claim verifies: ${text}`);
}

// NotificationHub: check-ins dedupe per check-in, defer in quiet hours.
let quiet = true;
const hub = new NotificationHub({ now: () => 5000, inQuiet: () => quiet });
assert.equal(hub.publish({ kind: "run-checkin", workspaceId: "ws", notificationId: "r:checkin:1", title: "Check-in" }).deferred, true);
assert.equal(hub.publish({ kind: "run-checkin", workspaceId: "ws", notificationId: "r:checkin:1" }), null, "same check-in never twice");
quiet = false;
assert.equal(hub.flushDeferred().length, 1);
assert.ok(hub.publish({ kind: "run-checkin", workspaceId: "ws", notificationId: "r:checkin:2" }), "next check-in still notifies");
assert.ok(hub.publish({ kind: "run-finished", workspaceId: "ws", notificationId: "r2:finish" }), "finish without runId still dedupes by notificationId");
assert.equal(hub.publish({ kind: "run-finished", workspaceId: "ws", notificationId: "r2:finish" }), null);

// Telemetry bridge maps walk-away records to typed events.
assert.equal(claudeRecordToTelemetry({ kind: "checkin", summary: "s" }).type, "notification");
assert.equal(claudeRecordToTelemetry({ kind: "delivery", delivery: "verified", summary: "s" }).status, "success");
assert.equal(claudeRecordToTelemetry({ kind: "delivery", delivery: "uncertain", summary: "s" }).status, "uncertain");
assert.equal(claudeRecordToTelemetry({ kind: "approval-needed", summary: "s" }).type, "approval.requested");

// Routes end-to-end (fake claude): plan journaled, check-in + finish
// notifications respect config, delivery receipt persisted.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-walkaway-"));
const fake = path.join(dir, "claude");
const toolLines = Array.from({ length: 5 }, (_, i) =>
  `echo '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t${i}","name":"Write","input":{"file_path":"out${i}.txt"}}]}}'`).join("\n");
fs.writeFileSync(fake, `#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.0.0"; exit 0; fi
echo '{"type":"system","subtype":"init","session_id":"sess-w","model":"m","tools":[]}'
${toolLines}
echo '{"type":"result","subtype":"success","session_id":"sess-w","result":"done, tests passed","usage":{"input_tokens":3,"output_tokens":2}}'
`, { mode: 0o755 });
const notes = [];
const routes = createClaudeRoutes({
  store: new UserSessionStore(path.join(dir, "sessions")),
  workspaceFor: () => path.join(dir, "work"),
  env: { ...process.env, WINKIT_CLAUDE_BIN: fake },
  onNotification: (n) => notes.push(n),
});
let r = await routes.handle({ method: "POST", pathname: "/claude/run", userId: "alice",
  body: { prompt: "build it", config: { oversight: "overnight", autonomy: "overnight", checkins: "frequent", notifications: "milestones" } } });
assert.equal(r.status, 202);
assert.equal(r.body.walkaway.unattended, true);
assert.ok(r.body.runId);
for (let i = 0; i < 50 && routes.live.has("alice"); i++) await new Promise((res) => setTimeout(res, 50));
r = await routes.handle({ method: "GET", pathname: "/claude/replay", userId: "alice" });
const kinds = r.body.session.journal.map((j) => j.kind);
assert.ok(kinds.includes("walkaway-plan"), "plan journaled");
assert.ok(kinds.includes("checkin"), "check-in journaled");
assert.ok(kinds.includes("delivery"), "delivery receipt journaled");
assert.equal(r.body.session.lastDelivery.delivery, "verified");
assert.ok(notes.some((n) => n.kind === "run-checkin"), "check-in notified");
assert.ok(notes.some((n) => n.kind === "run-finished" && /verified/.test(n.title)), "verified finish notified");

// Silent config: no notifications at all, work still journaled.
notes.length = 0;
r = await routes.handle({ method: "POST", pathname: "/claude/run", userId: "alice",
  body: { prompt: "again", config: { notifications: "silent", checkins: "frequent" } } });
assert.equal(r.status, 202);
for (let i = 0; i < 50 && routes.live.has("alice"); i++) await new Promise((res) => setTimeout(res, 50));
assert.equal(notes.length, 0, "silent means silent");

console.log("walkaway.test.mjs OK");
