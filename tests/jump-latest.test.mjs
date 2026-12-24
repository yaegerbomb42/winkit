// Jump-to-latest pill: honest new-entry count while scrolled up; mirrors identical.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/scrollPill.ts");
const log = read("apps/winkit/src/components/ActivityLog.tsx");
assert.ok(lib.includes("export function pillState"), "pill decision missing");
assert.ok(lib.includes("export function isNearBottom"), "shared threshold missing");
assert.ok(log.includes("pillState({ nearBottom, seenCount"), "pill must derive from real counts");
assert.ok(log.includes('aria-label="Jump to latest"'), "pill needs an accessible name");
for (const mirror of [
  "server/winkit/src/lib/scrollPill.ts",
  "server/winkit/src/components/ActivityLog.tsx",
  "server/winkit/tests/jump-latest.test.mjs",
]) {
  const apps = mirror.replace("server/winkit/", "apps/winkit/");
  assert.equal(read(mirror), read(apps), `${mirror} diverged from ${apps}`);
}
console.log("jump-latest root checks ok");
