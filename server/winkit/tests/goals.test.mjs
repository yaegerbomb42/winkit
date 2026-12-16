import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { daemon } from "./helpers.mjs";

const goals = await import("../src/lib/goals.ts");
const engine = await import("../src/lib/contextEngine.ts");
const NOW = Date.parse("2026-12-15T12:00:00");

const storeWith = () => {
  const store = goals.emptyGoalsStore(NOW);
  store.goals.push(
    { id: "g-aaaaaa11", workspaceId: "default", title: "Ship Winkit", description: "Agent OS", status: "active", parentId: null, inContext: true,
      activity: [{ id: "a-aaaaaa11", kind: "progress", text: "Phase 1 landed", at: NOW - 1000, runId: "run-1", jobId: null }],
      links: { runs: ["run-1"], jobs: [], memories: [] }, createdAt: NOW, updatedAt: NOW, completedAt: null },
    { id: "g-bbbbbb22", workspaceId: "default", title: "Runner", description: "", status: "completed", parentId: "g-aaaaaa11", inContext: true,
      activity: [], links: { runs: [], jobs: [], memories: [] }, createdAt: NOW, updatedAt: NOW, completedAt: NOW },
    { id: "g-cccccc33", workspaceId: "default", title: "Goals", description: "", status: "active", parentId: "g-aaaaaa11", inContext: true,
      activity: [], links: { runs: [], jobs: [], memories: [] }, createdAt: NOW, updatedAt: NOW, completedAt: null },
    { id: "g-dddddd44", workspaceId: "other", title: "Elsewhere", description: "", status: "active", parentId: null, inContext: true,
      activity: [], links: { runs: [], jobs: [], memories: [] }, createdAt: NOW, updatedAt: NOW, completedAt: null },
  );
  return store;
};

test("normalize drops corrupt/duplicate entries and orphan subgoals", () => {
  const store = goals.normalizeGoalsStore({
    goals: [
      { id: "g-aaaaaa11", workspaceId: "default", title: "Ok", parentId: "g-zzzzzz99" },
      { id: "g-aaaaaa11", workspaceId: "default", title: "Dupe" },
      { id: "bad", title: "No id" },
      { id: "g-bbbbbb22", title: "  " },
      "junk",
    ],
    reminders: [{ id: "r-aaaaaa11", workspaceId: "default", title: "No due" }],
    tracked: [{ id: "t-aaaaaa11", workspaceId: "default", title: "Pkg", kind: "delivery", dueAt: NOW - 5 }],
  }, NOW);
  assert.equal(store.goals.length, 1);
  assert.equal(store.goals[0].parentId, null);
  assert.equal(store.reminders.length, 0);
  assert.equal(store.tracked.length, 1);
  assert.deepEqual(goals.normalizeGoalsStore(null, NOW).goals, []);
});

test("goal progress counts subgoals; attention surfaces overdue/proposals/reminders", () => {
  const store = storeWith();
  assert.deepEqual(goals.goalProgress(store, store.goals[0]), { done: 1, total: 2, pct: 50 });
  store.tracked.push({ id: "t-aaaaaa11", workspaceId: "default", kind: "delivery", title: "Late pkg", detail: "", status: "open", dueAt: NOW - 1000, goalId: null, createdAt: NOW, updatedAt: NOW, closedAt: null });
  store.proposals.push({ id: "p-aaaaaa11", workspaceId: "default", goalId: "g-aaaaaa11", kind: "activity", title: "Log it", text: "done", activityKind: "progress", runId: null, jobId: null, status: "pending", createdAt: NOW, decidedAt: null });
  const kinds = goals.needsAttention(store, "default", NOW).map((a) => a.kind);
  assert.deepEqual(kinds.sort(), ["overdue", "proposal"]);
  assert.deepEqual(goals.needsAttention(store, "other", NOW), []);
});

test("recurring reminders advance past missed occurrences; one-offs deliver once", () => {
  const store = goals.emptyGoalsStore(NOW);
  const day = 24 * 3600_000;
  store.reminders.push(
    { id: "r-aaaaaa11", workspaceId: "default", title: "Daily", detail: "", dueAt: NOW - 3 * day, recurrence: { every: "day", interval: 1 },
      status: "pending", goalId: null, deliverViaAgent: false, deliveredAt: null, snoozedUntil: null, deliveries: 0, lastJobId: null, createdAt: NOW, updatedAt: NOW },
    { id: "r-bbbbbb22", workspaceId: "default", title: "Once", detail: "", dueAt: NOW - 1000, recurrence: null,
      status: "pending", goalId: null, deliverViaAgent: false, deliveredAt: null, snoozedUntil: null, deliveries: 0, lastJobId: null, createdAt: NOW, updatedAt: NOW },
    { id: "r-cccccc33", workspaceId: "default", title: "Future", detail: "", dueAt: NOW + day, recurrence: null,
      status: "pending", goalId: null, deliverViaAgent: false, deliveredAt: null, snoozedUntil: null, deliveries: 0, lastJobId: null, createdAt: NOW, updatedAt: NOW },
  );
  const fired = goals.deliverDueReminders(store, NOW);
  assert.equal(fired.length, 2);
  const daily = store.reminders[0];
  assert.equal(daily.status, "pending");
  assert.ok(daily.dueAt > NOW && daily.dueAt <= NOW + day);
  assert.equal(store.reminders[1].status, "delivered");
  assert.equal(goals.deliverDueReminders(store, NOW).length, 0, "no double delivery");
});

test("proposals apply only via applyProposal (activity/complete/create/subgoal)", () => {
  const store = storeWith();
  const base = { workspaceId: "default", text: "Shipped it", activityKind: "progress", runId: "run-9", jobId: null, status: "pending", createdAt: NOW, decidedAt: null };
  const g = goals.applyProposal(store, { ...base, id: "p-aaaaaa11", goalId: "g-aaaaaa11", kind: "activity", title: "Log" }, NOW);
  assert.equal(g.activity.at(-1).text, "Shipped it");
  assert.ok(g.links.runs.includes("run-9"));
  goals.applyProposal(store, { ...base, id: "p-bbbbbb22", goalId: "g-cccccc33", kind: "complete", title: "Done" }, NOW);
  assert.equal(store.goals.find((x) => x.id === "g-cccccc33").status, "completed");
  const created = goals.applyProposal(store, { ...base, id: "p-cccccc33", goalId: null, kind: "create", title: "New goal" }, NOW);
  assert.equal(created.title, "New goal");
  const sub = goals.applyProposal(store, { ...base, id: "p-dddddd44", goalId: "g-aaaaaa11", kind: "subgoal", title: "Sub" }, NOW);
  assert.equal(sub.parentId, "g-aaaaaa11");
});

test("goal context items fold subgoals, skip other workspaces, bubble stays 1:1", () => {
  const store = storeWith();
  const items = goals.goalContextItems(store, "default", NOW);
  assert.equal(items.length, 1);
  assert.match(items[0].text, /Goal: Ship Winkit \(1\/2 subgoals done\)/);
  assert.match(items[0].text, /\[x\] Runner/);
  assert.match(items[0].text, /Phase 1 landed/);
  const compiled = engine.compilePromptContext({
    budget: 4000, task: "Work on goals", goals: items,
    pinnedRules: ["Be brief"], turns: [{ id: "t1", role: "user", text: "hi" }], now: NOW,
  });
  assert.deepEqual(engine.verifyContextIdentity(compiled), []);
  const bucket = engine.contextBuckets(compiled).find((b) => b.id === "goals");
  assert.equal(bucket.count, 1);
  assert.ok(compiled.promptText.includes(items[0].text), "bubble text is prompt text verbatim");
  const excluded = engine.compilePromptContext({
    budget: 4000, task: "x", goals: items, controls: { buckets: { goals: { enabled: false } } }, now: NOW,
  });
  assert.ok(!excluded.promptText.includes("Ship Winkit"), "user can exclude the Goals bubble");
  assert.deepEqual(engine.verifyContextIdentity(excluded), []);
});

test("export/import round-trips one workspace only", () => {
  const store = storeWith();
  const text = goals.exportGoals(store, "default");
  const back = goals.importGoals(text, NOW);
  assert.equal(back.goals.length, 3);
  assert.ok(back.goals.every((g) => g.workspaceId === "default"));
  assert.throws(() => goals.importGoals('{"nope":1}', NOW), /not a Winkit goals export/);
});

test("daemon store: CRUD, proposals gate on approval, import isolates workspace", () => {
  const wsId = "goals-test";
  const goal = daemon.createGoal(wsId, { title: "Daemon goal", description: "d" }, NOW);
  const sub = daemon.createGoal(wsId, { title: "Sub", parentId: goal.id }, NOW);
  assert.equal(sub.parentId, goal.id);
  daemon.logGoalActivity(wsId, goal.id, { kind: "progress", text: "moved", runId: "run-1" }, NOW);
  const tracked = daemon.createTracked(wsId, { kind: "reservation", title: "Flight", dueAt: NOW - 1000, goalId: goal.id }, NOW);
  assert.equal(tracked.goalId, goal.id);
  const proposal = daemon.createGoalProposal(wsId, { goalId: goal.id, kind: "complete", title: "Finish?", text: "all done" }, NOW);
  let snap = daemon.goalsSnapshot(daemon.normalizeGoalsStore(JSON.parse(fs.readFileSync(daemon.GOALS_FILE, "utf8")), NOW), wsId, NOW);
  assert.equal(snap.goals.find((g) => g.id === goal.id).status, "active", "proposal does not self-apply");
  assert.ok(snap.attention.some((a) => a.kind === "proposal"));
  assert.ok(snap.attention.some((a) => a.kind === "overdue"));
  daemon.decideGoalProposal(wsId, proposal.id, true, NOW);
  snap = daemon.goalsSnapshot(daemon.normalizeGoalsStore(JSON.parse(fs.readFileSync(daemon.GOALS_FILE, "utf8")), NOW), wsId, NOW);
  assert.equal(snap.goals.find((g) => g.id === goal.id).status, "completed");
  assert.throws(() => daemon.decideGoalProposal(wsId, proposal.id, true, NOW), /already decided/);
  daemon.importGoals(wsId, JSON.stringify({ goals: [{ id: "g-zzzzzz99", workspaceId: "elsewhere", title: "Imported" }] }), NOW);
  snap = daemon.goalsSnapshot(daemon.normalizeGoalsStore(JSON.parse(fs.readFileSync(daemon.GOALS_FILE, "utf8")), NOW), wsId, NOW);
  assert.deepEqual(snap.goals.map((g) => g.title), ["Imported"]);
  assert.equal(snap.goals[0].workspaceId, wsId);
  daemon.deleteGoal(wsId, snap.goals[0].id);
});

test("daemon reminders: due fires once, snooze/complete lifecycle, agent job enqueued", () => {
  const wsId = "goals-remind";
  const plain = daemon.createReminder(wsId, { title: "Plain", dueAt: NOW - 1000 }, NOW);
  const agent = daemon.createReminder(wsId, { title: "Agent one", dueAt: NOW - 1000, deliverViaAgent: true }, NOW);
  const future = daemon.createReminder(wsId, { title: "Later", dueAt: NOW + 3600_000 }, NOW);
  const fired = daemon.goalsTick(NOW);
  assert.ok(fired.some((r) => r.id === plain.id) && fired.some((r) => r.id === agent.id));
  assert.equal(daemon.goalsTick(NOW).filter((r) => r.workspaceId === wsId).length, 0, "no refire");
  const snap = daemon.goalsSnapshot(daemon.normalizeGoalsStore(JSON.parse(fs.readFileSync(daemon.GOALS_FILE, "utf8")), NOW), wsId, NOW);
  assert.equal(snap.reminders.find((r) => r.id === plain.id).status, "delivered");
  assert.ok(snap.reminders.find((r) => r.id === agent.id).lastJobId, "runner job enqueued");
  const snoozed = daemon.actReminder(wsId, future.id, "snooze", { snoozeMs: 7200_000 }, NOW);
  assert.equal(snoozed.status, "snoozed");
  assert.equal(snoozed.snoozedUntil, NOW + 7200_000);
  assert.equal(daemon.actReminder(wsId, future.id, "complete", {}, NOW).status, "completed");
  for (const r of snap.reminders) daemon.deleteReminder(wsId, r.id);
});
