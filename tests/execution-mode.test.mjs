// Execution-mode honesty (#629 P0): where a run executes and what must stay
// on is stated beside Start on first paint, never buried in the FAQ, and the
// selection is honored -- never silently switched.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const html = readFileSync(new URL("../landing/index.html", import.meta.url), "utf8");

// Selector sits between the task bar (Start) and run choices: first paint.
const bar = html.indexOf('id="bar-form"');
const sel = html.indexOf('id="exec-mode"');
const choices = html.indexOf('id="run-choices"');
assert.ok(bar > -1 && sel > bar && choices > sel, "exec-mode selector must follow Start bar, before run choices");
assert.ok(html.includes("Where should this run?"), "selector legend missing");

// Three explicit modes with exact consequences.
for (const want of [
  "<b>This Browser</b>", "closing the tab stops the run", "laptop sleep pauses it",
  "<b>Paired Daemon</b>", "You can close this tab; that machine must stay online and awake",
  "<b>Local Computer</b>", "Not a hosted VM",
  "Pair a daemon to keep work running with the tab closed",
]) assert.ok(html.includes(want), `missing honesty copy: ${want}`);

// Paired modes start disabled (unlock only with a real pairing) and the
// browser mode is the default: no cloud-continuity implication.
assert.ok(/value="browser" checked/.test(html), "browser must be default checked");
assert.ok(/value="daemon" disabled/.test(html), "daemon must start disabled");
assert.ok(/value="local" disabled/.test(html), "local must start disabled");

// Selection honored in startRun; unpaired paired-mode blocks, never switches.
assert.ok(html.includes("const mode = execMode();"), "startRun must read selector");
assert.ok(html.includes("will not silently switch this run to the browser"), "no-silent-switch copy missing");
assert.ok(html.includes('mode === "browser" ? null : await probeDaemon()'), "browser mode must not route to daemon");
assert.ok(html.includes("refreshExecMode();"), "selector refresh must be wired");

// No copy describes a browser-only run as cloud/24-hour continuity.
for (const banned of ["runs in the cloud", "cloud continuity included", "keeps running when you close the tab\""])
  assert.ok(!html.toLowerCase().includes(banned), `dishonest continuity copy: ${banned}`);
console.log("execution-mode: all assertions passed");
