// Bulk expand/collapse visible tool steps; mirrors identical.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/stepFold.ts");
const log = read("apps/winkit/src/components/ActivityLog.tsx");
assert.ok(lib.includes("export function stepBlockCount"), "stepBlockCount missing");
assert.ok(lib.includes("export function stepFoldState"), "stepFoldState missing");
assert.ok(lib.includes("export function nextFoldSignal"), "nextFoldSignal missing");
assert.ok(log.includes("stepBlockCount(timelineRows)"), "count must derive from visible rows");
assert.ok(log.includes("aria-label={fold.ariaLabel}"), "bulk control must be labelled");
assert.ok(log.includes("foldSignal={foldSignal}"), "signal must reach Step");
for (const mirror of [
  "server/winkit/src/lib/stepFold.ts",
  "server/winkit/src/components/ActivityLog.tsx",
  "server/winkit/tests/step-fold.test.mjs",
]) {
  const apps = mirror.replace("server/winkit/", "apps/winkit/");
  assert.equal(read(mirror), read(apps), `${mirror} diverged from ${apps}`);
}
console.log("step-fold root checks ok");
