/**
 * Live PostgreSQL parity test (docs/notes/05).
 *
 * Skipped in the default `npm test` run. Point it at a disposable database to
 * exercise the real Drizzle schema + server persistence paths:
 *
 *   TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/app_db \
 *     node --import ./tests/register-ts-loader.mjs --test tests/persistence-live.test.mjs
 *
 * The suite pushes no DDL itself beyond the idempotent `ensure*Tables` helpers,
 * so run `drizzle-kit push` first to prove the schema matches.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TEST_URL = process.env.TEST_DATABASE_URL || "";

if (!TEST_URL) {
  test("live Postgres persistence", { skip: "set TEST_DATABASE_URL to run the database parity suite" }, () => {});
} else {
  // src/db reads DATABASE_URL at import time, so set it before the dynamic imports below.
  process.env.DATABASE_URL = TEST_URL;
  process.env.WINKIT_HOME = process.env.WINKIT_HOME || fs.mkdtempSync(path.join(os.tmpdir(), "winkit-live-auth-"));
  process.env.WINKIT_AUTH_SECRET = process.env.WINKIT_AUTH_SECRET || "live-test-secret";

  const persistence = await import("../src/lib/server/persistence.ts");
  const auth = await import("../src/lib/server/auth.ts");
  const { pool } = await import("../src/db/index.ts");
  const { db } = await import("../src/db/index.ts");
  const { sessions: sessionsTable, users: usersTable, runs: runsTable, runEvents } = await import("../src/db/schema.ts");
  const { eq, count } = await import("drizzle-orm");

  const runEventCount = async (runId) => {
    const rows = await db.select({ n: count() }).from(runEvents).where(eq(runEvents.runId, runId));
    return Number(rows[0]?.n ?? 0);
  };

  const unique = () => crypto.randomBytes(6).toString("hex");
  const OWNER = "test-owner-" + unique();
  const OTHER = "test-owner-" + unique();
  const RUN = "run_" + unique();

  test("users + auth_sessions live in Postgres and cookies resolve", async () => {
    const email = `live.${unique()}@example.test`;
    const user = await auth.registerUser(email, "correct horse battery staple", { bypassSignupGate: true });
    assert.equal(user.email, email);
    assert.equal(await auth.authenticateUser(email, "wrong password"), null, "wrong password rejected");
    const again = await auth.authenticateUser(email, "correct horse battery staple");
    assert.equal(again?.id, user.id, "scrypt verifies against the stored hash");

    const { cookieValue, session } = await auth.createSession(user.id);
    const header = `${auth.SESSION_COOKIE}=${encodeURIComponent(cookieValue)}`;
    assert.equal((await auth.userFromCookieHeader(header))?.id, user.id, "signed cookie resolves the user");
    assert.equal(await auth.userFromCookieHeader("winkit_auth=forged.signature"), null, "unsigned cookie rejected");

    const row = await pool.query("select * from auth_sessions where id = $1", [session.id]);
    assert.equal(row.rows[0]?.user_id, user.id);
    assert.equal(row.rows[0]?.token_hash, crypto.createHash("sha256").update(cookieValue.slice(0, cookieValue.lastIndexOf("."))).digest("hex"));

    const drizzleUser = await db.select().from(usersTable).where(eq(usersTable.id, user.id));
    assert.equal(drizzleUser[0]?.email, email, "Drizzle reads the same users row");

    await auth.destroySession(header);
    assert.equal(await auth.userFromCookieHeader(header), null, "logout deletes the auth_session");

    const updated = await auth.updateUser(user.id, { role: "admin", tier: "paid" });
    assert.equal(updated?.role, "admin");
    assert.equal((await auth.findUserByEmail(email))?.tier, "paid");

    await pool.query("delete from users where id = $1", [user.id]);
    assert.equal(await auth.findUserByEmail(email), null, "cascade removed the user and sessions");
  });

  test("sessions/runs/events/contexts/checkpoints replay and are idempotent", async () => {
    const created = await persistence.createSession(OWNER, { title: "Deploy 50% rollout", workspaceId: "ws-live" });
    assert.ok(created?.id);
    const sid = created.id;

    const contexts = [
      { kind: "repo", label: "acme/winkit", source: "attached", uri: "https://github.com/acme/winkit" },
      { kind: "file", label: "src/lib/agent.ts", source: "agent" },
      { kind: "image", label: "shot.png", source: "agent" },
      { kind: "bogus", label: "ignored" },
    ];
    const first = await persistence.ingestEvents(OWNER, sid, {
      runId: RUN,
      run: { status: "running", prompt: "Deploy the 50% rollout", configSnapshot: { fingerprint: "abc" } },
      claudeSessionId: "claude-live-1",
      events: [
        { seq: 1, kind: "user", text: "Deploy the 50% rollout", payload: { type: "user" } },
        { seq: 2, kind: "assistant", text: "Starting deploy", payload: { type: "assistant" } },
        { seq: 2, kind: "assistant", text: "duplicate seq ignored", payload: {} },
        { seq: 0, kind: "assistant", text: "invalid seq ignored" },
      ],
      contexts,
      checkpoints: [{ seq: 1, label: "pre-turn", gitRef: "sha-pre" }],
    });
    assert.ok(first);
    assert.equal(first.inserted, 2, "duplicate and invalid seqs are skipped");
    assert.equal(first.lastSeq, 2);

    const replay = await persistence.getSession(OWNER, sid);
    assert.equal(replay.session.claudeSessionId, "claude-live-1");
    assert.equal(replay.runs.length, 1);
    assert.equal(replay.runs[0].prompt, "Deploy the 50% rollout");
    assert.equal(replay.activeRun?.id, RUN, "a running run is resumable");
    assert.deepEqual(replay.events.map((e) => e.seq), [1, 2], "events replay in seq order");
    assert.deepEqual(replay.contexts.map((c) => c.kind).sort(), ["file", "image", "repo"], "unknown kinds are not stored");
    assert.equal(replay.contexts.find((c) => c.kind === "repo").uri, "https://github.com/acme/winkit");
    assert.equal(replay.checkpoints.length, 1);
    assert.equal(replay.checkpoints[0].gitRef, "sha-pre");

    // A replayed ingest (browser reconnect) must not duplicate rows or regress last_seq.
    const retried = await persistence.ingestEvents(OWNER, sid, {
      runId: RUN,
      events: [{ seq: 1, kind: "user", text: "Deploy the 50% rollout", payload: {} }],
      checkpoints: [{ seq: 1, label: "pre-turn", gitRef: "sha-pre" }],
    });
    assert.equal(retried.inserted, 0);
    assert.equal(retried.lastSeq, 2);
    const rows = await runEventCount(RUN);
    assert.equal(rows, 2, "retry did not duplicate run_events");

    // Extend after a disconnect, then finish the run.
    const extended = await persistence.ingestEvents(OWNER, sid, { runId: RUN, events: [{ seq: 3, kind: "result", text: "deployed", payload: { type: "result" } }] });
    assert.equal(extended.lastSeq, 3);
    assert.ok(await persistence.setRunStatus(OWNER, sid, RUN, "completed"));
    const done = await persistence.getSession(OWNER, sid);
    assert.equal(done.activeRun, null, "a completed run is no longer active");
    assert.equal(done.runs[0].status, "completed");
    assert.ok(done.runs[0].endedAt, "terminal status stamps ended_at");
    assert.deepEqual(done.events.map((e) => e.seq), [1, 2, 3]);

    // Drizzle reads the same rows the raw persistence layer wrote.
    const drizzleRun = await db.select().from(runsTable).where(eq(runsTable.id, RUN));
    assert.equal(drizzleRun[0]?.status, "completed");
    assert.equal(drizzleRun[0]?.lastSeq, 3);

    const hits = await persistence.searchSessions(OWNER, "50%");
    assert.equal(hits[0]?.id, sid, "LIKE wildcard in the query is escaped");

    const pinned = await persistence.updateSession(OWNER, sid, { pinned: true, title: "Deploy 50% rollout (done)" });
    assert.equal(pinned.pinned, true);
    assert.equal((await persistence.listSessions(OWNER))[0].id, sid);
    await persistence.updateSession(OWNER, sid, { archived: true });
    assert.equal((await persistence.listSessions(OWNER)).some((s) => s.id === sid), false, "archived sessions leave the default list");
    assert.equal((await persistence.listSessions(OWNER, 100, { includeArchived: true })).some((s) => s.id === sid), true);
  });

  test("ownership is enforced and deletes cascade across every table", async () => {
    const created = await persistence.createSession(OWNER, { title: "Owned session" });
    const sid = created.id;
    await persistence.ingestEvents(OWNER, sid, {
      runId: "run_" + unique(),
      events: [{ seq: 1, kind: "user", text: "hello", payload: {} }],
      contexts: [{ kind: "file", label: "a.ts" }],
      checkpoints: [{ seq: 1, label: "turn", gitRef: "sha" }],
    });
    const bundle = await persistence.getSession(OWNER, sid);
    const runId = bundle.runs[0].id;

    assert.equal(await persistence.getSession(OTHER, sid), null, "another owner cannot read the session");
    assert.equal(await persistence.updateSession(OTHER, sid, { title: "hijack" }), null);
    assert.equal(await persistence.ingestEvents(OTHER, sid, { runId, events: [{ seq: 2 }] }), null, "another owner cannot append");
    assert.equal(await persistence.deleteSession(OTHER, sid), false);

    assert.equal(await persistence.deleteSession(OWNER, sid), true);
    assert.equal(await persistence.getSession(OWNER, sid), null);
    assert.equal(await countRows("runs", "session_id", sid), 0, "runs cascade");
    assert.equal(await countRows("run_events", "run_id", runId), 0, "run_events cascade");
    assert.equal(await countRows("contexts", "session_id", sid), 0, "contexts cascade");
    assert.equal(await countRows("checkpoints", "session_id", sid), 0, "checkpoints cascade");

    // The Drizzle session row is gone too.
    const gone = await db.select().from(sessionsTable).where(eq(sessionsTable.id, sid));
    assert.equal(gone.length, 0);
  });

  test("/api/sessions/* route handlers persist, replay and clean up over Postgres", async () => {
    const collection = await import("../src/app/api/sessions/route.ts");
    const item = await import("../src/app/api/sessions/[id]/route.ts");
    const eventsRoute = await import("../src/app/api/sessions/[id]/events/route.ts");
    // No accounts remain at this point, so loginRequirement() is "auto" → owner "local".
    const post = await collection.POST(
      new Request("http://localhost/api/sessions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Route parity " + unique(), workspaceId: "ws-route" }),
      }),
    );
    assert.equal(post.status, 201);
    const { session } = await post.json();
    assert.ok(session.id);

    const list = await collection.GET(new Request("http://localhost/api/sessions"));
    assert.equal(list.status, 200);
    const listBody = await list.json();
    assert.equal(listBody.mode, "postgres");
    assert.ok(listBody.sessions.some((s) => s.id === session.id), "the new session lists under the local owner");

    const ctx = { params: Promise.resolve({ id: session.id }) };
    const runId = "run_" + unique();
    const ingest = await eventsRoute.POST(
      new Request(`http://localhost/api/sessions/${session.id}/events`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          runId,
          run: { status: "running", prompt: "route prompt" },
          events: [{ seq: 1, kind: "assistant", text: "route event", payload: { type: "assistant" } }],
          contexts: [{ kind: "file", label: "route.ts" }],
          checkpoints: [{ label: "turn", seq: 1 }],
        }),
      }),
      ctx,
    );
    assert.equal(ingest.status, 200);
    assert.equal((await ingest.json()).inserted, 1);

    const detail = await item.GET(new Request(`http://localhost/api/sessions/${session.id}`), ctx);
    assert.equal(detail.status, 200);
    const bundle = await detail.json();
    assert.equal(bundle.mode, "postgres");
    assert.equal(bundle.events.length, 1);
    assert.equal(bundle.contexts[0].label, "route.ts");

    const patched = await item.PATCH(
      new Request(`http://localhost/api/sessions/${session.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "renamed route", pinned: true }) }),
      ctx,
    );
    assert.equal(patched.status, 200);
    const patchedSession = (await patched.json()).session;
    assert.equal(patchedSession.title, "renamed route");
    assert.equal(patchedSession.pinned, true);

    const stopped = await eventsRoute.PATCH(
      new Request(`http://localhost/api/sessions/${session.id}/events`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ runId, status: "stopped" }) }),
      ctx,
    );
    assert.equal(stopped.status, 200);
    assert.equal((await stopped.json()).run.status, "stopped");

    const removed = await item.DELETE(new Request(`http://localhost/api/sessions/${session.id}`, { method: "DELETE" }), ctx);
    assert.equal(removed.status, 200);
    assert.equal((await item.GET(new Request(`http://localhost/api/sessions/${session.id}`), ctx)).status, 404);
  });

  test("IndexedDB fallback bundle shape matches the Postgres bundle", async () => {
    // storage.ts targets the browser; assert the shared document shapes the
    // fallback consumes so a replayed Postgres bundle is drop-in compatible.
    const created = await persistence.createSession(OWNER, { title: "Shape parity" });
    await persistence.ingestEvents(OWNER, created.id, {
      runId: "run_" + unique(),
      run: { status: "paused", prompt: "parity" },
      events: [{ seq: 1, kind: "event", payload: { type: "result" } }],
      contexts: [{ kind: "file", label: "x.ts", source: "attached" }],
      checkpoints: [{ seq: 1, label: "turn", gitRef: "sha" }],
    });
    const b = await persistence.getSession(OWNER, created.id);
    assert.deepEqual(Object.keys(b).sort(), ["activeRun", "checkpoints", "contexts", "events", "runs", "session"]);
    assert.deepEqual(
      Object.keys(b.session).filter((k) => ["id", "title", "workspaceId", "claudeSessionId", "providerProfileId", "createdAt", "updatedAt", "archivedAt", "pinned"].includes(k)).sort(),
      ["archivedAt", "claudeSessionId", "createdAt", "id", "pinned", "providerProfileId", "title", "updatedAt", "workspaceId"],
    );
    for (const e of b.events) assert.deepEqual(Object.keys(e).sort(), ["kind", "payload", "runId", "seq"]);
    for (const c of b.contexts) assert.ok(["id", "kind", "label", "source", "uri", "pinned"].every((k) => k in c));
    assert.equal(b.activeRun?.status, "paused", "paused runs stay resumable");
    await persistence.deleteSession(OWNER, created.id);
  });

  test("cleanup", async () => {
    await pool.query("delete from sessions where owner_id = any($1)", [[OWNER, OTHER]]);
  });
}

async function countRows(table, column, value) {
  const allowed = new Set(["runs:session_id", "run_events:run_id", "contexts:session_id", "checkpoints:session_id"]);
  if (!allowed.has(`${table}:${column}`)) throw new Error("unexpected count target");
  const r = await (await import("../src/db/index.ts")).pool.query(`select count(*)::int as n from ${table} where ${column} = $1`, [value]);
  return Number(r.rows[0]?.n ?? 0);
}


