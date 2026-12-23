/* 1,000-step ledger + Mission Zero guards: every step 1-1000 mapped
   exactly once to DONE/PARTIAL/OWED/BLOCKED-JAMES, totals agree with the
   rows, and Mission Zero keeps its ten completion requirements with
   honest statuses. A ledger that drifts or inflates DONE fails here.
   Run: node tests/mission-zero-ledger.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const ledger = read("docs/1000-STEP-LEDGER.md");
const mission = read("docs/MISSION-ZERO.md");

const STATUSES = ["DONE", "PARTIAL", "OWED", "BLOCKED-JAMES"];
const rows = [...ledger.matchAll(/^\| (\d{3,4})(?:-(\d{3,4}))? \| (DONE|PARTIAL|OWED|BLOCKED-JAMES) \|/gm)];
assert.ok(rows.length >= 20, `ledger range rows found: ${rows.length}`);

const seen = new Array(1001).fill(0);
const counts = Object.fromEntries(STATUSES.map((s) => [s, 0]));
for (const [, lo, hi, status] of rows) {
  const a = Number(lo), b = hi ? Number(hi) : a;
  assert.ok(a >= 1 && b <= 1000 && a <= b, `range ${lo}-${hi} in bounds`);
  for (let i = a; i <= b; i++) seen[i]++;
  counts[status] += b - a + 1;
}
for (let i = 1; i <= 1000; i++) assert.equal(seen[i], 1, `step ${i} mapped exactly once`);
assert.equal(STATUSES.reduce((n, s) => n + counts[s], 0), 1000, "statuses sum to 1000");

for (const s of STATUSES) {
  assert.match(ledger, new RegExp(`\\| ${s} \\| ${counts[s]} \\|`), `totals table agrees for ${s}`);
}
assert.match(ledger, /\| TOTAL \| 1000 \|/, "totals table sums to 1000");
for (let stage = 1; stage <= 20; stage++) {
  assert.ok(ledger.includes(`## Stage ${String(stage).padStart(2, "0")}:`), `stage ${stage} present`);
}
/* Anti-inflation: discovery/alpha/PMF/revenue cannot be DONE before a
   stranger has used the product. */
assert.ok(counts.DONE <= 50, `DONE stays evidence-bound, got ${counts.DONE}`);
assert.ok(counts["BLOCKED-JAMES"] > 0, "James-gated steps stay explicit");

for (const req of [
  "Existing code and infrastructure audited",
  "Initial customer problem validated",
  "Product positioning established",
  "One complete execution workflow implemented",
  "Persistent state and checkpoints working",
  "Failure recovery demonstrated",
  "Completion independently verified",
  "Five real developers have tested it",
  "Feedback and usage data documented",
  "Next milestone justified by evidence",
]) assert.ok(mission.includes(req), `Mission Zero requirement present: ${req}`);
assert.match(mission, /BLOCKED-JAMES/, "Mission Zero names the James gate");
assert.match(mission, /never fake done/i, "Mission Zero keeps honesty rule");

console.log(`mission-zero-ledger ok: ${JSON.stringify(counts)}`);
