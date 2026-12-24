// Plan checklist card: pinned latest-plan checklist from real TodoWrite /
// update_plan tool calls; mirrors byte-identical.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/planCard.ts");
const log = read("apps/winkit/src/components/ActivityLog.tsx");
assert.ok(lib.includes("export function parsePlanItems"), "plan parser missing");
assert.ok(lib.includes("export function latestPlan"), "latest-plan helper missing");
assert.ok(log.includes("planCard"), "ActivityLog must wire the plan card");
assert.ok(log.includes("Plan checklist"), "plan card must be labelled");
for (const mirror of [
  "server/winkit/src/lib/planCard.ts",
  "server/winkit/src/lib/catalog.ts",
  "server/winkit/src/lib/trajectory.ts",
  "server/winkit/src/lib/agent.ts",
  "server/winkit/src/components/ActivityLog.tsx",
  "server/winkit/tests/plan-card.test.mjs",
]) {
  const apps = mirror.replace("server/winkit/", "apps/winkit/");
  assert.equal(read(mirror), read(apps), `${mirror} diverged from ${apps}`);
}
console.log("plan-card root checks ok");
