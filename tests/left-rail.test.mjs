// Left rail: slim collapsible desktop session rail — real persisted
// recents only (honest empty state), wired shortcuts, mobile untouched.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/leftRail.ts");
const rail = read("apps/winkit/src/components/LeftRail.tsx");
const ws = read("apps/winkit/src/components/Workspace.tsx");
assert.ok(lib.includes("export function buildRailRecents"), "recents helper missing");
assert.ok(lib.includes("RAIL_KEY"), "persist key missing");
assert.ok(rail.includes("listSessions"), "rail must read real persisted sessions");
assert.ok(rail.includes("No sessions yet"), "honest empty state missing");
assert.ok(rail.includes("New task"), "new task action missing");
assert.ok(rail.includes("max-lg:hidden") || rail.includes("hidden lg:"), "rail must hide on mobile");
assert.ok(!/\bVM\b/.test(rail), "no VM copy in rail");
assert.ok(ws.includes("<LeftRail"), "Workspace does not mount the rail");
assert.ok(ws.includes("MOBILE_SURFACES"), "mobile bottom nav must stay");
for (const mirror of [
  "server/winkit/src/lib/leftRail.ts",
  "server/winkit/src/components/LeftRail.tsx",
  "server/winkit/src/components/Workspace.tsx",
]) {
  const apps = mirror.replace("server/winkit/", "apps/winkit/");
  assert.equal(read(mirror), read(apps), `${mirror} diverged from ${apps}`);
}
console.log("left-rail root checks ok");
