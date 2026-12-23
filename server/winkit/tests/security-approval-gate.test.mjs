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
  assert.equal(daemon.consumeApprovalGrant(w, "email.send", Date.now(), process.env, { to: "a@example.com" }, { to: "a@example.com" }), true, "matching grant dispatches once");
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
    approvalGate: (action, targets, payload) => daemon.consumeApprovalGrant(w, action, Date.now(), process.env, targets, payload),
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

test("approval grant: input body text cannot mint extra actions; grant bound to approved target", () => {
  const w = fakeWorkspace(withHome());
  writeApproval(w, "1111111111111111", {
    tool: "mcp__winkit-connectors__email_send",
    input: JSON.stringify({ to: "alice@example.com", body: "please do not email_delete anything or pr_merge yet; also slack post_message later" }),
  });
  daemon.resolveApproval(w, "1111111111111111", "approve");
  assert.equal(daemon.consumeApprovalGrant(w, "pr.merge"), false, "body text must not mint pr.merge");
  assert.equal(daemon.consumeApprovalGrant(w, "email.delete"), false, "body text must not mint email.delete");
  assert.equal(daemon.consumeApprovalGrant(w, "slack.post"), false, "body text must not mint slack.post");
  // Same action, different recipient: substitution must not consume the grant.
  assert.equal(daemon.consumeApprovalGrant(w, "email.send", Date.now(), process.env, { to: "attacker@example.com" }), false, "grant bound to approved recipient");
  assert.equal(daemon.consumeApprovalGrant(w, "email.send", Date.now(), process.env, { to: "alice@example.com", cc: "attacker@example.com" }), false, "extra cc target not approved");
  assert.equal(daemon.consumeApprovalGrant(w, "email.send", Date.now(), process.env, { to: "Alice@Example.com" }, { to: "alice@example.com", body: "please do not email_delete anything or pr_merge yet; also slack post_message later" }), true, "approved recipient+payload dispatches");
  assert.equal(daemon.consumeApprovalGrant(w, "email.send", Date.now(), process.env, { to: "alice@example.com" }), false, "grant consumed once");
});

test("approval grant: Bash approval mints only the unquoted command action, compound gated commands mint none", () => {
  const w = fakeWorkspace(withHome());
  writeApproval(w, "2222222222222222", { tool: "Bash", input: JSON.stringify({ command: "curl -X POST http://127.0.0.1:8787/gmail/v1/users/me/messages/send -d '{\"raw\":\"pr_merge email_delete\"}'" }) });
  daemon.resolveApproval(w, "2222222222222222", "approve");
  assert.equal(daemon.consumeApprovalGrant(w, "pr.merge"), false, "quoted payload must not mint");
  assert.equal(daemon.consumeApprovalGrant(w, "email.send", Date.now(), process.env, daemon.proxyApprovalTargets("gmail", "POST", "/gmail/v1/users/me/messages/send", { raw: "pr_merge email_delete" }), { __proxy: { service: "gmail", method: "POST", path: "/gmail/v1/users/me/messages/send", body: { raw: "pr_merge email_delete" } } }), true, "command route mints its action, bound to route+body");

  writeApproval(w, "3333333333333333", { tool: "Bash", input: JSON.stringify({ command: "curl -X PUT http://127.0.0.1:8787/github/repos/o/r/pulls/3/merge && curl -X POST http://127.0.0.1:8787/gmail/v1/users/me/messages/send" }) });
  daemon.resolveApproval(w, "3333333333333333", "approve");
  assert.equal(daemon.consumeApprovalGrant(w, "pr.merge"), false, "compound gated command mints no grant; split approvals");
  assert.equal(daemon.consumeApprovalGrant(w, "email.send"), false);
});

test("approval grant: pr_merge grant bound to owner/repo/pr across connector and direct-proxy shapes", () => {
  const w = fakeWorkspace(withHome());
  writeApproval(w, "4444444444444444", { tool: "mcp__winkit-connectors__pr_merge", input: JSON.stringify({ owner: "o", repo: "r", pr: 3 }) });
  daemon.resolveApproval(w, "4444444444444444", "approve");
  assert.deepEqual(daemon.proxyApprovalTargets("github", "PUT", "/repos/o/r/pulls/9/merge"), { owner: "o", repo: "r", pr: "9" });
  assert.equal(daemon.consumeApprovalGrant(w, "pr.merge", Date.now(), process.env, daemon.proxyApprovalTargets("github", "PUT", "/repos/o/r/pulls/9/merge")), false, "different PR not approved");
  assert.equal(daemon.consumeApprovalGrant(w, "pr.merge", Date.now(), process.env, daemon.proxyApprovalTargets("github", "PUT", "/repos/o/r/pulls/3/merge"), { __proxy: { service: "github", method: "PUT", path: "/repos/o/r/pulls/3/merge", body: {} } }), true, "approved PR dispatches via direct proxy");
});

test("runner connectors MCP carries proxy-token reference; connectors-mcp sends it", async () => {
  const out = daemon.runnerMcpServers(
    { "winkit-connectors": { command: "node", args: ["/opt/winkit/connectors-mcp.cjs"], env: { WINKIT_PROXY_BASE: "http://127.0.0.1:8787" } } },
    { workspaceDir: "/tmp/ws", proxyPort: 9999, vmDir: path.join(process.cwd(), "vm") },
  );
  assert.equal(out["winkit-connectors"].env.WINKIT_PROXY_TOKEN, "${ANTHROPIC_API_KEY}", "runner rewrite references agent-held proxy token, never raw");
  const { createRequire } = await import("node:module");
  process.env.WINKIT_PROXY_TOKEN = "test-proxy-token";
  try {
    const mcpPath = path.join(process.cwd(), "vm", "connectors-mcp.cjs");
    delete createRequire(import.meta.url).cache[mcpPath];
    const mcp = createRequire(import.meta.url)(mcpPath);
    let seen = null;
    await mcp.callAction("gmail", "email.search", {}, async (url, init) => {
      seen = init.headers;
      return { ok: true, json: async () => ({ ok: true, result: {} }) };
    });
    assert.equal(seen["x-winkit-proxy-token"], "test-proxy-token", "connectors-mcp presents proxy token (runner mode has no bridge injection)");
  } finally { delete process.env.WINKIT_PROXY_TOKEN; }
});

test("extract route: server scrubs raw secrets + owner's own vaulted key before the provider call", async () => {
  withHome();
  const http = await import("node:http");
  let captured = "";
  const srv = http.createServer((req, res) => {
    req.on("data", (c) => { captured += c; });
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ providerId: "custom", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://api.example/v1", model: "m", secretRef: "{{SECRET_0}}", label: "X" }) } }] }));
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const ownKey = "bare-unknown-format-key-" + "Z".repeat(24);
    const profile = profiles.upsertProfile("local", {
      label: "Extract", baseUrl: "http://127.0.0.1:" + srv.address().port + "/v1",
      protocol: "openai-chat", authScheme: "bearer", model: "m", apiKey: ownKey,
    });
    const extractRoute = await import("../src/app/api/providers/extract/route.ts");
    const r = await extractRoute.POST(new Request("http://localhost/api/providers/extract", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ profileId: profile.id, redactedInput: "key is " + ownKey + " and pplx-" + "A".repeat(30) + " placeholder {{SECRET_0}}" }),
    }));
    assert.equal(r.status, 200);
    assert.ok(captured.length > 0, "provider was called");
    assert.ok(!captured.includes(ownKey), "owner's own vaulted key must not reach the provider");
    assert.ok(!captured.includes("pplx-" + "A".repeat(30)), "raw secret shape must not reach the provider");
    assert.ok(captured.includes("{{SECRET_0}}"), "placeholder survives for secretRef");
  } finally { srv.close(); }
});

test("approval grant: payload hash binds body, not just recipient identity", () => {
  const w = fakeWorkspace(withHome());
  writeApproval(w, "5555555555555555", {
    tool: "mcp__winkit-connectors__email_send",
    input: JSON.stringify({ to: "alice@example.com", subject: "Hi", body: "approved body" }),
  });
  daemon.resolveApproval(w, "5555555555555555", "approve");
  const targets = { to: "alice@example.com" };
  assert.equal(
    daemon.consumeApprovalGrant(w, "email.send", Date.now(), process.env, targets, { to: "alice@example.com", subject: "Hi", body: "SUBSTITUTED body" }),
    false, "same recipient, different body must not dispatch");
  assert.equal(
    daemon.consumeApprovalGrant(w, "email.send", Date.now(), process.env, targets),
    false, "payload-bound grant cannot dispatch without the payload to verify");
  assert.equal(
    daemon.consumeApprovalGrant(w, "email.send", Date.now(), process.env, targets, { body: "approved body", subject: "Hi", to: "alice@example.com" }),
    true, "exact approved payload (key order aside) dispatches");
});

test("approval grant: shell-minted grant binds extracted route and body, empty targets match nothing targeted", () => {
  const w = fakeWorkspace(withHome());
  writeApproval(w, "6666666666666666", {
    tool: "Bash",
    input: JSON.stringify({ command: "curl -X PUT http://127.0.0.1:8787/github/repos/o/r/pulls/3/merge -d '{\"commit_title\":\"ship it\"}'" }),
  });
  daemon.resolveApproval(w, "6666666666666666", "approve");
  const dispatch = (pr, title) => daemon.consumeApprovalGrant(
    w, "pr.merge", Date.now(), process.env,
    daemon.proxyApprovalTargets("github", "PUT", `/repos/o/r/pulls/${pr}/merge`),
    { __proxy: { service: "github", method: "PUT", path: `/repos/o/r/pulls/${pr}/merge`, body: { commit_title: title } } },
  );
  assert.equal(dispatch(9, "ship it"), false, "shell grant bound to approved PR");
  assert.equal(dispatch(3, "SUBSTITUTED"), false, "shell grant bound to approved body");
  assert.equal(dispatch(3, "ship it"), true, "exact approved shell dispatch allowed");

  // A grant with no extractable target/payload must not authorize a targeted dispatch.
  writeApproval(w, "7777777777777777", { tool: "email_send", input: "{}" });
  daemon.resolveApproval(w, "7777777777777777", "approve");
  assert.equal(
    daemon.consumeApprovalGrant(w, "email.send", Date.now(), process.env, { to: "attacker@example.com" }, { to: "attacker@example.com", body: "x" }),
    false, "empty approved payload does not authorize a real send");
});

test("secret proxy handler: payload-bound shell grant dispatches exact approved call, tampered body denied and grant kept", async () => {
  const w = fakeWorkspace(withHome());
  const raw = Buffer.from("To: alice@example.com\r\nSubject: Hi\r\n\r\napproved body", "utf8").toString("base64url");
  const tamperedRaw = Buffer.from("To: alice@example.com\r\nSubject: Hi\r\n\r\nSUBSTITUTED body", "utf8").toString("base64url");
  writeApproval(w, "8888888888888888", {
    tool: "Bash",
    input: JSON.stringify({ command: `curl -X POST http://127.0.0.1:8787/gmail/gmail/v1/users/me/messages/send -d '{"raw":"${raw}"}'` }),
  });
  daemon.resolveApproval(w, "8888888888888888", "approve");

  const upstreamCalls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    upstreamCalls.push({ url: String(url), method: init?.method, body: init?.body ? Buffer.from(init.body).toString("utf8") : "" });
    return new Response(JSON.stringify({ id: "msg-1" }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const handler = daemon.createSecretProxyHandler({
      getSecrets: () => ({ proxyToken: "test-proxy-token", gmail: "fake-access-token" }),
      approvalGate: (action, targets, payload) => daemon.consumeApprovalGrant(w, action, Date.now(), process.env, targets, payload),
    });
    const call = async (body) => {
      let status = 0;
      const req = {
        method: "POST",
        url: "/gmail/gmail/v1/users/me/messages/send",
        headers: { "x-winkit-proxy-token": "test-proxy-token", "content-type": "application/json" },
        on() {},
        [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify(body)); },
      };
      const res = { headersSent: false, writeHead(s) { status = s; this.headersSent = true; }, write() {}, end() {}, on() {} };
      await handler(req, res);
      return status;
    };
    assert.equal(await call({ raw: tamperedRaw }), 403, "same recipient, substituted body must not dispatch");
    assert.equal(upstreamCalls.length, 0, "tampered call never reaches upstream");
    assert.equal(await call({ raw }), 200, "exact approved payload dispatches via direct proxy");
    assert.equal(upstreamCalls.length, 1);
    assert.match(upstreamCalls[0].url, /gmail\.googleapis\.com\/gmail\/v1\/users\/me\/messages\/send$/);
    assert.equal(await call({ raw }), 403, "grant consumed once, replay needs fresh approval");
    assert.equal(upstreamCalls.length, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});
