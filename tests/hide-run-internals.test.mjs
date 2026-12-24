import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/runError.ts");
for (const fn of ["humanizeRunError", "isInternalEntry", "humanRoutingLine"]) assert.ok(lib.includes(`export function ${fn}`), fn);
assert.ok(lib.includes("error_during_execution"), "maps raw subtype");
assert.ok(lib.includes("The run stopped before finishing"), "plain title");
assert.ok(lib.includes("Retry"), "next step retry");
const log = read("apps/winkit/src/components/ActivityLog.tsx");
assert.ok(log.includes("humanizeRunError") && log.includes("isInternalEntry"), "log wired");
assert.ok(log.includes("Technical details"), "raw expandable");
assert.ok(log.includes("onRetry"), "retry wired");
const banner = read("apps/winkit/src/components/ErrorBanner.tsx");
assert.ok(banner.includes("<details"), "banner raw behind details");
for (const rel of ["src/lib/runError.ts", "src/components/ActivityLog.tsx", "src/components/ErrorBanner.tsx", "src/components/Workspace.tsx"])
  assert.equal(read(`apps/winkit/${rel}`), read(`server/winkit/${rel}`), `mirror ${rel}`);
console.log("hide-run-internals: all assertions passed");
// VM naming + honest starting + declutter
const lensLib = read("apps/winkit/src/lib/computerLens.ts");
assert.ok(lensLib.includes('"VM on"') && lensLib.includes('"VM starting"'), "VM naming");
const lensPane = read("apps/winkit/src/components/LensPane.tsx");
assert.ok(lensPane.includes("Start VM") && lensPane.includes("Desktop starting"), "VM start + starting until frames");
assert.ok(lensPane.includes("onLoad"), "frame load gate");
assert.ok(log.includes('getItem("winkit:audit-in-log") === "1"'), "audit declutter default off");
for (const rel of ["src/lib/computerLens.ts", "src/components/LensPane.tsx"])
  assert.equal(read(`apps/winkit/${rel}`), read(`server/winkit/${rel}`), `mirror ${rel}`);
