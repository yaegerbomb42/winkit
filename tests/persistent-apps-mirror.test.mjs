// Apps (local daemon) persistent-mode parity: apps UI
// (PersistentModePanel / src/lib/persistentClient.ts) calls
// GET /persistent and POST /persistent/start|pause|resume|stop, but
// apps public/winkit.mjs had zero persistent routes/functions and
// apps daemon/runs/persistent.mjs did not exist — 24/7 long runs
// were dead on the local install. Server has the full impl. Port:
// daemon/runs/persistent.mjs byte-identical (imports only
// shared/persistent-mode.mjs, already mirrored; daemon-mirror
// strict tree guards it; apps catchgate scans public/ only, so its
// internal noop catches need no conversion), persistent block +
// routes + daemonState + boot into apps public.
// ADAPTATIONS (documented in apps code comments too):
//  (a) learningStoreFor is server-only (daemon/runs/learning.mjs
//      not in apps) — plain new StallDetector()/BarrierGovernor(),
//      onLearningOutcome omitted (engine optional-chains it).
//  (b) pillar2 TokenLedger accounting is CEO2 token territory
//      (wiring/pillar2 not in apps) — pillar2: null.
//  (c) noop catches in the ported public block -> logCatch in BOTH
//      mirrors (apps catchgate), no behavior change.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-persistent-apps-home-"));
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

test("apps daemon/runs/persistent.mjs byte-identical to server", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const serverFile = path.join(serverRoot, "daemon/runs/persistent.mjs");
  const appsFile = path.join(appsRoot, "daemon/runs/persistent.mjs");
  assert.ok(fs.existsSync(appsFile), "apps persistent.mjs present");
  assert.ok(fs.readFileSync(serverFile).equals(fs.readFileSync(appsFile)), "persistent.mjs byte-identical");
});

test("apps persistent block present with documented adaptations, no noop catch", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const apps = fs.readFileSync(path.join(appsRoot, "public/winkit.mjs"), "utf8");
  const block = sliceBetween(apps, "persistent mode (toggleable long run)", "auto-verify edits (self-healing verify loop)");
  for (const name of ["readPersistentStore", "persistentStatus", "persistentActiveFor", "startPersistent", "stopPersistent", "pausePersistent", "resumePersistent", "persistentBoot", "persistentExecuteChain", "launchPersistent"])
    assert.ok(block.includes(name), `persistent fn present: ${name}`);
  assert.ok(!/catch \{\}/.test(block), "ported block carries no noop catch (apps catchgate)");
  assert.ok(!block.includes("learningStoreFor("), "adaptation (a): no server-only learningStoreFor");
  assert.ok(block.includes("stallDetector: new StallDetector()"), "adaptation (a): plain StallDetector");
  assert.ok(block.includes("barrierGovernor: new BarrierGovernor()"), "adaptation (a): plain BarrierGovernor");
  assert.ok(block.includes("const pillar2 = null"), "adaptation (b): pillar2 null");
  assert.ok(!block.includes("new TokenLedger"), "adaptation (b): no pillar2 TokenLedger");
  assert.ok(apps.includes('from "../shared/persistent-mode.mjs"'), "imports persistent-mode contract");
  assert.ok(apps.includes('from "../daemon/runs/persistent.mjs"'), "imports PersistentRunEngine");
  assert.ok(apps.includes('from "../shared/persistent-governor.mjs"'), "imports PersistentGovernor");
  const pillar1Import = apps.match(/import \{([^}]*)\} from "\.\.\/daemon\/runs\/pillar1\.mjs"/);
  assert.ok(pillar1Import && ["HonestyLedger", "StallDetector", "BarrierGovernor", "ActiveClock"].every((n) => pillar1Import[1].includes(n)), "pillar1 import expanded");
});

test("apps /persistent routes byte-identical to server, daemonState + boot wired", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const server = fs.readFileSync(path.join(serverRoot, "public/winkit.mjs"), "utf8");
  const apps = fs.readFileSync(path.join(appsRoot, "public/winkit.mjs"), "utf8");
  const routes = sliceBetween(server, 'if (sub === "/persistent" && req.method === "GET")', 'if (sub === "/metrics/events" && req.method === "POST")');
  assert.ok(apps.includes(routes), "apps /persistent* routes byte-identical to server");
  const state = sliceBetween(apps, "autonomous: autonomousStatus(w),", "verify: verifyStatus(w),");
  assert.ok(state.includes("persistent: persistentStatus(w),"), "daemonState surfaces persistent after autonomous");
  assert.ok(apps.includes("persistentBoot(); // resume persistent runs checkpointed in their journals"), "persistentBoot wired at daemon start");
});

test("apps persistent exports exist; fresh workspace status is idle/disabled", () => {
  for (const name of ["readPersistentStore", "persistentStatus", "persistentActiveFor", "startPersistent", "stopPersistent", "pausePersistent", "resumePersistent", "persistentBoot", "PersistentRunEngine", "PersistentGovernor", "normalizePersistentSpec", "reducePersistentEvents"])
    assert.equal(typeof daemon[name], "function", `export present: ${name}`);
  assert.deepEqual(daemon.persistentStatus({ id: "fresh-ws" }), { enabled: false, workspaceId: "fresh-ws", state: "idle" });
  assert.equal(daemon.persistentActiveFor("fresh-ws"), false);
  assert.deepEqual(daemon.pausePersistent({ id: "fresh-ws" }), { enabled: false, workspaceId: "fresh-ws", state: "idle" });
});

test("apps startPersistent rejects invalid spec with 400", async () => {
  await assert.rejects(
    () => daemon.startPersistent({ id: "bad-ws" }, { objective: "" }),
    (e) => e.status === 400 && /invalid persistent spec/.test(e.message));
});
