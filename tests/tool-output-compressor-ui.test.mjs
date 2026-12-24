// Tool-output compressor UI: long tool/bash/file output renders head+tail
// with an honest suppressed count and one-click expand to the full text
// (view-only hiding, never claimed as token savings). Clean-room pattern
// (Devin/Claude Code collapse tool output); no copied code.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/toolOutput.ts");
const log = read("apps/winkit/src/components/ActivityLog.tsx");
for (const fn of ["compressToolOutput", "collapseRepeatedLines", "isCompressibleKind", "outputTotals"])
  assert.ok(lib.includes(`export function ${fn}`), `helper ${fn} missing`);
assert.ok(lib.includes("hidden in view"), "suppressed label is honest view-only");
assert.ok(log.includes("compressToolOutput("), "rows render the compressor model");
assert.ok(log.includes("outputTotals("), "step groups badge suppressed totals");
assert.ok(log.includes("aria-expanded"), "expand control is accessible");
for (const rel of ["src/lib/toolOutput.ts", "src/components/ActivityLog.tsx", "tests/tool-output-compressor-ui.test.mjs"])
  assert.equal(read(`apps/winkit/${rel}`), read(`server/winkit/${rel}`), `mirror drift ${rel}`);
console.log("tool-output-compressor-ui: all assertions passed");
