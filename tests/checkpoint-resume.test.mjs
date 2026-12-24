/* Checkpoint restore/resume for the no-VM browser loop: a tab close or
   reload mid-run must resume from the last completed step's notes —
   never re-execute (and re-spend on) steps already done. */
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import assert from "node:assert/strict";

const html = readFileSync(new URL("../landing/index.html", import.meta.url), "utf8");
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
assert.equal(scripts.length, 1);
new Script(scripts[0], { filename: "index.html:inline" });
const js = scripts[0];

function extract(name) {
  const start = js.indexOf("function " + name + "(");
  assert.ok(start >= 0, name + " exists");
  let depth = 0;
  for (let i = js.indexOf("{", start); i < js.length; i++) {
    if (js[i] === "{") depth++;
    if (js[i] === "}" && --depth === 0) return js.slice(start, i + 1);
  }
  throw new Error("unbalanced " + name);
}

const fns = eval(`(() => {
  ${["makeCheckpoint", "resumableCheckpoint"].map(extract).join("\n")};
  return { makeCheckpoint, resumableCheckpoint };
})()`);

/* Checkpoint keeps step + notes + route, caps note size/count so a long
   run cannot blow localStorage, and never carries a key. */
const notes = Array.from({ length: 20 }, (_, i) => "note " + i + " " + "x".repeat(5000));
const cp = fns.makeCheckpoint(20, notes, "groq", "llama-3.3-70b-versatile");
assert.equal(cp.v, 1);
assert.equal(cp.step, 20);
assert.equal(cp.providerId, "groq");
assert.equal(cp.model, "llama-3.3-70b-versatile");
assert.equal(cp.notes.length, 12, "only the notes the prompt can use are kept");
assert.ok(cp.notes[11].startsWith("note 19"), "newest note survives");
assert.ok(cp.notes.every((n) => n.length <= 4000), "each note capped");
assert.ok(!JSON.stringify(cp).includes("sk-"), "no key material in checkpoint");
assert.equal(fns.makeCheckpoint(-3, "nope", "", "").step, 0);
assert.deepEqual(fns.makeCheckpoint(0, [], "groq", "m").notes, []);

/* Only an interrupted browser run with a valid checkpoint resumes.
   Done/failed/killed runs, daemon runs (reconciled against daemon
   truth), shared replays, and corrupt checkpoints never resume. */
const base = {
  id: "run-1", task: "Write the note", status: "interrupted",
  checkpoint: fns.makeCheckpoint(3, ["a", "b", "c"], "groq", "m"),
  tokens: { prompt: 900, completion: 300, total: 1200, calls: 3 }
};
const ok = fns.resumableCheckpoint(base);
assert.ok(ok, "interrupted browser run is resumable");
assert.equal(ok.step, 3);
assert.deepEqual(ok.notes, ["a", "b", "c"]);
for (const bad of [
  { ...base, status: "done" },
  { ...base, status: "running" },
  { ...base, status: "failed" },
  { ...base, daemonId: "d1" },
  { ...base, shared: true },
  { ...base, imported: true },
  { ...base, task: "  " },
  { ...base, checkpoint: null },
  { ...base, checkpoint: { v: 2, step: 1, notes: [] } },
  { ...base, checkpoint: { v: 1, step: "x", notes: [] } },
  { ...base, checkpoint: { v: 1, step: 1, notes: "nope" } },
  null, undefined, {}
]) assert.equal(fns.resumableCheckpoint(bad), null, "not resumable: " + JSON.stringify(bad && bad.status));

/* Corrupt/oversized stored notes are sanitized, not trusted. */
const dirty = fns.resumableCheckpoint({ ...base, checkpoint: {
  v: 1, step: 2, providerId: "groq", model: "m",
  notes: ["keep", 42, null, "y".repeat(9000)]
} });
assert.equal(dirty.notes.length, 2);
assert.ok(dirty.notes[1].length <= 4000);

/* Wiring: checkpoint is written as steps complete (so the journal save
   persists it), resume reuses the same run (tokens/elapsed preserved,
   step counter restored — completed steps are not re-executed), the
   resume entry point is idempotent, and the output view offers it. */
assert.ok(js.includes("run.checkpoint = makeCheckpoint(step, notes"),
  "checkpoint written per completed step");
assert.ok(js.includes("async function runInBrowser(task, preset, resume)"),
  "browser loop accepts a resume checkpoint");
assert.ok(js.includes("let step = resume ? resume.step : 0"),
  "step counter restored, completed steps not re-executed");
assert.ok(js.includes("const notes = resume ? resume.notes.slice() : []"),
  "notes restored into the prompt");
assert.ok(js.includes("elapsedMs: resume ? (run.elapsedMs || 0) : 0"),
  "elapsed budget preserved across resume");
assert.ok(js.includes("async function resumeInterruptedRun(runId)"),
  "resume entry point exists");
assert.ok(js.includes("if (active || starting) return;"),
  "resume/start are idempotent against double-click");
assert.ok(html.includes('id="output-resume"'), "output view has a resume button");
assert.ok(js.includes('$("output-resume").hidden = !resumableCheckpoint(run)'),
  "resume button only for resumable runs");
assert.ok(js.includes("Resumed from checkpoint at step"),
  "resume is journaled honestly");

console.log("checkpoint-resume: all assertions passed");
