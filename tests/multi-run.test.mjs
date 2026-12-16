import test from "node:test";
import assert from "node:assert/strict";
import { daemon } from "./helpers.mjs";

const client = await import("../src/lib/daemon.ts");

const run = (runId, over = {}) => ({
  proc: null, runId, turnId: "turn-" + runId, startedAt: 1_700_000_000_000,
  detached: true, stopRequested: false,
  isolation: { kind: "workspace", cwd: "/workspace", label: "" },
  sessionId: null, providerKey: "pk-1", ...over,
});
const lane = (runId, cwd, over = {}) => run(runId, { isolation: { kind: "worktree", cwd, label: runId }, ...over });

test("registry: workspace run is exclusive in both directions (legacy semantics)", () => {
  const reg = new daemon.RunRegistry(3);
  assert.equal(reg.reserve(run("a")).ok, true);
  assert.equal(reg.reserve(run("b")).code, "workspace-busy");
  assert.equal(reg.reserve(lane("c", "/workspace/.winkit/swarm/r/c")).code, "workspace-busy");
  reg.release("a");
  assert.equal(reg.reserve(lane("c", "/workspace/.winkit/swarm/r/c")).ok, true);
  assert.equal(reg.reserve(run("d")).code, "workspace-busy");
  assert.equal(reg.primary().runId, "c");
});

test("registry: worktree lanes run concurrently up to the cap, distinct cwds only", () => {
  const reg = new daemon.RunRegistry(3);
  assert.equal(reg.reserve(lane("l1", "/workspace/.winkit/swarm/r/l1")).ok, true);
  assert.equal(reg.reserve(lane("l2", "/workspace/.winkit/swarm/r/l2")).ok, true);
  assert.equal(reg.reserve(lane("l3", "/workspace/.winkit/swarm/r/l1")).code, "cwd-conflict");
  assert.equal(reg.reserve(lane("l3", "/workspace/.winkit/swarm/r/l3")).ok, true);
  assert.equal(reg.reserve(lane("l4", "/workspace/.winkit/swarm/r/l4")).code, "concurrency-cap");
  assert.equal(reg.size, 3);
  reg.release("l2");
  assert.equal(reg.reserve(lane("l4", "/workspace/.winkit/swarm/r/l4")).ok, true);
  assert.deepEqual(reg.list().map((r) => r.runId), ["l1", "l3", "l4"]);
});

test("registry: reservation is synchronous — back-to-back reserves cannot both win the last slot", () => {
  const reg = new daemon.RunRegistry(1);
  const results = [lane("x", "/workspace/.winkit/swarm/r/x"), lane("y", "/workspace/.winkit/swarm/r/y")].map((r) => reg.reserve(r));
  assert.deepEqual(results.map((r) => r.ok), [true, false]);
});

test("registry: provider and session conflicts reject concurrent starts", () => {
  const reg = new daemon.RunRegistry(3);
  reg.reserve(lane("l1", "/workspace/.winkit/swarm/r/l1", { sessionId: "s1" }));
  assert.equal(reg.reserve(lane("l2", "/workspace/.winkit/swarm/r/l2", { providerKey: "pk-2" })).code, "provider-conflict");
  assert.equal(reg.reserve(lane("l2", "/workspace/.winkit/swarm/r/l2", { sessionId: "s1" })).code, "session-conflict");
  assert.equal(reg.reserve(lane("l2", "/workspace/.winkit/swarm/r/l2", { sessionId: "s2" })).ok, true);
});

test("concurrency cap normalization: default 3, clamped 1..8", () => {
  assert.equal(daemon.normalizeRunConcurrency(undefined), 3);
  assert.equal(daemon.normalizeRunConcurrency("x"), 3);
  assert.equal(daemon.normalizeRunConcurrency(0), 3);
  assert.equal(daemon.normalizeRunConcurrency(1), 1);
  assert.equal(daemon.normalizeRunConcurrency(99), 8);
  assert.equal(daemon.runConcurrencyCap({ WINKIT_MAX_CONCURRENT_RUNS: "5" }), 5);
  assert.equal(daemon.runConcurrencyCap({}), 3);
});

test("isolation normalization: worktree cwd validated, everything else is workspace scope", () => {
  assert.deepEqual(daemon.normalizeRunIsolation({}), { kind: "workspace", cwd: "/workspace", label: "" });
  assert.deepEqual(
    daemon.normalizeRunIsolation({ isolation: { kind: "worktree", cwd: "/workspace/.winkit/swarm/r/l1/", label: "lane 1" } }),
    { kind: "worktree", cwd: "/workspace/.winkit/swarm/r/l1", label: "lane 1" },
  );
  for (const cwd of ["/workspace", "/workspace/../etc", "/etc/passwd", "/workspace/a/../../b", "relative/path", "/workspace/a b/c"]) {
    assert.equal(daemon.normalizeRunIsolation({ isolation: { kind: "worktree", cwd } }).kind, "workspace", cwd);
  }
});

test("daemonRunState: legacy fields preserved, full run list added", () => {
  const w = { id: "default", run: null };
  assert.deepEqual(daemon.daemonRunState(w), {
    running: false, activeRunId: null, runCount: 0, runs: [], maxConcurrentRuns: 3,
  });
  const reg = daemon.runRegistryFor(w);
  reg.reserve(lane("l1", "/workspace/.winkit/swarm/r/l1"));
  reg.reserve(lane("l2", "/workspace/.winkit/swarm/r/l2"));
  w.run = reg.primary();
  const st = daemon.daemonRunState(w);
  assert.equal(st.running, true);
  assert.equal(st.activeRunId, "l1");
  assert.equal(st.runCount, 2);
  assert.deepEqual(st.runs.map((r) => [r.runId, r.isolation, r.cwd]), [
    ["l1", "worktree", "/workspace/.winkit/swarm/r/l1"],
    ["l2", "worktree", "/workspace/.winkit/swarm/r/l2"],
  ]);
  assert.equal(st.runs[0].proc, undefined);
});

test("w.run mirror: legacy guards see 'some run active' until the last release", () => {
  const w = { id: "default", run: null };
  const reg = daemon.runRegistryFor(w);
  reg.reserve(lane("l1", "/workspace/.winkit/swarm/r/l1"));
  reg.reserve(lane("l2", "/workspace/.winkit/swarm/r/l2"));
  w.run = reg.primary();
  reg.release("l1");
  w.run = reg.primary();
  assert.equal(w.run.runId, "l2");
  reg.release("l2");
  w.run = reg.primary();
  assert.equal(w.run, null);
});

test("event attribution stamps runId without overwriting", () => {
  assert.deepEqual(daemon.attributeRunEvent({ type: "assistant" }, "r1"), { type: "assistant", runId: "r1" });
  assert.deepEqual(daemon.attributeRunEvent({ type: "winkit", runId: "keep" }, "r1"), { type: "winkit", runId: "keep" });
  assert.equal(daemon.attributeRunEvent(null, "r1"), null);
});

test("stop plan: per-run stop never pkills neighbours; stop-all may", () => {
  const w = { id: "default", run: null };
  const reg = daemon.runRegistryFor(w);
  reg.reserve(lane("l1", "/workspace/.winkit/swarm/r/l1"));
  reg.reserve(lane("l2", "/workspace/.winkit/swarm/r/l2"));
  const one = daemon.stopRunPlan(w, "l1");
  assert.deepEqual(one.targets.map((r) => r.runId), ["l1"]);
  assert.equal(one.pkill, false);
  const all = daemon.stopRunPlan(w, null);
  assert.equal(all.targets.length, 2);
  assert.equal(all.pkill, true);
  assert.deepEqual(daemon.stopRunPlan(w, "nope"), { targets: [], pkill: false });
});

test("nudges: injected for a sole run, held (not misdelivered) under concurrency", () => {
  const w = { id: "default", run: null, pendingNudges: [] };
  const reg = daemon.runRegistryFor(w);
  reg.reserve(lane("l1", "/workspace/.winkit/swarm/r/l1"));
  daemon.queueRunNudge(w, "l1", "course correct");
  assert.deepEqual(daemon.drainNudgesForGateway(w), ["course correct"]);
  reg.reserve(lane("l2", "/workspace/.winkit/swarm/r/l2"));
  daemon.queueRunNudge(w, "l1", "for l1 only");
  assert.deepEqual(daemon.drainNudgesForGateway(w), []);
  assert.deepEqual(w.pendingNudges, []);
});

test("per-run scoped state: detectors are independent, primary mirrors stay legacy", () => {
  const w = { id: "default", run: null, pendingNudges: [{ runId: "x", text: "keep" }] };
  const reg = daemon.runRegistryFor(w);
  const l1 = lane("l1", "/workspace/.winkit/swarm/r/l1");
  const l2 = lane("l2", "/workspace/.winkit/swarm/r/l2");
  reg.reserve(l1); reg.reserve(l2);
  const s1 = daemon.resetRunScopedState(w, l1);
  const s2 = daemon.resetRunScopedState(w, l2);
  assert.notEqual(s1.loopGuard, s2.loopGuard);
  assert.notEqual(s1.focusSupervisor, s2.focusSupervisor);
  assert.equal(w.loopGuard, s1.loopGuard); // primary mirror
  assert.deepEqual(w.pendingNudges, [{ runId: "x", text: "keep" }]); // neighbour start clears nothing
});

test("provider fingerprints: same config matches, different model/key differs, no raw key leaks", () => {
  const a = daemon.providerFingerprint({ translator: { protocol: "openai-chat", baseUrl: "https://api.groq.com", model: "m1", apiKey: "secret-a" } }, null);
  const b = daemon.providerFingerprint({ translator: { protocol: "openai-chat", baseUrl: "https://api.groq.com", model: "m1", apiKey: "secret-a" } }, null);
  const c = daemon.providerFingerprint({ translator: { protocol: "openai-chat", baseUrl: "https://api.groq.com", model: "m2", apiKey: "secret-a" } }, null);
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.ok(!a.includes("secret"));
  const k1 = daemon.providerRequestKey({ provider: { profileId: "p1", model: "m1" } }, null);
  const k2 = daemon.providerRequestKey({ provider: { profileId: "p1", model: "m1" } }, null);
  const k3 = daemon.providerRequestKey({ provider: { profileId: "p2", model: "m1" } }, null);
  assert.equal(k1, k2);
  assert.notEqual(k1, k3);
});

test("agent exec tail records per-run pid then execs claude unchanged", () => {
  const tail = daemon.agentExecTail("run-123", ["claude", "-p", "--verbose"]);
  assert.equal(tail[0], "sh");
  assert.match(tail[2], /\/run\/winkit\/runs/);
  assert.deepEqual(tail.slice(3), ["winkit-run", "run-123", "claude", "-p", "--verbose"]);
  assert.equal(daemon.runPidFile("run-123"), "/run/winkit/runs/run-123.pid");
  assert.equal(daemon.runPidFile("../../etc"), "/run/winkit/runs/etc.pid");
});

test("client: concurrent runs label only above one; worktree isolation shape", () => {
  assert.equal(client.concurrentRunsLabel(null), null);
  assert.equal(client.concurrentRunsLabel({ runCount: 1 }), null);
  assert.equal(client.concurrentRunsLabel({ runCount: 3 }), "3 runs");
  assert.deepEqual(client.worktreeIsolation("/workspace/.winkit/swarm/r/l1", "lane"), {
    kind: "worktree", cwd: "/workspace/.winkit/swarm/r/l1", label: "lane",
  });
});
