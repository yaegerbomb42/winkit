// User-prompt actions: collapse/copy/reuse on sent prompts; mirrors identical.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/promptActions.ts");
const log = read("apps/winkit/src/components/ActivityLog.tsx");
const bar = read("apps/winkit/src/components/InputBar.tsx");
assert.ok(lib.includes("export function shouldCollapse"), "collapse decision missing");
assert.ok(lib.includes("export function parseReuseDetail"), "reuse validation missing");
assert.ok(log.includes("Reuse"), "user bubble must offer reuse");
assert.ok(log.includes("collapseLabel"), "toggle must name the real size");
assert.ok(bar.includes("addEventListener(REUSE_EVENT"), "composer must listen for reuse");
for (const mirror of [
  "server/winkit/src/lib/promptActions.ts",
  "server/winkit/src/components/ActivityLog.tsx",
  "server/winkit/src/components/InputBar.tsx",
  "server/winkit/tests/prompt-actions.test.mjs",
]) {
  const apps = mirror.replace("server/winkit/", "apps/winkit/");
  assert.equal(read(mirror), read(apps), `${mirror} diverged from ${apps}`);
}
console.log("prompt-actions root checks ok");
