// Apps (local daemon) proactive/watchers + jobs parity: apps UI
// (ProactivePanel / src/lib/proactive.ts, src/lib/runner.ts) calls
// /proactive, /proactive/settings, /proactive/brief,
// /proactive/briefs/:id/ack, /watchers (+PATCH/DELETE /watchers/:id),
// /jobs (+cancel|pause|resume) and /runner (+pause-all|resume-all),
// but apps public/winkit.mjs had none of those routes, no proactive
// layer (enqueueProactiveRun, watchers, briefs, follow-through,
// proactiveTick, proactive CRUD), and apps normalizeSchedulerStore
// dropped watchers/briefs/proactive/activity/pausedAll — 24/7
// proactive runs were dead on the local install. Server has the
// full impl. Port: proactive layer + CRUD + observeWatcher +
// proactiveTick + pause/resume/setQueuePausedAll + runnerConfig /
// runnerCapabilities / runnerStatusSnapshot / jobAdmissionGate +
// queueUsageToday/queueCapsExceeded/jobCapsExceeded + routes into
// apps; apps store normalization extended for proactive fields;
// proactiveTick wired into apps schedulerTick.
// ADAPTATIONS (documented in apps code comments too):
//  (a) imports expanded only from modules already byte-identical in
//      both trees (shared/web-tools.mjs, daemon/runs/scheduler.mjs)
//      plus node:dns — no new module copies.
//  (b) apps scheduler pump/claim/finish shapes kept (VM-inspect
//      pump, pid-based interrupted handling, no runner-mode claim
//      path): claimNextQueueItem gains proactive daily-cap +
//      per-job-cap eligibility, finishQueueItem gains accounting +
//      activity watermark so briefs/follow-through work locally;
//      per-run tier/caps are not forwarded into apps startRun body
//      (runner-mode pump parity is a queued lane).
//  (c) noop/empty catches in the ported surface -> logCatch in BOTH
//      mirrors (apps catchgate), no behavior change.
//  (d) proactive layer sits after inQuietHours in apps (defaults /
//      settings / quiet-hours already existed there) instead of
//      before scheduler CRUD as in server; function bodies are
//      byte-identical regardless of position.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-proactive-apps-home-"));
process.env.WINKIT_DISABLE_SCHEDULER = "1";
const daemon = await import("../../../apps/winkit/public/winkit.mjs");

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.join(here, "..");
const appsRoot = path.join(here, "..", "..", "..", "apps", "winkit");
const readApps = () => fs.readFileSync(path.join(appsRoot, "public/winkit.mjs"), "utf8");
const readServer = () => fs.readFileSync(path.join(serverRoot, "public/winkit.mjs"), "utf8");

function sliceBetween(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  assert.notEqual(start, -1, `start marker present: ${startMarker.slice(0, 60)}`);
  const end = text.indexOf(endMarker, start);
  assert.notEqual(end, -1, `end marker present: ${endMarker.slice(0, 60)}`);
  return text.slice(start, end);
}

test("apps proactive layer byte-identical to server, no noop catch", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const layer = sliceBetween(readServer(), "/** Enqueues a proactive agent run", "/* ── scheduler CRUD");
  assert.ok(readApps().includes(layer), "apps proactive layer (enqueue/watchers/briefs/follow-through/snapshot) byte-identical");
  assert.ok(!/catch \{\}/.test(layer), "ported layer carries no noop catch (apps catchgate)");
  assert.ok(!/\.catch\(\(\) => \{\}\)/.test(layer), "ported layer carries no noop promise catch (apps catchgate)");
});

test("apps proactive CRUD + observeWatcher + proactiveTick byte-identical to server", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const block = sliceBetween(readServer(), "/* ── proactive CRUD", "/** Runner status snapshot");
  assert.ok(readApps().includes(block), "apps proactive CRUD/observe/tick byte-identical");
  assert.ok(!/catch \{\}/.test(block), "ported block carries no noop catch (apps catchgate)");
  assert.ok(!/\.catch\(\(\) => \{\}\)/.test(block), "ported block carries no noop promise catch (apps catchgate)");
});

test("apps pause/resume/setQueuePausedAll + runnerStatusSnapshot byte-identical to server", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const apps = readApps();
  const pause = sliceBetween(readServer(), "/** Pauses a queued job", "/* ── proactive CRUD");
  assert.ok(apps.includes(pause), "apps pause/resume/setQueuePausedAll byte-identical");
  const runner = sliceBetween(readServer(), "/** Runner status snapshot", "/* ── scheduler runtime");
  assert.ok(apps.includes(runner), "apps runnerStatusSnapshot byte-identical");
});

test("apps /runner + /jobs + /proactive* + /watchers routes byte-identical to server", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const routes = sliceBetween(readServer(), 'if (sub === "/runner" && req.method === "GET")', 'if (sub === "/goals" && req.method === "GET")');
  assert.ok(readApps().includes(routes), "apps runner/jobs/proactive/watchers routes byte-identical");
  assert.ok(!/\.catch\(\(\) => \{\}\)/.test(routes), "ported routes carry no noop promise catch (apps catchgate)");
});

test("apps imports expanded from byte-identical modules; schedulerTick wires proactiveTick", (t) => {
  if (!fs.existsSync(appsRoot)) { t.skip("apps tree absent (standalone daemon checkout)"); return; }
  const apps = readApps();
  assert.ok(apps.includes('import { promises as dnsPromises } from "node:dns";'), "dnsPromises import");
  const webTools = apps.match(/import \{([^}]*)\} from "\.\.\/shared\/web-tools\.mjs"/g) || [];
  assert.ok(webTools.some((l) => ["validateWebUrl", "isIpLiteralHost", "resolvedAddressBlockReason"].every((n) => l.includes(n))), "web-tools import expanded");
  const sched = apps.match(/import \{([^}]*)\} from "\.\.\/daemon\/runs\/scheduler\.mjs"/g) || [];
  assert.ok(sched.some((l) => ["AdmissionGate", "admissionBlockReason", "budgetDayKey", "normalizeUsageLedger", "usageForDay", "transition"].every((n) => l.includes(n))), "scheduler.mjs import expanded");
  assert.ok(apps.includes("const SCHEDULER_ID_RE = /^[sqwb]-[a-z0-9]{6,32}$/;"), "watcher/brief ids accepted");
  const tick = sliceBetween(apps, "export function schedulerTick", "export function schedulerBoot");
  assert.ok(tick.includes("proactiveTick({ now })"), "proactiveTick wired into apps schedulerTick");
});

test("apps normalizeSchedulerStore preserves proactive store fields", () => {
  const now = Date.now();
  const store = daemon.normalizeSchedulerStore({
    pausedAll: true,
    proactive: { default: { enabled: false, dailyTokenCap: 5000 } },
    activity: { default: { lastRunAt: now, lastRunId: "run-1", lastStatus: "done", lastPrompt: "hi" } },
    watchers: [{ id: "w-abcdef12", workspaceId: "default", kind: "file", target: "notes.txt", prompt: "check it", lastFingerprint: "fp1", fireCount: 2 }],
    briefs: [{ id: "b-abcdef12", workspaceId: "default", kind: "morning", title: "Brief", body: "- x", items: [], fingerprint: "fp", createdAt: now, readAt: null }],
    queue: [{ id: "q-abcdef12", workspaceId: "default", watcherId: "w-abcdef12", trigger: "watcher", name: "w", reason: "changed", tier: "grunt", tokenCap: 100, spendCapUsd: 1, tokensUsed: 42, costUsd: 0.5, prompt: "do", status: "done", finishedAt: now, enqueuedAt: now }],
  }, now);
  assert.equal(store.pausedAll, true);
  assert.equal(store.proactive.default.enabled, false);
  assert.equal(store.proactive.default.dailyTokenCap, 5000);
  assert.equal(store.activity.default.lastRunId, "run-1");
  assert.equal(store.watchers.length, 1);
  assert.equal(store.watchers[0].lastFingerprint, "fp1");
  assert.equal(store.briefs.length, 1);
  assert.equal(store.queue[0].watcherId, "w-abcdef12");
  assert.equal(store.queue[0].trigger, "watcher");
  assert.equal(store.queue[0].tokensUsed, 42);
  assert.equal(store.queue[0].costUsd, 0.5);
  const empty = daemon.normalizeSchedulerStore(null);
  assert.deepEqual(empty.watchers, []);
  assert.deepEqual(empty.briefs, []);
  assert.equal(empty.pausedAll, false);
});

test("apps proactive exports exist; watcher CRUD + settings + brief round-trip", () => {
  for (const name of ["enqueueProactiveRun", "normalizeWatcherInput", "evaluateWatcher", "applyWatcherObservation",
    "scoreboardObservation", "buildBrief", "recordBrief", "followThroughDue", "proactiveSnapshot",
    "createWatcher", "updateWatcher", "deleteWatcher", "updateProactiveSettings", "generateBriefNow",
    "ackBrief", "observeWatcher", "proactiveTick", "pauseQueuedRun", "resumeQueuedRun",
    "setQueuePausedAll", "runnerConfig", "runnerCapabilities", "runnerStatusSnapshot",
    "jobAdmissionGate", "queueUsageToday", "queueCapsExceeded", "jobCapsExceeded"])
    assert.equal(typeof daemon[name], "function", `export present: ${name}`);

  const watcher = daemon.createWatcher("default", { kind: "file", target: "notes.txt", prompt: "summarize changes" });
  assert.match(watcher.id, /^w-/);
  const updated = daemon.updateWatcher("default", watcher.id, { prompt: "summarize harder" });
  assert.equal(updated.prompt, "summarize harder");
  const snap = daemon.proactiveSnapshot(daemon.normalizeSchedulerStore(JSON.parse(fs.readFileSync(path.join(process.env.WINKIT_HOME, "scheduler.json"), "utf8"))), "default");
  assert.equal(snap.watchers.length, 1);
  assert.equal(snap.pausedAll, false);

  const settings = daemon.updateProactiveSettings("default", { morningBriefAt: "07:30" });
  assert.equal(settings.morningBriefAt, "07:30");

  const brief = daemon.generateBriefNow("default");
  assert.match(brief.id, /^b-/);
  const acked = daemon.ackBrief("default", brief.id);
  assert.ok(acked.readAt);

  const deleted = daemon.deleteWatcher("default", watcher.id);
  assert.equal(deleted.id, watcher.id);
  assert.throws(() => daemon.deleteWatcher("default", watcher.id), /watcher not found/);
  assert.throws(() => daemon.createWatcher("default", { kind: "url", target: "http://127.0.0.1/admin", prompt: "x" }), /blocked/);
});

test("apps watcher observation fires once, dedupes; pause/resume/kill-switch work", () => {
  const store = daemon.normalizeSchedulerStore(null);
  const watcher = { id: "w-abcdef12", workspaceId: "default", kind: "file", target: "a.txt", prompt: "react", name: "a", enabled: true, cooldownMinutes: 0, tier: "grunt", tokenCap: 0, spendCapUsd: 0, profileId: null, lastFingerprint: "old", lastFiredAt: null, fireCount: 0 };
  store.watchers.push(watcher);
  const first = daemon.applyWatcherObservation(store, watcher, { fingerprint: "new", detail: "a.txt changed" });
  assert.equal(first.fired, true);
  assert.equal(store.queue.length, 1);
  assert.equal(store.queue[0].trigger, "watcher");
  const second = daemon.applyWatcherObservation(store, watcher, { fingerprint: "newer", detail: "a.txt changed again" });
  assert.equal(second.fired, false, "active dedupeKey blocks stacking");

  const item = daemon.enqueueManualRun("default", { prompt: "pause me" });
  assert.equal(daemon.pauseQueuedRun("default", item.id).status, "paused");
  assert.throws(() => daemon.pauseQueuedRun("default", item.id), /only queued/);
  assert.equal(daemon.resumeQueuedRun("default", item.id).status, "queued");
  assert.deepEqual(daemon.setQueuePausedAll(true), { pausedAll: true });
  assert.deepEqual(daemon.setQueuePausedAll(false), { pausedAll: false });

  const runner = daemon.runnerStatusSnapshot(store, "default");
  assert.equal(runner.pausedAll, false);
  assert.equal(typeof runner.queueDepth, "number");
  assert.ok(runner.caps && typeof runner.caps.maxConcurrentJobs === "number");
});
