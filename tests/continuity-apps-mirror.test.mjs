import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Mirror audit 2026-12-23 (CEO1 cycle 13:52, queued after #836): the apps
// (local) daemon had ZERO leave-and-return continuity — no
// daemon/runs/continuity.mjs, no presence/NotificationHub/channelNotify in
// apps public/winkit.mjs — while the apps UI (src/lib/continuity.ts)
// already POSTs /presence/heartbeat and streams /notifications/stream +
// /session/snapshot. On a local install those calls 404'd: no finish/
// approval notifications, no presence pause/resume, no session snapshot,
// no /runs/:id/resume. Port is byte-identical continuity.mjs + the server
// continuity block/routes/boot timers/notifyRunEvent callers, adapted only
// where apps genuinely differs: single w.run slot (activeRuns helper),
// always-workspace pause checkpoint, an onReserved hook in apps startRun
// (exactly-once supersede on resume), and logCatch for the apps
// silent-catch gate. Platform/walkaway notify wiring (server public
// ~230/288) has no apps analogue and stays a named delta.
const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.join(here, "..");
const appsRoot = path.join(here, "..", "..", "..", "apps", "winkit");
const appsPublic = fs.readFileSync(path.join(appsRoot, "public", "winkit.mjs"), "utf8");
const serverPublic = fs.readFileSync(path.join(serverRoot, "public", "winkit.mjs"), "utf8");

process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-continuity-apps-home-"));
const daemon = await import("../../../apps/winkit/public/winkit.mjs");

test("apps continuity module is byte-identical to server", () => {
  const serverFile = path.join(serverRoot, "daemon", "runs", "continuity.mjs");
  const appsFile = path.join(appsRoot, "daemon", "runs", "continuity.mjs");
  assert.ok(fs.existsSync(appsFile), "apps daemon/runs/continuity.mjs exists");
  assert.ok(fs.readFileSync(serverFile).equals(fs.readFileSync(appsFile)), "continuity.mjs byte-identical");
});

test("apps daemon exports the continuity surface the UI calls", () => {
  for (const name of ["presence", "notifications", "notifyRunEvent", "sessionSnapshot",
    "resumeRunById", "sweepContinuity", "machinePresenceTick", "machinePresenceEnabled",
    "readHelperProfile", "pauseWorkspaceRuns", "resumeWorkspaceRuns",
    "PresenceTracker", "NotificationHub", "deriveResumeState", "resumePlan",
    "pauseLiveRun", "resumeLiveRun"]) {
    assert.notEqual(daemon[name], undefined, `daemon.${name} exported`);
  }
});

test("apps presence heartbeat + notification hub round-trip", () => {
  const rec = daemon.presence.heartbeat({ workspaceId: "default", deviceId: "tab-1", kind: "tab" });
  assert.ok(rec && rec.kind === "tab", "tab heartbeat recorded");
  assert.equal(daemon.presence.machineState("default"), "unknown");
  // Wall-clock independence: default quiet hours (22:00-07:00 local) defer
  // run-finished, so disable them for this workspace (equal start/end).
  daemon.updateProactiveSettings("default", { quietStart: "00:00", quietEnd: "00:00" });
  const before = daemon.notifications.cursor;
  daemon.notifyRunEvent({ kind: "run-finished", workspaceId: "default", runId: "r1", status: "completed", title: "Run finished", body: "x" });
  const notes = daemon.notifications.since("default", before);
  assert.equal(notes.length, 1, "published notification is replayable from cursor");
  assert.equal(notes[0].kind, "run-finished");
});

test("apps machine presence is local-install gated", () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-continuity-empty-"));
  assert.equal(daemon.machinePresenceEnabled(empty, {}), false, "no helper/install manifest -> no machine claim");
  fs.writeFileSync(path.join(empty, "install.json"), "{}");
  assert.equal(daemon.machinePresenceEnabled(empty, {}), true, "install manifest -> local machine");
  assert.equal(daemon.machinePresenceEnabled(empty, { WINKIT_MACHINE_PRESENCE: "0" }), false, "env forces off");
});

test("apps resumeRunById 404s an unknown run instead of redispatching blind", async () => {
  await assert.rejects(
    () => daemon.resumeRunById({ id: "default", run: null }, "no-such-run", {}),
    (e) => e && e.status === 404,
  );
});

test("apps continuity block, routes, boot timers and notify callers are wired", () => {
  // Import + re-export identical to server.
  for (const line of [
    'import { PresenceTracker, NotificationHub, deriveResumeState, resumePlan, resumeFrames, pauseLiveRun, resumeLiveRun } from "../daemon/runs/continuity.mjs";',
    "export { PresenceTracker, NotificationHub, deriveResumeState, resumePlan, pauseLiveRun, resumeLiveRun };",
  ]) {
    assert.ok(serverPublic.includes(line), "server anchor present");
    assert.ok(appsPublic.includes(line), `apps has: ${line.slice(0, 60)}...`);
  }
  // Routes the apps UI already calls, plus resume.
  for (const route of ['"/presence/heartbeat"', '"/session/snapshot"', '"/notifications"', '"/notifications/stream"']) {
    assert.ok(appsPublic.includes(`sub === ${route}`), `apps route ${route}`);
  }
  assert.ok(appsPublic.includes("(stream|stop|status|resume)"), "apps /runs/:id/resume in route regex");
  assert.ok(appsPublic.includes("await resumeRunById(target, runId, body || {})"), "resume route calls resumeRunById");
  // Boot timers.
  assert.ok(appsPublic.includes("sweepContinuity()"), "boot sweepContinuity timer");
  assert.ok(appsPublic.includes("machinePresenceTick()"), "boot machinePresenceTick timer");
  // Run-lifecycle notify callers identical to server.
  for (const call of [
    'notifyRunEvent({ kind: "approval-pending", workspaceId: w.id, runId, approvalId: a.id, title: "Approval needed"',
    'notifyRunEvent({ kind: "run-finished", workspaceId: w.id, runId, status: journal.meta.status',
  ]) {
    assert.ok(serverPublic.includes(call), "server caller anchor present");
    assert.ok(appsPublic.includes(call), `apps caller: ${call.slice(0, 60)}...`);
  }
  // Exactly-once resume needs the reservation hook in apps startRun.
  assert.ok(appsPublic.includes('typeof opts.onReserved === "function"'), "apps startRun onReserved hook");
});

test("apps daemonState surfaces helper profile the UI size picker consumes", () => {
  // Queued after #841: apps readHelperProfile existed (byte-identical to
  // server) but apps daemonState never sent state.helper, so the apps UI
  // daemonHardware() (src/lib/landing.ts) always fell back to host
  // cores/RAM on a local install instead of the detected hardware profile.
  const daemonStateOf = (src) => {
    const i = src.indexOf("function daemonState(w) {");
    assert.notEqual(i, -1, "daemonState present");
    return src.slice(i, src.indexOf("\n}\n", i));
  };
  assert.ok(daemonStateOf(serverPublic).includes("helper: readHelperProfile(),"),
    "server daemonState anchor present");
  assert.ok(daemonStateOf(appsPublic).includes("helper: readHelperProfile(),"),
    "apps daemonState surfaces helper: readHelperProfile()");
  // Behavior: no helper.json -> null (honest absence, UI falls back);
  // installer-written helper.json -> parsed profile, warnings defaulted.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-helper-state-"));
  assert.equal(daemon.readHelperProfile(home), null, "no helper.json -> null");
  fs.writeFileSync(path.join(home, "helper.json"), JSON.stringify({
    installedAt: "2026-12-23T00:00:00Z",
    hardware: { cores: 12, ramGb: 64 },
    model: "qwen-test", modelLabel: "Qwen Test",
  }));
  const profile = daemon.readHelperProfile(home);
  assert.equal(profile.source, "helper");
  assert.deepEqual(profile.hardware, { cores: 12, ramGb: 64 });
  assert.equal(profile.model, "qwen-test");
  assert.deepEqual(profile.warnings, []);
});
