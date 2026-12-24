// Mini-skydive computer stage: watch (cursor/ripple, clicks not sent) ->
// dive in via existing /hitl/takeover -> hand back; latency chip is the
// measured daemon-check round-trip, input latency never claimed.
// Clean-room pattern; no copied code.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/screenStage.ts");
const lens = read("apps/winkit/src/components/LensPane.tsx");
for (const fn of ["stageMode", "latencyChip", "pointerPct", "pruneRipples"])
  assert.ok(lib.includes(`export function ${fn}`), `helper ${fn} missing`);
assert.ok(lib.includes("clicks aren't sent"), "watch honesty");
assert.ok(lib.includes("input latency not measured"), "latency honesty");
assert.ok(lens.includes("takeOverVm("), "dive-in uses existing takeover route");
assert.ok(lens.includes("Dive in — take control"), "dive-in affordance");
assert.ok(lens.includes("stageMode(") && lens.includes("latencyChip("), "stage model rendered");
assert.ok(lens.includes("#ffc43d"), "amber accent");
assert.ok(!/\bVM\b/.test(lib), "never VM wording in stage model");
for (const rel of ["src/lib/screenStage.ts", "src/components/LensPane.tsx", "tests/screen-stage.test.mjs"])
  assert.equal(read(`apps/winkit/${rel}`), read(`server/winkit/${rel}`), `mirror drift ${rel}`);
console.log("screen-stage: all assertions passed");
