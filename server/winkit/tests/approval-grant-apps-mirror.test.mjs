import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Mirror audit 2026-12-23 (CEO1 cycle 13:15, queued after #829): server
// daemon mints a one-time, payload-bound approval grant when a human
// resolves an approval host-side, and the secret proxy consumes a matching
// grant before dispatching gated credentialed actions (email.send,
// pr.merge, ...). The apps (local) daemon had no grant/gate system at all:
// resolveApproval minted nothing and createSecretProxyHandler dispatched
// gated routes with vault credentials ungated, so an agent that forged an
// "approved" file (shared /run/winkit mount) — or simply never asked —
// could send/delete/merge. Port is byte-identical grant block + gate wiring
// in the proxy handler + host-tracked HITL mode; escape hatches unchanged
// (HITL mode never via authenticated route, WINKIT_APPROVAL_GATE=off).
process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-approval-grant-home-"));
delete process.env.WINKIT_APPROVAL_GATE;
const daemon = await import("../../../apps/winkit/public/winkit.mjs");

let seq = 0;
function workspace() {
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-approval-grant-ws-"));
  fs.mkdirSync(path.join(runDir, "approvals"), { recursive: true });
  return { id: "default", runDir, run: null, seenApprovals: new Set() };
}
function approval(w, rec) {
  const id = (++seq).toString(16).padStart(16, "0");
  fs.writeFileSync(path.join(w.runDir, "approvals", id + ".json"),
    JSON.stringify({ id, status: "pending", createdAt: new Date().toISOString(), ...rec }));
  return id;
}

test("apps approval gate: forged approval file mints no grant; daemon-resolved approval mints one consumable grant", () => {
  const w = workspace();
  approval(w, { tool: "email_send", input: "{}", status: "approved" });
  assert.equal(daemon.consumeApprovalGrant(w, "email.send"), false, "forged file approval does not dispatch");

  const id = approval(w, { tool: "mcp__winkit-connectors__email_send", input: '{"to":"a@example.com"}' });
  daemon.resolveApproval(w, id, "approve");
  assert.equal(daemon.consumeApprovalGrant(w, "email.delete"), false, "grant is action-scoped");
  assert.equal(daemon.consumeApprovalGrant(w, "email.send", Date.now(), process.env, { to: "b@example.com" }, { to: "b@example.com" }), false, "recipient substitution does not consume");
  assert.equal(daemon.consumeApprovalGrant(w, "email.send", Date.now(), process.env, { to: "a@example.com" }, { to: "a@example.com" }), true, "matching grant dispatches once");
  assert.equal(daemon.consumeApprovalGrant(w, "email.send"), false, "grant is consumed, not reusable");

  const denied = approval(w, { tool: "email_send", input: "{}" });
  daemon.resolveApproval(w, denied, "deny");
  assert.equal(daemon.consumeApprovalGrant(w, "email.send"), false, "denials mint nothing");
});

test("apps approval gate: editing hitl.mode on disk cannot switch the gate off", () => {
  const w = workspace();
  assert.equal(daemon.daemonHitlMode(w), "high_stakes");
  fs.writeFileSync(path.join(w.runDir, "hitl.mode"), "never");
  assert.equal(daemon.daemonHitlMode(w), "high_stakes", "daemon-tracked mode ignores later file edits");
  assert.equal(daemon.consumeApprovalGrant(w, "pr.merge"), false);
  daemon.setDaemonHitlMode(w, "never");
  assert.equal(daemon.consumeApprovalGrant(w, "pr.merge"), true, "authenticated route path changes mode");
});

test("apps approval gate: grants expire, operator escape hatch, ungated actions pass", () => {
  const w = workspace();
  const t0 = Date.now();
  daemon.recordApprovalGrant(w, { id: "dddddddddddddddd", tool: "pr_merge", input: "{}" }, t0);
  assert.equal(daemon.consumeApprovalGrant(w, "pr.merge", t0 + daemon.APPROVAL_GRANT_TTL_MS + 1), false, "expired grant does not dispatch");
  assert.equal(daemon.consumeApprovalGrant(w, "pr.merge", t0, { WINKIT_APPROVAL_GATE: "off" }), true, "operator opt-out");
  assert.equal(daemon.consumeApprovalGrant(w, "email.search"), true, "ungated actions always dispatch");
});

test("apps approval gate: direct secret-proxy routes are method-aware", () => {
  assert.equal(daemon.proxyApprovalAction("gmail", "POST", "/gmail/v1/users/me/messages/send"), "email.send");
  assert.equal(daemon.proxyApprovalAction("gmail", "GET", "/gmail/v1/users/me/messages"), null);
  assert.equal(daemon.proxyApprovalAction("gdrive", "DELETE", "/drive/v3/files/x"), "drive.delete");
  assert.equal(daemon.proxyApprovalAction("github", "PUT", "/repos/o/r/pulls/3/merge"), "pr.merge");
  assert.equal(daemon.proxyApprovalAction("github", "GET", "/repos/o/r/pulls/3"), null);
});

test("apps secret proxy handler: gated route is 403 without a grant, before credential use", async () => {
  const w = workspace();
  const handler = daemon.createSecretProxyHandler({
    getSecrets: () => ({ proxyToken: "tok", gmail: "vault-secret" }),
    translator: null,
    approvalGate: (action, targets, payload) => daemon.consumeApprovalGrant(w, action, Date.now(), process.env, targets, payload),
  });
  const body = Buffer.from(JSON.stringify({ raw: "x" }));
  const req = {
    method: "POST",
    url: "/gmail/gmail/v1/users/me/messages/send",
    headers: { "x-winkit-proxy-token": "tok", "content-type": "application/json" },
    [Symbol.asyncIterator]: async function* () { yield body; },
    on() {},
  };
  let status = 0; let text = "";
  const res = {
    headersSent: false,
    writeHead(s) { status = s; this.headersSent = true; },
    end(t) { text = String(t || ""); },
    on() {},
  };
  await handler(req, res);
  assert.equal(status, 403, "gated gmail send without grant is refused");
  assert.match(text, /approval required: email\.send/);
});
