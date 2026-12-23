import test from "node:test";
import assert from "node:assert/strict";
import { normalizeTaskContract, amendTaskContract, contractReceiptChecks, replayPayload } from "../daemon/runs/library.mjs";

const raw = { goal: "Compare runtimes", deliverable: "Markdown brief", doneWhen: "3 projects, sourced", boundaries: "draft only, no spend", approvals: "ask before publish", deadline: "1 hour", budget: "free" };
test("normalize bounds and rejects empty", () => {
  assert.equal(normalizeTaskContract(null), null);
  assert.equal(normalizeTaskContract({}), null);
  const c = normalizeTaskContract({ ...raw, goal: "x".repeat(5000) });
  assert.ok(c.goal.length <= 1000);
});
test("amendment requires checkpoint note", () => {
  const c = normalizeTaskContract(raw);
  assert.equal(amendTaskContract(c, { goal: "New" }, "").ok, false);
  const a = amendTaskContract(c, { goal: "New" }, "narrowed by user");
  assert.equal(a.ok, true); assert.equal(a.contract.amendments[0].note, "narrowed by user");
});
test("receipt checks + replay summary carry contract", () => {
  const c = normalizeTaskContract(raw);
  const checks = contractReceiptChecks(c, { status: "done", verification: "verified", output: "brief" });
  assert.ok(checks.length >= 3 && checks[2].state === "pass");
  const payload = replayPayload({ runId: "run-1", prompt: "Compare", status: "done", startedAt: new Date().toISOString(), contract: c }, []);
  assert.equal(payload.summary.contract.goal, "Compare runtimes");
  assert.ok(payload.summary.contractChecks.length >= 3);
});
