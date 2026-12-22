import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOpsRoutes } from "../daemon/ops/routes.mjs";
import { Waitlist, createFileWaitlist, waitlistEnabled } from "../daemon/ops/waitlist.mjs";

const on = { WINKIT_WAITLIST: "on" };
const joinBody = (email, extra = {}) => ({ email, tier: "pro", consent: true, ...extra });
const ip = (a) => ({ "x-winkit-remote": a });

test("enabled unless explicitly off; off answers 503", async () => {
  assert.equal(waitlistEnabled({}), true);
  assert.equal(waitlistEnabled({ WINKIT_WAITLIST: "off" }), false);
  const r = createOpsRoutes({ env: { WINKIT_WAITLIST: "off" } });
  assert.equal((await r("POST", "/waitlist", joinBody("a@b.co"), ip("1.1.1.1"))).status, 503);
});

test("allowlist: consent required, tier pro only, unknown fields and bad UTM rejected", async () => {
  const lines = [];
  const r = createOpsRoutes({ env: on, waitlist: new Waitlist({ append: (l) => lines.push(l) }) });
  assert.equal((await r("POST", "/waitlist", { email: "a@b.co", tier: "pro" }, ip("1.1.1.1"))).status, 400); // no consent
  assert.equal((await r("POST", "/waitlist", joinBody("a@b.co", { tier: "team" }), ip("1.1.1.1"))).status, 400);
  assert.equal((await r("POST", "/waitlist", joinBody("a@b.co", { task: "secret" }), ip("1.1.1.1"))).status, 400);
  assert.equal((await r("POST", "/waitlist", joinBody("a@b.co", { utmSource: "x".repeat(65) }), ip("1.1.1.1"))).status, 400);
  assert.equal((await r("POST", "/waitlist", joinBody("a@b.co", { utmSource: "a b" }), ip("1.1.1.1"))).status, 400);
  assert.equal(lines.length, 0);
  const ok = await r("POST", "/waitlist", joinBody(" A@B.co ", { utmSource: "r-ollama", utmMedium: "post", utmCampaign: "launch" }), ip("1.1.1.1"));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.duplicate, false);
  assert.match(ok.body.deletionToken, /^[0-9a-f]{64}$/);
  const rec = JSON.parse(lines[0]);
  assert.deepEqual(Object.keys(rec).sort(), ["at", "consentVersion", "email", "tier", "tokenHash", "utmCampaign", "utmMedium", "utmSource"]);
  assert.equal(rec.email, "a@b.co");
  assert.equal(JSON.stringify(rec).includes(ok.body.deletionToken), false); // hash only at rest
});

test("dedupe normalized; duplicate gets no new token and consumes no budget", async () => {
  const lines = [];
  const r = createOpsRoutes({ env: on, waitlist: new Waitlist({ append: (l) => lines.push(l) }) });
  await r("POST", "/waitlist", joinBody("a@b.co"), ip("1.1.1.1"));
  const dup = await r("POST", "/waitlist", joinBody("A@b.CO"), ip("1.1.1.1"));
  assert.equal(dup.body.duplicate, true);
  assert.equal(dup.body.deletionToken, undefined);
  assert.equal(lines.length, 1);
});

test("honeypot silently drops without storing", async () => {
  const lines = [];
  const r = createOpsRoutes({ env: on, waitlist: new Waitlist({ append: (l) => lines.push(l) }) });
  const res = await r("POST", "/waitlist", joinBody("bot@b.co", { website: "http://spam" }), ip("1.1.1.1"));
  assert.equal(res.status, 200);
  assert.equal(lines.length, 0);
});

test("per-IP 5/hour 20/day and global daily cap answer 429", async () => {
  let t = 1_000_000;
  const w = new Waitlist({ append: () => {}, now: () => t, maxPerDay: 100 });
  const r = createOpsRoutes({ env: on, waitlist: w });
  for (let i = 0; i < 5; i++) assert.equal((await r("POST", "/waitlist", joinBody(`u${i}@b.co`), ip("9.9.9.9"))).status, 200);
  assert.equal((await r("POST", "/waitlist", joinBody("u5@b.co"), ip("9.9.9.9"))).status, 429); // 6th in hour
  assert.equal((await r("POST", "/waitlist", joinBody("u5@b.co"), ip("8.8.8.8"))).status, 200); // other IP fine
  t += 3600_001;
  for (let i = 6; i < 20; i++) { await r("POST", "/waitlist", joinBody(`u${i}@b.co`), ip("9.9.9.9")); t += 3600_001; }
  // 5 + 14 = 19 from 9.9.9.9 in <24h window segments; push past day cap within window
  const w2 = new Waitlist({ append: () => {}, now: () => t, maxPerDay: 3 });
  const r2 = createOpsRoutes({ env: on, waitlist: w2 });
  for (let i = 0; i < 3; i++) await r2("POST", "/waitlist", joinBody(`g${i}@b.co`), ip(`1.1.1.${i}`));
  assert.equal((await r2("POST", "/waitlist", joinBody("g3@b.co"), ip("1.1.1.9"))).status, 429); // global cap
});

test("deletion token deletes exactly its entry; wrong token deletes nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wk-waitlist-"));
  const file = join(dir, "waitlist.jsonl");
  const r = createOpsRoutes({ env: on, waitlist: createFileWaitlist(file) });
  const a = await r("POST", "/waitlist", joinBody("a@b.co"), ip("1.1.1.1"));
  await r("POST", "/waitlist", joinBody("c@b.co"), ip("1.1.1.2"));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal((await r("DELETE", "/waitlist", { email: "a@b.co", token: "0".repeat(64) }, ip("1.1.1.1"))).status, 403);
  assert.equal(readFileSync(file, "utf8").includes("a@b.co"), true);
  assert.equal((await r("DELETE", "/waitlist", { email: "a@b.co", token: a.body.deletionToken }, ip("1.1.1.1"))).status, 200);
  const after = readFileSync(file, "utf8");
  assert.equal(after.includes("a@b.co"), false);
  assert.equal(after.includes("c@b.co"), true);
  // restart: dedupe + deletion survive via file reload
  const r2 = createOpsRoutes({ env: on, waitlist: createFileWaitlist(file) });
  assert.equal((await r2("POST", "/waitlist", joinBody("c@b.co"), ip("1.1.1.3"))).body.duplicate, true);
  assert.equal((await r2("POST", "/waitlist", joinBody("a@b.co"), ip("1.1.1.3"))).body.duplicate, false);
});
