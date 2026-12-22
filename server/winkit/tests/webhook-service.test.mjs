// Step 85 — outbound signed webhook delivery service.
// Gap: notify-sender.mjs is one env-var endpoint for run notifications;
// billing/webhook-events.mjs is inbound. No endpoint registry,
// subscriptions, rotation, DLQ, breaker, or delivery metrics existed.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  WebhookService, WebhookError, validateEndpointUrl, signDelivery,
  verifyDeliverySignature, classifyResponse, canonicalJson, EVENT_CATALOG,
} from "../daemon/platform/webhook-service.mjs";

const SECRET = "whsec_test_secret_value_0123456789";
const SECRET2 = "whsec_rotated_secret_value_987654321";
function harness(opts = {}) {
  let now = 1_700_000_000_000;
  const svc = new WebhookService({
    now: () => now, rng: () => 0,
    secretGen: () => SECRET2, idGen: (() => { let n = 0; return (p) => `${p}_${++n}`; })(),
    ...opts,
  });
  return { svc, advance: (ms) => { now += ms; }, now: () => now };
}
const reg = (svc, over = {}) => svc.registerEndpoint("owner1", {
  url: "https://hooks.example.com/winkit", eventTypes: ["run.done"], secret: SECRET, ...over,
});

test("url SSRF verdicts: https only, no credentials, no private/metadata/encoded", () => {
  assert.equal(validateEndpointUrl("https://hooks.example.com/x").ok, true);
  for (const u of [
    "http://hooks.example.com/x", "https://user:pass@hooks.example.com/x",
    "https://127.0.0.1/x", "https://10.0.0.5/x", "https://172.16.1.1/x",
    "https://192.168.1.1/x", "https://169.254.169.254/latest/meta-data",
    "https://[::1]/x", "https://[fe80::1]/x", "https://[::ffff:127.0.0.1]/x",
    "https://2130706433/x", "https://0x7f000001/x", "https://0177.0.0.1/x",
    "https://127.1/x", "https://localhost/x", "https://metadata.google.internal/x",
    "https://foo.local/x", "https://foo.internal/x", "ftp://hooks.example.com/x",
    "https://hooks.example.com/x#frag", "not a url", "",
  ]) assert.equal(validateEndpointUrl(u).ok, false, u);
  assert.equal(validateEndpointUrl("http://localhost:9999/hook", { allowLocalhost: true }).ok, true);
  assert.equal(validateEndpointUrl("http://127.0.0.1:9999/hook", { allowLocalhost: true }).ok, true);
  assert.equal(validateEndpointUrl("http://10.0.0.5/hook", { allowLocalhost: true }).ok, false);
  // DNS names are not resolved here: verdict says so honestly.
  assert.equal(validateEndpointUrl("https://hooks.example.com/x").dnsChecked, false);
});

test("registration: secret never echoed, fingerprint only, isolation, bounds", () => {
  const { svc } = harness();
  const { endpoint, secret } = reg(svc);
  assert.equal(secret, undefined); // caller-supplied: not echoed back
  assert.ok(!JSON.stringify(endpoint).includes(SECRET));
  assert.match(endpoint.secretFingerprint, /^[a-f0-9]{12}$/);
  assert.equal(svc.listEndpoints("owner2").length, 0);
  assert.throws(() => svc.getEndpoint("owner2", endpoint.id), (e) => e.code === "not_found");
  const gen = svc.registerEndpoint("owner1", { url: "https://a.example.com/h", eventTypes: ["*"] });
  assert.equal(gen.secret, SECRET2); // generated: returned exactly once
  assert.ok(!JSON.stringify(svc.listEndpoints("owner1")).includes(SECRET2));
  assert.ok(!JSON.stringify(svc.auditLog()).includes(SECRET));
  assert.throws(() => reg(svc, { secret: "short" }), WebhookError);
  assert.throws(() => reg(svc, { eventTypes: [] }), WebhookError);
  assert.throws(() => reg(svc, { eventTypes: ["Bad Type!"] }), WebhookError);
});

test("signing: t=,v1= HMAC, constant-time verify, tolerance, tamper, rotation overlap", () => {
  const body = canonicalJson({ b: 1, a: { d: 4, c: 3 } });
  assert.equal(body, '{"a":{"c":3,"d":4},"b":1}');
  const header = signDelivery({ secrets: [SECRET], body, timestampSec: 1700000000 });
  assert.match(header, /^t=1700000000,v1=[a-f0-9]{64}$/);
  assert.equal(verifyDeliverySignature({ secrets: [SECRET], body, header, nowSec: 1700000100 }).ok, true);
  assert.equal(verifyDeliverySignature({ secrets: [SECRET], body: body + " ", header, nowSec: 1700000100 }).ok, false);
  const stale = verifyDeliverySignature({ secrets: [SECRET], body, header, nowSec: 1700000000 + 3600 });
  assert.equal(stale.ok, false); assert.equal(stale.reason, "timestamp_outside_tolerance");
  assert.equal(verifyDeliverySignature({ secrets: [SECRET], body, header: "garbage", nowSec: 1700000000 }).ok, false);
  const dual = signDelivery({ secrets: [SECRET2, SECRET], body, timestampSec: 1700000000 });
  assert.equal((dual.match(/v1=/g) || []).length, 2);
  assert.equal(verifyDeliverySignature({ secrets: [SECRET], body, header: dual, nowSec: 1700000000 }).ok, true);
  assert.equal(verifyDeliverySignature({ secrets: [SECRET2], body, header: dual, nowSec: 1700000000 }).ok, true);
});

test("response classification: 2xx ok, 429/5xx/408 retry, 3xx+4xx permanent, Retry-After capped", () => {
  assert.equal(classifyResponse(200).outcome, "delivered");
  assert.equal(classifyResponse(204).outcome, "delivered");
  assert.equal(classifyResponse(500).outcome, "retryable");
  assert.equal(classifyResponse(429, { "retry-after": "120" }).retryAfterMs, 120000);
  assert.equal(classifyResponse(429, { "retry-after": "999999" }).retryAfterMs, 3600000);
  assert.equal(classifyResponse(408).outcome, "retryable");
  assert.equal(classifyResponse(404).outcome, "permanent");
  assert.equal(classifyResponse(301).outcome, "permanent"); // redirects never followed (SSRF)
  assert.equal(classifyResponse(999).outcome, "retryable"); // protocol garbage: honest retry
});

test("enqueue: subscription filter, wildcard, idempotency dedupe + conflict", () => {
  const { svc } = harness();
  reg(svc);
  svc.registerEndpoint("owner1", { url: "https://all.example.com/h", eventTypes: ["*"], secret: SECRET });
  const r1 = svc.enqueue("owner1", { type: "run.done", data: { runId: "r1" }, idempotencyKey: "k1" });
  assert.equal(r1.deliveries.length, 2);
  const r2 = svc.enqueue("owner1", { type: "run.done", data: { runId: "r1" }, idempotencyKey: "k1" });
  assert.equal(r2.deduped, true); assert.equal(r2.event.id, r1.event.id);
  assert.throws(() => svc.enqueue("owner1", { type: "run.done", data: { runId: "r2" }, idempotencyKey: "k1" }),
    (e) => e.code === "idempotency_conflict");
  const none = svc.enqueue("owner1", { type: "billing.paid", data: {}, idempotencyKey: "k2" });
  assert.equal(none.deliveries.length, 1); // wildcard only
  assert.ok(r1.deliveries.every((d) => d.state === "pending" && d.attempts.length === 0));
});

test("hostile payloads rejected: proto keys, deep nesting, NaN, oversize, circular", () => {
  const { svc } = harness(); reg(svc);
  const bad = (data) => assert.throws(
    () => svc.enqueue("owner1", { type: "run.done", data, idempotencyKey: `k${Math.random()}` }), WebhookError);
  bad(JSON.parse('{"__proto__":{"x":1}}'));
  bad({ nested: JSON.parse('{"constructor":{"prototype":1}}') });
  let deep = {}; let cur = deep;
  for (let i = 0; i < 40; i++) { cur.a = {}; cur = cur.a; }
  bad(deep); bad({ v: Number.NaN }); bad({ v: Infinity }); bad({ v: () => 1 });
  bad({ blob: "x".repeat(70000) });
  const circ = {}; circ.self = circ; bad(circ);
  assert.equal({}.x, undefined);
});

test("no transport: dispatch is honest UNCERTAIN, nothing marked sent", async () => {
  const { svc } = harness(); reg(svc);
  svc.enqueue("owner1", { type: "run.done", data: {}, idempotencyKey: "k1" });
  const r = await svc.dispatchDue();
  assert.equal(r.attempted, 0); assert.equal(r.uncertain, true); assert.equal(r.reason, "no_transport");
  assert.equal(svc.listDeliveries("owner1")[0].state, "pending");
  assert.equal(svc.metrics("owner1").successRate, null); // no data, not fake 100%
});

test("delivery success: signed headers, state delivered, metrics", async () => {
  const seen = [];
  const { svc, now } = harness({ transport: async (req) => { seen.push(req); return { status: 200 }; } });
  reg(svc);
  svc.enqueue("owner1", { type: "run.done", data: { runId: "r1" }, idempotencyKey: "k1" });
  const r = await svc.dispatchDue();
  assert.equal(r.delivered, 1);
  assert.equal(seen[0].headers["x-winkit-event"], "run.done");
  assert.equal(seen[0].headers["x-winkit-idempotency-key"], "k1");
  const v = verifyDeliverySignature({
    secrets: [SECRET], body: seen[0].body,
    header: seen[0].headers["x-winkit-signature"], nowSec: Math.floor(now() / 1000),
  });
  assert.equal(v.ok, true);
  assert.equal(svc.listDeliveries("owner1")[0].state, "delivered");
  assert.equal(svc.metrics("owner1").successRate, 1);
});

test("retries: exponential backoff schedule, then dead-letter, replay preserves key", async () => {
  let failMode = true;
  const { svc, advance } = harness({
    transport: async () => ({ status: failMode ? 500 : 200 }),
  });
  reg(svc, { maxAttempts: 3 });
  svc.enqueue("owner1", { type: "run.done", data: {}, idempotencyKey: "k1" });
  await svc.dispatchDue();
  let d = svc.listDeliveries("owner1")[0];
  assert.equal(d.state, "pending"); assert.equal(d.attempts.length, 1);
  const firstDelay = d.nextAttemptAt - d.attempts[0].at;
  assert.ok(firstDelay >= 1000 && firstDelay <= 2000, `delay ${firstDelay}`);
  advance(firstDelay); await svc.dispatchDue();
  d = svc.listDeliveries("owner1")[0];
  const secondDelay = d.nextAttemptAt - d.attempts[1].at;
  assert.ok(secondDelay >= 2000 && secondDelay <= 4000, `delay ${secondDelay}`);
  advance(secondDelay); await svc.dispatchDue();
  d = svc.listDeliveries("owner1")[0];
  assert.equal(d.state, "dead"); assert.equal(d.attempts.length, 3);
  assert.equal(svc.listDeadLetters("owner1").length, 1);
  assert.equal(svc.metrics("owner1").successRate, 0);
  failMode = false;
  const replay = svc.replayDeadLetter("owner1", d.id);
  assert.equal(replay.idempotencyKey, "k1"); assert.notEqual(replay.id, d.id);
  await svc.dispatchDue();
  assert.equal(svc.getDelivery("owner1", replay.id).state, "delivered");
  assert.throws(() => svc.replayDeadLetter("owner1", d.id), WebhookError); // already replayed
  assert.throws(() => svc.replayDeadLetter("owner2", replay.id), (e) => e.code === "not_found");
});

test("permanent 4xx fails without retry; network error retries; error text never stored", async () => {
  const { svc, advance } = harness({
    transport: async (req) => {
      if (req.url.includes("gone")) return { status: 410 };
      throw Object.assign(new Error(`boom ${SECRET}`), { code: "ECONNRESET" });
    },
  });
  svc.registerEndpoint("owner1", { url: "https://gone.example.com/h", eventTypes: ["run.done"], secret: SECRET });
  svc.registerEndpoint("owner1", { url: "https://flaky.example.com/h", eventTypes: ["run.done"], secret: SECRET });
  svc.enqueue("owner1", { type: "run.done", data: {}, idempotencyKey: "k1" });
  await svc.dispatchDue();
  const ds = svc.listDeliveries("owner1");
  assert.equal(ds.find((d) => d.state === "failed").attempts.length, 1);
  const pending = ds.find((d) => d.state === "pending");
  assert.equal(pending.attempts[0].errorCode, "network_error");
  assert.ok(!JSON.stringify(ds).includes(SECRET));
  advance(60000); await svc.dispatchDue();
  assert.equal(svc.getDelivery("owner1", pending.id).attempts.length, 2);
});

test("circuit breaker opens after consecutive failures, half-open probe recovers", async () => {
  let failMode = true; let calls = 0;
  const { svc, advance } = harness({
    transport: async () => { calls++; return { status: failMode ? 503 : 200 }; },
  });
  const { endpoint } = reg(svc, { maxAttempts: 12 });
  for (let i = 0; i < 6; i++) svc.enqueue("owner1", { type: "run.done", data: {}, idempotencyKey: `k${i}` });
  await svc.dispatchDue({ limit: 10 });
  assert.equal(calls, 5); // breaker opened at 5, 6th held not attempted
  assert.equal(svc.getEndpoint("owner1", endpoint.id).breaker.state, "open");
  const held = svc.listDeliveries("owner1").filter((d) => d.attempts.length === 0);
  assert.equal(held.length, 1); assert.equal(held[0].state, "pending");
  advance(61000); failMode = false;
  await svc.dispatchDue({ limit: 10 }); // half-open probe succeeds, breaker closes
  assert.equal(svc.getEndpoint("owner1", endpoint.id).breaker.state, "closed");
});

test("secret rotation: overlap signs with both, old expires after grace", async () => {
  const seen = [];
  const { svc, advance, now } = harness({ transport: async (req) => { seen.push(req); return { status: 200 }; } });
  const { endpoint } = reg(svc);
  const rot = svc.rotateSecret("owner1", endpoint.id, { graceMs: 60000 });
  assert.equal(rot.secret, SECRET2);
  assert.ok(!JSON.stringify(svc.getEndpoint("owner1", endpoint.id)).includes(SECRET2));
  svc.enqueue("owner1", { type: "run.done", data: {}, idempotencyKey: "k1" });
  await svc.dispatchDue();
  assert.equal((seen[0].headers["x-winkit-signature"].match(/v1=/g) || []).length, 2);
  advance(61000);
  svc.enqueue("owner1", { type: "run.done", data: {}, idempotencyKey: "k2" });
  await svc.dispatchDue();
  assert.equal((seen[1].headers["x-winkit-signature"].match(/v1=/g) || []).length, 1);
  const v = verifyDeliverySignature({
    secrets: [SECRET], body: seen[1].body,
    header: seen[1].headers["x-winkit-signature"], nowSec: Math.floor(now() / 1000),
  });
  assert.equal(v.ok, false); // old secret no longer signs
});

test("Zapier-style lifecycle: subscribe/unsubscribe, ping, catalog, disable holds delivery", async () => {
  const seen = [];
  const { svc } = harness({ transport: async (req) => { seen.push(req); return { status: 200 }; } });
  const { endpoint } = reg(svc);
  svc.subscribe("owner1", endpoint.id, "run.failed");
  assert.deepEqual(svc.getEndpoint("owner1", endpoint.id).eventTypes.sort(), ["run.done", "run.failed"]);
  svc.unsubscribe("owner1", endpoint.id, "run.done");
  assert.deepEqual(svc.getEndpoint("owner1", endpoint.id).eventTypes, ["run.failed"]);
  const ping = svc.sendTestPing("owner1", endpoint.id);
  assert.equal(ping.event.type, "webhook.ping");
  await svc.dispatchDue();
  assert.equal(seen[0].headers["x-winkit-event"], "webhook.ping");
  assert.ok(EVENT_CATALOG.some((e) => e.type === "webhook.ping"));
  assert.ok(svc.listEventTypes().length >= 5);
  svc.setEndpointEnabled("owner1", endpoint.id, false);
  const r = svc.enqueue("owner1", { type: "run.failed", data: {}, idempotencyKey: "kx" });
  assert.equal(r.deliveries.length, 0); // disabled endpoints get nothing, honestly
});

test("metrics: verify pass/fail counts, attempts histogram, null rate on empty", () => {
  const { svc } = harness();
  assert.equal(svc.metrics("nobody").successRate, null);
  const body = canonicalJson({ a: 1 });
  const header = signDelivery({ secrets: [SECRET], body, timestampSec: 1700000000 });
  assert.equal(svc.verifyInbound({ secrets: [SECRET], body, header, nowSec: 1700000000 }).ok, true);
  assert.equal(svc.verifyInbound({ secrets: [SECRET], body, header: "t=1700000000,v1=" + "0".repeat(64), nowSec: 1700000000 }).ok, false);
  const m = svc.metrics("owner1");
  assert.equal(m.signatureVerify.pass, 1); assert.equal(m.signatureVerify.fail, 1);
});

test("snapshot/restore revalidates; tampered snapshot refused; audit chain verifies", async () => {
  const { svc } = harness({ transport: async () => ({ status: 200 }) });
  reg(svc);
  svc.enqueue("owner1", { type: "run.done", data: { runId: "r1" }, idempotencyKey: "k1" });
  await svc.dispatchDue();
  assert.equal(svc.verifyAuditChain().ok, true);
  const snap = svc.snapshot();
  const { svc: svc2 } = harness({ transport: async () => ({ status: 200 }) });
  svc2.restore(JSON.parse(JSON.stringify(snap)));
  assert.equal(svc2.listEndpoints("owner1").length, 1);
  assert.equal(svc2.listDeliveries("owner1")[0].state, "delivered");
  // idempotency survives restore
  assert.equal(svc2.enqueue("owner1", { type: "run.done", data: { runId: "r1" }, idempotencyKey: "k1" }).deduped, true);
  const tampered = JSON.parse(JSON.stringify(snap));
  tampered.endpoints[0].url = "https://169.254.169.254/x";
  assert.throws(() => svc2.restore(tampered), WebhookError);
  const forged = JSON.parse(JSON.stringify(snap));
  forged.audit[0].action = "forged";
  assert.throws(() => svc2.restore(forged), WebhookError);
});

test("bounds: endpoints per owner capped; NaN clock refused", () => {
  const { svc } = harness();
  for (let i = 0; i < 50; i++) {
    svc.registerEndpoint("owner1", { url: `https://h${i}.example.com/x`, eventTypes: ["run.done"], secret: SECRET });
  }
  assert.throws(() => svc.registerEndpoint("owner1",
    { url: "https://overflow.example.com/x", eventTypes: ["run.done"], secret: SECRET }),
  (e) => e.code === "limit_exceeded");
  const badClock = new WebhookService({ now: () => Number.NaN });
  assert.throws(() => badClock.registerEndpoint("o", { url: "https://a.example.com", eventTypes: ["run.done"], secret: SECRET }), WebhookError);
});

test("audit 0915: IPv6 embedded-v4 endpoints rejected; NaN tolerance cannot verify", () => {
  for (const u of ["https://[::7f00:1]/h", "https://[64:ff9b::7f00:1]/h",
    "https://[2002:7f00:1::]/h", "https://[fec0::1]/h", "https://[2001:db8::1]/h",
    "https://[2001:0:4136:e378:8000:63bf:3fff:fdd2]/h"]) {
    assert.equal(validateEndpointUrl(u).ok, false, u);
  }
  const hdr = signDelivery({ secrets: [SECRET], body: "{}", timestampSec: 1000 });
  assert.equal(verifyDeliverySignature({ secrets: [SECRET], body: "{}", header: hdr,
    nowSec: 999999999, toleranceSec: NaN }).ok, false);
  assert.equal(verifyDeliverySignature({ secrets: [42], body: "{}", header: hdr,
    nowSec: 1000 }).ok, false);
});

test("audit 0915: hanging transport times out, dispatch never bricks", async () => {
  const { svc } = harness({ transport: () => new Promise(() => {}),
    transportTimeoutMs: 20 });
  reg(svc);
  svc.enqueue("owner1", { type: "run.done", data: {}, idempotencyKey: "k1" });
  const first = await svc.dispatchDue();
  assert.equal(first.attempted, 1);
  const second = await svc.dispatchDue();
  assert.notEqual(second.reason, "dispatch_in_progress");
  assert.equal(svc.listDeliveries("owner1")[0].attempts[0].errorCode, "timeout");
});

test("audit 0915: double rotation keeps first previous secret until its grace ends", () => {
  const { svc, advance } = harness();
  const { endpoint } = reg(svc);
  svc.rotateSecret("owner1", endpoint.id, { newSecret: SECRET2, graceMs: 60000 });
  advance(1000);
  svc.rotateSecret("owner1", endpoint.id,
    { newSecret: "whsec_third_secret_value_0123456789", graceMs: 60000 });
  const ep = svc.endpoints.get(endpoint.id);
  assert.ok(svc.activeSecrets(ep).includes(SECRET), "first secret still in grace");
  assert.ok(svc.activeSecrets(ep).includes(SECRET2));
  advance(60000);
  assert.ok(!svc.activeSecrets(ep).includes(SECRET), "first secret grace expired");
});

test("audit 0915: restore caps + cross-owner delivery rejected", async () => {
  const { createHash } = await import("node:crypto");
  const { svc } = harness();
  reg(svc);
  svc.enqueue("owner1", { type: "run.done", data: {}, idempotencyKey: "k1" });
  const snap = svc.snapshot();
  const resign = (s) => { const { integrity, ...rest } = s;
    s.integrity = createHash("sha256").update(canonicalJson(rest)).digest("hex"); return s; };
  const cross = structuredClone(snap);
  cross.deliveries[0].ownerId = "owner2";
  assert.throws(() => harness().svc.restore(resign(cross)),
    (e) => e instanceof WebhookError && e.code === "invalid_snapshot");
  const bloated = structuredClone(snap);
  bloated.idempotency = Array.from({ length: 10001 }, (_, i) => ({
    key: `owner1\0k${i}`, eventId: snap.events[0].id, payloadHash: "x".repeat(64) }));
  assert.throws(() => harness().svc.restore(resign(bloated)),
    (e) => e instanceof WebhookError && e.code === "invalid_snapshot");
});
