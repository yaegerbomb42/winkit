// Tool-output copy; mirrors identical.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/outputCopy.ts");
const log = read("apps/winkit/src/components/ActivityLog.tsx");
assert.ok(lib.includes("export function copyableOutput"), "copyableOutput missing");
assert.ok(lib.includes("export function outputCopyMeta"), "outputCopyMeta missing");
assert.ok(log.includes("copyableOutput(e.kind, e.text)"), "Row must copy exact output");
assert.ok(log.includes('aria-label="Copy this output"'), "copy button must be labelled");
for (const mirror of [
  "server/winkit/src/lib/outputCopy.ts",
  "server/winkit/src/components/ActivityLog.tsx",
  "server/winkit/tests/output-copy.test.mjs",
]) {
  const apps = mirror.replace("server/winkit/", "apps/winkit/");
  assert.equal(read(mirror), read(apps), `${mirror} diverged from ${apps}`);
}
console.log("output-copy root checks ok");
