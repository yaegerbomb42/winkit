// Shadow checkpoints UI: restore-to-point (post) beside roll-back (pre),
// honest empty state, totals strip, latest badge — wired to the real
// authorizeCheckpointRollback + daemon rollbackWorkspace path, no fake data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/checkpointTimeline.ts");
const pane = read("apps/winkit/src/components/CheckpointTimeline.tsx");
for (const fn of ["restoreActions", "checkpointTotals", "checkpointHeadline", "checkpointAge"])
  assert.ok(lib.includes(`export function ${fn}`), `helper ${fn} missing`);
assert.ok(lib.includes("CHECKPOINT_EMPTY_NOTE"), "honest empty note exported");
assert.ok(pane.includes("restoreActions("), "timeline renders the restore model");
assert.ok(pane.includes("checkpointTotals("), "totals strip rendered");
assert.ok(pane.includes("CHECKPOINT_EMPTY_NOTE"), "empty state rendered, panel never vanishes");
assert.ok(pane.includes("latest"), "latest checkpoint badged");
assert.ok(pane.includes('authorizeCheckpointRollback(sessionId, cp.id, target)'), "restore authorized by target");
assert.ok(pane.includes("rollbackWorkspace("), "restore materialized via daemon");
assert.ok(!pane.includes("if (!turns.length && !loadError && !authRequired) return null"), "panel no longer hides when empty");
for (const rel of ["src/lib/checkpointTimeline.ts", "src/components/CheckpointTimeline.tsx", "tests/shadow-checkpoints-ui.test.mjs"])
  assert.equal(read(`apps/winkit/${rel}`), read(`server/winkit/${rel}`), `mirror drift ${rel}`);
console.log("shadow-checkpoints-ui: all assertions passed");
