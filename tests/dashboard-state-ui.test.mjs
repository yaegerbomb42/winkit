// Dashboard-state UI: the task stage consumes GET /dashboard/state (#934)
// — phase chips + truncation honesty, needs-you without approval payloads,
// routing reason verbatim or daemon note, receipt verdict/marks verbatim,
// context-plug meter with journal-source honesty.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/dashboardState.ts");
const strip = read("apps/winkit/src/components/DashboardStateStrip.tsx");
const ws = read("apps/winkit/src/components/Workspace.tsx");
for (const fn of ["normalizeDashboardState", "dashboardStatePath"])
  assert.ok(lib.includes(`export function ${fn}`), `helper ${fn} missing`);
assert.ok(lib.includes("no routing reason recorded"), "null reason never invented");
assert.ok(strip.includes("dashboardStatePath(isHosted())"), "hosted daemon route used");
assert.ok(strip.includes("aria-expanded"), "receipt expand is accessible");
assert.ok(strip.includes("Needs you"), "needs-you badges render");
assert.ok(ws.includes("<DashboardStateStrip"), "mounted in task stage");
for (const rel of ["src/lib/dashboardState.ts", "src/components/DashboardStateStrip.tsx", "src/components/Workspace.tsx", "tests/dashboard-state-ui.test.mjs"])
  assert.equal(read(`apps/winkit/${rel}`), read(`server/winkit/${rel}`), `mirror drift ${rel}`);
console.log("dashboard-state-ui: all assertions passed");
