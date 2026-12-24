// Disclosure honesty: thinking size + slash no-match; mirrors identical.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/disclosureMeta.ts");
const log = read("apps/winkit/src/components/ActivityLog.tsx");
const bar = read("apps/winkit/src/components/InputBar.tsx");
assert.ok(lib.includes("export function thinkingMeta"), "thinkingMeta missing");
assert.ok(lib.includes("export function slashNoMatchLabel"), "slashNoMatchLabel missing");
assert.ok(log.includes("thinkingMeta(e.text)"), "ThinkingRow must derive meta");
assert.ok(bar.includes("slashNoMatchLabel(slashQuery, slashCmds.length)"), "no-match must derive from query+count");
for (const mirror of [
  "server/winkit/src/lib/disclosureMeta.ts",
  "server/winkit/src/components/ActivityLog.tsx",
  "server/winkit/src/components/InputBar.tsx",
  "server/winkit/tests/thinking-slash.test.mjs",
]) {
  const apps = mirror.replace("server/winkit/", "apps/winkit/");
  assert.equal(read(mirror), read(apps), `${mirror} diverged from ${apps}`);
}
console.log("thinking-slash root checks ok");
