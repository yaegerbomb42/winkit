import test from "node:test";
import assert from "node:assert/strict";
import { MagicLinkStore, SessionStore, accountsEnabled } from "../daemon/ops/auth.mjs";
import { Waitlist, waitlistEnabled } from "../daemon/ops/waitlist.mjs";
import { summarizeStatus } from "../daemon/ops/status.mjs";

test("magic link single-use + expiry", () => {
  let t = 0; const s = new MagicLinkStore({ ttlMs: 1000, now: () => t });
  const tok = s.issue("A@Example.com");
  assert.equal(s.consume(tok).email, "a@example.com");
  assert.equal(s.consume(tok), null);
  const tok2 = s.issue("a@example.com"); t = 2000;
  assert.equal(s.consume(tok2), null);
});
test("session create/lookup/revoke; disabled by default", () => {
  const s = new SessionStore(); const id = s.create("a@example.com");
  assert.equal(s.lookup(id).email, "a@example.com"); s.revoke(id);
  assert.equal(s.lookup(id), null);
  assert.equal(accountsEnabled({}), false); assert.equal(waitlistEnabled({}), false);
});
test("waitlist validate/dedupe/rate-limit, minimal record", () => {
  const lines = []; const w = new Waitlist({ append: (l) => lines.push(l), maxPerHour: 2 });
  assert.equal(w.join({ email: "bad" }).ok, false);
  assert.equal(w.join({ email: "a@example.com", tier: "pro", utmSource: "hn" }).ok, true);
  assert.equal(w.join({ email: "a@example.com" }).duplicate, true);
  assert.equal(w.join({ email: "b@example.com" }).ok, true); // duplicate did not consume budget
  assert.equal(w.join({ email: "c@example.com" }).ok, false); // rate limited: a,b =2 real signups
  const rec = JSON.parse(lines[0]);
  assert.deepEqual(Object.keys(rec).sort(), ["at", "email", "tier", "utmSource"]);
});
test("status summary honest", () => {
  assert.equal(summarizeStatus([{ name: "x", state: "operational" }]).overall, "operational");
  assert.equal(summarizeStatus([{ name: "x", state: "down" }]).overall, "down");
  assert.equal(summarizeStatus([{ name: "x", state: "weird" }]).overall, "degraded");
});

test("waitlist append failure does not mark seen; retry persists", () => {
  let fail = true; const lines = [];
  const w = new Waitlist({ append: (l) => { if (fail) throw new Error("disk full"); lines.push(l); } });
  assert.deepEqual(w.join({ email: "a@example.com" }), { ok: false, error: "storage unavailable" });
  fail = false;
  assert.deepEqual(w.join({ email: "a@example.com" }), { ok: true, duplicate: false });
  assert.equal(lines.length, 1);
});
test("waitlist dedupe survives restart via existing JSONL seed", () => {
  const lines = [];
  const w = new Waitlist({ append: (l) => lines.push(l) });
  w.join({ email: "a@example.com" });
  const w2 = new Waitlist({ append: (l) => lines.push(l), existing: [...lines, "not json", '{"email":"B@Example.com"}', '{"nope":1}'] });
  assert.equal(w2.join({ email: "a@example.com" }).duplicate, true);
  assert.equal(w2.join({ email: "b@example.com" }).duplicate, true);
  assert.equal(lines.length, 1);
});

test("status probe cancels the response body instead of holding the connection", async () => {
  const { probe } = await import("../daemon/ops/status.mjs");
  let cancelled = false;
  const body = new ReadableStream({
    pull(c) { c.enqueue(new Uint8Array(65536).fill(0x78)); },
    cancel() { cancelled = true; },
  });
  const out = await probe("x", "http://127.0.0.1/", async () => new Response(body, { status: 200 }));
  assert.deepEqual(out, { name: "x", state: "operational", detail: "HTTP 200" });
  assert.equal(cancelled, true);
  const degraded = await probe("y", "http://127.0.0.1/", async () => new Response("no", { status: 503 }));
  assert.equal(degraded.state, "degraded");
});
