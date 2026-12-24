// S3 right-pane real wiring: computer screen + controls, takeover banner,
// BYOC setup card, honest states. Contracts docs/workspace-contracts.md §1.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const pane = read("apps/winkit/src/components/LensPane.tsx");
const lib = read("apps/winkit/src/lib/computerLens.ts");
const daemon = read("apps/winkit/src/lib/daemon.ts");

// Pure honest-state derivation, never VM/fake.
for (const want of ["deriveComputerLens", "screenPath", "takeoverBanner", "setupCard", '"paused-by-human"', '"crashed"', '"starting"', '"off"'])
  assert.ok(lib.includes(want), `computerLens missing ${want}`);
assert.ok(!lib.includes('"VM"') && !pane.includes("VM is off") && !pane.includes("vm stage"), "VM wording must go");
// Screen only from validated daemon-relative novncPath.
assert.ok(lib.includes("novncPath"), "screen path validation missing");
assert.ok(pane.includes("<iframe") && pane.includes("Computer screen"), "noVNC iframe missing");
// Real controls via contract endpoints.
for (const want of ["/computer/ensure", "/computer/kill", "/pause", "/resume", "/computer/setup", "fetchComputerSetup", "computerAction"])
  assert.ok(daemon.includes(want) || pane.includes(want), `computer wiring missing ${want}`);
// Takeover banner + hand-back.
for (const want of ["You have control", "Hand back", "capture paused"])
  assert.ok(pane.includes(want) || lib.includes(want), `takeover banner missing ${want}`);
// BYOC card with copyable install command, rendered from setup contract.
for (const want of ["Your computer", "Copy command", "card.command"])
  assert.ok(pane.includes(want), `BYOC card missing ${want}`);
// Journal notes history visible, not just latest.
assert.ok(pane.includes("notes.map"), "lens journal history missing");
// Mirrors byte-identical.
for (const rel of ["src/lib/computerLens.ts", "src/lib/daemon.ts", "src/components/LensPane.tsx"]) {
  assert.equal(read(`apps/winkit/${rel}`), read(`server/winkit/${rel}`), `mirror drift ${rel}`);
}
console.log("s3-lenses: all assertions passed");
// S2 corrections: no VM banner, amber accent, phase rail empty state.
const vm = read("apps/winkit/src/components/VmScreen.tsx");
const top = read("apps/winkit/src/components/TopBar.tsx");
const css = read("apps/winkit/src/app/globals.css");
const log = read("apps/winkit/src/components/ActivityLog.tsx");
assert.ok(!vm.includes("Start Local VM") && vm.includes("Start local computer"), "VM banner remains");
assert.ok(!top.includes('"VM running"') && top.includes('"Computer running"'), "TopBar VM remains");
assert.ok(css.includes("--accent: 255 196 61") && !css.includes("94 234 212"), "teal accent remains");
assert.ok(log.includes("no run yet") && !log.includes("{has && <PhaseRail"), "phase rail empty state missing");
