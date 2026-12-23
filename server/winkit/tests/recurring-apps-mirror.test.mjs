// Apps (local daemon) recurring parity: server has recurring template
// tasks wired end to end (daemon modules + pump + routes + boot), apps
// had none of it — a local install could not create, list, pause, or
// fire a recurring task at all. The port is byte-identical: the daemon
// modules are copied verbatim (daemon-mirror.test.mjs already guards
// every apps daemon file against drift once present) and the wiring
// blocks in apps public/winkit.mjs must match the server blocks
// character for character, including the owner-visibility 404 logic on
// /recurring/:id. Delta vs the original lane brief: notify-sender.mjs
// imports ../tools/pinned-fetch.mjs, which apps also lacked, so that
// module is copied too (its only dep, shared/web-tools.mjs, is already
// byte-identical in both trees).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.join(here, "..");
const appsRoot = path.join(here, "..", "..", "..", "apps", "winkit");

const MODULES = [
  "daemon/runs/recurring.mjs",
  "daemon/runs/recurring-pump.mjs",
  "daemon/runs/notify.mjs",
  "daemon/runs/notify-sender.mjs",
  "daemon/tools/pinned-fetch.mjs",
];

function sliceBetween(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  assert.notEqual(start, -1, `start marker present: ${startMarker.slice(0, 60)}`);
  const end = text.indexOf(endMarker, start);
  assert.notEqual(end, -1, `end marker present: ${endMarker.slice(0, 60)}`);
  return text.slice(start, end);
}

test("apps recurring daemon modules exist byte-identical to server", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  for (const rel of MODULES) {
    const appsFile = path.join(appsRoot, rel);
    assert.ok(fs.existsSync(appsFile), `apps ${rel} exists`);
    assert.ok(
      fs.readFileSync(path.join(serverRoot, rel)).equals(fs.readFileSync(appsFile)),
      `apps ${rel} byte-identical to server`,
    );
  }
});

test("apps public/winkit.mjs carries server recurring wiring byte-identical", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const server = fs.readFileSync(path.join(serverRoot, "public/winkit.mjs"), "utf8");
  const apps = fs.readFileSync(path.join(appsRoot, "public/winkit.mjs"), "utf8");

  for (const marker of [
    'import { createRecurringTask, addTask as addRecurringTask, getTask as getRecurringTask, removeTask as removeRecurringTask, pauseTask as pauseRecurringTask, resumeTask as resumeRecurringTask } from "../daemon/runs/recurring.mjs";',
    'import { createRecurringPump, loadRecurringStoreFile, saveRecurringStoreFile } from "../daemon/runs/recurring-pump.mjs";',
    'import { sendNotification, notifySenderConfig, notifySenderEnabled, createDedupeStore } from "../daemon/runs/notify-sender.mjs";',
    "recurringBoot(); // recurring template tasks -> scheduler queue + notify",
  ]) {
    assert.ok(server.includes(marker), `server marker present: ${marker.slice(0, 60)}`);
    assert.ok(apps.includes(marker), `apps marker present: ${marker.slice(0, 60)}`);
  }

  const pumpBlock = sliceBetween(server, "/* ── recurring pump:", "/* ───────────────────────── goals");
  assert.ok(apps.includes(pumpBlock), "apps recurring pump block byte-identical to server");

  const routesBlock = sliceBetween(server, 'if (sub === "/recurring" && req.method === "GET")', 'if (sub === "/schedules" && req.method === "POST")');
  assert.ok(apps.includes(routesBlock), "apps /recurring routes byte-identical to server (incl. owner-visibility 404)");
});

process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-recurring-home-"));
process.env.WINKIT_RECURRING = "off";
const daemon = await import("../../../apps/winkit/public/winkit.mjs");

test("apps daemon exports recurring pump/boot and an empty store reloads clean", async () => {
  assert.equal(typeof daemon.recurringPump, "function", "recurringPump exported");
  assert.equal(typeof daemon.recurringBoot, "function", "recurringBoot exported");
  assert.ok(String(daemon.RECURRING_FILE).endsWith("recurring.json"), "RECURRING_FILE exported");
  assert.equal(daemon.recurringBoot(), null, "WINKIT_RECURRING=off boots nothing");
  const store = daemon.recurringPump().reload();
  assert.deepEqual(store.tasks, [], "fresh recurring store has no tasks");
  const summary = await daemon.recurringPump().tick();
  assert.deepEqual(summary.started, [], "empty store tick enqueues nothing");
  assert.deepEqual(summary.errors, [], "empty store tick has no errors");
});
