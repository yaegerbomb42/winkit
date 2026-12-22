/* Task draft persistence (fresh-user audit 2026-12-22): a stranger types
   a task, presses Start with no model, and is told "Your task is saved
   here" / "Your task is still here" — but the draft lived only in the
   textarea. Reloading (or the browser restoring the tab) while fetching
   an API key silently destroyed the task they were promised was saved.
   Same audit: idea-chip and direct-form fills set prompt.value without
   firing "input", so Start readiness / mission objective stayed stale
   ("Type a task first" with a task visibly typed).
   Run: node tests/task-draft-persistence.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const studio = read("assets/studio.js");
const sw = read("sw.js");

function extract(src, name) {
  const start = src.indexOf("function " + name + "(");
  assert.ok(start >= 0, name + " exists in assets/studio.js");
  let depth = 0;
  for (let i = src.indexOf("{", start); i < src.length; i++) {
    if (src[i] === "{") depth++;
    if (src[i] === "}" && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error("unbalanced " + name);
}
const load = (name) =>
  eval("(" + extract(studio, name).replace(new RegExp("^function " + name), "function") + ")");
const toStore = load("taskDraftToStore");
const toRestore = load("taskDraftToRestore");

/* --- pure draft rules --- */
assert.equal(toStore("ship the thing"), "ship the thing");
assert.equal(toStore("  padded task  "), "  padded task  ", "draft kept verbatim");
assert.equal(toStore(""), "", "empty draft stores nothing");
assert.equal(toStore("   \n\t "), "", "whitespace-only draft stores nothing");
assert.equal(toStore(null), "");
assert.equal(toStore(undefined), "");
assert.equal(toStore("x".repeat(30000)).length, 20000, "draft capped at 20k chars");

assert.equal(toRestore("ship the thing"), "ship the thing");
assert.equal(toRestore(""), "");
assert.equal(toRestore(null), "", "missing draft restores empty");
assert.equal(toRestore(undefined), "");
assert.equal(toRestore(42), "", "corrupt non-string draft restores empty, never throws");
assert.equal(toRestore({ task: "x" }), "");
assert.equal(toRestore("y".repeat(30000)).length, 20000, "restore capped too");

/* --- wiring: save on typing, restore on load, clear once a run is
       actually accepted (a failed start keeps the draft) --- */
assert.ok(studio.includes('storage.set("taskDraft", taskDraftToStore('),
  "typing saves the draft");
assert.ok(studio.includes('taskDraftToRestore(storage.get("taskDraft", ""))'),
  "load restores the draft");
assert.ok(studio.includes("clearTaskDraft"), "accepted start / new task clears the draft");
const clearUses = studio.split("clearTaskDraft()").length - 1;
assert.ok(clearUses >= 3, "clearTaskDraft wired for tab run, paired run, and new task");

/* --- programmatic fills must fire input so readiness/objective/draft
       stay in sync (idea chips, direct form) --- */
assert.ok(studio.includes("function setPrompt("), "setPrompt helper exists");
assert.match(studio, /dataset\.idea[\s\S]{0,200}setPrompt\(ideas\[/,
  "idea chip fills via setPrompt");
assert.ok(studio.includes('setPrompt(v)'), "direct form fills via setPrompt");
assert.match(extract(studio, "setPrompt"), /dispatchEvent\(new Event\("input"/,
  "setPrompt fires input");

/* --- shell change ships with a cache bump --- */
assert.ok(!sw.includes('connect-normalize"'), "sw cache version bumped for draft change");
assert.ok(sw.includes("task-draft"), "sw version names the draft change");

console.log("task-draft-persistence: ok");
