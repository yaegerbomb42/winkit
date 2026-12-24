// Copy-thinking + run thinking total; mirrors identical.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/thinkingActions.ts");
const log = read("apps/winkit/src/components/ActivityLog.tsx");
assert.ok(lib.includes("export function copyableThinking"), "copyableThinking missing");
assert.ok(lib.includes("export function thinkingTotal"), "thinkingTotal missing");
assert.ok(log.includes("copyableThinking(e.text)"), "ThinkingRow must copy exact text");
assert.ok(log.includes("thinkingTotal(entries)"), "PhaseRail must derive total from entries");
for (const mirror of [
  "server/winkit/src/lib/thinkingActions.ts",
  "server/winkit/src/components/ActivityLog.tsx",
  "server/winkit/tests/copy-thinking.test.mjs",
]) {
  const apps = mirror.replace("server/winkit/", "apps/winkit/");
  assert.equal(read(mirror), read(apps), `${mirror} diverged from ${apps}`);
}
console.log("copy-thinking root checks ok");
