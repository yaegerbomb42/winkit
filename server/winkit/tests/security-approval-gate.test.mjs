import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";

const daemon = await import("../public/winkit.mjs");
const profiles = await import("../src/lib/server/profiles.ts");
const probeRoute = await import("../src/app/api/providers/probe/route.ts");

const withHome = () => {
  process.env.WINKIT_HOME = tmp("winkit-secgate-");
  delete process.env.DATABASE_URL;
  delete process.env.WINKIT_REQUIRE_LOGIN;
  delete process.env.WINKIT_APPROVAL_GATE;
  return process.env.WINKIT_HOME;
};

const fakeWorkspace = (home) => {
  const runDir = path.join(home, "run", "default");
  fs.mkdirSync(path.join(runDir, "approvals"), { recursive: true });
  return { id: "default", runDir, runs: new Map(), run: null };
};

const writeApproval = (w, id, rec) => {
  fs.writeFileSync(path.join(w.runDir, "approvals", id + ".json"), JSON.stringify({ id, status: "pending", createdAt: new Date().toISOString(), ...rec }));
};

test("approval gate: forged approval file mints no grant; daemon-resolved approval mints one consumable grant", () => {
  const w = fakeWorkspace(withHome());
  // The in-VM agent can write the shared approvals dir. A self-approved
  // record must not unlock a credentialed send.
  writeApproval(w, "aaaaaaaaaaaaaaaa", { tool: "email_send", input: "{}", status: "approved" });
  assert.equal(daemon.consumeApprovalGrant(w, "email.send"), false, "forged file approval does not dispatch");

  // A human resolving through the daemon mints exactly one grant.
  writeApproval(w, "bbbbbbbbbbbbbbbb", { tool: "mcp__winkit-connectors__email_send", input: '{"to":"a@example.com"}' });
  daemon.resolveApproval(w, "bbbbbbbbbbbbbbbb", "approve");
  assert.equal(daemon.consumeApprovalGrant(w, "email.delete"), false, "grant is action-scoped");
  assert.equal(daemon.consumeApprovalGrant(w, "email.send"), true, "matching grant dispatches once");
  assert.equal(daemon.consumeApprovalGrant(w, "email.send"), false, "grant is consumed, not reusable");

  // Denials mint nothing.
  writeApproval(w, "cccccccccccccccc", { tool: "email_send", input: "{}" });
  daemon.resolveApproval(w, "cccccccccccccccc", "deny");
  assert.equal(daemon.consumeApprovalGrant(w, "email.send"), false);
});

test("approval gate: editing hitl.mode from inside the VM cannot switch the gate off", () => {
  const w = fakeWorkspace(withHome());
  assert.equal(daemon.daemonHitlMode(w), "high_stakes");
  fs.writeFileSync(path.join(w.runDir, "hitl.mode"), "never");
  assert.equal(daemon.daemonHitlMode(w), "high_stakes", "daemon-tracked mode ignores later file edits");
  assert.equal(daemon.consumeApprovalGrant(w, "pr.merge"), false);
  // The authenticated route path (setDaemonHitlMode) is the way to change it.
  daemon.setDaemonHitlMode(w, "never");
  assert.equal(daemon.consumeApprovalGrant(w, "pr.merge"), true);
});

test("approval gate: grants expire and operator escape hatch works", () => {
  const w = fakeWorkspace(withHome());
  const t0 = Date.now();
  daemon.recordApprovalGrant(w, { id: "dddddddddddddddd", tool: "pr_merge", input: "{}" }, t0);
  assert.equal(daemon.consumeApprovalGrant(w, "pr.merge", t0 + daemon.APPROVAL_GRANT_TTL_MS + 1), false, "expired grant does not dispatch");
  assert.equal(daemon.consumeApprovalGrant(w, "pr.merge", t0, { WINKIT_APPROVAL_GATE: "off" }), true, "operator opt-out");
  assert.equal(daemon.consumeApprovalGrant(w, "email.search"), true, "ungated actions always dispatch");
});

test("approval gate: direct secret-proxy routes are method-aware", () => {
  assert.equal(daemon.proxyApprovalAction("gmail", "POST", "/gmail/v1/users/me/messages/send"), "email.send");
  assert.equal(daemon.proxyApprovalAction("gmail", "GET", "/gmail/v1/users/me/messages"), null);
  assert.equal(daemon.proxyApprovalAction("gdrive", "DELETE", "/drive/v3/files/x"), "drive.delete");
  assert.equal(daemon.proxyApprovalAction("github", "PUT", "/repos/o/r/pulls/3/merge"), "pr.merge");
  assert.equal(daemon.proxyApprovalAction("github", "GET", "/repos/o/r/pulls/3"), null);
  assert.equal(daemon.proxyApprovalAction("github", "POST", "/repos/o/r/git-receive-pack"), null, "git push is documented accepted scope, not gated");
  assert.deepEqual(daemon.canonicalApprovalActions("Bash curl connectors/action email.send"), ["email.send"]);
});

test("secret proxy handler: gated connector action is 403 without a grant, dispatch with one", async () => {
  const w = fakeWorkspace(withHome());
  let dispatched = 0;
  const handler = daemon.createSecretProxyHandler({
    getSecrets: () => ({ proxyToken: "test-proxy-token" }),
    approvalGate: (action) => daemon.consumeApprovalGrant(w, action),
    connectorAction: async () => { dispatched++; return { ok: true }; },
  });
  const call = async (action) => {
    let status = 0;
    const req = {
      method: "POST",
      url: "/connectors/action",
      headers: { "x-winkit-proxy-token": "test-proxy-token" },
      [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify({ connector: "conn:gmail", action, args: {} })); },
    };
    const res = { headersSent: false, writeHead(s) { status = s; this.headersSent = true; }, end() {} };
    await handler(req, res);
    return status;
  };
  assert.equal(await call("email.send"), 403);
  assert.equal(dispatched, 0, "no dispatch without grant");
  assert.equal(await call("email.search"), 200, "reads are not gated");
  writeApproval(w, "eeeeeeeeeeeeeeee", { tool: "email_send", input: "{}" });
  daemon.resolveApproval(w, "eeeeeeeeeeeeeeee", "approve");
  assert.equal(await call("email.send"), 200);
  assert.equal(await call("email.send"), 403, "second send needs a fresh approval");
});

test("probe: saved profile secret is pinned to the profile endpoint, caller overrides refused", async () => {
  withHome();
  const profile = profiles.upsertProfile("local", {
    label: "Pinned",
    baseUrl: "http://127.0.0.1:9/v1",
    protocol: "openai-chat",
    authScheme: "bearer",
    model: "m",
    apiKey: "sk-test-pinned-secret",
  });
  const r = await probeRoute.POST(new Request("http://localhost/api/providers/probe", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ profileId: profile.id, baseUrl: "https://attacker.example.com/v1", authScheme: "query" }),
  }));
  // Parity with apps (c499d83f): differing overrides are refused outright,
  // not silently ignored — no probe runs, so the secret cannot leave.
  assert.equal(r.status, 400);
  const body = await r.json();
  assert.match(body.error ?? "", /pinned to its saved/);
  assert.equal(body.probe, undefined, "refused before any probe could carry the secret");
  assert.ok(!JSON.stringify(body).includes("sk-test-pinned-secret"), "secret never echoed");
});
