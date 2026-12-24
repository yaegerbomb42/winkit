// Trajectory search clear/Esc/error-count; mirrors identical.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/searchBar.ts");
const log = read("apps/winkit/src/components/ActivityLog.tsx");
assert.ok(lib.includes("export function trajectoryErrorCount"), "trajectoryErrorCount missing");
assert.ok(lib.includes("export function searchBarState"), "searchBarState missing");
assert.ok(log.includes("trajectoryErrorCount(entries)"), "error count must derive from entries");
assert.ok(log.includes('aria-label={bar.clearLabel}'), "clear button must be labelled");
assert.ok(log.includes('e.key === "Escape"'), "Esc must clear the query");
for (const mirror of [
  "server/winkit/src/lib/searchBar.ts",
  "server/winkit/src/components/ActivityLog.tsx",
  "server/winkit/tests/search-clear.test.mjs",
]) {
  const apps = mirror.replace("server/winkit/", "apps/winkit/");
  assert.equal(read(mirror), read(apps), `${mirror} diverged from ${apps}`);
}
console.log("search-clear root checks ok");
