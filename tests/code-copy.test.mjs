// Code-block copy; mirrors identical.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/codeBlock.ts");
const log = read("apps/winkit/src/components/ActivityLog.tsx");
assert.ok(lib.includes("export function copyableCode"), "copyableCode missing");
assert.ok(lib.includes("export function codeBlockMeta"), "codeBlockMeta missing");
assert.ok(log.includes("copyableCode(code)"), "CodeBlock must copy exact text");
assert.ok(log.includes('aria-label="Copy this code block"'), "copy button must be labelled");
for (const mirror of [
  "server/winkit/src/lib/codeBlock.ts",
  "server/winkit/src/components/ActivityLog.tsx",
  "server/winkit/tests/code-copy.test.mjs",
]) {
  const apps = mirror.replace("server/winkit/", "apps/winkit/");
  assert.equal(read(mirror), read(apps), `${mirror} diverged from ${apps}`);
}
console.log("code-copy root checks ok");
