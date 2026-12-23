import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const C = createRequire(import.meta.url)("../assets/task-contract.js");

test("defaults are sensible and complete from a bare task", () => {
  const c = C.defaultContract("Compare three runtimes", { presetLabel: "1 hour", budget: "free" });
  assert.match(c.goal, /Compare three runtimes/);
  assert.ok(c.deliverable && c.doneWhen && c.boundaries && c.approvals);
  assert.match(c.boundaries, /Do not .*spend|no spend/i);
  assert.match(c.approvals, /approval/i);
  assert.equal(c.deadline, "1 hour");
});
test("normalize bounds fields and strips control chars", () => {
  const c = C.normalizeContract({ goal: "x".repeat(5000) + "\u0000", doneWhen: "  checks  " });
  assert.ok(c.goal.length <= 1000 && !c.goal.includes("\u0000"));
  assert.equal(c.doneWhen, "checks");
  assert.equal(C.normalizeContract(null), null);
  assert.equal(C.normalizeContract({}), null);
});
test("prompt block carries contract, receipt checks compare done-when", () => {
  const c = C.defaultContract("Write brief", {});
  assert.match(C.promptBlock(c), /Done when:/);
  const checks = C.receiptChecks(c, { status: "done", verification: "verified", output: "brief" });
  assert.ok(checks.length >= 3 && checks.every((x) => x.label && x.state));
  const unc = C.receiptChecks(c, { status: "uncertain", verification: "unverified", output: "" });
  assert.ok(unc.some((x) => x.state === "uncertain"));
});
test("amendment requires a checkpoint note", () => {
  const c = C.defaultContract("Task", {});
  assert.equal(C.amendContract(c, { goal: "New" }, "").ok, false);
  const a = C.amendContract(c, { goal: "New" }, "user narrowed scope");
  assert.equal(a.ok, true); assert.equal(a.contract.goal, "New");
  assert.equal(a.contract.amendments.length, 1);
});
