// Occupancy scheduler + computer-use loop fixtures.
// Injected clock / snapshot / desktop only — no docker, no network.
import test from "node:test";
import assert from "node:assert/strict";
import { ComputerSessionManager } from "../daemon/computer/session-manager.mjs";
import { ComputerScheduler, percentile } from "../daemon/computer/scheduler.mjs";
import { runComputerLoop, classifyComputerRisk, createReplayLog } from "../daemon/tools/computer-loop.mjs";

const clock = (start = 1_000_000) => {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; }, set: (v) => { t = v; } };
};

function harness({ slots = 1, snapMs = 25, resumeMs = 40 } = {}) {
  const c = clock();
  const manager = new ComputerSessionManager({ slots, now: c.now, agingMs: 60_000 });
  const scheduler = new ComputerScheduler({
    manager, now: c.now,
    snapshot: async () => { c.advance(snapMs); return { snapshotId: `s-${c.now()}`, bytes: 10 }; },
    resume: async () => { c.advance(resumeMs); },
  });
  return { c, manager, scheduler };
}

test("percentile: p95 of queue samples", () => {
  assert.equal(percentile([], 95), null);
  assert.equal(percentile([10], 95), 10);
  assert.equal(percentile([1, 2, 3, 4, 100], 95), 100);
});

test("release: slot held only for computer ops; waits free capacity", async () => {
  const { c, manager, scheduler } = harness({ slots: 1 });
  assert.equal(scheduler.enroll({ taskId: "a", userId: "u1" }).ok, true);
  assert.equal((await scheduler.reserve("a", "llm")).code, "NOT_COMPUTER_OP");
  assert.equal((await scheduler.reserve("a", "verify")).code, "NOT_COMPUTER_OP");
  const held = await scheduler.reserve("a", "screenshot");
  assert.equal(held.ok, true);
  assert.equal(manager.stats().active, 1);
  c.advance(4_000);
  const rel = await scheduler.release("a", "llm");
  assert.equal(rel.ok, true);
  assert.equal(rel.snapshotMs, 25);
  assert.equal(manager.get(scheduler.view("a").sessionId).state, "yielded");
  assert.equal(manager.stats().active, 0, "yielded session does not hold a slot");
  c.advance(6_000); // LLM wait must not accrue occupancy
  const again = await scheduler.reserve("a", "act");
  assert.equal(again.ok, true);
  assert.equal(manager.stats().active, 1);
  c.advance(1_000);
  await scheduler.complete("a", { success: true });
  const m = scheduler.metrics();
  assert.equal(m.successes, 1);
  // holds 4s + 1s, plus 25ms snapshot + 40ms resume while the slot is held
  assert.equal(m.occupancySecPerSuccess, 5.065);
  assert.equal(m.snapshotOverheadMs.last, 25);
  assert.equal(m.resumeOverheadMs.last, 40);
});

test("fairness: yielded holder frees slot; aged free beats new paid on requeue", async () => {
  const { c, manager, scheduler } = harness({ slots: 1 });
  scheduler.enroll({ taskId: "holder", userId: "holder" });
  await scheduler.reserve("holder", "act");
  scheduler.enroll({ taskId: "free", userId: "free1", tier: "free" });
  assert.equal(scheduler.view("free").sessionState, "queued");
  await scheduler.release("holder", "api");
  assert.equal(scheduler.view("free").sessionState, "running", "waiter admitted when holder yields");
  await scheduler.reserve("free", "act");

  // holder re-reserves: queued behind free
  const queued = await scheduler.reserve("holder", "act");
  assert.equal(queued.code, "QUEUED");
  c.advance(7 * 60_000);
  scheduler.enroll({ taskId: "paid", userId: "paid1", tier: "paid" });
  assert.ok(
    manager.position(scheduler.view("holder").sessionId) < manager.position(scheduler.view("paid").sessionId),
    "aged waiter outranks newly arrived paid",
  );

  await scheduler.release("free", "user");
  const holderBack = await scheduler.reserve("holder", "act");
  assert.equal(holderBack.ok, true);
  assert.equal(scheduler.view("paid").sessionState, "queued");
  c.advance(2_000);
  await scheduler.complete("holder", { success: true });
  await scheduler.complete("free", { success: true });
  const m = scheduler.metrics();
  assert.ok(m.queueWaitP95Ms != null);
  assert.ok(m.queueWaits >= 1);
});

test("release refused wait reasons; snapshot failure keeps the slot", async () => {
  const c = clock();
  const manager = new ComputerSessionManager({ slots: 1, now: c.now });
  const scheduler = new ComputerScheduler({
    manager, now: c.now,
    snapshot: async () => { throw new Error("disk full"); },
  });
  scheduler.enroll({ taskId: "a", userId: "u1" });
  await scheduler.reserve("a", "act");
  assert.equal((await scheduler.release("a", "sleep")).code, "WAIT_REASON_INVALID");
  const fail = await scheduler.release("a", "llm");
  assert.equal(fail.code, "SNAPSHOT_FAILED");
  assert.equal(manager.stats().active, 1);
  assert.equal(scheduler.view("a").sessionState, "running");
});

const btn = (id, label, x = 0) => ({
  id, label, role: "button", bbox: { x, y: 0, width: 100, height: 40 }, visible: true, enabled: true,
});

function desktopFixture({ ambiguous = false, mutate = true, startHash = "h0" } = {}) {
  const state = {
    hash: startHash, url: "https://app.local/edit", value: "",
    elements: ambiguous
      ? [btn("1", "Save", 0), btn("2", "Save", 120)]
      : [btn("1", "Save", 0), btn("2", "Cancel", 120)],
    acts: [],
  };
  return {
    state,
    async screenshot() {
      return { hash: state.hash, screenshotHash: state.hash, url: state.url, value: state.value, elements: state.elements.map((e) => ({ ...e })) };
    },
    async after() {
      return { hash: state.hash, screenshotHash: state.hash, url: state.url, value: state.value, elements: state.elements.map((e) => ({ ...e })) };
    },
    async act(plan) {
      state.acts.push(plan);
      if (!mutate) return;
      state.hash = "h1";
      state.elements = [...state.elements, { id: "3", label: "Saved", role: "status", bbox: { x: 0, y: 50, width: 80, height: 20 } }];
    },
  };
}

test("ambiguity: two equal Save targets refuse to act", async () => {
  const desktop = desktopFixture({ ambiguous: true });
  const out = await runComputerLoop({
    steps: [{ target: { text: "Save", role: "button" }, action: "click", expect: { elementText: "Saved" } }],
    desktop,
  });
  assert.equal(out.ok, false);
  assert.equal(out.code, "AMBIGUOUS");
  assert.equal(desktop.state.acts.length, 0);
  assert.ok(out.replay.some((e) => e.phase === "ground" && e.verdict === "AMBIGUOUS"));
});

test("verify-diff: unchanged state fails; observed Saved passes", async () => {
  const stuck = desktopFixture({ mutate: false });
  const fail = await runComputerLoop({
    steps: [{ target: { text: "Save", role: "button" }, action: "click", expect: { elementText: "Saved" } }],
    desktop: stuck, maxRecoveries: 0,
  });
  assert.equal(fail.ok, false);
  assert.equal(fail.code, "VERIFY_FAILED");
  assert.equal(stuck.state.acts.length, 1);

  const live = desktopFixture({ mutate: true });
  const ok = await runComputerLoop({
    steps: [{ target: { text: "Save", role: "button" }, action: "click", expect: { elementText: "Saved" } }],
    desktop: live,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.code, "VERIFIED");
  assert.deepEqual(ok.replay.map((e) => e.phase), ["screenshot", "ground", "act", "verify"]);
});

test("takeover fixture: human control stops the loop and releases the slot", async () => {
  const { manager, scheduler } = harness({ slots: 1 });
  scheduler.enroll({ taskId: "t", userId: "u1" });
  const fixture = { active: false, takeover() { this.active = true; } };
  const desktop = desktopFixture();
  const origShot = desktop.screenshot.bind(desktop);
  desktop.screenshot = async () => {
    const shot = await origShot();
    fixture.takeover();
    return shot;
  };
  const out = await runComputerLoop({
    steps: [{ target: { text: "Save", role: "button" }, action: "click", expect: { elementText: "Saved" } }],
    desktop, scheduler, taskId: "t", takeover: fixture, replay: createReplayLog(),
  });
  assert.equal(out.ok, false);
  assert.equal(out.code, "HUMAN_CONTROL");
  assert.equal(desktop.state.acts.length, 0);
  assert.equal(manager.stats().active, 0, "takeover released occupancy");
  assert.ok(out.replay.some((e) => e.phase === "takeover"));
});

test("destructive/external gates require approval; recovery retries a miss", async () => {
  assert.equal(classifyComputerRisk({ kind: "delete", label: "Delete file" }).gated, true);
  assert.equal(classifyComputerRisk({ kind: "click", label: "Save" }).gated, false);
  assert.equal(classifyComputerRisk({ kind: "send", external: true }).reason, "external");

  const denied = desktopFixture();
  const blocked = await runComputerLoop({
    steps: [{ target: { text: "Save", role: "button" }, kind: "delete", action: "click", expect: { elementText: "Saved" } }],
    desktop: denied,
  });
  assert.equal(blocked.code, "APPROVAL_REQUIRED");
  assert.equal(denied.state.acts.length, 0);

  let n = 0;
  const flaky = desktopFixture({ mutate: false });
  flaky.act = async (plan) => {
    flaky.state.acts.push(plan);
    n++;
    if (n >= 2) {
      flaky.state.hash = "h1";
      flaky.state.elements = [...flaky.state.elements, { id: "3", label: "Saved", role: "status", bbox: { x: 0, y: 50, width: 80, height: 20 } }];
    }
  };
  const recovered = await runComputerLoop({
    steps: [{ target: { text: "Save", role: "button" }, action: "click", expect: { elementText: "Saved" } }],
    desktop: flaky, maxRecoveries: 2,
  });
  assert.equal(recovered.ok, true);
  assert.ok(recovered.replay.some((e) => e.phase === "recovery"));
});

test("loop + scheduler: occupancy released during verify wait", async () => {
  const { c, manager, scheduler } = harness({ slots: 1 });
  scheduler.enroll({ taskId: "t", userId: "u1" });
  const desktop = desktopFixture();
  const samples = [];
  const origAfter = desktop.after.bind(desktop);
  desktop.after = async () => {
    samples.push(manager.stats().active);
    c.advance(500);
    return origAfter();
  };
  const out = await runComputerLoop({
    steps: [{ target: { text: "Save", role: "button" }, action: "click", expect: { elementText: "Saved" } }],
    desktop, scheduler, taskId: "t",
  });
  assert.equal(out.ok, true);
  assert.deepEqual(samples, [0], "verify wait ran with slot released");
  await scheduler.complete("t", { success: true });
  assert.ok(scheduler.metrics().occupancySecPerSuccess >= 0);
});
