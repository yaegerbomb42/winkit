/* Invite-only pilot plan guards: the plan must stay consistent with the
   shipped plan table, the monetization kill criteria, and the launch
   gates — a pilot doc that drifts from any of them sells seats we
   cannot legally or safely sell.
   Run: node tests/pilot-plan.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");

const pilot = read("docs/pilot-plan.md");
const plans = read("server/winkit/src/lib/plans.ts");
const mvp = read("docs/monetization-mvp.md");
const board = read("docs/CEO-BOARD.md");

/* Cohort + price come from the shipped plan table, not invented here:
   Always-On $19 in plans.ts must be the pilot's conversion price, and
   checkout must still be unwired (null) while the plan says no charging. */
const alwaysOn = plans.match(/id: "always-on"[\s\S]*?priceUsdMo: (\d+)/);
assert.ok(alwaysOn, "plans.ts always-on price found");
assert.ok(pilot.includes(`$${alwaysOn[1]}`), `pilot price matches plans.ts $${alwaysOn[1]}`);
assert.match(plans, /checkoutUrl: null/, "checkout still unwired");
assert.match(pilot, /no (one is )?charged|nobody is charged/i, "pilot states no charging during pilot");

/* Kill criteria are single-sourced from monetization-mvp.md §kill:
   every threshold there must appear verbatim-ish in the pilot plan so
   the day-90 decision cannot quietly move the goalposts. */
for (const criterion of ["3 of 10", "1 hour per seat per week", "40%", "60%"]) {
  assert.ok(mvp.includes(criterion), `mvp kill criterion present: ${criterion}`);
  assert.ok(pilot.includes(criterion), `pilot carries kill criterion: ${criterion}`);
}
assert.match(pilot, /day 90/i, "pilot names the day-90 decision");
assert.match(pilot, /10 (invite|seats|users)/i, "pilot cohort is 10");

/* Launch gates: pilot invites are blocked until each exists. These are
   the board/mvp blockers — P0 stranger gate, Paddle + legal entity,
   per-seat provisioning/isolation, and never the reclaimable Oracle
   Always Free box. */
for (const gate of [/P0/, /Paddle/, /legal entity/i, /isolation|one container per seat/i,
                    /Oracle Always Free/, /James/]) {
  assert.match(pilot, gate, `pilot gate: ${gate}`);
}
assert.match(board, /NO-GO for marketing/, "board launch gate still NO-GO");
assert.match(pilot, /NO-GO|blocked until/i, "pilot inherits the NO-GO gate");

/* Success metric is the company metric, and instrumentation names a
   source per metric — no metric without somewhere it is counted. */
assert.match(pilot, /second real task/i, "pilot metric: second real task");
assert.match(pilot, /≥6h|6h\+|6 hours/i, "pilot instruments long unattended runs");

/* Honest-claims guard, same banned set as growth assets. */
for (const banned of [/exactly-once/i, /\bbest\b/i, /\bfastest\b/i, /#1\b/, /unlimited/i,
                      /guaranteed/i]) {
  assert.ok(!banned.test(pilot), `pilot must not claim ${banned}`);
}
/* Estimates are labeled, per standing rule. */
assert.match(pilot, /estimate/i, "pilot labels estimates");

console.log("pilot-plan: ok");
