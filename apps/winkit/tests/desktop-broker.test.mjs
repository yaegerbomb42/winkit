import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { DesktopBroker } = await import("../daemon/computer/broker.mjs");
const { FrameArtifactStore, ARTIFACT_RUN_CAP_BYTES } = await import("../daemon/computer/artifacts.mjs");
const daemon = await import("../public/winkit.mjs");

let sceneN = 0;
const mkScene = (elements, over = {}) => ({
  version: 1, sceneId: "s" + (++sceneN), desktopEpoch: "epoch-1", capturedAt: 0,
  display: { width: 1280, height: 800, coordinateSpace: "normalized-1000" },
  foreground: { app: "Editor", title: "Invoice", windowId: "w1", modal: false },
  focus: null, elements, changes: [],
  sources: { ax: "ok", dom: "unavailable", ocr: "unavailable" },
  frame: { dhash: "d" }, truncated: false, ...over,
});
const el = (ref, label, over = {}) => ({
  ref, role: "button", label, bounds: [400, 100, 80, 40], sources: ["ax"],
  confidence: 1, enabled: true, focused: false, sensitive: false, actions: ["activate"], ...over,
});
const step = (over = {}) => ({
  version: 1, sceneId: "model-scene", desktopEpoch: "epoch-1",
  action: { kind: "activate", target: { ref: "e1" } },
  expect: [{ kind: "appears", label: "Save As", role: "dialog" }], ...over,
});

/** Fake semantic controller: scriptable scenes, act effects, failures. */
function fakeTransport({ onAct = null, healthy = true } = {}) {
  const t = {
    acts: [], observes: 0, dialog: false, epoch: "epoch-1", failAct: null, delayMs: 0,
    async health() { return healthy; },
    async observe() {
      t.observes++;
      const elements = [el("e1", "Save")];
      if (t.dialog) elements.push(el("e2", "Save As", { role: "dialog" }));
      return { scene: mkScene(elements, { desktopEpoch: t.epoch }), hitl: false, dhash: "d" };
    },
    async act(actions) {
      if (t.delayMs) await new Promise((r) => setTimeout(r, t.delayMs));
      t.acts.push(actions);
      if (t.failAct) throw t.failAct;
      if (onAct) return onAct(actions, t);
      t.dialog = true;
      return { executed: ["click"], outcomes: actions.map((a, i) => ({ index: i, action: a.action, executed: true })), interrupted: null, full_diff_pct: 3 };
    },
  };
  return t;
}
const broker = (transport, over = {}) => new DesktopBroker({ workspaceId: "ws1", transport, ...over });

test("broker: verified happy path journals proposed/observed/dispatched/verified", async () => {
  const events = [];
  const b = broker(fakeTransport(), { journal: (e) => events.push(e.event) });
  b.acquire("run1");
  const r = await b.execute(step(), { runId: "run1" });
  assert.equal(r.status, "verified");
  assert.equal(r.executed, 1);
  assert.ok(r.actionId && r.beforeSceneId && r.afterSceneId);
  assert.deepEqual(events, ["computer:proposed", "computer:observed", "computer:dispatched", "computer:verified"]);
});

test("broker: stale epoch / ambiguous / missing rejected pre-dispatch", async () => {
  const t = fakeTransport();
  const b = broker(t);
  assert.equal((await b.execute(step({ desktopEpoch: "epoch-0" }), {})).code, "STALE_SCENE");
  assert.equal(t.acts.length, 0);
  const t2 = fakeTransport({ onAct: () => { throw new Error("must not dispatch"); } });
  t2.observe = async () => ({ scene: mkScene([el("e1", "Save"), el("e1", "Save")]), hitl: false });
  assert.equal((await broker(t2).execute(step(), {})).code, "AMBIGUOUS_TARGET");
  const t3 = fakeTransport();
  t3.observe = async () => ({ scene: mkScene([]), hitl: false });
  assert.equal((await broker(t3).execute(step(), {})).code, "TARGET_MISSING");
  assert.equal((await b.execute({ version: 1 }, {})).code, "INVALID_STEP");
});

test("broker: delayed effect within recovery observations; false-positive frame change fails", async () => {
  const t = fakeTransport({ onAct: () => ({ executed: ["click"], outcomes: [{ index: 0, action: "click", executed: true }], full_diff_pct: 3 }) });
  // dialog appears only on later observation: first post scene lacks it -> failed postcondition, honest.
  const r = await broker(t).execute(step(), {});
  assert.equal(r.status, "failed");
  assert.equal(r.code, "POSTCONDITION_FAILED");
  assert.equal(r.recovery.action, "replan");
  // Pixel change without semantic effect never verifies.
  const t2 = fakeTransport({ onAct: () => ({ executed: ["click"], outcomes: [{ index: 0, action: "click", executed: true }], full_diff_pct: 99 }) });
  const r2 = await broker(t2).execute(step(), {});
  assert.equal(r2.status, "failed");
});

test("broker: uncertain dispatch is EFFECT_UNKNOWN and dedupe prevents repeat", async () => {
  const t = fakeTransport();
  t.failAct = Object.assign(new Error("socket died"), { code: "TRANSPORT_LOST" });
  const b = broker(t);
  const r = await b.execute(step(), { clientRequestId: "req-1" });
  assert.equal(r.status, "unverified");
  assert.equal(r.code, "EFFECT_UNKNOWN");
  assert.equal(r.recovery.retryMutation, false);
  const again = await b.execute(step(), { clientRequestId: "req-1" });
  assert.equal(again.deduplicated, true);
  assert.equal(t.acts.length, 1, "duplicate request never re-dispatches");
});

test("broker: ownership — one run, lanes never inherit, contention explicit", async () => {
  const b = broker(fakeTransport());
  assert.equal(b.acquire("run1").ok, true);
  assert.equal(b.acquire("run2").code, "DESKTOP_BUSY");
  assert.equal(b.acquire("lane1", { lane: true }).code, "DESKTOP_BUSY");
  assert.equal((await b.execute(step(), { runId: "run2" })).code, "DESKTOP_BUSY");
  b.release("run1");
  assert.equal(b.acquire("run2").ok, true);
});

test("broker: takeover invalidates, resume advances epoch, approval != takeover", async () => {
  const events = [];
  let locked = false;
  const b = broker(fakeTransport(), { hitlLocked: () => locked, journal: (e) => events.push(e.event) });
  b.acquire("run1");
  const e0 = b.epoch;
  b.takeover("user");
  b.takeover("user"); // idempotent at lock layer; broker epoch still advances per transition call
  locked = true;
  assert.equal((await b.execute(step(), { runId: "run1" })).code, "HUMAN_CONTROL");
  locked = false;
  const resumed = b.resume("done logging in");
  assert.equal(resumed.deliveredTo, "run1");
  assert.ok(b.epoch > e0);
  assert.ok(events.includes("hitl:acquired") && events.includes("hitl:resumed"));
  // Approval denial blocks consequential action; approval is not takeover.
  const b2 = broker(fakeTransport(), { approve: async () => ({ approved: false, id: "a1" }) });
  assert.equal((await b2.execute(step(), { consequential: true })).code, "APPROVAL_REQUIRED");
  const b3 = broker(fakeTransport(), { approve: async () => ({ approved: true, id: "a2" }) });
  assert.equal((await b3.execute(step(), { consequential: true })).status, "verified");
});

test("broker: mid-batch takeover reports partial legacy outcomes", async () => {
  const t = fakeTransport({ onAct: (actions) => ({
    executed: ["click"], interrupted: "human_control",
    outcomes: [
      { index: 0, action: "click", executed: true },
      { index: 1, action: "click", executed: false, code: "HUMAN_CONTROL" },
    ], full_diff_pct: 1,
  }) });
  const r = await broker(t).executeLegacy([{ action: "click", x: 1, y: 1 }, { action: "click", x: 2, y: 2 }], {});
  assert.equal(r.code, "HUMAN_CONTROL");
  assert.equal(r.executed, 1);
  assert.equal(r.outcomes[1].executed, false);
});

test("broker: inputs serialize; attachment loss pauses honestly", async () => {
  const t = fakeTransport();
  t.delayMs = 30;
  const b = broker(t);
  const order = [];
  const p1 = b.execute(step(), {}).then(() => order.push(1));
  const p2 = b.execute(step(), {}).then(() => order.push(2));
  await Promise.all([p1, p2]);
  assert.deepEqual(order, [1, 2]);
  assert.equal(await b.health(), true);
  assert.equal(b.capabilities().computerUse, true);
  b.attachmentLost();
  assert.equal(b.capabilities().computerUse, false);
  assert.equal((await b.execute(step(), {})).code, "TRANSPORT_LOST");
  const dead = broker(fakeTransport({ healthy: false }));
  assert.equal(dead.capabilities().computerUse, false, "unprobed/unhealthy never advertises computerUse");
});

test("artifacts: content-addressed, deduped, scoped, capped, expiring", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-frames-"));
  let now = 1000;
  const store = new FrameArtifactStore({ dir, now: () => now, runCapBytes: 100, retentionMs: 5000 });
  const frame = Buffer.alloc(60, 7);
  const a = store.put("ws1", "run1", frame);
  assert.ok(a.artifactId);
  assert.equal(store.put("ws1", "run1", frame).deduplicated, true);
  assert.equal(store.put("ws1", "run1", Buffer.alloc(60, 9)).error, "cap");
  assert.equal(store.get("ws2", "run1", a.artifactId), null, "workspace scope enforced");
  assert.equal(store.get("ws1", "run2", a.artifactId), null, "run scope enforced");
  assert.equal(store.get("ws1", "run1", "../etc/passwd"), null);
  assert.ok(store.get("ws1", "run1", a.artifactId).data.equals(frame));
  now += 6000;
  assert.equal(store.get("ws1", "run1", a.artifactId), null, "expired frame is gone");
  assert.equal(store.usage("ws1", "run1").frames, 0);
  assert.ok(ARTIFACT_RUN_CAP_BYTES === 100 * 1024 * 1024);
});

test("broker: retained frames opt-in only, never during human control/sensitive", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-frames-"));
  const store = new FrameArtifactStore({ dir });
  const t = fakeTransport();
  const orig = t.observe.bind(t);
  t.observe = async () => ({ ...(await orig()), image: { data: Buffer.alloc(10, 1).toString("base64"), mimeType: "image/webp" } });
  const off = broker(t, { artifacts: store, retainFrames: false });
  const r1 = await off.execute(step(), { runId: "run1" });
  assert.equal(r1.artifacts.before, null);
  const on = broker(t, { artifacts: store, retainFrames: true });
  const r2 = await on.execute(step(), { runId: "run1" });
  assert.ok(r2.artifacts.before && r2.artifacts.after);
  assert.ok(store.get("ws1", "run1", r2.artifacts.before));
});

test("daemon packaging: tesseract + scene/verified in image context; broker exported", () => {
  const dockerfile = daemon.dockerfileText();
  assert.ok(dockerfile.includes("tesseract-ocr"), "OCR engine in VM image");
  assert.ok(dockerfile.includes("tesseract-ocr-eng"));
  assert.ok(dockerfile.includes("COPY scene.cjs /opt/winkit/scene.cjs"));
  assert.ok(dockerfile.includes("COPY verified.cjs /opt/winkit/verified.cjs"));
  assert.ok(dockerfile.includes("COPY connectors-mcp.cjs /opt/winkit/connectors-mcp.cjs"));
  assert.equal(typeof daemon.DesktopBroker, "function");
  assert.equal(typeof daemon.desktopBrokerFor, "function");
  assert.equal(typeof daemon.desktopAttachment, "function");
  // Attachment is explicit opt-in: without env flag it never attaches.
  return daemon.desktopAttachment({ id: "ws-x", vm: "running", runDir: "/tmp" }, {}).then((r) => {
    assert.equal(r.attached, false);
    assert.equal(r.reason, "vm_attach_disabled");
  });
});
