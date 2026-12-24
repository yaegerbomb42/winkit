// Context budget visual: per-plug resident/budget rows in run-state strip.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/dashboardState.ts");
const strip = read("apps/winkit/src/components/DashboardStateStrip.tsx");
assert.ok(lib.includes("tokensRecorded"), "null journal tokens stay unrecorded");
assert.ok(strip.includes("Context budget"), "budget breakdown renders");
assert.ok(strip.includes("tokens unrecorded"), "honest unrecorded state");
for (const rel of ["src/lib/dashboardState.ts", "src/components/DashboardStateStrip.tsx", "tests/context-budget.test.mjs"])
  assert.equal(read(`apps/winkit/${rel}`), read(`server/winkit/${rel}`), `mirror drift ${rel}`);
console.log("context-budget: all assertions passed");
