import test from "node:test";
import assert from "node:assert/strict";

// Declutter count slice: first paint shows the task, not the machinery.
// Mode/Autonomy/Reasoning/Verification, the checkpoints paragraph, the
// no-steps timeline bar, the 3-card Get-set-up, and dash telemetry stats
// all move behind one tap or disappear until they carry real data.
const f = await import("../src/lib/firstPaint.ts");

test("checkpoints: empty is a quiet line, real snapshots get the panel", () => {
  assert.equal(f.checkpointFirstPaint(0), "quiet-line");
  assert.equal(f.checkpointFirstPaint(1), "panel");
  assert.equal(f.checkpointFirstPaint(7), "panel");
});

test("telemetry stats only when the VM is on (no dash clutter)", () => {
  assert.equal(f.telemetryStatsVisible(false), false);
  assert.equal(f.telemetryStatsVisible(true), true);
});

test("timeline bar only when recorded steps exist", () => {
  assert.equal(f.timelineBarVisible(0), false);
  assert.equal(f.timelineBarVisible(1), true);
  assert.equal(f.timelineBarVisible(12), true);
});

test("get set up collapsed row names the next step only", () => {
  const items = [
    { id: "pair", label: "Pair your machine", status: "done" },
    { id: "provider", label: "Connect a model", status: "active" },
    { id: "first-task", label: "Run your first task", status: "todo" },
  ];
  assert.equal(f.nextSetupStep(items)?.id, "provider");
  assert.equal(f.nextSetupStep(items.map((i) => ({ ...i, status: "done" }))), null);
  assert.equal(f.nextSetupStep([]), null);
});

test("behavior summary is one honest line, never invented picks", () => {
  assert.equal(f.behaviorSummary({}), "Defaults");
  assert.equal(
    f.behaviorSummary({ mode: "Architect", autonomy: "Guided" }),
    "Architect · Guided",
  );
  assert.equal(
    f.behaviorSummary({ verification: "Strict", reasoning: "Deep", autonomy: "Guided", mode: "Spark" }),
    "Spark · Guided · Deep · Strict",
  );
});
