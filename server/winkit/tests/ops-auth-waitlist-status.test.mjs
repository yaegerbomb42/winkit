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
  assert.equal(w.join({ email: "b@example.com" }).ok, false); // rate limited (bad attempt counted? hits only valid path after checks: a,a =2)
  const rec = JSON.parse(lines[0]);
  assert.deepEqual(Object.keys(rec).sort(), ["at", "email", "tier", "utmSource"]);
});
test("status summary honest", () => {
  assert.equal(summarizeStatus([{ name: "x", state: "operational" }]).overall, "operational");
  assert.equal(summarizeStatus([{ name: "x", state: "down" }]).overall, "down");
  assert.equal(summarizeStatus([{ name: "x", state: "weird" }]).overall, "degraded");
});
