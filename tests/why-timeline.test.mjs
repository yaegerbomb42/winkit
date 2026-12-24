// Why timeline: Mind drawer Why tab renders real /dashboard/state
// evidence only — UNCERTAIN stays amber, nothing invented, mirrors equal.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/whyTimeline.ts");
const drawer = read("apps/winkit/src/components/MindDrawer.tsx");
assert.ok(lib.includes("export function buildWhyEntries"), "why entries helper missing");
assert.ok(lib.includes("export function filterWhyEntries"), "why filter helper missing");
assert.ok(drawer.includes("dashboardStatePath"), "Why tab must fetch dashboard state");
assert.ok(drawer.includes("buildWhyEntries"), "Why tab must render why entries");
assert.ok(!drawer.includes("No why-file contract yet"), "stale honest-empty Why copy remains");
assert.ok(drawer.includes("No soul document"), "Soul honest-empty must stay");
assert.ok(!/\bVM\b/.test(drawer), "no VM copy in Mind drawer");
for (const mirror of [
  "server/winkit/src/lib/whyTimeline.ts",
  "server/winkit/src/components/MindDrawer.tsx",
  "server/winkit/tests/why-timeline.test.mjs",
]) {
  const apps = mirror.replace("server/winkit/", "apps/winkit/");
  assert.equal(read(mirror), read(apps), `${mirror} diverged from ${apps}`);
}
console.log("why-timeline root checks ok");
