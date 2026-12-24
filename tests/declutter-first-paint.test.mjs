// Declutter count: first paint is the task, not the machinery — behavior
// controls, checkpoints paragraph, timeline bar, setup cards and dash
// telemetry move behind one tap or wait for real data. Mirrors equal.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/firstPaint.ts");
for (const fn of ["checkpointFirstPaint", "telemetryStatsVisible", "timelineBarVisible", "nextSetupStep", "behaviorSummary"]) {
  assert.ok(lib.includes(`export function ${fn}`), `${fn} helper missing`);
}
const ws = read("apps/winkit/src/components/Workspace.tsx");
assert.ok(ws.includes("Behavior &amp; models"), "behavior disclosure missing");
assert.ok(ws.includes("behaviorSummary(labelPicks)"), "behavior summary not wired");
const cp = read("apps/winkit/src/components/CheckpointTimeline.tsx");
assert.ok(cp.includes("checkpointFirstPaint(turns.length)"), "checkpoint quiet line not wired");
assert.ok(cp.includes("CHECKPOINT_EMPTY_NOTE"), "honest empty note must stay reachable");
const tt = read("apps/winkit/src/components/TimeTravelBar.tsx");
assert.ok(tt.includes("timelineBarVisible(frames.length)"), "timeline declutter not wired");
assert.ok(!tt.includes("Timeline unavailable"), "empty timeline card copy remains");
const oc = read("apps/winkit/src/components/OnboardingChecklist.tsx");
assert.ok(oc.includes("nextSetupStep(items)"), "setup next-step row not wired");
const tel = read("apps/winkit/src/components/Telemetry.tsx");
assert.ok(tel.includes("telemetryStatsVisible(on)"), "telemetry declutter not wired");
for (const mirror of [
  "server/winkit/src/lib/firstPaint.ts",
  "server/winkit/src/components/Workspace.tsx",
  "server/winkit/src/components/CheckpointTimeline.tsx",
  "server/winkit/src/components/TimeTravelBar.tsx",
  "server/winkit/src/components/OnboardingChecklist.tsx",
  "server/winkit/src/components/Telemetry.tsx",
  "server/winkit/tests/declutter-first-paint.test.mjs",
]) {
  const apps = mirror.replace("server/winkit/", "apps/winkit/");
  assert.equal(read(mirror), read(apps), `${mirror} diverged from ${apps}`);
}
console.log("declutter-first-paint root checks ok");
