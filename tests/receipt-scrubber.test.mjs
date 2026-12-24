// Receipt scrubber: slider over the latest run's measured turns with
// cumulative tokens/cost/tools/errors; unpriced stays unknown, never $0.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/runReceipt.ts");
const card = read("apps/winkit/src/components/ActivityLog.tsx");
assert.ok(lib.includes("export function buildReceiptScrub"), "scrub helper missing");
assert.ok(lib.includes("cumCostUsd"), "cumulative cost missing");
assert.ok(card.includes("buildReceiptScrub"), "card does not consume scrub points");
assert.ok(card.includes('type="range"'), "scrub slider missing");
assert.ok(card.includes("back to end"), "return-to-end missing");
assert.ok(card.includes("unpriced so far"), "unpriced honesty missing");
assert.ok(!/\bVM\b/.test(card.slice(card.indexOf("Scrub through"), card.indexOf("Scrub through") + 3000)), "no VM copy in scrubber");
for (const mirror of ["server/winkit/src/lib/runReceipt.ts", "server/winkit/src/components/ActivityLog.tsx"]) {
  const apps = mirror.replace("server/winkit/", "apps/winkit/");
  assert.equal(read(mirror), read(apps), `${mirror} diverged from ${apps}`);
}
console.log("receipt-scrubber root checks ok");
