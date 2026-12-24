import assert from "node:assert";
import fs from "node:fs";
import vm from "node:vm";
const src = fs.readFileSync(new URL("../assets/formless.js", import.meta.url), "utf8");
const sandbox = { module: { exports: {} }, globalThis: {} };
vm.runInNewContext(src, sandbox);
const F = sandbox.module.exports;

// All nine intelligence roles exist with responsibilities + routing tiers.
assert.equal(F.ROLES.length, 9);
assert.deepEqual(F.ROLES.map(r => r.id),
  ["architect","researchers","engineers","critics","mathematicians","security","economists","synthesizers","validators"]);
for (const r of F.ROLES) {
  assert.ok(r.label && r.responsibility && r.routeTier && r.contexts.length, r.id);
  assert.equal(r.checkpoint, true, r.id + " checkpoints at boundary");
}
assert.equal(F.ROLES.at(-1).independent, true, "validators independent context");

// Effort max morphs through every role; simple fast task stays lean.
assert.equal(F.rolePlan("build a secure pricing API", { effort: "max" }).roles.length, 9);
const lean = F.rolePlan("write a haiku", { effort: "fast" }).roles.map(r => r.id);
assert.deepEqual(lean, ["architect","engineers","synthesizers","validators"]);
// Signals pull in specialists.
const ids = F.rolePlan("research competitors, calculate pricing cost, audit auth security in the code", { effort: "balanced" }).roles.map(r => r.id);
for (const id of ["researchers","mathematicians","security","economists","critics"]) assert.ok(ids.includes(id), id);

// State machine: architect -> researchers -> engineers (repeat until done)
// -> review roles -> synthesizers -> validators.
const plan = F.rolePlan("build a secure pricing API", { effort: "max" });
let state = { completed: [], engineerDone: false };
assert.equal(F.nextRole(plan, state).id, "architect");
state.completed.push("architect");
assert.equal(F.nextRole(plan, state).id, "researchers");
state.completed.push("researchers");
assert.equal(F.nextRole(plan, state).id, "engineers");
assert.equal(F.nextRole(plan, state).id, "engineers", "engineers repeat until done");
state.engineerDone = true; state.completed.push("engineers");
assert.equal(F.nextRole(plan, state).id, "critics");
state.completed.push("critics","mathematicians","security","economists");
assert.equal(F.nextRole(plan, state).id, "synthesizers");
state.completed.push("synthesizers");
assert.equal(F.nextRole(plan, state).id, "validators");
state.completed.push("validators");
assert.equal(F.nextRole(plan, state), null);

// Prompt + line carry role identity; morph exposes role ids.
assert.match(F.rolePrompt(F.ROLES[5]), /Security/);
assert.match(F.roleLine(plan), /Architect.*Validators \(independent\)/);
assert.ok(F.morph("build an app").roles.includes("architect"));

// Wiring: browser loop journals transitions, checkpoints role state,
// validators are the separate-context verify pass, studio shows role line.
const index = fs.readFileSync(new URL("../landing/index.html", import.meta.url), "utf8");
for (const s of ["rolePlan", "nextRole", "roleState", "Morph:", "Validators (independent context)"])
  assert.ok(index.includes(s), "index wiring: " + s);
const studio = fs.readFileSync(new URL("../assets/studio.js", import.meta.url), "utf8");
assert.ok(studio.includes("roleLine"), "studio shows role line while typing");
console.log("role-morphing ok");
