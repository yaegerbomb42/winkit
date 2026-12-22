// VM as-needed + persistence: on-demand ensure, suspend/resume on the same
// per-user workspace, durable hash-chained journal + checkpoints, restart
// reconcile. Injected docker runner + tmp dirs only — no docker/network.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createComputerService } from "../daemon/computer/session-manager.mjs";
import { ComputerExecutor } from "../daemon/computer/executor.mjs";
import { createComputerRoutes } from "../daemon/computer/routes.mjs";
import { VmLifecycle } from "../daemon/computer/lifecycle.mjs";
import {
  UserJournal, deriveDurableState, resolveUserWorkspace, userKey, userStateDir, userWorkspaceDir,
} from "../daemon/computer/persistence.mjs";

const probe = () => ({
  platform: "linux", arch: "arm64", cpus: 4, memGiB: 23,
  kvm: { present: false, usable: false }, cgroupVersion: 2,
  runtimes: { docker: true, podman: false, gvisor: false, firecracker: false, cloudHypervisor: false, kata: false },
});

function fakeDocker(containers, calls) {
  return async (cmd, args) => {
    calls.push(args);
    if (args[0] === "run") { containers.set(args[args.indexOf("--name") + 1], "running"); return { stdout: "cid\n" }; }
    if (args[0] === "port") return { stdout: "127.0.0.1:49152\n" };
    if (args[0] === "inspect") {
      const name = args.at(-1);
      if (!containers.has(name)) throw Object.assign(new Error("no such"), { stderr: "No such container" });
      return { stdout: containers.get(name) + "\n" };
    }
    if (args[0] === "pause" || args[0] === "unpause") {
      if (!containers.has(args.at(-1))) throw Object.assign(new Error("no such"), { stderr: "No such container" });
      containers.set(args.at(-1), args[0] === "pause" ? "paused" : "running");
    }
    if (args[0] === "rm") containers.delete(args.at(-1));
    return { stdout: "" };
  };
}

function harness({ slots = "1", runImpl, now, rootDir } = {}) {
  rootDir = rootDir || fs.mkdtempSync(path.join(os.tmpdir(), "winkit-vm-persist-"));
  const env = { WINKIT_COMPUTER: "on", WINKIT_COMPUTER_SLOTS: slots, WINKIT_COMPUTER_EGRESS: "none" };
  const service = createComputerService({ env, probe, now });
  const calls = [], containers = new Map();
  const executor = new ComputerExecutor({ service, env, run: runImpl || fakeDocker(containers, calls), rootDir });
  const lifecycle = new VmLifecycle({ manager: service.manager, executor, rootDir, idleSuspendMs: 60_000, now });
  const routes = createComputerRoutes({ service, executor, lifecycle });
  return { rootDir, service, executor, lifecycle, routes, calls, containers, env };
}
const mounts = (calls) => calls.filter((a) => a[0] === "run").map((a) => a[a.indexOf("--mount") + 1]);

test("journal: hash chain verifies, tamper fails closed", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-journal-"));
  const j = new UserJournal(root, "u1");
  j.append("lifecycle.intent", { action: "start" });
  j.append("lifecycle.outcome", { action: "start", phase: "running" });
  assert.equal(new UserJournal(root, "u1").read().corruptAt, null);
  const file = path.join(userStateDir(root, "u1"), "journal.ndjson");
  const lines = fs.readFileSync(file, "utf8").trim().split("\n");
  const rec = JSON.parse(lines[0]); rec.action = "suspend"; lines[0] = JSON.stringify(rec);
  fs.writeFileSync(file, lines.join("\n") + "\n");
  const bad = new UserJournal(root, "u1");
  assert.equal(bad.read().corruptAt, 1);
  assert.throws(() => bad.append("x"), /corrupt/);
});

test("workspace: per-user, traversal/collision-safe, legacy Claude dir adopted", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-ws-"));
  assert.notEqual(userKey("a/b"), userKey("a_b"));
  assert.ok(userWorkspaceDir(root, "../../etc").startsWith(root + path.sep));
  const legacy = path.join(root, "u9", "work");
  fs.mkdirSync(legacy, { recursive: true });
  assert.equal(resolveUserWorkspace(root, "u9"), legacy);
  assert.equal(resolveUserWorkspace(root, "new-user"), userWorkspaceDir(root, "new-user"));
});

test("ensure on-demand/idempotent/concurrent-deduped; workspace persists suspend->resume", async () => {
  const h = harness();
  const [a, b] = await Promise.all([h.lifecycle.ensure("u1"), h.lifecycle.ensure("u1")]);
  assert.equal(a.ok, true); assert.equal(a.session.id, b.session.id);
  assert.equal(mounts(h.calls).length, 1);
  const ws = h.executor.workspaceDir(a.session);
  assert.equal(ws, userWorkspaceDir(h.rootDir, "u1"));
  fs.writeFileSync(path.join(ws, "hello.txt"), "persisted");
  assert.equal((await h.lifecycle.ensure("u1")).already, true);
  assert.equal(mounts(h.calls).length, 1);

  const sus = await h.lifecycle.suspend(a.session.id, "user");
  assert.equal(sus.session.state, "yielded");
  assert.equal(h.containers.size, 0, "zero compute while suspended");
  assert.equal(h.service.manager.stats().active, 0, "slot freed");
  const durable = deriveDurableState(h.rootDir, "u1");
  assert.equal(durable.phase, "suspended");
  assert.equal(durable.checkpoint.status, "paused");

  const res = await h.lifecycle.ensure("u1");
  assert.equal(res.session.state, "running");
  assert.equal(mounts(h.calls).length, 2);
  assert.ok(mounts(h.calls).every((m) => m.includes(`src=${ws},`)), "same workspace every start");
  assert.equal(fs.readFileSync(path.join(ws, "hello.txt"), "utf8"), "persisted");
  assert.equal(deriveDurableState(h.rootDir, "u1").phase, "running");
});

test("idle sweep suspends (not stops); waiter then gets the slot", async () => {
  let t = 1_000_000;
  const h = harness({ now: () => t });
  const a = await h.lifecycle.ensure("u1");
  assert.equal((await h.lifecycle.ensure("u2")).queued, true);
  t += 61_000;
  assert.deepEqual(await h.lifecycle.sweepIdle(t), [a.session.id]);
  assert.equal(h.service.manager.get(a.session.id).state, "yielded");
  const b = await h.lifecycle.ensure("u2");
  assert.equal(b.session.state, "running");
  assert.notEqual(h.executor.workspaceDir(b.session), h.executor.workspaceDir(a.session));
});

test("restart reconcile: orphan stopped before fresh start; uncertain refuses", async () => {
  const h1 = harness();
  const a = await h1.lifecycle.ensure("u1");
  const h2 = harness({ rootDir: h1.rootDir, runImpl: fakeDocker(h1.containers, h1.calls) });
  const b = await h2.lifecycle.ensure("u1");
  assert.equal(b.ok, true); assert.equal(b.session.state, "running");
  assert.equal(h1.containers.size, 1, "exactly one container on the workspace");
  assert.ok(!h1.containers.has(`winkit-computer-${a.session.id}`));

  const h3 = harness({ rootDir: h1.rootDir,
    runImpl: async () => { throw Object.assign(new Error("timeout"), { code: "DOCKER_UNCERTAIN" }); } });
  const c = await h3.lifecycle.ensure("u1");
  assert.equal(c.ok, false); assert.equal(c.code, "UNCERTAIN");
});

test("suspend failure keeps container running (never yield unrestorable)", async () => {
  let failStop = false;
  const containers = new Map(), calls = [];
  const base = fakeDocker(containers, calls);
  const h = harness({ runImpl: async (cmd, args) => {
    if (args[0] === "stop" && failStop) throw new Error("docker exploded");
    return base(cmd, args);
  } });
  const a = await h.lifecycle.ensure("u1");
  failStop = true;
  const r = await h.lifecycle.suspend(a.session.id, "user");
  assert.equal(r.ok, false); assert.equal(r.code, "SUSPEND_FAILED");
  assert.equal(h.service.manager.get(a.session.id).state, "running");
  assert.equal(deriveDurableState(h.rootDir, "u1").phase, "running");
});

test("routes: ensure + suspend + resume; state exposes durable; owner-only", async () => {
  const h = harness();
  const r1 = await h.routes.handle({ method: "POST", pathname: "/computer/ensure", userId: "u1", body: {} });
  assert.equal(r1.status, 200); assert.equal(r1.body.session.state, "running");
  const id = r1.body.session.id;
  const r2 = await h.routes.handle({ method: "POST", pathname: "/computer/ensure", userId: "u1", body: {} });
  assert.equal(r2.body.session.id, id);
  const sus = await h.routes.handle({ method: "POST", pathname: `/computer/sessions/${id}/suspend`, userId: "u1", body: {} });
  assert.equal(sus.status, 200); assert.equal(sus.body.session.state, "yielded");
  const st = await h.routes.handle({ method: "GET", pathname: "/computer/state", userId: "u1" });
  assert.equal(st.body.durable.phase, "suspended");
  const res = await h.routes.handle({ method: "POST", pathname: `/computer/sessions/${id}/resume`, userId: "u1", body: {} });
  assert.equal(res.status, 200); assert.equal(res.body.session.state, "running");
  assert.equal((await h.routes.handle({ method: "POST", pathname: `/computer/sessions/${id}/suspend`, userId: "u2", body: {} })).status, 404);
});

test("concurrent resume+suspend serialize: journal chain stays valid, one truthful outcome", async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-vm-race-"));
  const h = harness({ rootDir });
  const manager = h.service.manager;
  let releaseResume, releaseStop;
  const executor = {
    start: async () => ({}),
    resume: () => new Promise((r) => { releaseResume = r; }),
    stop: () => new Promise((r) => { releaseStop = r; }),
  };
  const lc = new VmLifecycle({ manager, executor, rootDir });
  const { session } = manager.request({ userId: "u1" });
  manager.transition(session.id, "running");
  manager.transition(session.id, "paused");

  const pResume = lc.resume(session.id); // unpause in flight (docker slow)
  const pSuspend = lc.suspend(session.id, "user"); // idle sweep / second tab races it
  await new Promise((r) => setImmediate(r));
  releaseResume();
  const resumed = await pResume;
  assert.equal(resumed.ok, true);
  await new Promise((r) => setImmediate(r));
  releaseStop();
  const suspended = await pSuspend;
  assert.equal(suspended.ok, true, "suspend runs after resume, on the running session");
  assert.equal(manager.get(session.id).state, "yielded");
  const journal = new UserJournal(rootDir, "u1");
  assert.equal(journal.read().corruptAt, null, "hash chain must survive concurrent lifecycle ops");
  assert.equal(deriveDurableState(rootDir, "u1").phase, "suspended");
  const again = await lc.ensure("u1"); // must not throw JOURNAL_CORRUPT
  assert.equal(typeof again.ok, "boolean");
});

test("two journal instances for one user cannot write duplicate seq", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-journal-race-"));
  const a = new UserJournal(root, "u1");
  const b = new UserJournal(root, "u1");
  a.append("lifecycle.intent", { action: "unpause" });
  b.append("lifecycle.intent", { action: "suspend" }); // b's cached head is stale
  a.append("lifecycle.outcome", { action: "unpause", phase: "running" });
  const read = new UserJournal(root, "u1").read();
  assert.equal(read.corruptAt, null);
  assert.deepEqual(read.records.map((r) => r.seq), [1, 2, 3]);
});

test("ensure during snapshotting waits for suspend, then resumes (never ok/already on a dying container)", async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-vm-ensure-snap-"));
  const h = harness({ rootDir });
  const manager = h.service.manager;
  let releaseStop;
  const executor = {
    start: async () => ({}),
    resume: async () => {},
    stop: () => new Promise((r) => { releaseStop = r; }),
  };
  const lc = new VmLifecycle({ manager, executor, rootDir });
  const { session } = manager.request({ userId: "u1" });
  manager.transition(session.id, "running");

  const pSuspend = lc.suspend(session.id, "idle"); // container stop in flight
  await new Promise((r) => setImmediate(r));
  assert.equal(manager.get(session.id).state, "snapshotting");
  let ensureSettled = false;
  const pEnsure = lc.ensure("u1").then((r) => { ensureSettled = true; return r; });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(ensureSettled, false, "ensure must not report ready while suspend is stopping the container");
  releaseStop();
  assert.equal((await pSuspend).session.state, "yielded");
  const ensured = await pEnsure;
  assert.equal(ensured.ok, true);
  assert.equal(ensured.session.state, "running", "ensure after suspend recreates on the same workspace");
  assert.equal(new UserJournal(rootDir, "u1").read().corruptAt, null);
});

test("routes pause is serialized+journaled: pause during suspend cannot wedge the session", async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-vm-pause-race-"));
  const h = harness({ rootDir });
  const manager = h.service.manager;
  let releaseStop;
  const calls = [];
  const executor = {
    live: new Map(), egress: { policy: "none", allowlist: [] }, quotaLimit: 1e9,
    quota: () => ({ bytes: 0, limitBytes: 1e9, over: false, complete: true }),
    workspaceDir: () => rootDir, inspect: async () => ({}),
    start: async () => ({}), resume: async () => { calls.push("unpause"); },
    pause: async () => { calls.push("pause"); },
    stop: () => new Promise((r) => { releaseStop = r; }),
  };
  const lc = new VmLifecycle({ manager, executor, rootDir });
  const routes = createComputerRoutes({ service: h.service, executor, lifecycle: lc });
  const { session } = manager.request({ userId: "u1" });
  manager.transition(session.id, "running");

  const pSuspend = lc.suspend(session.id, "idle");
  await new Promise((r) => setImmediate(r));
  assert.equal(manager.get(session.id).state, "snapshotting");
  const pPause = routes.handle({ method: "POST", pathname: `/computer/sessions/${session.id}/pause`, userId: "u1", body: {} });
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(calls, [], "executor.pause must not run concurrently with suspend's stop");
  releaseStop();
  assert.equal((await pSuspend).ok, true, "suspend completes instead of throwing INVALID_TRANSITION");
  const paused = await pPause;
  assert.equal(paused.status, 409, "session yielded by suspend is not pausable");
  assert.deepEqual(calls, [], "no docker pause against a removed container");
  assert.equal(manager.get(session.id).state, "yielded");
  assert.equal(new UserJournal(rootDir, "u1").read().corruptAt, null);
  assert.equal(deriveDurableState(rootDir, "u1").phase, "suspended");
});

test("routes pause on running is journaled and idempotent; resume via lifecycle", async () => {
  const h = harness();
  const r1 = await h.routes.handle({ method: "POST", pathname: "/computer/ensure", userId: "u1", body: {} });
  const id = r1.body.session.id;
  const p1 = await h.routes.handle({ method: "POST", pathname: `/computer/sessions/${id}/pause`, userId: "u1", body: {} });
  assert.equal(p1.status, 200); assert.equal(p1.body.session.state, "paused");
  assert.equal(deriveDurableState(h.rootDir, "u1").phase, "paused", "pause outcome journaled, not a bare executor call");
  const p2 = await h.routes.handle({ method: "POST", pathname: `/computer/sessions/${id}/pause`, userId: "u1", body: {} });
  assert.equal(p2.status, 200, "second pause is idempotent, not a docker error");
  assert.equal(h.calls.filter((a) => a[0] === "pause").length, 1);
  const res = await h.routes.handle({ method: "POST", pathname: `/computer/sessions/${id}/resume`, userId: "u1", body: {} });
  assert.equal(res.status, 200); assert.equal(res.body.session.state, "running");
  assert.equal(deriveDurableState(h.rootDir, "u1").phase, "running");
});

test("checkpoint failure after container start does not orphan it or start a second writer", async () => {
  const h = harness();
  // Sabotage only the checkpoint store: state/checkpoints is a regular
  // file, so writeUserCheckpoint throws AFTER docker run succeeded.
  const stateDir = userStateDir(h.rootDir, "u1");
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, "checkpoints"), "not a directory");
  const r = await h.lifecycle.ensure("u1");
  assert.equal(r.ok, true, "container is running; a checkpoint write failure must not report start failure");
  assert.equal(r.session.state, "running");
  assert.equal(r.recordingDegraded, true, "the lost checkpoint is surfaced, never silent");
  assert.ok(r.checkpointError, "checkpoint error is named");
  assert.equal(h.containers.size, 1);
  assert.equal(deriveDurableState(h.rootDir, "u1").phase, "running", "durable phase must not claim absent for a live container");
  const again = await h.lifecycle.ensure("u1");
  assert.equal(again.ok, true);
  assert.equal(again.already, true);
  assert.equal(h.containers.size, 1, "no second container on the same workspace");
});

test("outcome journal failure after pause effect does not misreport or wedge the session", async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-vm-outcome-fail-"));
  const h = harness({ rootDir });
  const manager = h.service.manager;
  const journalFile = path.join(userStateDir(rootDir, "u1"), "journal.ndjson");
  const executor = {
    start: async () => ({}), resume: async () => {}, stop: async () => {},
    // The docker pause lands, then the outcome append hits a corrupt
    // journal (disk damage mid-op): effect is real, recording is lost.
    pause: async () => { fs.appendFileSync(journalFile, "garbage\n"); },
  };
  const lc = new VmLifecycle({ manager, executor, rootDir });
  const { session } = manager.request({ userId: "u1" });
  manager.transition(session.id, "running");
  const r = await lc.pause(session.id);
  assert.equal(r.ok, true, "pause effect landed; outcome-append failure must not reject/misreport");
  assert.equal(r.session.state, "paused");
  assert.equal(r.recordingDegraded, true, "lost outcome record is surfaced");
  assert.equal(manager.get(session.id).state, "paused");
  const again = await lc.pause(session.id);
  assert.equal(again.ok, true);
  assert.equal(again.already, true, "retry is idempotent, not wedged");
});

test("routes DELETE during ensure start is serialized: no orphaned container, no false stopped", async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-vm-delete-start-"));
  const h = harness({ rootDir });
  const containers = new Set();
  const calls = [];
  let releaseStart;
  const executor = {
    live: new Map(), egress: { policy: "none", allowlist: [] }, quotaLimit: 1e9,
    quota: () => ({ bytes: 0, limitBytes: 1e9, over: false, complete: true }),
    workspaceDir: () => rootDir, inspect: async () => ({}),
    start: (s) => new Promise((r) => { releaseStart = () => { containers.add(s.id); calls.push("start"); r({}); }; }),
    resume: async () => {}, pause: async () => {},
    stop: async (s) => { calls.push("stop"); containers.delete(s.id); },
  };
  const lc = new VmLifecycle({ manager: h.service.manager, executor, rootDir });
  const routes = createComputerRoutes({ service: h.service, executor, lifecycle: lc });

  const pEnsure = lc.ensure("u1"); // container start in flight (docker slow)
  await new Promise((r) => setImmediate(r));
  const session = [...h.service.manager.sessions.values()][0];
  assert.equal(session.state, "starting");
  let deleteSettled = false;
  const pDelete = routes.handle({ method: "DELETE", pathname: `/computer/sessions/${session.id}`, userId: "u1" })
    .then((r) => { deleteSettled = true; return r; });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(deleteSettled, false, "DELETE must wait for the in-flight start, not stop/transition under it");
  assert.deepEqual(calls, [], "executor.stop must not run before the container it stops exists");
  releaseStart();
  const ensured = await pEnsure;
  assert.equal(ensured.ok, true);
  assert.equal(ensured.session.state, "running", "start reports truthfully before DELETE lands");
  const deleted = await pDelete;
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body.session.state, "stopped");
  assert.deepEqual(calls, ["start", "stop"]);
  assert.equal(containers.size, 0, "no orphaned running container behind a stopped session");
  assert.equal(new UserJournal(rootDir, "u1").read().corruptAt, null);
  assert.equal(deriveDurableState(rootDir, "u1").phase, "absent", "DELETE outcome journaled, durable phase not left claiming running");
});

test("routes DELETE during suspend is serialized: suspend cannot throw after its container is removed", async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-vm-delete-suspend-"));
  const h = harness({ rootDir });
  const manager = h.service.manager;
  let releaseStop, stopCalls = 0;
  const executor = {
    live: new Map(), egress: { policy: "none", allowlist: [] }, quotaLimit: 1e9,
    quota: () => ({ bytes: 0, limitBytes: 1e9, over: false, complete: true }),
    workspaceDir: () => rootDir, inspect: async () => ({}),
    start: async () => ({}), resume: async () => {}, pause: async () => {},
    stop: () => { stopCalls++; return stopCalls === 1 ? new Promise((r) => { releaseStop = r; }) : Promise.resolve(); },
  };
  const lc = new VmLifecycle({ manager, executor, rootDir });
  const routes = createComputerRoutes({ service: h.service, executor, lifecycle: lc });
  const { session } = manager.request({ userId: "u1" });
  manager.transition(session.id, "running");

  const pSuspend = lc.suspend(session.id, "idle"); // checkpointed, container stop in flight
  await new Promise((r) => setImmediate(r));
  assert.equal(manager.get(session.id).state, "snapshotting");
  let deleteSettled = false;
  const pDelete = routes.handle({ method: "DELETE", pathname: `/computer/sessions/${session.id}`, userId: "u1" })
    .then((r) => { deleteSettled = true; return r; });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(deleteSettled, false, "DELETE must queue behind the in-flight suspend");
  assert.equal(stopCalls, 1, "no second executor.stop racing suspend's stop");
  releaseStop();
  assert.equal((await pSuspend).ok, true, "suspend completes instead of throwing INVALID_TRANSITION");
  const deleted = await pDelete;
  assert.equal(deleted.status, 200);
  assert.equal(manager.get(session.id).state, "stopped");
  assert.equal(new UserJournal(rootDir, "u1").read().corruptAt, null);
  assert.equal(deriveDurableState(rootDir, "u1").phase, "absent");
});

test("routes DELETE is journaled and idempotent; ensure after DELETE starts fresh", async () => {
  const h = harness();
  const r1 = await h.routes.handle({ method: "POST", pathname: "/computer/ensure", userId: "u1", body: {} });
  const id = r1.body.session.id;
  const del = await h.routes.handle({ method: "DELETE", pathname: `/computer/sessions/${id}`, userId: "u1" });
  assert.equal(del.status, 200);
  assert.equal(del.body.session.state, "stopped");
  assert.equal(h.containers.size, 0);
  assert.equal(deriveDurableState(h.rootDir, "u1").phase, "absent", "durable phase must not claim running for a deleted session");
  const del2 = await h.routes.handle({ method: "DELETE", pathname: `/computer/sessions/${id}`, userId: "u1" });
  assert.equal(del2.status, 200, "second DELETE is idempotent");
  assert.equal((await h.routes.handle({ method: "DELETE", pathname: `/computer/sessions/${id}`, userId: "u2" })).status, 404);
  const again = await h.routes.handle({ method: "POST", pathname: "/computer/ensure", userId: "u1", body: {} });
  assert.equal(again.status, 200);
  assert.equal(again.body.session.state, "running");
  assert.notEqual(again.body.session.id, id);
  assert.equal(h.containers.size, 1);
});

function gatedExecutor(rootDir, over = {}) {
  const calls = [], starts = [], stops = [];
  const executor = {
    live: new Map(), egress: { policy: "none", allowlist: [] }, quotaLimit: 1e9,
    quota: () => ({ bytes: 0, limitBytes: 1e9, over: false, complete: true }),
    workspaceDir: () => rootDir, inspect: async () => ({}),
    start: (s) => { calls.push("start"); return new Promise((r) => starts.push(() => r({}))); },
    resume: async () => {}, pause: async () => {},
    stop: (s) => { calls.push("stop"); return new Promise((r) => stops.push(r)); },
    ...over,
  };
  return { executor, calls, starts, stops };
}
const tick = () => new Promise((r) => setImmediate(r));

test("POST /sessions admit vs ensure: one serialized+journaled start, no double writer", async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-vm-admit-ensure-"));
  const h = harness({ rootDir });
  const g = gatedExecutor(rootDir);
  const lc = new VmLifecycle({ manager: h.service.manager, executor: g.executor, rootDir });
  const routes = createComputerRoutes({ service: h.service, executor: g.executor, lifecycle: lc });

  const pPost = routes.handle({ method: "POST", pathname: "/computer/sessions", userId: "u1", body: {} });
  await tick();
  assert.equal(g.starts.length, 1, "admit start in flight");
  const pEnsure = routes.handle({ method: "POST", pathname: "/computer/ensure", userId: "u1", body: {} });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(g.starts.length, 1, "ensure must not start a second container for the starting session");
  g.starts.forEach((release) => release());
  const [post, ensure] = await Promise.all([pPost, pEnsure]);
  assert.equal(post.status, 201);
  assert.equal(post.body.session.state, "running");
  assert.equal(ensure.status, 200);
  assert.equal(ensure.body.session.state, "running");
  assert.equal(ensure.body.session.id, post.body.session.id);
  assert.equal(deriveDurableState(rootDir, "u1").phase, "running", "admit start is journaled, durable phase not absent/uncertain");
});

test("concurrent sweep() admits a starting session exactly once", async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-vm-sweep-admit-"));
  const h = harness({ rootDir });
  const g = gatedExecutor(rootDir);
  const lc = new VmLifecycle({ manager: h.service.manager, executor: g.executor, rootDir });
  const routes = createComputerRoutes({ service: h.service, executor: g.executor, lifecycle: lc });
  const { session } = h.service.manager.request({ userId: "u1" });
  assert.equal(session.state, "starting");

  const p1 = routes.sweep();
  await tick();
  const p2 = routes.sweep();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(g.starts.length, 1, "second sweep must queue behind / dedupe the in-flight admit");
  g.starts.forEach((release) => release());
  await Promise.all([p1, p2]);
  assert.equal(h.service.manager.get(session.id).state, "running");
  assert.equal(deriveDurableState(rootDir, "u1").phase, "running");
});

test("sweep expiry vs in-flight suspend: serialized, suspend cannot throw, phase journaled", async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-vm-sweep-expire-"));
  let t = 1_000_000;
  const h = harness({ rootDir, now: () => t });
  const manager = h.service.manager;
  const g = gatedExecutor(rootDir);
  const lc = new VmLifecycle({ manager, executor: g.executor, rootDir, now: () => t });
  const routes = createComputerRoutes({ service: h.service, executor: g.executor, lifecycle: lc });
  const { session } = manager.request({ userId: "u1" });
  manager.transition(session.id, "running");
  t += 21 * 60_000; // past manager idleMs: expiry candidate

  const pSuspend = lc.suspend(session.id, "user"); // snapshotting, stop in flight
  await tick();
  assert.equal(manager.get(session.id).state, "snapshotting");
  const pSweep = routes.sweep();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(manager.get(session.id).state, "snapshotting", "sweep must not expire/transition under an in-flight suspend");
  assert.equal(g.stops.length, 1, "no second executor.stop racing suspend's stop");
  g.stops.splice(0).forEach((release) => release()); // suspend stop lands
  const suspended = await pSuspend;
  assert.equal(suspended.ok, true, "suspend completes instead of throwing INVALID_TRANSITION");
  await pSweep;
  // Suspend reset the idle clock and freed the slot, so the queued
  // expiry recheck skips: yielded/suspended is the truthful end state.
  assert.equal(manager.get(session.id).state, "yielded");
  assert.equal(deriveDurableState(rootDir, "u1").phase, "suspended", "phase journaled, not stale uncertain from a dangling suspend intent");
});

test("sweep disk-quota stop vs suspend: serialized+journaled, phase not stale suspended", async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-vm-sweep-quota-"));
  const h = harness({ rootDir });
  const manager = h.service.manager;
  const g = gatedExecutor(rootDir, {
    quota: () => ({ bytes: 2e9, limitBytes: 1e9, over: true, complete: true }),
  });
  const lc = new VmLifecycle({ manager, executor: g.executor, rootDir });
  const routes = createComputerRoutes({ service: h.service, executor: g.executor, lifecycle: lc });
  const { session } = manager.request({ userId: "u1" });
  manager.transition(session.id, "running");

  const pSweep = routes.sweep(); // quota stop in flight, state still running
  await tick(); await tick();
  assert.equal(g.stops.length, 1, "quota stop in flight");
  const pSuspend = lc.suspend(session.id, "user");
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(manager.get(session.id).state, "running", "suspend must queue behind the quota stop, not snapshot under it");
  assert.equal(g.stops.length, 1, "no second executor.stop racing the quota stop");
  g.stops.splice(0).forEach((release) => release());
  await pSweep;
  const suspended = await pSuspend;
  assert.equal(suspended.ok, false, "session already quota-stopped; suspend reports honestly");
  assert.equal(manager.get(session.id).state, "stopped");
  assert.equal(deriveDurableState(rootDir, "u1").phase, "absent", "quota stop journaled, durable phase not stale suspended");
});

test("POST /sessions after restart stops the previous-life orphan before the fresh start", async () => {
  const h1 = harness();
  const a = await h1.lifecycle.ensure("u1");
  const orphan = `winkit-computer-${a.session.id}`;
  // New daemon life: same durable root + same docker containers, no
  // in-memory session. POST /sessions used to skip ensure's orphan
  // reconcile and start a SECOND writer beside the orphan.
  const h2 = harness({ rootDir: h1.rootDir, runImpl: fakeDocker(h1.containers, h1.calls) });
  const before = h1.calls.length;
  const r = await h2.routes.handle({ method: "POST", pathname: "/computer/sessions", userId: "u1", body: {} });
  assert.equal(r.status, 201);
  assert.equal(r.body.session.state, "running");
  assert.equal(h1.containers.size, 1, "exactly one container on the workspace");
  assert.ok(!h1.containers.has(orphan), "orphan stopped, not left running beside the fresh session");
  const after = h1.calls.slice(before);
  const stopAt = after.findIndex((args) => (args[0] === "stop" || args[0] === "rm") && args.includes(orphan));
  const runAt = after.findIndex((args) => args[0] === "run");
  assert.ok(stopAt !== -1 && runAt !== -1 && stopAt < runAt, "orphan stop lands before the fresh container starts");
  assert.equal(deriveDurableState(h1.rootDir, "u1").phase, "running");
  assert.equal(new UserJournal(h1.rootDir, "u1").read().corruptAt, null);
});

test("POST /sessions with unknown orphan state refuses UNCERTAIN and starts nothing", async () => {
  const h1 = harness();
  await h1.lifecycle.ensure("u1");
  const calls2 = [];
  const base = fakeDocker(h1.containers, calls2);
  const h2 = harness({ rootDir: h1.rootDir, runImpl: async (cmd, args) => {
    if (args[0] === "inspect") throw Object.assign(new Error("timeout"), { code: "DOCKER_UNCERTAIN" });
    return base(cmd, args);
  } });
  const r = await h2.routes.handle({ method: "POST", pathname: "/computer/sessions", userId: "u1", body: {} });
  assert.equal(r.status, 503);
  assert.equal(r.body.error, "UNCERTAIN");
  assert.equal(calls2.filter((args) => args[0] === "run").length, 0, "no second writer started on unknown orphan state");
  assert.equal(h1.containers.size, 1, "orphan untouched while its state is unknown");
  assert.equal(r.body.session.state, "starting", "session stays retryable (sweep/ensure re-drive admit), not wedged uncertain");
});

test("POST /sessions on a corrupt durable journal refuses JOURNAL_CORRUPT and starts nothing", async () => {
  const h = harness();
  const j = new UserJournal(h.rootDir, "u1");
  j.append("lifecycle.intent", { action: "start" });
  j.append("lifecycle.outcome", { action: "start", phase: "running" });
  const file = path.join(userStateDir(h.rootDir, "u1"), "journal.ndjson");
  const lines = fs.readFileSync(file, "utf8").trim().split("\n");
  const rec = JSON.parse(lines[0]); rec.action = "suspend"; lines[0] = JSON.stringify(rec);
  fs.writeFileSync(file, lines.join("\n") + "\n");
  const r = await h.routes.handle({ method: "POST", pathname: "/computer/sessions", userId: "u1", body: {} });
  assert.equal(r.status, 503);
  assert.equal(r.body.error, "JOURNAL_CORRUPT", "same coded refusal ensure gives, not a generic append failure");
  assert.equal(h.calls.filter((args) => args[0] === "run").length, 0, "never start on unverified durable state");
  assert.equal(r.body.session.state, "starting", "session stays retryable once the journal is repaired");
});

const uncertainErr = () => Object.assign(new Error("docker timeout"), { code: "DOCKER_UNCERTAIN" });

test("suspend DOCKER_UNCERTAIN parks uncertain (never restores running), ensure recovers to truth", async () => {
  const containers = new Map(), calls = [];
  const base = fakeDocker(containers, calls);
  let uncertainStop = false;
  const h = harness({ runImpl: async (cmd, args) => {
    if (args[0] === "stop" && uncertainStop) { containers.delete(args.at(-1)); throw uncertainErr(); }
    return base(cmd, args);
  } });
  const a = await h.lifecycle.ensure("u1");
  uncertainStop = true;
  const r = await h.lifecycle.suspend(a.session.id, "user");
  assert.equal(r.ok, false); assert.equal(r.code, "UNCERTAIN");
  assert.equal(h.service.manager.get(a.session.id).state, "uncertain", "stop may have landed; running would be a lie");
  assert.equal(deriveDurableState(h.rootDir, "u1").phase, "uncertain");
  uncertainStop = false;
  const recovered = await h.lifecycle.ensure("u1");
  assert.equal(recovered.ok, true, "later ensure reconciles uncertain against the real container");
  assert.equal(recovered.session.state, "running");
  assert.equal(containers.size, 1);
  assert.equal(deriveDurableState(h.rootDir, "u1").phase, "running");
});

test("pause DOCKER_UNCERTAIN parks uncertain (never claims running), ensure unpauses to truth", async () => {
  const containers = new Map(), calls = [];
  const base = fakeDocker(containers, calls);
  let uncertainPause = false;
  const h = harness({ runImpl: async (cmd, args) => {
    const out = await base(cmd, args);
    if (args[0] === "pause" && uncertainPause) throw uncertainErr();
    return out;
  } });
  const a = await h.lifecycle.ensure("u1");
  uncertainPause = true;
  const r = await h.lifecycle.pause(a.session.id);
  assert.equal(r.ok, false); assert.equal(r.code, "UNCERTAIN");
  assert.equal(h.service.manager.get(a.session.id).state, "uncertain", "pause may have landed; running would be a lie");
  assert.equal(deriveDurableState(h.rootDir, "u1").phase, "uncertain");
  uncertainPause = false;
  const recovered = await h.lifecycle.ensure("u1");
  assert.equal(recovered.ok, true);
  assert.equal(recovered.session.state, "running");
  assert.equal(containers.get(`winkit-computer-${a.session.id}`), "running");
  assert.equal(deriveDurableState(h.rootDir, "u1").phase, "running");
});

test("resume DOCKER_UNCERTAIN parks uncertain (never restores paused), ensure recovers evidenced running", async () => {
  const containers = new Map(), calls = [];
  const base = fakeDocker(containers, calls);
  let uncertainUnpause = false;
  const h = harness({ runImpl: async (cmd, args) => {
    const out = await base(cmd, args);
    if (args[0] === "unpause" && uncertainUnpause) throw uncertainErr();
    return out;
  } });
  const a = await h.lifecycle.ensure("u1");
  assert.equal((await h.lifecycle.pause(a.session.id)).session.state, "paused");
  uncertainUnpause = true;
  const r = await h.lifecycle.resume(a.session.id);
  assert.equal(r.ok, false); assert.equal(r.code, "UNCERTAIN");
  assert.equal(h.service.manager.get(a.session.id).state, "uncertain", "unpause may have landed; paused would be a lie");
  assert.equal(deriveDurableState(h.rootDir, "u1").phase, "uncertain");
  uncertainUnpause = false;
  const recovered = await h.lifecycle.ensure("u1");
  assert.equal(recovered.ok, true);
  assert.equal(recovered.session.state, "running");
  assert.equal(deriveDurableState(h.rootDir, "u1").phase, "running");
});

test("ensure already:true is evidenced: vanished container recreates instead of lying", async () => {
  const h = harness();
  const a = await h.lifecycle.ensure("u1");
  h.containers.delete(`winkit-computer-${a.session.id}`); // docker rm / crash outside lifecycle
  const r = await h.lifecycle.ensure("u1");
  assert.equal(r.ok, true);
  assert.notEqual(r.already, true, "no container existed, so already would be a lie");
  assert.equal(r.session.state, "running");
  assert.equal(h.containers.size, 1, "exactly one recreated container");
  assert.equal(mounts(h.calls).length, 2);
  assert.equal(deriveDurableState(h.rootDir, "u1").phase, "running");
});

test("ensure with unknown container evidence refuses UNCERTAIN, then recovers when evidence returns", async () => {
  const containers = new Map(), calls = [];
  const base = fakeDocker(containers, calls);
  let blindInspect = false;
  const h = harness({ runImpl: async (cmd, args) => {
    if (args[0] === "inspect" && blindInspect) throw uncertainErr();
    return base(cmd, args);
  } });
  const a = await h.lifecycle.ensure("u1");
  blindInspect = true;
  const r = await h.lifecycle.ensure("u1");
  assert.equal(r.ok, false); assert.equal(r.code, "UNCERTAIN");
  assert.equal(h.service.manager.get(a.session.id).state, "uncertain", "unknown evidence must not keep claiming running");
  assert.equal(deriveDurableState(h.rootDir, "u1").phase, "uncertain");
  blindInspect = false;
  const recovered = await h.lifecycle.ensure("u1");
  assert.equal(recovered.ok, true);
  assert.equal(recovered.already, true, "container evidenced running again");
  assert.equal(recovered.session.state, "running");
  assert.equal(deriveDurableState(h.rootDir, "u1").phase, "running");
});

test("resume of a paused session whose container vanished recreates, never claims running on nothing", async () => {
  const h = harness();
  const a = await h.lifecycle.ensure("u1");
  assert.equal((await h.lifecycle.pause(a.session.id)).session.state, "paused");
  h.containers.delete(`winkit-computer-${a.session.id}`);
  const r = await h.lifecycle.resume(a.session.id);
  assert.equal(r.ok, true);
  assert.equal(r.session.state, "running");
  assert.equal(h.containers.size, 1, "a real container backs the running claim");
  assert.equal(deriveDurableState(h.rootDir, "u1").phase, "running");
});

test("pause of a vanished container is honest absent, never paused on nothing", async () => {
  const h = harness();
  const a = await h.lifecycle.ensure("u1");
  h.containers.delete(`winkit-computer-${a.session.id}`);
  const r = await h.lifecycle.pause(a.session.id);
  assert.equal(r.ok, false);
  assert.equal(r.code, "CONTAINER_ABSENT");
  assert.equal(h.service.manager.get(a.session.id).state, "stopped");
  assert.equal(deriveDurableState(h.rootDir, "u1").phase, "absent");
});

test("stop DOCKER_UNCERTAIN parks uncertain (never keeps claiming running), ensure recovers", async () => {
  const containers = new Map(), calls = [];
  const base = fakeDocker(containers, calls);
  let uncertainStop = false;
  const h = harness({ runImpl: async (cmd, args) => {
    if (args[0] === "stop" && uncertainStop) { containers.delete(args.at(-1)); throw uncertainErr(); }
    return base(cmd, args);
  } });
  const a = await h.lifecycle.ensure("u1");
  uncertainStop = true;
  const r = await h.lifecycle.stop(a.session.id, "user");
  assert.equal(r.ok, false); assert.equal(r.code, "UNCERTAIN");
  assert.equal(h.service.manager.get(a.session.id).state, "uncertain", "stop may have landed; running would be a lie");
  assert.equal(deriveDurableState(h.rootDir, "u1").phase, "uncertain");
  uncertainStop = false;
  const recovered = await h.lifecycle.ensure("u1");
  assert.equal(recovered.ok, true);
  assert.equal(recovered.session.state, "running");
  assert.equal(containers.size, 1);
});
