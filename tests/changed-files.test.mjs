// Changed-files card: pinned summary from real Write/Edit/MultiEdit/
// NotebookEdit tool events; mirrors byte-identical.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/changedFiles.ts");
const log = read("apps/winkit/src/components/ActivityLog.tsx");
assert.ok(lib.includes("export function parseFileEdit"), "file-edit parser missing");
assert.ok(lib.includes("export function changedFilesSummary"), "summary helper missing");
assert.ok(log.includes("changedFiles"), "ActivityLog must wire the changed-files card");
assert.ok(log.includes("Changed files"), "changed-files card must be labelled");
for (const mirror of [
  "server/winkit/src/lib/changedFiles.ts",
  "server/winkit/src/lib/catalog.ts",
  "server/winkit/src/lib/trajectory.ts",
  "server/winkit/src/lib/agent.ts",
  "server/winkit/src/components/ActivityLog.tsx",
  "server/winkit/tests/changed-files.test.mjs",
]) {
  const apps = mirror.replace("server/winkit/", "apps/winkit/");
  assert.equal(read(mirror), read(apps), `${mirror} diverged from ${apps}`);
}
console.log("changed-files root checks ok");
