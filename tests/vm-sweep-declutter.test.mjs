import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
// VM sweep: hosted/persistent surface copy says VM; user's own machine stays "computer"
const top = read("apps/winkit/src/components/TopBar.tsx");
for (const s of ["VM paused", "Building VM", "Starting VM"]) assert.ok(top.includes(s), s);
assert.ok(!/Computer paused|Building computer|Starting computer/.test(top), "banner computer copy gone");
const cursor = read("apps/winkit/src/lib/workspaceCursor.ts");
assert.ok(cursor.includes('{ id: "computer", label: "VM" }'), "mobile tab VM");
const ws = read("apps/winkit/src/components/Workspace.tsx");
for (const s of ["Start VM", "Stop VM", 'aria-label="VM lens"']) assert.ok(ws.includes(s), s);
assert.ok(!/Start computer|Stop computer|Computer lens/.test(ws), "workspace computer copy gone");
const lens = read("apps/winkit/src/components/LensPane.tsx");
assert.ok(lens.includes("VM is off") && lens.includes("the VM above"), "lens VM copy");
assert.ok(lens.includes("On this computer"), "own machine stays computer");
assert.ok(!/Computer is off|server computer/.test(lens), "lens server-computer copy gone");
const settings = read("apps/winkit/src/components/SettingsDrawer.tsx");
assert.ok(settings.includes('label: "VM"') && settings.includes("VM persistence") && settings.includes("Reset VM"), "settings VM");
const mode = read("apps/winkit/src/components/ComputeModeToggle.tsx");
assert.ok(mode.includes("Hosted VM") && mode.includes("Local computer"), "hosted VM, local computer");
// Declutter: Gauntlet bench pill/panel not mounted on first paint
const page = read("apps/winkit/src/app/page.tsx");
assert.ok(!page.includes("GauntletPanel"), "gauntlet unmounted");
// Install popup clears composer + mobile tabs
const banner = read("apps/winkit/src/components/MobileInstallBanner.tsx");
assert.ok(banner.includes("max-lg:bottom-40"), "install above composer/tabs");
// Mobile clipping guard
const css = read("apps/winkit/src/app/globals.css");
assert.ok(css.includes("overflow-x: clip"), "no h-overflow");
// mirrors
for (const rel of ["src/components/TopBar.tsx","src/lib/workspaceCursor.ts","src/components/Workspace.tsx","src/components/LensPane.tsx","src/components/SettingsDrawer.tsx","src/components/ComputeModeToggle.tsx","src/app/page.tsx","src/components/MobileInstallBanner.tsx","src/app/globals.css"])
  assert.equal(read(`apps/winkit/${rel}`), read(`server/winkit/${rel}`), `mirror ${rel}`);
console.log("vm-sweep-declutter: all assertions passed");
