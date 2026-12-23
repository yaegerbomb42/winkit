import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Mirror audit 2026-12-23 (remaining differing common fns, after #764):
// the apps pretool hook writes rec.inputFull (bounded full payload,
// daemon-only grant-minting material) exactly like the server hook, and
// the server daemon strips it in listApprovals/resolveApproval so the
// API/UI only ever sees the capped summary + truncated/inputBytes/
// inputSha256 disclosure. The apps daemon returned the raw record from
// both functions, so GET approvals / hitlStatus / resolve responses
// disclosed the full payload the summary was capped to hide.
process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-approval-mirror-home-"));
const daemon = await import("../../../apps/winkit/public/winkit.mjs");

function fakeWorkspace() {
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-approval-mirror-"));
  fs.mkdirSync(path.join(runDir, "approvals"), { recursive: true });
  return { id: "default", runDir, loopGuard: null };
}
const ID = "0123456789abcdef";
function writeApproval(w) {
  const rec = {
    id: ID, status: "pending", tool: "mcp__winkit-connectors__email_send",
    reason: "ask", createdAt: new Date().toISOString(), truncated: true,
    input: '{"to":"alice@example.com"}', summary: { to: "alice@example.com" },
    inputBytes: 4096, inputSha256: "ab".repeat(32),
    inputFull: '{"to":"alice@example.com","body":"FULL-PAYLOAD-MARKER"}',
  };
  fs.writeFileSync(path.join(w.runDir, "approvals", ID + ".json"), JSON.stringify(rec));
  return rec;
}

test("apps listApprovals strips inputFull, keeps summary disclosure", () => {
  const w = fakeWorkspace();
  writeApproval(w);
  const listed = daemon.listApprovals(w);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].inputFull, undefined, "full payload never listed to API/UI");
  assert.equal(listed[0].truncated, true);
  assert.equal(listed[0].summary.to, "alice@example.com");
  assert.equal(listed[0].inputSha256, "ab".repeat(32));
  assert.ok(!JSON.stringify(listed).includes("FULL-PAYLOAD-MARKER"));
});

test("apps hitlStatus approvals strip inputFull", () => {
  const w = fakeWorkspace();
  writeApproval(w);
  const status = daemon.hitlStatus(w);
  assert.equal(status.approvals[0].inputFull, undefined);
  assert.ok(!JSON.stringify(status).includes("FULL-PAYLOAD-MARKER"));
});

test("apps resolveApproval strips inputFull from response, keeps it on disk", () => {
  const w = fakeWorkspace();
  writeApproval(w);
  const resolved = daemon.resolveApproval(w, ID, "approve");
  assert.equal(resolved.status, "approved");
  assert.equal(resolved.inputFull, undefined, "resolve response never carries full payload");
  assert.ok(!JSON.stringify(resolved).includes("FULL-PAYLOAD-MARKER"));
  const onDisk = JSON.parse(fs.readFileSync(path.join(w.runDir, "approvals", ID + ".json"), "utf8"));
  assert.equal(onDisk.status, "approved");
  assert.ok(String(onDisk.inputFull).includes("FULL-PAYLOAD-MARKER"),
    "daemon-only grant-minting material stays in the record file");
});
