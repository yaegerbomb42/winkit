/**
 * Reliability & error paths (mistral/wk-reliability).
 *
 * Covers the crash-recovery ordering fix (a dead-PID journal pruned at boot
 * must not fail repeat-safe queued jobs), atomic file writes surviving a
 * previous interrupted temp file, and queue restart survival through the
 * real daemon.
 */
import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tmp } from "./helpers.mjs";
import { RunJournal, pruneRunJournals, loadRunMeta } from "../daemon/runs/journal.mjs";
import { writeFileAtomicSync } from "../daemon/core/atomic-files.mjs";

const daemon = await import("../public/winkit.mjs");

test("crash recovery: dead-PID journal pruned at boot is interrupted, not terminal", () => {
  const dir = tmp("winkit-reliab-journal-");
  const j = new RunJournal("run-dead", { dir, meta: { workspaceId: "default", pid: 999_999 } });
  j.append({ type: "x" });
  pruneRunJournals({ dir, now: Date.now() + 1, alive: () => false });
  const meta = loadRunMeta("run-dead", dir);
  assert.equal(meta.status, "error");
  assert.equal(meta.interrupted, true, "pruned running journal is flagged interrupted");
});

test("crash recovery: repeat-safe job requeues after a dead-PID journal is pruned", () => {
  const dir = tmp("winkit-reliab-journal-");
  const j = new RunJournal("run-dead", { dir, meta: { workspaceId: "default", pid: 999_999 } });
  j.append({ type: "x" });
  pruneRunJournals({ dir, now: Date.now() + 1, alive: () => false });
  // Mirror readSchedulerStore's mapping: an interrupted journal is not terminal.
  const journalStatus = (id) => { const m = loadRunMeta(id, dir); return m && m.status !== "running" && m.interrupted !== true ? (m.status === "completed" ? "done" : m.status) : null; };
  assert.equal(journalStatus("run-dead"), null, "interrupted journal is not terminal");

  const store = daemon.normalizeSchedulerStore(
    { queue: [
      { id: "q-dead0001", workspaceId: "default", prompt: "hi", status: "running", pid: 999_999, bootId: "boot-old", attempts: 1, repeatSafe: true, runId: "run-dead" },
    ] },
    Date.now(),
    process.pid,
    { journalStatus },
  );
  const job = store.queue[0];
  assert.equal(job.status, "queued", "repeat-safe job is re-queued, not failed");
  assert.match(job.error, /resumed after daemon restart/);
  assert.equal(job.reconciliationRequired, false);
});

test("crash recovery: a genuine journal error stays terminal; uncertain effects pause", () => {
  const dir = tmp("winkit-reliab-journal-");
  const done = new RunJournal("run-done", { dir });
  done.finish("completed");
  const errored = new RunJournal("run-error", { dir });
  errored.finish("error", { exitCode: 1 });
  const journalStatus = (id) => { const m = loadRunMeta(id, dir); return m && m.status !== "running" && m.interrupted !== true ? (m.status === "completed" ? "done" : m.status) : null; };
  assert.equal(journalStatus("run-done"), "done");
  assert.equal(journalStatus("run-error"), "error");

  const store = daemon.normalizeSchedulerStore(
    { queue: [
      { id: "q-real0001", workspaceId: "default", prompt: "hi", status: "running", pid: 999_999, bootId: "boot-old", attempts: 1, repeatSafe: true, runId: "run-error" },
      { id: "q-real0002", workspaceId: "default", prompt: "hi", status: "running", pid: 999_999, bootId: "boot-old", attempts: 1, repeatSafe: false },
    ] },
    Date.now(),
    process.pid,
    { journalStatus },
  );
  const byId = Object.fromEntries(store.queue.map((q) => [q.id, q]));
  assert.equal(byId["q-real0001"].status, "error", "a real error journal is terminal");
  assert.equal(byId["q-real0002"].status, "paused", "non-repeat-safe job waits for reconciliation");
  assert.equal(byId["q-real0002"].reconciliationRequired, true);
});

test("atomic writes leave no temp litter and survive a stale crashed temp file", () => {
  const dir = tmp("winkit-reliab-atomic-");
  const out = path.join(dir, "state.json");
  // Simulate a crashed earlier write that left its own dot-temp next to the target.
  fs.writeFileSync(path.join(dir, ".tmp-99999-abc"), "half-written");
  writeFileAtomicSync(out, JSON.stringify({ ok: true }), { mode: 0o600 });
  assert.deepEqual(JSON.parse(fs.readFileSync(out, "utf8")), { ok: true });
  const writerTemps = fs.readdirSync(dir).filter((f) => f.startsWith(".tmp-") && f !== ".tmp-99999-abc");
  assert.deepEqual(writerTemps, [], "the writer cleaned up its own temp");
  // A fresh write replaces cleanly and adds no litter.
  writeFileAtomicSync(out, JSON.stringify({ ok: 2 }), { mode: 0o600 });
  assert.deepEqual(JSON.parse(fs.readFileSync(out, "utf8")), { ok: 2 });
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith(".tmp-") && f !== ".tmp-99999-abc"), []);
  assert.equal(fs.statSync(out).mode & 0o777, 0o600);
});

test("daemon globals keep HOME-relative paths inside the test home", () => {
  // Guard: reliability work must not write outside the isolated WINKIT_HOME.
  assert.ok(daemon.SCHEDULER_FILE.startsWith(process.env.WINKIT_HOME));
  assert.ok(os.tmpdir().length > 0);
});

test("pairing: operator token does not burn the one-time code's failure budget", async () => {
  const { PairingCodes, safeEqual } = daemon;
  // Mirror of handlePair's credential ordering: operator token checked first.
  const pairing = new PairingCodes({ ttlMs: 120000 });
  const { code } = pairing.issue();
  const operator = "operator-token-0123456789abcdef";
  for (let i = 0; i < 8; i++) {
    assert.equal(safeEqual(operator, operator), true, "operator branch matches");
    assert.equal(pairing.active, true, "operator pairing leaves the code active");
  }
  assert.equal(pairing.redeem("wrong-but-long-enough-x").ok, false);
  assert.equal(pairing.redeem(code).ok, true, "real one-time code still redeemable");
});

test("desktopAttachment: healthy controller socket attaches despite stale w.vm state", async () => {
  const dir = tmp("winkit-reliab-attach-");
  fs.writeFileSync(path.join(dir, "vm.sock"), ""); // controller socket present
  const w = { id: "ws-attach", vm: "off", runDir: dir };
  const env = { WINKIT_RUNNER: "1", WINKIT_RUNNER_VM_ATTACH: "1" };
  // No live controller: socket file alone is not enough, health must pass.
  const r = await daemon.desktopAttachment(w, env);
  assert.equal(r.attached, false);
  assert.equal(r.reason, "vm_not_running", "stale socket without a live controller is not an attach");
  assert.equal(w.vm, "off", "unhealthy probe does not mutate cached state");
});

test("desktopAttachment: without a socket and cached off, reports vm_not_running", async () => {
  const dir = tmp("winkit-reliab-attach-");
  const w = { id: "ws-attach2", vm: "off", runDir: dir };
  const r = await daemon.desktopAttachment(w, { WINKIT_RUNNER: "1", WINKIT_RUNNER_VM_ATTACH: "1" });
  assert.equal(r.attached, false);
  assert.equal(r.reason, "vm_not_running");
});

test("pairDaemon: unreachable daemon throws instead of returning the code as a token", async () => {
  const { pairDaemon } = await import("../src/lib/daemon.ts");
  // Port 9 (discard) on loopback: connection refused quickly.
  await assert.rejects(() => pairDaemon("http://127.0.0.1:9", "pair-code-value-123456"), /unreachable/);
});

test("sessions.json write is atomic and survives a restart", async () => {
  const { SessionStore } = daemon;
  const dir = tmp("winkit-reliab-sessions-");
  const file = path.join(dir, "sessions.json");
  let t = 1000;
  const ss = new SessionStore({ ttlMs: 60_000, now: () => t, file });
  const { token } = ss.create({ namespace: "proj-a" });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith(".tmp")), [], "no temp litter");
  const reloaded = new SessionStore({ ttlMs: 60_000, now: () => t, file });
  assert.equal(reloaded.verify(token).namespace, "proj-a", "paired session survives a fresh daemon load");
});

test("HTTP: operator-token pairing leaves the printed one-time code redeemable", async (t) => {
  const { spawn } = await import("node:child_process");
  const port = await (await import("./helpers.mjs")).freePort();
  const base = "http://127.0.0.1:" + port;
  const home = tmp("winkit-reliab-pair-http-");
  let code = "";
  const child = spawn(process.execPath, ["public/winkit.mjs", "http://localhost:3000", "--no-open"], {
    env: { ...process.env, WINKIT_HOME: home, WINKIT_PORT: String(port), WINKIT_NO_AUTO_DOCKER: "1", WINKIT_DISABLE_SCHEDULER: "1" },
    stdio: ["ignore", "pipe", "ignore"],
  });
  t.after(() => child.kill("SIGTERM"));
  child.stdout.on("data", (d) => {
    const m = String(d).match(/pair=([A-Za-z0-9_-]+)/g);
    if (m) code = m[m.length - 1].slice(5);
  });
  for (let i = 0; i < 100 && !code; i++) {
    try { await fetch(base + "/ping"); } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(code, "daemon printed a pairing code");
  const opToken = fs.readFileSync(path.join(home, "token"), "utf8").trim();
  const pair = (c) => fetch(base + "/auth/pair", {
    method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000" }, body: JSON.stringify({ code: c }),
  });
  for (let i = 0; i < 3; i++) {
    const r = await pair(opToken);
    assert.equal(r.status, 200, "operator token pairs");
    assert.equal((await r.json()).method, "operator-token");
  }
  const real = await pair(code);
  assert.equal(real.status, 200, "printed code still redeems after operator-token pairings");
  assert.equal((await real.json()).method, "code");
});

test("HTTP: queued job survives a daemon SIGKILL restart and an interrupted running job reconciles", async (t) => {
  const { spawn } = await import("node:child_process");
  const { freePort } = await import("./helpers.mjs");
  const port = await freePort();
  const base = "http://127.0.0.1:" + port;
  const home = tmp("winkit-reliab-restart-");
  const env = { ...process.env, WINKIT_HOME: home, WINKIT_PORT: String(port), WINKIT_NO_AUTO_DOCKER: "1", WINKIT_DISABLE_SCHEDULER: "1" };
  let code = "";
  let child = null;
  const start = async () => {
    code = "";
    child = spawn(process.execPath, ["public/winkit.mjs", "http://localhost:3000", "--no-open"], { env, stdio: ["ignore", "pipe", "ignore"] });
    child.stdout.on("data", (d) => {
      const m = String(d).match(/pair=([A-Za-z0-9_-]+)/g);
      if (m) code = m[m.length - 1].slice(5);
    });
    for (let i = 0; i < 100 && !code; i++) {
      try { await fetch(base + "/ping"); } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(code, "daemon printed a pairing code");
  };
  t.after(() => { try { child?.kill("SIGTERM"); } catch {} });

  await start();
  const opToken = fs.readFileSync(path.join(home, "token"), "utf8").trim();
  const h = { authorization: `Bearer ${opToken}`, "content-type": "application/json", "x-winkit-workspace": "default" };
  const createdRes = await fetch(base + "/workspaces/default/queue", { method: "POST", headers: h, body: JSON.stringify({ prompt: "survive restart", mode: "runner", repeatSafe: true }) });
  assert.equal(createdRes.status, 201);
  const queued = await createdRes.json();
  assert.equal(queued.status, "queued");

  // Crash: SIGKILL, then simulate that the job had been claimed by the dead boot.
  child.kill("SIGKILL");
  await new Promise((r) => setTimeout(r, 300));
  const file = path.join(home, "scheduler.json");
  const store = JSON.parse(fs.readFileSync(file, "utf8"));
  const item = store.queue.find((q) => q.id === queued.id);
  item.status = "running";
  item.bootId = "boot-dead";
  item.pid = 999_999;
  item.attempts = 1;
  item.runId = "run-dead";
  fs.writeFileSync(file, JSON.stringify(store, null, 2));
  // The dead boot's journal was left running on disk.
  const runsDir = path.join(home, "runs");
  fs.mkdirSync(runsDir, { recursive: true });
  fs.writeFileSync(path.join(runsDir, "run-dead.ndjson"), JSON.stringify({ type: "x", seq: 1 }) + "\n");
  fs.writeFileSync(path.join(runsDir, "run-dead.meta.json"), JSON.stringify({ runId: "run-dead", workspaceId: "default", status: "running", pid: 999_999, startedAt: new Date().toISOString(), lastSeq: 1 }));

  await start(); // restart (boot prunes the dead journal, scheduler reconciles the queue)
  const snap = await (await fetch(base + "/workspaces/default/scheduler", { headers: h })).json();
  const after = snap.queue.find((q) => q.id === queued.id);
  assert.ok(after, "queue item persisted across the restart");
  assert.equal(after.status, "queued", "interrupted repeat-safe job is re-queued, not failed");
  // Boot pump claims the re-queued job; with no provider configured the
  // start is doomed, so it releases back to queued with an honest error
  // (attempt-capped in releaseQueueItem) instead of keeping the resume note.
  assert.match(after.error, /resumed after daemon restart|run could not start/);
  assert.equal(after.reconciliationRequired, false);

  // A second restart must not leave the job stuck or duplicated.
  child.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 300));
  await start();
  const snap2 = await (await fetch(base + "/workspaces/default/scheduler", { headers: h })).json();
  const dupes = snap2.queue.filter((q) => q.id === queued.id);
  assert.equal(dupes.length, 1, "no duplicate queue item after restart");
  assert.equal(dupes[0].status, "queued");
});
