import { test } from "node:test";
import assert from "node:assert/strict";
import { createOpsRoutes } from "../daemon/ops/routes.mjs";
import { Mailer, mailConfigured } from "../daemon/ops/mail.mjs";

const on = { WINKIT_ACCOUNTS: "on", WINKIT_WAITLIST: "on" };

test("disabled flags answer 503 honestly", async () => {
  const r = createOpsRoutes({ env: {} });
  assert.equal((await r("POST", "/waitlist", { email: "a@b.co" })).status, 503);
  assert.equal((await r("POST", "/account/magic-link", { email: "a@b.co" })).status, 503);
  assert.equal(await r("GET", "/nope"), null);
});

test("waitlist join + duplicate + invalid", async () => {
  const lines = [];
  const { Waitlist } = await import("../daemon/ops/waitlist.mjs");
  const r = createOpsRoutes({ env: on, waitlist: new Waitlist({ append: (l) => lines.push(l) }) });
  assert.equal((await r("POST", "/waitlist", { email: "A@B.co", tier: "pro" })).body.duplicate, false);
  assert.equal((await r("POST", "/waitlist", { email: "a@b.co" })).body.duplicate, true);
  assert.equal((await r("POST", "/waitlist", { email: "nope" })).status, 400);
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
  const res = await r("POST", "/waitlist", { email: "a@b.co" });
  assert.equal(res.status, 503);
});
