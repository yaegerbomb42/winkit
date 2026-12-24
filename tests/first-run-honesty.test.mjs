/* First-run honesty (James 2026-12-21 defects): duplicated legacy shell
   behind the studio overlay, Start bright-enabled with no task/model,
   "Auto · many models" / "ready" with zero models connected.
   Run: node tests/first-run-honesty.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const html = read("landing/index.html");
const studio = read("assets/studio.js");
const css = read("assets/studio.css");
const sw = read("sw.js");

/* --- duplicated shell: legacy .wrap is inert + aria-hidden while the
       studio overlay is the visible shell, restored when it hides --- */
assert.ok(html.includes("syncStudioShell"), "index.html syncs legacy shell with studio visibility");
assert.ok(html.includes("inert"), "legacy shell is inert behind studio (no invisible tab stops)");
assert.ok(html.includes('setAttribute("aria-hidden"'), "legacy shell is aria-hidden behind studio");
assert.ok(html.includes("MutationObserver"), "shell sync follows every studio show/hide transition");
assert.match(css, /body:has\(#studio:not\(\[hidden\]\)\)\{[^}]*overflow:hidden/,
  "body scroll locked while studio overlay owns the viewport");

/* --- Start readiness: pure helper, extracted and exercised --- */
function extract(src, name) {
  const start = src.indexOf("function " + name + "(");
  assert.ok(start >= 0, name + " exists");
  let depth = 0;
  for (let i = src.indexOf("{", start); i < src.length; i++) {
    if (src[i] === "{") depth++;
    if (src[i] === "}" && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error("unbalanced " + name);
}
const startReadiness = eval("(" + extract(studio, "startReadiness")
  .replace(/^function startReadiness/, "function") + ")");

let r = startReadiness({ task: "", usable: false, pairedAgent: false, running: false });
assert.equal(r.state, "no-model", "connect is step 1 even before a task is typed");
assert.equal(r.ariaDisabled, true, "no model: Start not presented as ready");
assert.match(r.label, /connect a model/i);
assert.match(r.title, /step 1/i);
r = startReadiness({ task: "", usable: true, pairedAgent: false, running: false });
assert.equal(r.state, "no-task");
assert.equal(r.ariaDisabled, true, "model but no task: Start not presented as ready");
assert.match(r.title, /task/i);

r = startReadiness({ task: "ship it", usable: false, pairedAgent: false, running: false });
assert.equal(r.state, "no-model");
assert.equal(r.ariaDisabled, true, "task but no model: Start not presented as ready");
assert.match(r.label, /connect a model/i, "primary CTA names the real next step");

r = startReadiness({ task: "ship it", usable: true, pairedAgent: false, running: false });
assert.equal(r.state, "ready");
assert.equal(r.ariaDisabled, false);
assert.match(r.label, /^Start/);

r = startReadiness({ task: "ship it", usable: false, pairedAgent: true, running: false });
assert.equal(r.state, "ready", "paired agent alone is a real route");

r = startReadiness({ task: "ship it", usable: true, pairedAgent: false, running: true });
assert.equal(r.state, "running");
assert.equal(r.ariaDisabled, true);

/* --- engine / agent-state honesty --- */
assert.ok(studio.includes("No model yet"), "engine chip admits no model connected");
assert.ok(!studio.includes('"Auto · many models"'),
  "no unconditional 'Auto · many models' claim");
assert.ok(studio.includes("connect a model"), "agent state admits it is not ready");
assert.ok(studio.includes("refreshStartState"), "readiness refresh wired");
assert.match(css, /#studio-start\.not-ready/, "not-ready Start is visually muted");

/* --- shell change ships with a cache bump --- */
assert.ok(!sw.includes("extensions-verify-pass"), "sw cache version bumped for shell change");

console.log("first-run-honesty: ok");
