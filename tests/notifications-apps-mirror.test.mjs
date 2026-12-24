// Apps (local daemon) proactive-notification parity: server
// public/winkit.mjs publishes approval-pending / run-finished notes
// through a NotificationHub (daemon/runs/continuity.mjs) that defers
// in quiet hours, serves GET /notifications + /notifications/stream,
// and pushes to the Telegram owner chat via channelNotify. Apps
// public/winkit.mjs had none of it (no continuity.mjs in apps
// daemon/runs either), so a local install never surfaced a pending
// approval or a finished run proactively — the owner had to be
// watching the tab. Port is byte-identical to server; delta: noop
// catches in the ported surface are logCatch / counted in BOTH
// mirrors (apps catchgate). NOT in scope: PresenceTracker /
// machinePresenceTick / pause+resumeWorkspaceRuns / sessionSnapshot /
// sweepContinuity — queued next.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-notif-apps-home-"));
const daemon = await import("../../../apps/winkit/public/winkit.mjs");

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

test("apps daemon/runs/continuity.mjs byte-identical to server, no noop catch", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const serverFile = path.join(serverRoot, "daemon/runs/continuity.mjs");
  const appsFile = path.join(appsRoot, "daemon/runs/continuity.mjs");
  assert.ok(fs.existsSync(appsFile), "apps continuity.mjs present");
  assert.ok(fs.readFileSync(serverFile).equals(fs.readFileSync(appsFile)), "continuity.mjs byte-identical");
  assert.ok(!/catch \{\}/.test(fs.readFileSync(appsFile, "utf8")), "continuity carries no noop catch (apps catchgate)");
});

test("apps notifications hub publishes, dedupes exactly-once, serves since/cursor", () => {
  assert.equal(typeof daemon.NotificationHub, "function", "NotificationHub exported");
  assert.ok(daemon.notifications instanceof daemon.NotificationHub, "notifications hub instance");
  assert.equal(typeof daemon.notifyRunEvent, "function", "notifyRunEvent exported");
  const wsId = "notif-mirror-ws";
  // Wall-clock independence: default quiet hours (22:00-07:00 local) defer
  // run-finished, so disable them for this workspace (equal start/end).
  daemon.updateProactiveSettings(wsId, { quietStart: "00:00", quietEnd: "00:00" });
  const before = daemon.notifications.cursor;
  const note = daemon.notifyRunEvent({ kind: "approval-pending", workspaceId: wsId, runId: "run-1", approvalId: "ap-1", title: "Approval needed", body: "Bash" });
  assert.ok(note && note.id > before, "approval-pending delivered with id");
  assert.equal(daemon.notifyRunEvent({ kind: "approval-pending", workspaceId: wsId, runId: "run-1", approvalId: "ap-1", title: "Approval needed", body: "Bash" }), null, "approval-pending deduped exactly-once");
  const finished = daemon.notifyRunEvent({ kind: "run-finished", workspaceId: wsId, runId: "run-1", status: "completed", title: "Run finished", body: "task" });
  assert.ok(finished && finished.id > note.id, "run-finished delivered");
  assert.equal(daemon.notifyRunEvent({ kind: "run-finished", workspaceId: wsId, runId: "run-1", status: "completed", title: "Run finished", body: "task" }), null, "run-finished deduped exactly-once");
  assert.equal(daemon.notifyRunEvent({ kind: "bogus", workspaceId: wsId }), null, "unknown kind refused");
  const since = daemon.notifications.since(wsId, before);
  assert.deepEqual(since.map((n) => n.kind), ["approval-pending", "run-finished"]);
  assert.equal(daemon.notifications.cursor, finished.id);
});

test("apps hub + channelNotify + notifyRunEvent block byte-identical to server", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const server = fs.readFileSync(path.join(serverRoot, "public/winkit.mjs"), "utf8");
  const apps = fs.readFileSync(path.join(appsRoot, "public/winkit.mjs"), "utf8");
  const block = sliceBetween(server, "export const notifications = new NotificationHub({", "/** Pause every live run");
  assert.ok(apps.includes(block), "apps notifications block byte-identical to server");
  assert.ok(!/catch \{\}/.test(block), "notifications block carries no noop catch (apps catchgate)");
  // Union with lane/continuity-apps-parity-1352: apps imports the full
  // continuity surface (PresenceTracker etc.) in one line, NotificationHub
  // included — assert that import, not the earlier single-name form.
  assert.ok(/import \{[^}]*\bNotificationHub\b[^}]*\} from "\.\.\/daemon\/runs\/continuity\.mjs";/.test(apps), "apps imports NotificationHub from continuity");
  assert.ok(block.includes("onDeliver: (note) => channelNotify(note)"), "hub delivers via channelNotify");
  assert.ok(block.includes('await import("../daemon/channels/telegram.mjs")'), "channelNotify pushes via telegram adapter");
});

test("apps /notifications + /notifications/stream routes byte-identical to server", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const server = fs.readFileSync(path.join(serverRoot, "public/winkit.mjs"), "utf8");
  const apps = fs.readFileSync(path.join(appsRoot, "public/winkit.mjs"), "utf8");
  const block = sliceBetween(server, '    if (sub === "/notifications" && req.method === "GET") {', '    if (sub === "/providers" && req.method === "GET") {');
  assert.ok(apps.includes(block), "apps notifications routes byte-identical to server");
  assert.ok(block.includes('sub === "/notifications/stream"'), "SSE stream route present");
  assert.ok(block.includes("notifications.subscribe("), "stream subscribes to hub");
  assert.ok(block.includes("createSseWriter(res)"), "stream uses bounded SSE writer");
});

test("apps approval-pending + run-finished call sites wired like server", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const apps = fs.readFileSync(path.join(appsRoot, "public/winkit.mjs"), "utf8");
  assert.ok(apps.includes('notifyRunEvent({ kind: "approval-pending", workspaceId: w.id, runId, approvalId: a.id, title: "Approval needed", body: String(a.tool || "action") + (a.reason ? " — " + String(a.reason).slice(0, 180) : "") });'), "approval-pending notify wired");
  assert.ok(apps.includes('notifyRunEvent({ kind: "run-finished", workspaceId: w.id, runId, status: journal.meta.status, title: journal.meta.status === "completed" ? "Run finished" : "Run " + journal.meta.status, body: String(body.prompt || "").slice(0, 200) });'), "run-finished notify wired");
});
