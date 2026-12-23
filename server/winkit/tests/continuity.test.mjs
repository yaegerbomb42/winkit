import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { tmp } from "./helpers.mjs";
import { RunJournal, journalFor } from "../daemon/runs/journal.mjs";
import {
  PresenceTracker, NotificationHub, deriveResumeState, resumePlan, pauseLiveRun, resumeLiveRun,
} from "../daemon/runs/continuity.mjs";

test("presence: tab loss is distinct from machine loss; transitions fire once", () => {
  let now = 1_000_000;
  const p = new PresenceTracker({ now: () => now, machineTtlMs: 45_000, tabTtlMs: 90_000 });
  assert.equal(p.machineState("ws1"), "unknown"); // no helper registered: never auto-pause
  p.heartbeat({ workspaceId: "ws1", deviceId: "laptop", kind: "machine" });
  p.heartbeat({ workspaceId: "ws1", deviceId: "phone", kind: "tab" });
  assert.equal(p.machineState("ws1"), "present");
  now += 50_000; // machine silent past TTL, tab still within its TTL
  const lost = p.sweep(now);
  assert.deepEqual(lost.map((r) => r.kind), ["machine"]);
  assert.equal(p.machineState("ws1"), "lost");
  assert.deepEqual(p.sweep(now), []); // loss reported exactly once
  const back = p.heartbeat({ workspaceId: "ws1", deviceId: "laptop", kind: "machine" });
  assert.equal(back.returned, true);
  assert.equal(p.heartbeat({ workspaceId: "ws1", deviceId: "laptop", kind: "machine" }).returned, false);
  // A second present machine keeps the workspace present.
  p.heartbeat({ workspaceId: "ws1", deviceId: "desktop", kind: "machine" });
  now += 50_000;
  p.heartbeat({ workspaceId: "ws1", deviceId: "desktop", kind: "machine" });
  p.sweep(now);
  assert.equal(p.machineState("ws1"), "present");
  assert.equal(p.heartbeat({ workspaceId: "ws1", deviceId: "x", kind: "bogus" }), null);
});

test("disconnect/reconnect: journal replay after lastSeq is zero-gap and ordered", () => {
  const dir = tmp("winkit-continuity-");
  const j = new RunJournal("run-leave", { dir, meta: { workspaceId: "default", prompt: "build it" } });
  const first = [];
  const unsub = j.replay(0, (f) => first.push(f.seq));
  j.append({ type: "a" }); j.append({ type: "b" });
  unsub(); // tab closes; daemon keeps owning the run
  j.append({ type: "c" }); j.append({ type: "d" });
  const resumed = [];
  const unsub2 = j.replay(first[first.length - 1], (f) => resumed.push(f.seq));
  assert.deepEqual(first, [1, 2]);
  assert.deepEqual(resumed, [3, 4]); // exactly the missed frames, no dup/gap
  j.append({ type: "e" });
  assert.deepEqual(resumed, [3, 4, 5]); // live tail continues on same subscription
  unsub2();
  j.finish("completed");
});

test("heartbeat-loss pause: checkpoint + journal frame + SIGSTOP, idempotent; resume SIGCONTs", async () => {
  const dir = tmp("winkit-continuity-");
  const j = new RunJournal("run-sleep", { dir, meta: { workspaceId: "default", prompt: "long task" } });
  j.append({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash" }] } });
  const signals = [];
  const run = { runId: "run-sleep", paused: false, proc: { kill: (s) => signals.push(s) } };
  const r = await pauseLiveRun({ run, journal: j, checkpoint: async () => ({ sha: "abc123" }) });
  assert.equal(r.paused, true);
  assert.equal(r.checkpointSha, "abc123");
  assert.deepEqual(signals, ["SIGSTOP"]);
  assert.equal(j.meta.status, "paused");
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "run-sleep.meta.json"), "utf8"));
  assert.equal(meta.status, "paused");
  assert.equal(meta.pauseReason, "machine-heartbeat-lost");
  // Idempotent: second pause is a no-op, no extra frame/signal.
  assert.equal((await pauseLiveRun({ run, journal: j })).paused, false);
  assert.deepEqual(signals, ["SIGSTOP"]);
  // Paused survives a daemon restart as paused (not error), stream ends as paused.
  const recovered = journalFor("run-sleep", dir);
  assert.equal(recovered.meta.status, "paused");
  let ended = false;
  recovered.replay(0, () => {}, () => { ended = true; });
  assert.equal(ended, true);
  // Machine returns: resume in place, trajectory seq continues.
  assert.equal(resumeLiveRun({ run, journal: j }).resumed, true);
  assert.deepEqual(signals, ["SIGSTOP", "SIGCONT"]);
  assert.equal(j.meta.status, "running");
  assert.equal(resumeLiveRun({ run, journal: j }).resumed, false);
  const frames = j.readDisk(0);
  assert.deepEqual(frames.map((f) => f.event || f.type), ["assistant", "run:paused", "run:resumed"]);
  assert.deepEqual(frames.map((f) => f.seq), [1, 2, 3]);
  j.finish("completed");
});

test("resume-from-journal determinism: same journal, any frame order, deep-equal state + plan", () => {
  const dir = tmp("winkit-continuity-");
  const j = new RunJournal("run-det", { dir, meta: { workspaceId: "default", sessionId: "s1", prompt: "ship it" } });
  j.append({ type: "assistant", message: { content: [{ type: "tool_use", id: "tu-read", name: "Read" }, { type: "tool_use", id: "tu-edit", name: "Edit" }] } });
  // Completion is proven by tool_result, not tool_use (UNCERTAIN otherwise).
  j.append({ type: "user", message: { content: [
    { type: "tool_result", tool_use_id: "tu-read", content: "ok" },
    { type: "tool_result", tool_use_id: "tu-edit", content: "ok" },
  ] } });
  j.append({ type: "winkit", event: "checkpoint", postSha: "deadbeef" });
  j.append({ type: "winkit", event: "approval:pending", approvalId: "aaaaaaaaaaaaaaaa", tool: "Bash" });
  j.append({ type: "winkit", event: "approval:pending", approvalId: "bbbbbbbbbbbbbbbb", tool: "Write" });
  j.append({ type: "winkit", event: "approval:resolved", approvalId: "aaaaaaaaaaaaaaaa", decision: "approve" });
  j.pause({ reason: "machine-heartbeat-lost", checkpointSha: "cafe" });
  const frames = j.readDisk(0);
  const a = deriveResumeState(j.meta, frames);
  const b = deriveResumeState(j.meta, [...frames].reverse());
  assert.deepEqual(a, b);
  assert.equal(a.status, "paused");
  assert.equal(a.lastSeq, 7);
  assert.equal(a.head, frames[frames.length - 1].journalHash);
  assert.deepEqual(a.pendingApprovals, [{ approvalId: "bbbbbbbbbbbbbbbb", tool: "Write" }]);
  assert.deepEqual(a.completedTools, ["Read", "Edit"]);
  assert.equal(a.lastCheckpoint, "cafe");
  // Pending approval gates resume; live proc resumes in place; journal-only redispatches.
  assert.equal(resumePlan(a).action, "await-approval");
  const noApproval = { ...a, pendingApprovals: [] };
  assert.equal(resumePlan(noApproval, { liveProc: true }).action, "resume-live");
  const plan = resumePlan(noApproval);
  assert.equal(plan.action, "redispatch-continuation");
  assert.match(plan.continuationPrompt, /Read, Edit/);
  assert.match(plan.continuationPrompt, /ship it/);
  assert.equal(resumePlan({ ...a, status: "completed" }).action, "none");
});

test("notifications: dedupe, quiet-hours defer finish only, channel hook once, cursor catch-up", async () => {
  let quiet = true;
  const deliveredToChannel = [];
  const hub = new NotificationHub({
    inQuiet: () => quiet,
    onDeliver: async (n) => { deliveredToChannel.push(n.kind + ":" + (n.runId || n.approvalId)); },
  });
  const live = [];
  hub.subscribe((n) => live.push(n.id));
  // Finish during quiet hours defers; approval goes out immediately.
  const fin = hub.publish({ kind: "run-finished", workspaceId: "ws1", runId: "run-1", status: "completed", title: "Run finished" });
  assert.equal(fin.deferred, true);
  const appr = hub.publish({ kind: "approval-pending", workspaceId: "ws1", runId: "run-2", approvalId: "aaaaaaaaaaaaaaaa", title: "Approval needed" });
  assert.equal(appr.id, 1);
  // Duplicates (same kind+run / kind+approval) never re-notify.
  assert.equal(hub.publish({ kind: "run-finished", workspaceId: "ws1", runId: "run-1" }), null);
  assert.equal(hub.publish({ kind: "approval-pending", workspaceId: "ws1", runId: "run-2", approvalId: "aaaaaaaaaaaaaaaa" }), null);
  assert.deepEqual(hub.flushDeferred(), []); // still quiet
  quiet = false;
  const flushed = hub.flushDeferred();
  assert.equal(flushed.length, 1);
  assert.equal(flushed[0].kind, "run-finished");
  await new Promise((r) => setTimeout(r, 10)); // channel hook is fire-and-forget
  assert.deepEqual(deliveredToChannel.sort(), ["approval-pending:run-2", "run-finished:run-1"]);
  // Reconnecting device catches up from its cursor; other workspace isolated.
  assert.deepEqual(hub.since("ws1", 1).map((n) => n.kind), ["run-finished"]);
  assert.deepEqual(hub.since("ws2", 0), []);
  assert.deepEqual(live, [1, 2]);
  assert.equal(hub.publish({ kind: "bogus", workspaceId: "ws1" }), null);
});

test("http: heartbeat, snapshot, notifications, resume-404 behind pairing auth", async () => {
  const port = 18300 + Math.floor(Math.random() * 400);
  const base = "http://127.0.0.1:" + port;
  const home = tmp("winkit-continuity-home-");
  const child = spawn(process.execPath, ["public/winkit.mjs", "http://localhost:3000", "--no-open"], {
    env: { ...process.env, WINKIT_HOME: home, WINKIT_PORT: String(port), WINKIT_NO_AUTO_DOCKER: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let code = "";
  child.stdout.on("data", (d) => {
    const m = String(d).match(/pair=([A-Za-z0-9_-]+)/g);
    if (m) code = m[m.length - 1].slice(5);
  });
  try {
    for (let i = 0; i < 50 && !code; i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(code, "pairing code printed");
    const pair = await fetch(base + "/auth/pair", {
      method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      body: JSON.stringify({ code, workspaceId: "default" }),
    });
    assert.equal(pair.status, 200);
    const { token } = await pair.json();
    const auth = { authorization: "Bearer " + token, "content-type": "application/json", origin: "http://localhost:3000" };
    // Unauthenticated snapshot is refused.
    assert.equal((await fetch(base + "/session/snapshot")).status, 401);
    const beat = await fetch(base + "/presence/heartbeat", {
      method: "POST", headers: auth, body: JSON.stringify({ kind: "machine", deviceId: "laptop" }),
    });
    assert.equal(beat.status, 200);
    assert.equal((await beat.json()).machine, "present");
    const badBeat = await fetch(base + "/presence/heartbeat", {
      method: "POST", headers: auth, body: JSON.stringify({ kind: "bogus", deviceId: "x" }),
    });
    assert.equal(badBeat.status, 400);
    const snapRes = await fetch(base + "/session/snapshot", { headers: auth });
    assert.equal(snapRes.status, 200);
    const snap = await snapRes.json();
    assert.equal(snap.workspaceId, "default");
    assert.equal(snap.machine, "present");
    assert.ok(Array.isArray(snap.runs) && Array.isArray(snap.pendingApprovals));
    assert.ok(snap.contexts && typeof snap.contexts === "object");
    const notes = await (await fetch(base + "/notifications?after=0", { headers: auth })).json();
    assert.deepEqual(notes.notifications, []);
    const resume = await fetch(base + "/runs/nope-run/resume", { method: "POST", headers: auth, body: "{}" });
    assert.equal(resume.status, 404);
  } finally {
    child.kill("SIGTERM");
  }
});

test("presence: rotating deviceIds are capped per workspace+kind, live machine survives", () => {
  let now = 1_000_000;
  const p = new PresenceTracker({ now: () => now, maxDevicesPerKind: 8 });
  p.heartbeat({ workspaceId: "ws1", deviceId: "laptop", kind: "machine" });
  for (let i = 0; i < 500; i++) {
    p.heartbeat({ workspaceId: "ws1", deviceId: "tab" + i, kind: "tab" });
    if (i % 50 === 0) p.heartbeat({ workspaceId: "ws1", deviceId: "laptop", kind: "machine" });
  }
  const listed = p.list("ws1");
  assert.ok(listed.filter((r) => r.kind === "tab").length <= 8, "tab records capped");
  assert.equal(p.machineState("ws1"), "present", "heartbeating machine not evicted");
  // Another workspace's records are not evicted by ws1 churn.
  p.heartbeat({ workspaceId: "ws2", deviceId: "phone", kind: "tab" });
  for (let i = 0; i < 500; i++) p.heartbeat({ workspaceId: "ws1", deviceId: "tabx" + i, kind: "tab" });
  assert.deepEqual(p.list("ws2").map((r) => r.deviceId), ["phone"]);
  // Loss + return under a new deviceId still signals after churn.
  now += 60_000;
  p.sweep(now);
  assert.equal(p.machineState("ws1"), "lost");
  assert.equal(p.heartbeat({ workspaceId: "ws1", deviceId: "laptop-new", kind: "machine" }).returned, true);
});

test("notifications: quiet-deferred queue and history are bounded even with bad caps", () => {
  const hub = new NotificationHub({ now: () => 1000, inQuiet: () => true, deferredCap: 10 });
  for (let i = 0; i < 500; i++) hub.publish({ kind: "run-finished", workspaceId: "ws1", runId: "r" + i });
  assert.ok(hub.deferred.length <= 10, "deferred capped");
  assert.equal(hub.deferredDropped, 490);
  assert.equal(hub.deferred[hub.deferred.length - 1].runId, "r499", "newest kept");
  const bad = new NotificationHub({ now: () => 1000, historyCap: NaN });
  for (let i = 0; i < 500; i++) bad.publish({ kind: "run-finished", workspaceId: "ws1", runId: "r" + i });
  assert.ok(bad.history.length <= 100, "NaN historyCap falls back to bounded default");
});

test("pause/resume are all-or-nothing: a lost journal frame sends no signal and stays retryable", async () => {
  const dir = tmp("winkit-continuity-");
  const j = new RunJournal("run-wedge", { dir, meta: { workspaceId: "default", prompt: "long task" } });
  j.append({ type: "assistant", message: { content: [{ type: "text", text: "working" }] } });
  const signals = [];
  const run = { runId: "run-wedge", paused: false, proc: { kill: (s) => signals.push(s) } };
  // Journal file unwritable (replaced by a directory): append + tombstone both fail.
  const saved = fs.readFileSync(j.file);
  const breakJournal = () => { fs.rmSync(j.file); fs.mkdirSync(j.file); };
  const fixJournal = () => { fs.rmSync(j.file, { recursive: true }); fs.writeFileSync(j.file, saved); };

  breakJournal();
  const p = await pauseLiveRun({ run, journal: j });
  assert.equal(p.paused, false, "pause not claimed when run:paused frame was lost");
  assert.deepEqual(signals, [], "no SIGSTOP for an unrecorded pause");
  assert.equal(run.paused, false);
  assert.equal(j.meta.status, "running", "journal stays running so the sweep can retry");

  fixJournal();
  assert.equal((await pauseLiveRun({ run, journal: j })).paused, true, "pause retry succeeds");
  assert.deepEqual(signals, ["SIGSTOP"]);
  assert.equal(j.meta.status, "paused");

  const savedPaused = fs.readFileSync(j.file);
  fs.rmSync(j.file); fs.mkdirSync(j.file);
  const r = resumeLiveRun({ run, journal: j });
  assert.equal(r.resumed, false, "resume not claimed when run:resumed frame was lost");
  assert.deepEqual(signals, ["SIGSTOP"], "no SIGCONT for an unrecorded resume");
  assert.equal(run.paused, true, "run stays paused so resume can retry");
  assert.equal(j.meta.status, "paused");

  fs.rmSync(j.file, { recursive: true }); fs.writeFileSync(j.file, savedPaused);
  assert.equal(resumeLiveRun({ run, journal: j }).resumed, true, "resume retry succeeds");
  assert.deepEqual(signals, ["SIGSTOP", "SIGCONT"]);
  assert.equal(j.meta.status, "running");
  j.finish("completed");
});

test("dropped-frame tombstone surfaces UNCERTAIN on resume derivation (real tombstone shape)", () => {
  const dir = tmp("winkit-continuity-");
  const j = new RunJournal("run-drop", { dir, meta: { workspaceId: "default", prompt: "edit file" } });
  // Oversized assistant frame: append fails, durable tombstone takes its seq.
  // The tool still executes; its result journals fine.
  j.append({ type: "assistant", message: { content: [
    { type: "tool_use", id: "tu1", name: "Edit", input: { blob: "x".repeat(17 * 1024 * 1024) } },
  ] } });
  j.append({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tu1", content: "edited" }] } });
  j.pause({});
  const recovered = journalFor("run-drop", dir);
  const state = deriveResumeState(recovered.meta, recovered.readDisk(0));
  assert.equal(state.reconciliationRequired, true, "lost tool_use frame must force reconciliation");
  assert.ok(state.journalGaps.length >= 1, "tombstone seq reported as a journal gap");
  const plan = resumePlan(state);
  assert.match(plan.continuationPrompt, /UNCERTAIN/, "continuation must not claim no side effects happened");
});

test("resume blind: unseen long journal is UNCERTAIN and never redispatches", () => {
  // Caller cap (seq > 5000) passes no frames: pending approvals, uncertain
  // tools and a possible result are all unseen. Blind redispatch re-executes.
  const state = deriveResumeState(
    { runId: "run-long", status: "paused", prompt: "ship it", lastSeq: 6000 }, []);
  assert.equal(state.journalIncomplete, true);
  assert.deepEqual(state.journalGaps, [{ from: 1, to: 6000 }]);
  assert.equal(state.reconciliationRequired, true);
  const plan = resumePlan(state);
  assert.equal(plan.action, "uncertain");
  assert.equal(plan.reason, "journal-incomplete");
});

test("resume corrupt: seq discontinuity and unseen tail are explicit gaps", () => {
  const frames = [
    { seq: 1, type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash" }] } },
    // seq 2 corrupt/dropped by scan: its tool_result (or approval) is unseen.
    { seq: 3, type: "winkit", event: "run:paused", reason: "machine-heartbeat-lost" },
  ];
  const state = deriveResumeState(
    { runId: "run-corrupt", status: "paused", prompt: "p", lastSeq: 5 }, frames);
  assert.equal(state.journalIncomplete, true);
  assert.ok(state.journalGaps.some((g) => g.from === 2 && g.to === 2));
  assert.ok(state.journalGaps.some((g) => g.from === 4 && g.to === 5));
  assert.equal(state.reconciliationRequired, true);
  assert.deepEqual(state.uncertainTools.map((c) => c.name), ["Bash"]);
  assert.equal(resumePlan(state).action, "uncertain");
});

test("resume complete journal still redispatches with reconcile clause", () => {
  const frames = [
    { seq: 1, type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash" }] } },
    { seq: 2, type: "winkit", event: "run:paused", reason: "machine-heartbeat-lost" },
  ];
  const state = deriveResumeState(
    { runId: "run-ok", status: "paused", prompt: "p", lastSeq: 2 }, frames);
  assert.equal(state.journalIncomplete, false);
  assert.deepEqual(state.journalGaps, []);
  const plan = resumePlan(state);
  assert.equal(plan.action, "redispatch-continuation");
  assert.match(plan.continuationPrompt, /UNCERTAIN/);
});
