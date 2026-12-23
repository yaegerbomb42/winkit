import assert from "node:assert";
import fs from "node:fs";
import vm from "node:vm";
const read = (p) => fs.readFileSync(new URL("../" + p, import.meta.url), "utf8");
const sandbox = { module: { exports: {} }, globalThis: {} };
vm.runInNewContext(read("assets/formless.js"), sandbox);
const F = sandbox.module.exports;

// New first-class forms: browser operator + validator.
assert.equal(F.morph("open the website, click through checkout pages and screenshot each step").worker, "browser-operator");
assert.equal(F.morph("validate and verify this output against the task, test every claim").worker, "validator");

// Morph transitions are checkpointed, reversible, approval-gated on escalation.
const t = F.morphTransition("fix the bug in the repo", "publish it and email the customer");
assert.equal(t.checkpoint, true);
assert.equal(t.reversible, true);
assert.equal(t.approvalRequired, true, "external/destructive escalation asks first");
assert.ok(t.from && t.to && t.from !== t.to);
assert.ok(Array.isArray(t.toolsAdded) && Array.isArray(t.toolsRemoved));
const safe = F.morphTransition("research pricing sources", "write a summary report");
assert.equal(safe.approvalRequired, false, "read/write-local morph stays auto");

// Role lanes for studio telemetry: done/active/wait from checkpointed state.
const lanes = F.formLanes("build a secure pricing API", { completed: ["architect"], engineerDone: false }, { effort: "max" });
assert.equal(lanes.length, 9);
assert.equal(lanes[0].state, "done");
assert.equal(lanes.find((l) => l.state === "active").id, "researchers");
assert.ok(lanes.every((l) => l.label && l.routeTier && l.checkpoint === true));

// Studio renders lanes; daemon shared mirror exists and matches apps mirror.
assert.match(read("assets/studio.js"), /role-lanes/);
assert.match(read("assets/studio.js"), /renderRoleLanes/);
assert.match(read("assets/studio.css"), /role-lane-active/);
assert.equal(read("server/winkit/shared/formless.mjs"), read("apps/winkit/shared/formless.mjs"));
assert.match(read("server/winkit/shared/formless.mjs"), /morphTransition/);
console.log("formless-harness ok");
