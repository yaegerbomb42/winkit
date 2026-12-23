// Apps (local daemon) goals/tracking/reminders parity: the apps UI
// (src/lib/goals.ts, GoalsPanel) calls /goals, /goals/:id[/activity],
// /goals/import, /goals/proposals[/:id/approve|reject], /tracked and
// /reminders[/:id/:action], but apps public/winkit.mjs had no goals
// store, routes, or goalsTick wiring at all — a local install silently
// fell back to the localStorage mirror, reminders never fired locally,
// and agent proposals/import were dead. The port is byte-identical: the
// goals block, the routes block, and the schedulerTick goalsTick line in
// apps public/winkit.mjs must match the server character for character.
// Delta vs the original server text: the four noop catches in the ported
// surface (goalsTick deliverViaAgent catch + pump catch, schedulerTick
// goalsTick catch, GET /goals goalsTick catch) are logCatch in BOTH
// mirrors (apps catchgate), keeping the blocks identical.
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

test("apps public/winkit.mjs carries server goals block + routes byte-identical", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const server = fs.readFileSync(path.join(serverRoot, "public/winkit.mjs"), "utf8");
  const apps = fs.readFileSync(path.join(appsRoot, "public/winkit.mjs"), "utf8");

  const goalsBlock = sliceBetween(
    server,
    "/* ───────────────────────── goals, tracking & reminders",
    "/* ───────────────────────── 04: universal VM control",
  );
  assert.ok(apps.includes(goalsBlock), "apps goals/tracking/reminders block byte-identical to server");

  const routesBlock = sliceBetween(
    server,
    'if (sub === "/goals" && req.method === "GET")',
    'if (sub === "/verify" && req.method === "GET")',
  );
  assert.ok(apps.includes(routesBlock), "apps /goals + /tracked + /reminders routes byte-identical to server");

  for (const marker of [
    'try { goalsTick(now); } catch (e) { logCatch("goals:schedulerTick", e); }',
    'try { goalsTick(); } catch (e) { logCatch("goals:routeTick", e); }',
    '} catch (e) { logCatch("goals:deliverViaAgent", e); }',
    'void pumpWorkspaceQueue(ws(r.workspaceId)).catch((e) => { logCatch("goals:pumpWorkspaceQueue", e); });',
  ]) {
    assert.ok(server.includes(marker), `server marker present: ${marker.slice(0, 60)}`);
    assert.ok(apps.includes(marker), `apps marker present: ${marker.slice(0, 60)}`);
  }

  // schedulerTick wiring: goalsTick runs inside the apps tick, before tickAt.
  const appsTick = sliceBetween(apps, "export function schedulerTick(", "export function schedulerBoot(");
  assert.ok(appsTick.includes("goalsTick(now)"), "apps schedulerTick calls goalsTick(now)");
});

process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-goals-home-"));
process.env.WINKIT_DISABLE_SCHEDULER = "1";
process.env.WINKIT_RECURRING = "off";
const daemon = await import("../../../apps/winkit/public/winkit.mjs");

test("apps daemon exports goals store and a fresh store round-trips a goal + reminder", () => {
  for (const name of ["normalizeGoalsStore", "goalsSnapshot", "createGoal", "createReminder", "createGoalProposal", "importGoals", "nextReminderAt", "goalsTick"]) {
    assert.equal(typeof daemon[name], "function", `${name} exported`);
  }
  assert.ok(String(daemon.GOALS_FILE).endsWith("goals.json"), "GOALS_FILE exported");
  assert.deepEqual(daemon.normalizeGoalsStore(null).goals, [], "corrupt store normalizes empty");
  const goal = daemon.createGoal("default", { title: "Local parity" });
  assert.match(goal.id, /^g-[a-z0-9]{6,32}$/, "goal id shape");
  const reminder = daemon.createReminder("default", { title: "Ping", dueAt: Date.now() + 3600_000 });
  assert.match(reminder.id, /^r-[a-z0-9]{6,32}$/, "reminder id shape");
  const snap = daemon.goalsSnapshot(daemon.normalizeGoalsStore(JSON.parse(fs.readFileSync(daemon.GOALS_FILE, "utf8"))), "default");
  assert.equal(snap.goals.length, 1, "goal persisted to ~/.winkit/goals.json");
  assert.equal(snap.reminders.length, 1, "reminder persisted to ~/.winkit/goals.json");
  assert.deepEqual(daemon.goalsTick(Date.now()), [], "future reminder does not fire");
});
