// BYOC choice UX + formless verb/plug meters (CEO1 urgent parallel).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lensLib = read("apps/winkit/src/lib/computerLens.ts");
const formless = read("apps/winkit/src/lib/formlessStatus.ts");
const lens = read("apps/winkit/src/components/LensPane.tsx");
const log = read("apps/winkit/src/components/ActivityLog.tsx");
const ctx = read("apps/winkit/src/components/ContextPanels.tsx");
for (const fn of ["computerChoices", "setupSteps"]) assert.ok(lensLib.includes(`export function ${fn}`), fn);
for (const fn of ["verbStatus", "plugMeters"]) assert.ok(formless.includes(`export function ${fn}`), fn);
assert.ok(lens.includes("Where should the agent work?"), "BYOC choice heading");
assert.ok(lensLib.includes("On this server") && lensLib.includes("On your computer"), "both choices");
assert.ok(lens.includes("Copy command — one click"), "one-command copy");
assert.ok(log.includes("verbStatus") && log.includes("FormlessStatus"), "verb line wired");
assert.ok(ctx.includes("plugMeters") && ctx.includes("Context plugs"), "plug meters wired");
assert.ok(/Start VM/.test(lens), "VM naming (James 2026-12-23)");
for (const rel of ["src/lib/computerLens.ts","src/lib/formlessStatus.ts","src/components/LensPane.tsx","src/components/ActivityLog.tsx","src/components/ContextPanels.tsx"])
  assert.equal(read(`apps/winkit/${rel}`), read(`server/winkit/${rel}`), `mirror ${rel}`);
console.log("byoc-formless: all assertions passed");
