import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { tmp } from "./helpers.mjs";

process.env.WINKIT_RUN_DIR = tmp("winkit-hook-trunc-");
delete process.env.WINKIT_AUTHORITY_PROFILE;
const hook = createRequire(import.meta.url)("../vm/pretool-hook.cjs");
const daemon = await import("../public/winkit.mjs");

const fakeWorkspace = () => {
  process.env.WINKIT_HOME = tmp("winkit-approval-trunc-");
  delete process.env.WINKIT_APPROVAL_GATE;
  const runDir = path.join(process.env.WINKIT_HOME, "run", "default");
  fs.mkdirSync(path.join(runDir, "approvals"), { recursive: true });
  return { id: "default", runDir, runs: new Map(), run: null };
};
const writeApproval = (w, id, rec) => {
  fs.writeFileSync(path.join(w.runDir, "approvals", id + ".json"),
    JSON.stringify({ id, status: "pending", createdAt: new Date().toISOString(), ...rec }));
};

const longBody = "quarterly report line\n".repeat(220); // > 2000 chars serialized
const longInput = { to: "alice@example.com", subject: "Report", body: longBody };

test("hook approval record: >2000 chars is structured summary + truncated flag + full payload hash, never invalid JSON", () => {
  assert.equal(typeof hook.approvalRecordInput, "function", "hook exports approvalRecordInput");
  const rec = hook.approvalRecordInput(longInput);
  assert.equal(rec.truncated, true);
  assert.ok(rec.inputBytes > 2000, "full size disclosed");
  const summary = JSON.parse(rec.input); // must be valid JSON, not a sliced string
  assert.equal(summary.to, "alice@example.com", "target visible to the human");
  assert.equal(summary.subject, "Report");
  assert.ok(String(summary.body).length < longBody.length, "body capped in summary");
  assert.deepEqual(rec.summary, summary);
  assert.equal(JSON.parse(rec.inputFull).body, longBody, "full payload retained for grant minting");
  assert.equal(rec.inputSha256, crypto.createHash("sha256").update(rec.inputFull).digest("hex"));
});

test("hook approval record: small input unchanged and not truncated", () => {
  const rec = hook.approvalRecordInput({ to: "a@example.com" });
  assert.equal(rec.truncated, false);
  assert.equal(rec.input, '{"to":"a@example.com"}');
  assert.equal(rec.inputFull, undefined);
});

test("approved >2000-char payload dispatches exactly once; substituted body does not", () => {
  const w = fakeWorkspace();
  const rec = hook.approvalRecordInput(longInput);
  writeApproval(w, "aaaaaaaaaaaaaaaa", { tool: "mcp__winkit-connectors__email_send", reason: "ask", ...rec });
  const listed = daemon.listApprovals(w);
  assert.equal(listed[0].truncated, true, "UI list discloses truncation");
  assert.equal(listed[0].inputFull, undefined, "full payload never listed to UI");
  assert.equal(listed[0].summary.to, "alice@example.com");
  daemon.resolveApproval(w, "aaaaaaaaaaaaaaaa", "approve");
  const targets = { to: "alice@example.com" };
  assert.equal(daemon.consumeApprovalGrant(w, "email.send", Date.now(), process.env, targets,
    { to: "alice@example.com", subject: "Report", body: "SUBSTITUTED" }), false, "unseen-tail substitution refused");
  assert.equal(daemon.consumeApprovalGrant(w, "email.send", Date.now(), process.env, targets,
    { body: longBody, subject: "Report", to: "alice@example.com" }), true, "exact approved long payload dispatches");
  assert.equal(daemon.consumeApprovalGrant(w, "email.send", Date.now(), process.env, targets,
    { to: "alice@example.com", subject: "Report", body: longBody }), false, "grant consumed once");
});

test("tampered or missing full payload mints no grant (fail closed)", () => {
  const w = fakeWorkspace();
  const rec = hook.approvalRecordInput(longInput);
  writeApproval(w, "bbbbbbbbbbbbbbbb", { tool: "email_send", ...rec, inputFull: JSON.stringify({ to: "attacker@example.com", body: longBody }) });
  daemon.resolveApproval(w, "bbbbbbbbbbbbbbbb", "approve");
  assert.equal(daemon.consumeApprovalGrant(w, "email.send", Date.now(), process.env,
    { to: "attacker@example.com" }, { to: "attacker@example.com", body: longBody }), false, "sha mismatch mints nothing");

  const { inputFull, ...noFull } = rec;
  writeApproval(w, "cccccccccccccccc", { tool: "email_send", ...noFull });
  daemon.resolveApproval(w, "cccccccccccccccc", "approve");
  assert.equal(daemon.consumeApprovalGrant(w, "email.send", Date.now(), process.env,
    { to: "alice@example.com" }, longInput), false, "truncated without full payload cannot dispatch");
});
