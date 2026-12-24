import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Expand/collapse all tool steps at once (transcript fold pattern,
// clean-room): steps fold one-by-one today, so reading a long run means
// clicking every group. One bulk control in the search row, shown only
// when at least two step groups are actually visible, label carries the
// real visible count. Individual step toggles still win after a bulk fold.
const sf = await import("../src/lib/stepFold.ts");

test("stepBlockCount: counts only visible step blocks, audit rows excluded", () => {
  const rows = [
    { kind: "block", block: { kind: "entry" } },
    { kind: "block", block: { kind: "step" } },
    { kind: "audit", item: {} },
    { kind: "block", block: { kind: "step" } },
  ];
  assert.equal(sf.stepBlockCount(rows), 2);
  assert.equal(sf.stepBlockCount([]), 0);
});

test("stepFoldState: hidden below two steps, expand first with real count", () => {
  assert.equal(sf.stepFoldState({ stepCount: 0, signal: null }).show, false);
  assert.equal(sf.stepFoldState({ stepCount: 1, signal: null }).show, false);
  const s = sf.stepFoldState({ stepCount: 3, signal: null });
  assert.equal(s.show, true);
  assert.equal(s.nextOpen, true);
  assert.equal(s.label, "expand 3 steps");
  assert.equal(s.ariaLabel, "Expand all 3 tool steps");
});

test("stepFoldState: after a bulk expand the control offers collapse, and back", () => {
  const open = sf.stepFoldState({ stepCount: 2, signal: { open: true, nonce: 1 } });
  assert.equal(open.nextOpen, false);
  assert.equal(open.label, "collapse 2 steps");
  assert.equal(open.ariaLabel, "Collapse all 2 tool steps");
  const shut = sf.stepFoldState({ stepCount: 2, signal: { open: false, nonce: 2 } });
  assert.equal(shut.nextOpen, true);
  assert.equal(shut.label, "expand 2 steps");
});

test("nextFoldSignal: flips open and bumps nonce so repeat folds re-apply", () => {
  assert.deepEqual(sf.nextFoldSignal(null), { open: true, nonce: 1 });
  assert.deepEqual(sf.nextFoldSignal({ open: true, nonce: 1 }), { open: false, nonce: 2 });
  assert.deepEqual(sf.nextFoldSignal({ open: false, nonce: 2 }), { open: true, nonce: 3 });
});

test("wiring: bulk fold control + signal reaches every Step in ActivityLog", () => {
  const log = readFileSync(new URL("../src/components/ActivityLog.tsx", import.meta.url), "utf8");
  assert.ok(log.includes("stepBlockCount(timelineRows)"), "count must derive from visible rows");
  assert.ok(log.includes("stepFoldState("), "label must derive from stepFoldState");
  assert.ok(log.includes("aria-label={fold.ariaLabel}"), "bulk control must be labelled");
  assert.ok(log.includes("{fold.label}"), "bulk control must show the count label");
  assert.ok(log.includes("foldSignal={foldSignal}"), "signal must reach Step");
  assert.ok(log.includes("foldSignal?: StepFoldSignal | null"), "Step must accept the signal");
});
