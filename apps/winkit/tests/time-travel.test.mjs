import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  advanceStep,
  clampStep,
  deriveMarkers,
  diffRange,
  forkBadge,
  forkPayload,
  forkedSessionId,
  shapeDiff,
  shapeTimeline,
} from "../src/lib/timeTravel.ts";

const source = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const rawTimeline = {
  frames: [
    { stepIndex: 2, actionType: "edit", model: "m1", latencyMs: 1500, inputTokens: 100, outputTokens: 50, checkpointRef: "abc123", filesTouched: ["a.ts"], status: "ok" },
    { stepIndex: 1, actionType: "read", status: "error" },
    { stepIndex: 3, actionType: "bash", checkpointRef: "def456", status: "error" },
    null,
    "junk",
  ],
  stats: { totalInputTokens: 100 },
  lineage: { parentSessionId: "s0", forkedFromStep: 1, children: [{ sessionId: "s9", forkedFromStep: 2 }, { nope: true }] },
};

test("shapeTimeline sorts frames, tolerates junk, fills stats and lineage", () => {
  const t = shapeTimeline(rawTimeline);
  assert.deepEqual(t.frames.map((f) => f.stepIndex), [1, 2, 3]);
  assert.equal(t.frames[0].model, null);
  assert.deepEqual(t.frames[0].filesTouched, []);
  assert.equal(t.stats.totalInputTokens, 100);
  assert.equal(t.stats.totalOutputTokens, 50);
  assert.equal(t.stats.totalLatencyMs, 1500);
  assert.equal(t.stats.stepCount, 3);
  assert.equal(t.lineage.parentSessionId, "s0");
  assert.deepEqual(t.lineage.children, [{ sessionId: "s9", forkedFromStep: 2 }]);
  assert.deepEqual(shapeTimeline(null).frames, []);
  assert.deepEqual(shapeTimeline(undefined).lineage, { parentSessionId: null, forkedFromStep: null, children: [] });
});

test("clampStep bounds the scrubber position", () => {
  assert.equal(clampStep(-5, 10), 0);
  assert.equal(clampStep(99, 10), 9);
  assert.equal(clampStep(3.6, 10), 4);
  assert.equal(clampStep(3, 0), 0);
  assert.equal(clampStep(Number.NaN, 10), 0);
});

test("advanceStep plays forward and stops at the end", () => {
  assert.deepEqual(advanceStep(0, 3), { step: 1, done: false });
  assert.deepEqual(advanceStep(1, 3), { step: 2, done: true });
  assert.deepEqual(advanceStep(2, 3), { step: 2, done: true });
  assert.deepEqual(advanceStep(0, 1), { step: 0, done: true });
  assert.deepEqual(advanceStep(0, 0), { step: 0, done: true });
});

test("deriveMarkers marks errors over checkpoints, positioned by index", () => {
  const { frames } = shapeTimeline(rawTimeline);
  assert.deepEqual(deriveMarkers(frames), [
    { index: 0, kind: "error", leftPct: 0 },
    { index: 1, kind: "checkpoint", leftPct: 50 },
    { index: 2, kind: "error", leftPct: 100 },
  ]);
  assert.deepEqual(deriveMarkers([]), []);
});

test("diffRange diffs previous step into current", () => {
  const { frames } = shapeTimeline(rawTimeline);
  assert.deepEqual(diffRange(frames, 0), { from: 1, to: 1 });
  assert.deepEqual(diffRange(frames, 2), { from: 2, to: 3 });
  assert.deepEqual(diffRange(frames, 99), { from: 2, to: 3 });
  assert.equal(diffRange([], 0), null);
});

test("forkPayload carries only defined overrides", () => {
  const { frames } = shapeTimeline(rawTimeline);
  assert.deepEqual(forkPayload(frames[1]), { stepIndex: 2 });
  assert.deepEqual(forkPayload(frames[1], { newPrompt: " try again ", modelOverride: "", providerOverride: "groq" }), {
    stepIndex: 2,
    newPrompt: "try again",
    providerOverride: "groq",
  });
  assert.equal(forkedSessionId({ sessionId: "a" }), "a");
  assert.equal(forkedSessionId({ session: { id: "b" } }), "b");
  assert.equal(forkedSessionId({}), null);
  assert.equal(forkedSessionId(null), null);
});

test("shapeDiff and forkBadge tolerate missing fields", () => {
  const d = shapeDiff({ files: [{ path: "a.ts", status: "A", insertions: 3 }, { status: "M" }], unified: "@@ x" });
  assert.deepEqual(d.files, [{ path: "a.ts", status: "A", insertions: 3, deletions: null }]);
  assert.equal(d.unified, "@@ x");
  assert.deepEqual(shapeDiff(null), { files: [], unified: "" });
  assert.equal(forkBadge({}), null);
  assert.equal(forkBadge({ parentSessionId: "s0", forkedFromStep: 4 }), "forked · step 4");
  assert.equal(forkBadge({ parentSessionId: "s0" }), "forked");
});

test("bar is wired into PreviewPane and lineage into SessionHistory", () => {
  const preview = source("src/components/PreviewPane.tsx");
  assert.ok(preview.includes("<TimeTravelBar sessionId={sessionId} onOpenSession={onOpenSession} />"));
  const history = source("src/components/SessionHistory.tsx");
  assert.ok(history.includes("forkBadge("));
  const bar = source("src/components/TimeTravelBar.tsx");
  for (const needle of ["/api/timeline/", "/diff?from=", "/fork", "/export", "Fork from here"]) {
    assert.ok(bar.includes(needle), `TimeTravelBar missing ${needle}`);
  }
});
