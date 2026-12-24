// Two-computers selector (#919 contract): admin sees both computers
// selectable with selected vs active badged distinctly; non-admin single
// choice hides the selector; preference persists and resends as selected.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/computerLens.ts");
const pane = read("apps/winkit/src/components/LensPane.tsx");
const daemon = read("apps/winkit/src/lib/daemon.ts");
for (const fn of ["twoComputers", "parseComputerChoice", "loadComputerChoice", "saveComputerChoice", "computerSetupPath"])
  assert.ok(lib.includes(`export function ${fn}`), `helper ${fn} missing`);
assert.ok(lib.includes("bothAvailable"), "selector gated on bothAvailable");
assert.ok(pane.includes("twoComputers("), "LensPane renders the two-computers model");
assert.ok(pane.includes("Work runs here"), "active badged distinctly from selected");
assert.ok(pane.includes("Not online yet"), "fallback honesty badge");
assert.ok(pane.includes("choiceNote"), "daemon choiceNote rendered verbatim");
assert.ok(pane.includes("saveComputerChoice"), "pick persists the preference");
assert.ok(pane.includes("loadComputerChoice"), "poll resends the persisted preference");
assert.ok(daemon.includes("computerSetupPath(selected)"), "setup fetch carries selected");
const pub = read("server/winkit/public/winkit.mjs");
assert.ok(pub.includes("url.searchParams"), "GET query reaches the setup card");
for (const rel of ["src/lib/computerLens.ts", "src/lib/daemon.ts", "src/components/LensPane.tsx"])
  assert.equal(read(`apps/winkit/${rel}`), read(`server/winkit/${rel}`), `mirror drift ${rel}`);
console.log("two-computers: all assertions passed");
