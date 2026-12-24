// Platform lane: VPS relay — per-user auth isolation, session/workspace/snapshot
// metadata persistence so a user resumes anywhere while compute stays local.
import test from "node:test";
import assert from "node:assert/strict";
import { tmp } from "./helpers.mjs";
import { RelayStore, createRelayRoutes, mintRelayToken, relayTokenHash } from "../daemon/platform/relay.mjs";

function relay(dir, now = () => 1_700_000_000_000) {
  return new RelayStore({ dir, now, maxSessions: 5 });
}

test("relay: per-user tokens, hashed at rest, isolation enforced", () => {
  const dir = tmp("winkit-relay-");
  const store = relay(dir);
  const alice = store.registerUser("alice@example.com");
  const bob = store.registerUser("bob@example.com");
  assert.match(alice.token, /^wkr_[A-Za-z0-9_-]{32,}$/);
  assert.notEqual(alice.token, bob.token);
  const raw = JSON.stringify(store.read());
  assert.ok(!raw.includes(alice.token), "token not stored in plaintext");
  assert.equal(store.verify(alice.token), alice.userId);
  assert.equal(store.verify(alice.token), alice.userId, "verify is read-only, reusable");
  assert.equal(store.verify("wkr_" + "x".repeat(43)), null);
  assert.equal(store.verify("nonsense"), null);
  assert.equal(mintRelayToken().startsWith("wkr_"), true);
  assert.equal(relayTokenHash(alice.token).length, 64);
  // Register with same email returns same user id, new token.
  const again = store.registerUser("alice@example.com");
  assert.equal(again.userId, alice.userId);
  assert.equal(store.verify(again.token), alice.userId);
});

test("relay: session/workspace/snapshot metadata CRUD with strict isolation", () => {
  const dir = tmp("winkit-relay-sessions-");
  const store = relay(dir);
  const alice = store.registerUser("alice@example.com").userId;
  const bob = store.registerUser("bob@example.com").userId;

  const s = store.upsertSession(alice, {
    sessionId: "sess-1",
    workspaceId: "ws-local-1",
    machineId: "mac-mini",
    workspacePath: "/Users/alice/project",
    snapshot: { gitHead: "abc123", files: 42, bytes: 1024 },
  });
  assert.equal(s.sessionId, "sess-1");
  assert.equal(s.workspacePath, "/Users/alice/project");
  assert.ok(s.createdAt && s.updatedAt);

  // Isolation: bob sees nothing of alice's, cannot read/update/delete.
  assert.deepEqual(store.listSessions(bob), []);
  assert.equal(store.getSession(bob, "sess-1"), null);
  assert.throws(() => store.upsertSession(bob, { sessionId: "sess-1", workspaceId: "bob-ws" }), (e) => e.code === "session_owned_by_other");
  assert.equal(store.deleteSession(bob, "sess-1"), false);
  assert.ok(store.getSession(alice, "sess-1"));

  // Update preserves creation, bumps updatedAt, merges snapshot.
  const updated = store.upsertSession(alice, { sessionId: "sess-1", workspaceId: "ws-local-1", machineId: "linux-box", snapshot: { gitHead: "def456" }, status: "paused" });
  assert.equal(updated.createdAt, s.createdAt);
  assert.equal(updated.machineId, "linux-box");
  assert.deepEqual(updated.snapshot, { gitHead: "def456", files: 42, bytes: 1024 });
  assert.equal(updated.status, "paused");
  assert.equal(store.listSessions(alice).length, 1);

  // Resume-anywhere view: a second machine sees the metadata and last snapshot pointer.
  const resume = store.resumePayload(alice, "sess-1");
  assert.equal(resume.session.workspaceId, "ws-local-1");
  assert.equal(resume.compute, "local");
  assert.equal(resume.session.snapshot.gitHead, "def456");
  assert.equal(store.resumePayload(bob, "sess-1"), null);

  // Max sessions per user enforced.
  for (let i = 2; i <= 6; i++) store.upsertSession(alice, { sessionId: "sess-" + i, workspaceId: "ws", machineId: "m" });
  assert.equal(store.listSessions(alice).length, 5, "maxSessions cap");
  assert.equal(store.getSession(alice, "sess-1"), null, "oldest evicted");
  assert.throws(() => store.upsertSession("", { sessionId: "x" }), /user/);

  // Delete scoped to owner.
  assert.equal(store.deleteSession(alice, "sess-2"), true);
  assert.equal(store.getSession(alice, "sess-2"), null);
});

test("relay HTTP routes: auth required, per-user isolation over the wire", async () => {
  const dir = tmp("winkit-relay-http-");
  const store = relay(dir);
  const alice = store.registerUser("alice@example.com").userId;
  const bob = store.registerUser("bob@example.com").userId;
  const routes = createRelayRoutes({ store });
  const call = (method, pathname, { token, body } = {}) => routes.handle({ method, pathname, headers: token ? { authorization: "Bearer " + token } : {}, body: body || {} });

  // Unauthenticated is 401.
  assert.equal((await call("GET", "/platform/relay/sessions")).status, 401);
  assert.equal((await call("POST", "/platform/relay/sessions", { body: { sessionId: "s" } })).status, 401);

  // Register route mints a token once (admin/owner action; no self-serve enumeration).
  const reg = await call("POST", "/platform/relay/users", { body: { email: "carol@example.com" } });
  assert.equal(reg.status, 201);
  assert.match(reg.body.token, /^wkr_/);
  assert.equal((await call("POST", "/platform/relay/users", { body: { email: "not-an-email" } })).status, 400);

  // Alice stores a session, Bob cannot see it.
  const aliceTok = store.registerUser("alice@example.com").token;
  const bobTok = store.registerUser("bob@example.com").token;
  const put = await call("POST", "/platform/relay/sessions", { token: aliceTok, body: { sessionId: "sess-h1", workspaceId: "w1", machineId: "m1", workspacePath: "/home/alice/p", snapshot: { gitHead: "aaa" } } });
  assert.equal(put.status, 200);
  const mine = await call("GET", "/platform/relay/sessions", { token: aliceTok });
  assert.deepEqual(mine.body.sessions.map((s) => s.sessionId), ["sess-h1"]);
  const theirs = await call("GET", "/platform/relay/sessions", { token: bobTok });
  assert.deepEqual(theirs.body.sessions, []);
  const peek = await call("GET", "/platform/relay/sessions/sess-h1", { token: bobTok });
  assert.equal(peek.status, 404, "uniform 404, no existence leak");
  const del = await call("DELETE", "/platform/relay/sessions/sess-h1", { token: bobTok });
  assert.equal(del.status, 404);
  const resume = await call("GET", "/platform/relay/sessions/sess-h1/resume", { token: aliceTok });
  assert.equal(resume.status, 200);
  assert.equal(resume.body.compute, "local");
  assert.equal(resume.body.session.snapshot.gitHead, "aaa");

  // Persistence across reload.
  const routes2 = createRelayRoutes({ store: relay(dir) });
  const again = await routes2.handle({ method: "GET", pathname: "/platform/relay/sessions/sess-h1", headers: { authorization: "Bearer " + aliceTok } });
  assert.equal(again.status, 200);
  assert.equal(again.body.session.workspaceId, "w1");
});

test("relay: snapshot bounded + redacted", () => {
  const store = relay(tmp("winkit-relay-snapshot-"));
  const { userId } = store.registerUser("alice@example.com");
  const snap = { token: "sk-ant-" + "relaysnap".repeat(3) };
  for (let i = 0; i < 500; i++) snap["k" + i] = "v".repeat(600);
  const s = store.upsertSession(userId, { sessionId: "s1", workspacePath: "/home/alice/proj", snapshot: snap });
  assert.ok(Object.keys(s.snapshot).length <= 32, "snapshot key cap");
  assert.ok(!JSON.stringify(s).includes("relaysnap"), "snapshot secret never persisted");
  assert.equal(s.workspacePath, "/home/alice/proj", "own workspace path verbatim for resume");
  const raw = JSON.stringify(store.read());
  assert.ok(raw.length < 64 * 1024, "relay record stays small");
});
