// Direct copy on assistant replies; mirrors identical.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/replyActions.ts");
const log = read("apps/winkit/src/components/ActivityLog.tsx");
assert.ok(lib.includes("export function copyableReply"), "copyableReply missing");
assert.ok(lib.includes("export function replyMeta"), "replyMeta missing");
assert.ok(log.includes("copyableReply(e.text)"), "AssistantRow must copy exact text");
assert.ok(log.includes('aria-label="Copy this reply"'), "copy button must be labelled");
for (const mirror of [
  "server/winkit/src/lib/replyActions.ts",
  "server/winkit/src/components/ActivityLog.tsx",
  "server/winkit/tests/reply-copy.test.mjs",
]) {
  const apps = mirror.replace("server/winkit/", "apps/winkit/");
  assert.equal(read(mirror), read(apps), `${mirror} diverged from ${apps}`);
}
console.log("reply-copy root checks ok");
