// Platform lane: daemon integration — routes over HTTP (auth, isolation,
// share links), telemetry auto-recording from a run, and approval dispatch
// through the connector executor exactly once.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { tmp, freePort } from "./helpers.mjs";
import { createPlatformRoutes } from "../daemon/platform/routes.mjs";
import { TelemetryJournal } from "../daemon/platform/telemetry-journal.mjs";
import { ApprovalQueue } from "../daemon/platform/approvals.mjs";
import { PlatformShareStore } from "../daemon/platform/shares.mjs";
import { RelayStore } from "../daemon/platform/relay.mjs";

const SECRET = "sk-ant-" + "routesecret".repeat(3);

test("platform routes: in-process handler covers telemetry, approvals, connectors, shares", async () => {
  const dir = tmp("winkit-platform-routes-");
  let dispatched = 0;
  const routes = createPlatformRoutes({
    home: dir,
    dispatchAction: async ({ approval }) => { dispatched++; return { messageId: "m-" + approval.id }; },
    connectConnector: async ({ connectorId, payload }) => ({ ok: true, connectorId, connected: Boolean(payload.token || payload.refreshToken || connectorId === "search") }),
  });
  const call = (method, pathname, userId, body = {}) => routes.handle({ method, pathname, userId, body });

  // Telemetry: append, list, toggle, replay, share, public share read, revoke.
  let r = await call("POST", "/platform/telemetry", "alice", { type: "tool.call", actor: "agent", title: "Read file", detail: "cat " + SECRET, tokens: 12, cost: 0.01, files: ["/Users/alice/a.ts"], route: "workspace", status: "ok" });
  assert.equal(r.status, 201);
  assert.equal(r.body.appended, 1);
  r = await call("GET", "/platform/telemetry", "alice");
  assert.equal(r.body.events.length, 1);
  assert.ok(!JSON.stringify(r.body).includes(SECRET));
  r = await call("GET", "/platform/telemetry/replay", "alice");
  assert.equal(r.body.steps.length, 1);
  assert.equal(r.body.summary.tokens, 12);
  // Bob sees nothing of alice's.
  r = await call("GET", "/platform/telemetry", "bob");
  assert.deepEqual(r.body.events, []);

  // Toggle off refuses new events honestly.
  r = await call("POST", "/platform/telemetry/toggle", "alice", { enabled: false });
  assert.equal(r.body.enabled, false);
  r = await call("POST", "/platform/telemetry", "alice", { type: "message", actor: "user", title: "skip me", detail: "" });
  assert.equal(r.body.appended, 0);
  await call("POST", "/platform/telemetry/toggle", "alice", { enabled: true });

  // Share link: owner creates, others cannot revoke, public read is redacted/read-only.
  r = await call("POST", "/platform/telemetry/share", "alice", { sessionId: "sess-9" });
  assert.equal(r.status, 201);
  const grant = r.body;
  r = await call("DELETE", "/platform/telemetry/shares/" + grant.id, "bob");
  assert.equal(r.status, 404);
  r = await routes.handlePublic({ method: "GET", pathname: grant.path });
  assert.equal(r.status, 200);
  assert.equal(r.body.readOnly, true);
  assert.ok(!JSON.stringify(r.body).includes(SECRET));
  r = await routes.handlePublic({ method: "GET", pathname: "/platform/shared/wkt_" + "q".repeat(43) });
  assert.equal(r.status, 404);

  // Connectors: registry, connect plan, risk, connect validation.
  r = await call("GET", "/platform/connectors", "alice");
  assert.ok(r.body.connectors.some((c) => c.id === "gmail"));
  r = await call("GET", "/platform/connectors/gmail/connect-plan", "alice");
  assert.equal(r.body.plan.kind, "oauth");
  r = await call("POST", "/platform/connectors/gmail/risk", "alice", { action: "email.send" });
  assert.equal(r.body.risk, "approval");
  r = await call("POST", "/platform/connectors/gmail/connect", "alice", {});
  assert.equal(r.status, 400);
  assert.deepEqual(r.body.missing.sort(), ["clientId", "clientSecret", "refreshToken"]);
  r = await call("POST", "/platform/connectors/github/connect", "alice", { token: "ghp_" + "x".repeat(20) });
  assert.equal(r.status, 200);
  assert.equal(r.body.connected, true);

  // Approvals: enqueue duplicate refused; dispatch only after approve; exactly once.
  const enq = await call("POST", "/platform/approvals", "alice", { idempotencyKey: "email:r1", action: "email.send", connector: "gmail", title: "Send " + SECRET });
  assert.equal(enq.status, 201);
  const dup = await call("POST", "/platform/approvals", "alice", { idempotencyKey: "email:r1", action: "email.send", connector: "gmail", title: "dup" });
  assert.equal(dup.body.duplicate, true);
  const id = enq.body.approval.id;
  r = await call("POST", `/platform/approvals/${id}/dispatch`, "alice", {});
  assert.equal(r.status, 409, "dispatch before approval refused");
  assert.equal(dispatched, 0);
  r = await call("POST", `/platform/approvals/${id}/resolve`, "bob", { decision: "approve" });
  assert.equal(r.status, 404, "bob cannot resolve alice's approval");
  r = await call("POST", `/platform/approvals/${id}/resolve`, "alice", { decision: "approve" });
  assert.equal(r.status, 200);
  r = await call("POST", `/platform/approvals/${id}/resolve`, "alice", { decision: "approve" });
  assert.equal(r.status, 409, "duplicate resolve refused");
  r = await call("POST", `/platform/approvals/${id}/dispatch`, "alice", {});
  assert.equal(r.status, 200);
  assert.equal(r.body.approval.status, "succeeded");
  assert.equal(dispatched, 1);
  r = await call("POST", `/platform/approvals/${id}/dispatch`, "alice", {});
  assert.equal(r.status, 409, "duplicate dispatch refused");
  assert.equal(dispatched, 1);
  // Telemetry recorded approval.requested + resolved + connector.action (no secrets).
  r = await call("GET", "/platform/telemetry", "alice");
  const types = r.body.events.map((e) => e.type);
  assert.ok(types.includes("approval.requested"));
  assert.ok(types.includes("approval.resolved"));
  assert.ok(types.includes("connector.action"));
  assert.ok(!JSON.stringify(r.body).includes(SECRET));
});

test("platform routes: uncertain dispatch surfaces and is never auto-resent over HTTP", async () => {
  const dir = tmp("winkit-platform-routes-uncertain-");
  let calls = 0;
  const routes = createPlatformRoutes({
    home: dir,
    dispatchAction: async () => { calls++; throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }); },
  });
  const call = (method, pathname, body = {}) => routes.handle({ method, pathname, userId: "alice", body });
  const { body } = await call("POST", "/platform/approvals", { idempotencyKey: "email:u1", action: "email.send", connector: "gmail", title: "Send" });
  const id = body.approval.id;
  await call("POST", `/platform/approvals/${id}/resolve`, { decision: "approve" });
  let r = await call("POST", `/platform/approvals/${id}/dispatch`, {});
  assert.equal(r.body.approval.status, "uncertain");
  assert.equal(calls, 1);
  r = await call("POST", `/platform/approvals/${id}/dispatch`, {});
  assert.equal(r.status, 409);
  assert.equal(calls, 1, "never auto-resent");
  // Reauthorize requires confirm:true, then dispatch runs once more.
  r = await call("POST", `/platform/approvals/${id}/reauthorize`, { confirm: false });
  assert.equal(r.status, 428);
  r = await call("POST", `/platform/approvals/${id}/reauthorize`, { confirm: true, note: "checked: not sent" });
  assert.equal(r.status, 200);
  r = await call("POST", `/platform/approvals/${id}/dispatch`, {});
  assert.equal(r.body.approval.status, "uncertain");
  assert.equal(calls, 2);
});

test("platform relay routes: bearer-token auth isolation in the route module", async () => {
  const dir = tmp("winkit-platform-relay-routes-");
  const store = new RelayStore({ dir });
  const routes = createPlatformRoutes({ home: dir, relay: store });
  const alice = store.registerUser("alice@example.com");
  const bob = store.registerUser("bob@example.com");
  const h = (token) => ({ rawHeaders: { authorization: "Bearer " + token } });
  let r = await routes.handle({ method: "POST", pathname: "/platform/relay/sessions", auth: h(alice.token), body: { sessionId: "s1", workspaceId: "w1" } });
  assert.equal(r.status, 200);
  r = await routes.handle({ method: "GET", pathname: "/platform/relay/sessions/s1", auth: h(bob.token) });
  assert.equal(r.status, 404);
  r = await routes.handle({ method: "GET", pathname: "/platform/relay/sessions/s1/resume", auth: h(alice.token) });
  assert.equal(r.status, 200);
  assert.equal(r.body.compute, "local");
});

test("daemon: platform routes mounted behind auth; public share route works; cross-user isolation holds", async () => {
  const home = tmp("winkit-platform-daemon-");
  const port = await freePort();
  const base = "http://127.0.0.1:" + port;
  const child = spawn(process.execPath, ["public/winkit.mjs", "http://localhost:3000", "--no-open"], {
    env: { ...process.env, WINKIT_HOME: home, WINKIT_PORT: String(port), WINKIT_NO_AUTO_DOCKER: "1", WINKIT_RELAY_MINT: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let code = "";
  child.stdout.on("data", (d) => {
    const m = String(d).match(/pair=([A-Za-z0-9_-]+)/g);
    if (m) code = m[m.length - 1].slice(5);
  });
  try {
    for (let i = 0; i < 80 && !code; i++) {
      try { if ((await fetch(base + "/ping")).ok && code) break; } catch {}
      await new Promise((res) => setTimeout(res, 100));
    }
    assert.ok(code, "daemon printed a pairing code");
    const origin = { origin: "http://localhost:3000" };
    // Unauthenticated platform routes are 401.
    assert.equal((await fetch(base + "/platform/telemetry", { headers: origin })).status, 401);
    assert.equal((await fetch(base + "/platform/approvals", { headers: origin })).status, 401);
    assert.equal((await fetch(base + "/platform/connectors", { headers: origin })).status, 401);

    // Pair two independent sessions with distinct namespaces (two users).
    const pair = async (workspaceId) => {
      // Each pair needs a fresh one-time code; fetch one via /auth/pair/new? The
      // daemon prints one at boot and re-issues on failure — the local-pair
      // secret file is simpler: use it.
      const secret = fs.readFileSync(path.join(home, "local-pair"), "utf8").trim();
      const r = await fetch(base + "/auth/local-pair", {
        method: "POST",
        headers: { "content-type": "application/json", ...origin },
        body: JSON.stringify({ secret, workspaceId }),
      });
      assert.equal(r.status, 200);
      return (await r.json()).token;
    };
    const aliceTok = await pair("alice");
    const bobTok = await pair("bob");
    const authFor = (t) => ({ ...origin, authorization: "Bearer " + t, "content-type": "application/json" });

    // Alice records telemetry under her namespace.
    const rec = await fetch(base + "/platform/telemetry", {
      method: "POST",
      headers: authFor(aliceTok),
      body: JSON.stringify({ type: "tool.call", actor: "agent", title: "Build", detail: "make " + SECRET, tokens: 5, cost: 0.02, files: ["/Users/alice/x"], route: "workspace", status: "ok" }),
    });
    assert.equal(rec.status, 201, await rec.clone().text());
    const listA = await (await fetch(base + "/platform/telemetry", { headers: authFor(aliceTok) })).json();
    assert.equal(listA.events.length, 1);
    assert.ok(!JSON.stringify(listA).includes(SECRET));
    // Bob sees an empty journal (isolation by authenticated namespace).
    const listB = await (await fetch(base + "/platform/telemetry", { headers: authFor(bobTok) })).json();
    assert.deepEqual(listB.events, []);

    // Share link: created by alice, readable publicly without auth, redacted, read-only.
    const made = await (await fetch(base + "/platform/telemetry/share", { method: "POST", headers: authFor(aliceTok), body: JSON.stringify({ sessionId: "sess-1" }) })).json();
    assert.match(made.token, /^wkt_/);
    const pub = await fetch(base + made.path, { headers: origin });
    assert.equal(pub.status, 200);
    const shared = await pub.json();
    assert.equal(shared.readOnly, true);
    assert.equal(shared.replay.steps.length, 1);
    assert.ok(!JSON.stringify(shared).includes(SECRET));
    // Bob cannot revoke alice's share.
    assert.equal((await fetch(base + "/platform/telemetry/shares/" + made.id, { method: "DELETE", headers: authFor(bobTok) })).status, 404);
    // Alice can, after which the public link is gone.
    assert.equal((await fetch(base + "/platform/telemetry/shares/" + made.id, { method: "DELETE", headers: authFor(aliceTok) })).status, 200);
    assert.equal((await fetch(base + made.path, { headers: origin })).status, 404);

    // Connector registry available to authenticated clients.
    const conns = await (await fetch(base + "/platform/connectors", { headers: authFor(aliceTok) })).json();
    assert.ok(conns.connectors.some((c) => c.id === "github"));

    // Approvals: alice enqueues; duplicate refused; bob cannot resolve.
    const enq = await (await fetch(base + "/platform/approvals", { method: "POST", headers: authFor(aliceTok), body: JSON.stringify({ idempotencyKey: "d:1", action: "drive.delete", connector: "drive", title: "Delete file" }) })).json();
    const dup = await (await fetch(base + "/platform/approvals", { method: "POST", headers: authFor(aliceTok), body: JSON.stringify({ idempotencyKey: "d:1", action: "drive.delete", connector: "drive", title: "Delete file" }) })).json();
    assert.equal(dup.duplicate, true);
    assert.equal(dup.approval.id, enq.approval.id);
    assert.equal((await fetch(base + "/platform/approvals/" + enq.approval.id + "/resolve", { method: "POST", headers: authFor(bobTok), body: JSON.stringify({ decision: "approve" }) })).status, 404);

    // Relay mounts before the pairing auth gate with its own bearer identity:
    // no relay token → 401; minting is opt-in (env off by default) → 403 even
    // with the operator token (gate stays closed unless the owner enables it).
    assert.equal((await fetch(base + "/platform/relay/sessions", { headers: origin })).status, 401);
    const operator = fs.readFileSync(path.join(home, "token"), "utf8").trim();
    const mint = await fetch(base + "/platform/relay/users", {
      method: "POST",
      headers: { ...origin, authorization: "Bearer " + operator, "content-type": "application/json" },
      body: JSON.stringify({ email: "alice@example.com" }),
    });
    assert.equal(mint.status, 403);
  } finally {
    child.kill("SIGTERM");
  }
});

test("telemetry journal integration: createPlatformRoutes accepts injected stores", async () => {
  const dir = tmp("winkit-platform-inject-");
  const telemetry = new TelemetryJournal({ dir: path.join(dir, "t"), now: () => 1_700_000_000_000 });
  const shares = new PlatformShareStore({ dir: path.join(dir, "s"), now: () => 1_700_000_000_000 });
  const approvals = new ApprovalQueue({ dir: path.join(dir, "a"), now: () => 1_700_000_000_000 });
  const relay = new RelayStore({ dir: path.join(dir, "r"), now: () => 1_700_000_000_000 });
  const routes = createPlatformRoutes({ home: dir, telemetry, shares, approvals, relay });
  assert.equal(routes.telemetryJournal, telemetry);
  assert.equal(routes.shareStore, shares);
  assert.equal(routes.approvalQueue, approvals);
  assert.equal(routes.relayStore, relay);
});

test("platform routes: lifecycle telemetry failure never fails a completed primary op; batch is atomic", async () => {
  const dir = tmp("winkit-platform-telemetry-fail-");
  const routes = createPlatformRoutes({ home: dir, dispatchAction: async () => ({ ok: true }) });
  // Connector name with characters invalid in a telemetry route used to make
  // enqueue 400 / resolve 500 / dispatch 500 AFTER each op had persisted.
  const enq = await routes.handle({ method: "POST", pathname: "/platform/approvals", userId: "alice", body: { idempotencyKey: "k1", action: "gmail.send", connector: "my connector!" } });
  assert.equal(enq.status, 201);
  const id = enq.body.approval.id;
  const res = await routes.handle({ method: "POST", pathname: "/platform/approvals/" + id + "/resolve", userId: "alice", body: { decision: "approve" } });
  assert.equal(res.status, 200);
  assert.equal(res.body.approval.status, "approved");
  const disp = await routes.handle({ method: "POST", pathname: "/platform/approvals/" + id + "/dispatch", userId: "alice", body: {} });
  assert.equal(disp.status, 200);
  assert.equal(disp.body.approval.status, "succeeded");

  // Batch with one invalid event appends nothing (retry-safe).
  const batch = await routes.handle({ method: "POST", pathname: "/platform/telemetry", userId: "bob", body: { events: [
    { id: "evt_batch1", ts: 1_700_000_000_000, type: "message", actor: "agent", title: "ok" },
    { id: "evt_batch2", ts: 1_700_000_000_000, type: "bogus.type", actor: "agent", title: "bad" },
  ] } });
  assert.equal(batch.status, 400);
  assert.equal(routes.telemetryJournal.list("bob").length, 0, "no partial batch append");
});
