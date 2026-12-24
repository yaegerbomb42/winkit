// Loopback surface: TopBar chip/panel says where work runs (this machine
// via loopback daemon vs hosted vs paired machine) from real route/link/
// settings/state only — no fake probe, no invented latency, mirrors equal.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/loopback.ts");
const chip = read("apps/winkit/src/components/LoopbackChip.tsx");
const top = read("apps/winkit/src/components/TopBar.tsx");
const ws = read("apps/winkit/src/components/Workspace.tsx");
assert.ok(lib.includes("export function buildLoopbackView"), "loopback view helper missing");
assert.ok(chip.includes("buildLoopbackView"), "chip must render the pure view");
assert.ok(chip.includes("useComputeRoute"), "chip must read the real compute route");
assert.ok(top.includes("LoopbackChip"), "TopBar must mount the loopback chip");
assert.ok(ws.includes("lastRttMs"), "Workspace must pass the measured daemon-check rtt");
assert.ok(!/\bVM\b/.test(chip), "no VM copy in loopback chip");
assert.ok(!/fetch\(/.test(chip), "chip must not fake its own probe");
for (const mirror of [
  "server/winkit/src/lib/loopback.ts",
  "server/winkit/src/components/LoopbackChip.tsx",
  "server/winkit/src/components/TopBar.tsx",
  "server/winkit/src/components/Workspace.tsx",
  "server/winkit/tests/loopback.test.mjs",
]) {
  const apps = mirror.replace("server/winkit/", "apps/winkit/");
  assert.equal(read(mirror), read(apps), `${mirror} diverged from ${apps}`);
}
console.log("loopback root checks ok");
