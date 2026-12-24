import { test } from "node:test";
import assert from "node:assert/strict";
import { createOpsRoutes } from "../daemon/ops/routes.mjs";
import { Mailer, mailConfigured } from "../daemon/ops/mail.mjs";

const on = { WINKIT_ACCOUNTS: "on", WINKIT_WAITLIST: "on" };

test("disabled flags answer 503 honestly", async () => {
  const r = createOpsRoutes({ env: { WINKIT_WAITLIST: "off" } });
  assert.equal((await r("POST", "/waitlist", { email: "a@b.co", tier: "pro", consent: true })).status, 503);
  assert.equal((await r("POST", "/account/magic-link", { email: "a@b.co" })).status, 503);
  assert.equal(await r("GET", "/nope"), null);
});

test("waitlist join + duplicate + invalid", async () => {
  const lines = [];
  const { Waitlist } = await import("../daemon/ops/waitlist.mjs");
  const r = createOpsRoutes({ env: on, waitlist: new Waitlist({ append: (l) => lines.push(l) }) });
  assert.equal((await r("POST", "/waitlist", { email: "A@B.co", tier: "pro", consent: true })).body.duplicate, false);
  assert.equal((await r("POST", "/waitlist", { email: "a@b.co", tier: "pro", consent: true })).body.duplicate, true);
  assert.equal((await r("POST", "/waitlist", { email: "nope", tier: "pro", consent: true })).status, 400);
  assert.equal(lines.length, 1);
});

test("magic link flow: generic issue, verify sets cookie, me, signout, single-use", async () => {
  const sent = [];
  const mailer = new Mailer({ env: on, transport: async (m) => sent.push(m) });
  const r = createOpsRoutes({ env: on, mailer });
  const bad = await r("POST", "/account/magic-link", { email: "not-an-email" });
  assert.equal(bad.status, 200); assert.equal(sent.length, 0); // no enumeration
  await r("POST", "/account/magic-link", { email: "a@b.co" });
  const token = sent[0].text.match(/token=([\w-]+)/)[1];
  const v = await r("POST", "/account/verify", { token });
  assert.equal(v.status, 200); assert.match(v.headers["set-cookie"], /HttpOnly/);
  assert.equal((await r("POST", "/account/verify", { token })).status, 401); // single-use
  const cookie = v.headers["set-cookie"].split(";")[0];
  assert.equal((await r("GET", "/account/me", {}, { cookie })).body.email, "a@b.co");
  await r("POST", "/account/signout", {}, { cookie });
  assert.equal((await r("GET", "/account/me", {}, { cookie })).status, 401);
});

test("mail stub never claims delivery without transport", async () => {
  const m = new Mailer({ env: {} });
  const r = await m.send({ to: "a@b.co", subject: "s", text: "secret-token-body" });
  assert.equal(r.delivered, false);
  assert.equal(JSON.stringify(m.outbox).includes("secret-token-body"), false);
  assert.equal(mailConfigured({}), false);
});

test("waitlist storage failure answers 503, not success", async () => {
  const { Waitlist } = await import("../daemon/ops/waitlist.mjs");
  const r = createOpsRoutes({ env: on, waitlist: new Waitlist({ append: () => { throw new Error("disk full"); } }) });
  const res = await r("POST", "/waitlist", { email: "a@b.co", tier: "pro", consent: true });
  assert.equal(res.status, 503);
});

test("magic-link issue is rate-limited per email and expired/used entries are pruned", async () => {
  const { MagicLinkStore } = await import("../daemon/ops/auth.mjs");
  let t = 0;
  const s = new MagicLinkStore({ ttlMs: 1000, now: () => t, maxPerEmailPerHour: 3 });
  const toks = [s.issue("a@b.co"), s.issue("a@b.co"), s.issue("a@b.co")];
  assert.ok(toks.every(Boolean));
  assert.equal(s.issue("a@b.co"), null); // 4th within the hour: no token, no mail to send
  assert.ok(s.issue("other@b.co")); // limit is per recipient, not global lockout
  assert.equal(s.consume(toks[0]).email, "a@b.co");
  t = 10_000; // all outstanding expired
  s.issue("c@b.co");
  assert.equal(s.byHash.size, 1); // expired + used pruned, only the fresh token remains
  t += 3600_001; // rate window slides
  assert.ok(s.issue("a@b.co"));
});

test("magic-link route: rate-limited and undelivered tokens never verify, answer stays generic", async () => {
  const sent = [];
  const mailer = new Mailer({ env: on, transport: async (m) => sent.push(m) });
  const r = createOpsRoutes({ env: on, mailer });
  for (let i = 0; i < 10; i++) {
    const res = await r("POST", "/account/magic-link", { email: "victim@b.co" });
    assert.equal(res.status, 200); // generic either way: no enumeration oracle
  }
  assert.ok(sent.length <= 5, `mail-bomb: ${sent.length} sends for 10 requests`);

  let captured;
  const failing = new Mailer({ env: on, transport: async (m) => { captured = m.text.match(/token=([\w-]+)/)[1]; throw new Error("down"); } });
  const r2 = createOpsRoutes({ env: on, mailer: failing });
  assert.equal((await r2("POST", "/account/magic-link", { email: "a@b.co" })).status, 200);
  assert.equal((await r2("POST", "/account/verify", { token: captured })).status, 401); // never delivered => revoked
});

test("malformed session cookie answers 401, never throws", async () => {
  const r = createOpsRoutes({ env: on });
  assert.equal((await r("GET", "/account/me", {}, { cookie: "winkit_session=%E0%A4%A" })).status, 401);
  assert.equal((await r("POST", "/account/signout", {}, { cookie: "winkit_session=%E0%A4%A" })).status, 200);
});

test("mailer rejects header injection and bounds the outbox; sessions reject empty email and prune", async () => {
  const m = new Mailer({ env: {}, maxOutbox: 3 });
  assert.equal((await m.send({ to: "a@b.co\r\nBcc: evil@x.co", subject: "s", text: "x" })).ok, false);
  assert.equal((await m.send({ to: "a@b.co", subject: "s\r\nX-Inject: 1", text: "x" })).ok, false);
  for (let i = 0; i < 5; i++) await m.send({ to: "a@b.co", subject: `s${i}`, text: "x" });
  assert.equal(m.outbox.length, 3);
  assert.equal(m.outbox.at(-1).subject, "s4"); // oldest dropped, newest kept

  const { SessionStore } = await import("../daemon/ops/auth.mjs");
  let t = 0;
  const s = new SessionStore({ ttlMs: 1000, now: () => t });
  assert.throws(() => s.create(""));
  assert.throws(() => s.create("not-an-email"));
  const id = s.create("a@b.co");
  t = 10_000;
  assert.equal(s.lookup(id), null);
  assert.equal(s.byHash.size, 0); // expired session pruned on lookup
});
