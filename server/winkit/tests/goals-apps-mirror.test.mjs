// Apps (local daemon) goals/tracking/reminders parity: server carries the
// durable goals subsystem inline in public/winkit.mjs (goals + tracked
// commitments + reminders + approval-gated proposals persisted to
// ~/.winkit/goals.json, /goals /tracked /reminders routes, goalsTick in
// schedulerTick); apps had none of it, while src/lib/goals.ts +
// GoalsPanel (byte-identical in both trees) already talk to those daemon
// routes — a local install's goals panel could never load or persist.
// The port is byte-identical: the subsystem block, the route block, and
// the schedulerTick hook must match server character for character
// (silent catches converted to logCatch in BOTH mirrors for catchgate).
// Channels (telegram long-poll) remain server-only: bigger token/polling
// surface, separate slice.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.join(here, "..");
const appsRoot = path.join(here, "..", "..", "..", "apps", "winkit");

function sliceBetween(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  assert.notEqual(start, -1, `start marker present: ${startMarker.slice(0, 60)}`);
  const end = text.indexOf(endMarker, start);
  assert.notEqual(end, -1, `end marker present: ${endMarker.slice(0, 60)}`);
  return text.slice(start, end);
}

test("apps public/winkit.mjs carries server goals subsystem byte-identical", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const server = fs.readFileSync(path.join(serverRoot, "public/winkit.mjs"), "utf8");
  const apps = fs.readFileSync(path.join(appsRoot, "public/winkit.mjs"), "utf8");

  const block = sliceBetween(server, "/* ───────────────────────── goals, tracking & reminders", "/* ───────────────────────── 04:");
  assert.ok(apps.includes(block), "apps goals/tracking/reminders block byte-identical to server");

  const routes = sliceBetween(server, '    if (sub === "/goals" && req.method === "GET")', '    if (sub === "/verify" && req.method === "GET")');
  assert.ok(apps.includes(routes), "apps /goals /tracked /reminders routes byte-identical to server");

  const tickHook = '  try { goalsTick(now); } catch (e) { logCatch("goals:tick", e); }';
  assert.ok(server.includes(tickHook), "server schedulerTick goals hook present");
  assert.ok(apps.includes(tickHook), "apps schedulerTick goals hook present");
});

process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-goals-home-"));
process.env.WINKIT_RECURRING = "off";
process.env.WINKIT_DISABLE_SCHEDULER = "1";
const daemon = await import("../../../apps/winkit/public/winkit.mjs");

test("apps daemon goals store: create, snapshot isolation, reminder tick fires once", () => {
  assert.equal(typeof daemon.createGoal, "function", "createGoal exported");
  assert.equal(typeof daemon.goalsTick, "function", "goalsTick exported");
  assert.ok(String(daemon.GOALS_FILE).endsWith("goals.json"), "GOALS_FILE exported");
  const now = Date.now();
  const goal = daemon.createGoal("default", { title: "Ship Winkit" }, now);
  assert.match(goal.id, /^g-[a-z0-9]{6,32}$/);
  const tracked = daemon.createTracked("default", { title: "Pkg", kind: "delivery", dueAt: now + 3600_000 }, now);
  assert.match(tracked.id, /^t-[a-z0-9]{6,32}$/);
  const reminder = daemon.createReminder("default", { title: "Standup", dueAt: now - 1000 }, now);
  assert.match(reminder.id, /^r-[a-z0-9]{6,32}$/);
  // Foreign workspace sees nothing (owner isolation, uniform with server).
  const foreign = daemon.goalsSnapshot(daemon.normalizeGoalsStore(JSON.parse(fs.readFileSync(daemon.GOALS_FILE, "utf8")), now), "other", now);
  assert.deepEqual(foreign.goals, []);
  assert.deepEqual(foreign.reminders, []);
  const fired = daemon.goalsTick(now);
  assert.equal(fired.length, 1, "due one-off reminder fires");
  assert.equal(fired[0].id, reminder.id);
  assert.equal(daemon.goalsTick(now).length, 0, "no double delivery");
  // Proposal applies only on approval.
  const proposal = daemon.createGoalProposal("default", { goalId: goal.id, kind: "activity", title: "Log it", text: "done" }, now);
  const decided = daemon.decideGoalProposal("default", proposal.id, true, now);
  assert.equal(decided.proposal.status, "approved");
  assert.equal(decided.goal.activity.length, 1, "approved activity applied to goal");
});
