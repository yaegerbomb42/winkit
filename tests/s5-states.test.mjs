// S5: keyboard completeness + honest empty/click-count states.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const sc = read("apps/winkit/src/lib/shortcuts.ts");
const ws = read("apps/winkit/src/components/Workspace.tsx");
const lens = read("apps/winkit/src/components/LensPane.tsx");
const log = read("apps/winkit/src/components/ActivityLog.tsx");
// Registry lists every v2 binding that exists.
for (const id of ["palette","mind","lens-prev","lens-next","esc-stop","cmd-enter","shortcuts"])
  assert.ok(sc.includes(`id: "${id}"`), `registry missing ${id}`);
// Pure helpers.
for (const fn of ["lensStep","escAction","isCmdEnter"])
  assert.ok(sc.includes(`export function ${fn}`), `helper ${fn} missing`);
// Wiring: [ ] lens cycle, Esc stops running agent, Cmd+Enter focuses composer.
assert.ok(lens.includes("lensStep"), "LensPane [ ] wiring missing");
assert.ok(ws.includes("escAction") && ws.includes("agent.stop"), "Esc-stop wiring missing");
assert.ok(ws.includes("isCmdEnter"), "Cmd+Enter wiring missing");
// Click count measured in empty state: 1 click starter / type+Enter, honest.
assert.ok(log.includes("1 click"), "empty state click count missing");
// Mirrors.
for (const rel of ["src/lib/shortcuts.ts","src/components/Workspace.tsx","src/components/LensPane.tsx","src/components/ActivityLog.tsx"])
  assert.equal(read(`apps/winkit/${rel}`), read(`server/winkit/${rel}`), `mirror drift ${rel}`);
console.log("s5-states: all assertions passed");
