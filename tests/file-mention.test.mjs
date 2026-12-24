// @file mention: composer picker over real daemon /workspace/files; mirrors identical.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/fileMention.ts");
const bar = read("apps/winkit/src/components/InputBar.tsx");
assert.ok(lib.includes("export function mentionAt"), "mention detector missing");
assert.ok(lib.includes("export function rankFiles"), "file ranking missing");
assert.ok(bar.includes("fetchWorkspaceFiles"), "picker must read real workspace files");
assert.ok(bar.includes("Mention a workspace file"), "picker must be labelled");
for (const mirror of [
  "server/winkit/src/lib/fileMention.ts",
  "server/winkit/src/components/InputBar.tsx",
  "server/winkit/tests/file-mention.test.mjs",
]) {
  const apps = mirror.replace("server/winkit/", "apps/winkit/");
  assert.equal(read(mirror), read(apps), `${mirror} diverged from ${apps}`);
}
console.log("file-mention root checks ok");
