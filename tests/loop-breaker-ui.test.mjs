// Loop-breaker UI: daemon journal events tool.loop_breaker_tripped /
// tool.loop_breaker (#932) render as an honest amber card in the trajectory
// (tool, verbatim failed count, short fingerprint, change-or-approve only
// when requiresApproval). Clean-room pattern; no copied code.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/loopBreaker.ts");
const log = read("apps/winkit/src/components/ActivityLog.tsx");
const agent = read("apps/winkit/src/lib/agent.ts");
for (const fn of ["parseLoopBreakerEvent", "loopBreakerFromDeniedText", "loopBreakerCard", "shouldHideInlineLoopBreaker"])
  assert.ok(lib.includes(`export function ${fn}`), `helper ${fn} missing`);
assert.ok(lib.includes("tool.loop_breaker_tripped"), "tripped event handled");
assert.ok(lib.includes("tool.loop_breaker"), "denied event handled");
assert.ok(agent.includes("parseLoopBreakerEvent("), "stream frames become entries");
assert.ok(agent.includes("loopBreakerFromDeniedText("), "denied result text attaches meta");
assert.ok(log.includes("loopBreakerCard("), "rows render the card model");
assert.ok(log.includes("LoopBreakerCard"), "distinct card component");
assert.ok(log.includes("#ffc43d"), "amber accent");
assert.ok(!/\bVM\b/.test(lib), "never VM wording in loop-breaker model");
for (const rel of ["src/lib/loopBreaker.ts", "src/lib/agent.ts", "src/components/ActivityLog.tsx", "tests/loop-breaker-ui.test.mjs"])
  assert.equal(read(`apps/winkit/${rel}`), read(`server/winkit/${rel}`), `mirror drift ${rel}`);
console.log("loop-breaker-ui: all assertions passed");
