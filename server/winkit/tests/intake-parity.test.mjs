import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { tmp, freePort } from "./helpers.mjs";
import { IntakeStore, IntakeError, signIntake, verifyIntakeSignature, renderIntakePrompt } from "../daemon/runs/intake.mjs";

test("intake store: endpoint secret shown once, never listed, persisted 0600", () => {
  const dir = tmp("winkit-intake-");
  const file = path.join(dir, "intake.json");
  const store = new IntakeStore(file);
  const { endpoint, secret } = store.createEndpoint({ workspaceId: "default", name: "CI failures", kind: "webhook", promptTemplate: "Fix: {{payload}}" });
  assert.match(endpoint.id, /^in-[0-9a-f]{16}$/);
  assert.ok(secret.length >= 32);
  assert.equal(endpoint.secret, undefined);
  const listed = store.listEndpoints("default");
  assert.equal(listed.length, 1);
  assert.equal(JSON.stringify(listed).includes(secret), false);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  // Survives restart (new store over same file).
  const again = new IntakeStore(file);
  assert.equal(again.listEndpoints("default")[0].id, endpoint.id);
  assert.equal(again.listEndpoints("other").length, 0);
});

test("intake signature: HMAC t.body, tolerance, tamper rejected", () => {
  const secret = "s".repeat(40);
  const body = JSON.stringify({ hello: "world" });
  const now = 1_800_000_000;
  const header = signIntake(secret, body, now);
  assert.equal(verifyIntakeSignature(secret, body, header, now), true);
  assert.equal(verifyIntakeSignature(secret, body + "x", header, now), false);
  assert.equal(verifyIntakeSignature(secret, body, header, now + 301), false, "stale timestamp rejected");
  assert.equal(verifyIntakeSignature("wrong", body, header, now), false);
  assert.equal(verifyIntakeSignature(secret, body, "garbage", now), false);
  assert.equal(verifyIntakeSignature(secret, body, "", now), false);
});

test("intake render: email fields + payload placeholder, data-fenced, capped", () => {
  const ep = { kind: "email", promptTemplate: "Triage mail from {{from}}: {{subject}}\n{{text}}" };
  const prompt = renderIntakePrompt(ep, { from: "a@b.c", subject: "Hi", text: "body text" });
  assert.match(prompt, /a@b\.c/);
  assert.match(prompt, /body text/);
  const hook = renderIntakePrompt({ kind: "webhook", promptTemplate: "Handle event" }, { id: "evt-1", x: 1 });
  assert.match(hook, /evt-1/, "payload appended when no placeholder");
  assert.match(hook, /untrusted/i, "payload fenced as untrusted data");
  const big = renderIntakePrompt({ kind: "webhook", promptTemplate: "{{payload}}" }, { blob: "x".repeat(50_000) });
  assert.ok(big.length <= 20_000, "prompt capped at scheduler max");
});

test("intake delivery: reserve-before-enqueue dedupe + uncertain never re-acts", () => {
  const dir = tmp("winkit-intake-");
  const store = new IntakeStore(path.join(dir, "intake.json"));
  const { endpoint } = store.createEndpoint({ workspaceId: "default", name: "n", kind: "webhook", promptTemplate: "p {{payload}}" });
  let enqueues = 0;
  const enqueue = () => ({ id: "q-" + ++enqueues });
  const first = store.deliver(endpoint.id, { payload: { id: "e1" }, idempotencyKey: "k1", enqueue });
  assert.equal(first.status, "queued");
  const dup = store.deliver(endpoint.id, { payload: { id: "e1" }, idempotencyKey: "k1", enqueue });
  assert.equal(dup.status, "duplicate");
  assert.equal(dup.queueId, first.queueId);
  assert.equal(enqueues, 1);
  // Ambiguous enqueue failure -> UNCERTAIN, retry with same key does not re-enqueue.
  const boom = () => { throw new Error("socket exploded mid-write"); };
  const uncertain = store.deliver(endpoint.id, { payload: {}, idempotencyKey: "k2", enqueue: boom });
  assert.equal(uncertain.status, "uncertain");
  const retry = store.deliver(endpoint.id, { payload: {}, idempotencyKey: "k2", enqueue });
  assert.equal(retry.status, "uncertain");
  assert.equal(enqueues, 1, "uncertain delivery never auto re-acts");
  // Definite rejection (queue full 429) frees the key for a later retry.
  const full = () => { const e = new Error("queue full"); e.status = 429; throw e; };
  assert.throws(() => store.deliver(endpoint.id, { payload: {}, idempotencyKey: "k3", enqueue: full }), /queue full/);
  const after = store.deliver(endpoint.id, { payload: {}, idempotencyKey: "k3", enqueue });
  assert.equal(after.status, "queued");
  // Crash-reserved delivery (reserved, never resolved) loads as uncertain.
  const file2 = path.join(dir, "intake2.json");
  const s2 = new IntakeStore(file2);
  const ep2 = s2.createEndpoint({ workspaceId: "default", name: "n", kind: "webhook", promptTemplate: "p" }).endpoint;
  s2._reserveForTest(ep2.id, "crash-key");
  const s3 = new IntakeStore(file2);
  const crashed = s3.deliver(ep2.id, { payload: {}, idempotencyKey: "crash-key", enqueue });
  assert.equal(crashed.status, "uncertain");
});

test("intake validation: bad kind/template/senders rejected, email allowlist enforced", () => {
  const dir = tmp("winkit-intake-");
  const store = new IntakeStore(path.join(dir, "intake.json"));
  assert.throws(() => store.createEndpoint({ workspaceId: "default", name: "x", kind: "sms", promptTemplate: "p" }), IntakeError);
  assert.throws(() => store.createEndpoint({ workspaceId: "default", name: "x", kind: "webhook", promptTemplate: "" }), IntakeError);
  const { endpoint } = store.createEndpoint({ workspaceId: "default", name: "mail", kind: "email", promptTemplate: "{{text}}", allowedSenders: ["boss@example.com"] });
  assert.throws(
    () => store.deliver(endpoint.id, { payload: { from: "evil@example.com", text: "hi" }, idempotencyKey: "m1", enqueue: () => ({ id: "q-1" }) }),
    (e) => e instanceof IntakeError && e.status === 403,
  );
  const ok = store.deliver(endpoint.id, { payload: { from: "Boss@Example.com", text: "hi" }, idempotencyKey: "m2", enqueue: () => ({ id: "q-2" }) });
  assert.equal(ok.status, "queued");
});

// ── HTTP wiring: signed public delivery -> real scheduler queue ──
const PORT = await freePort();
const BASE = "http://127.0.0.1:" + PORT;
const HOME = tmp("winkit-intake-home-");
let child;
test.before(async () => {
  child = spawn(process.execPath, ["public/winkit.mjs", "http://localhost:3000", "--no-open"], {
    env: { ...process.env, WINKIT_HOME: HOME, WINKIT_PORT: String(PORT), WINKIT_NO_AUTO_DOCKER: "1", OPENROUTER_API_KEY: "", GROQ_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(BASE + "/ping")).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("daemon did not start");
});
test.after(() => child?.kill("SIGTERM"));

test("HTTP intake: CRUD auth, signed delivery queues once, duplicate/bad-sig/disabled", async () => {
  const token = fs.readFileSync(path.join(HOME, "token"), "utf8").trim();
  const auth = { authorization: "Bearer " + token, "content-type": "application/json" };
  assert.equal((await fetch(BASE + "/intake/endpoints")).status, 401);
  const created = await fetch(BASE + "/intake/endpoints", {
    method: "POST", headers: auth,
    body: JSON.stringify({ name: "deploy hook", kind: "webhook", promptTemplate: "Investigate deploy event: {{payload}}" }),
  });
  assert.equal(created.status, 201);
  const { endpoint, secretOnce, url } = await created.json();
  assert.ok(secretOnce && url === "/intake/" + endpoint.id);

  const list = await (await fetch(BASE + "/intake/endpoints", { headers: auth })).json();
  assert.equal(list.endpoints.length, 1);
  assert.equal(JSON.stringify(list).includes(secretOnce), false, "secret never re-listed");

  const raw = JSON.stringify({ id: "evt-42", status: "failed" });
  const signed = (body, secret = secretOnce) => {
    const t = Math.floor(Date.now() / 1000);
    const v1 = crypto.createHmac("sha256", secret).update(t + "." + body).digest("hex");
    return { "content-type": "application/json", "x-winkit-signature": `t=${t},v1=${v1}`, "idempotency-key": "evt-42" };
  };
  const first = await fetch(BASE + url, { method: "POST", headers: signed(raw), body: raw });
  assert.equal(first.status, 202);
  const firstBody = await first.json();
  assert.equal(firstBody.status, "queued");
  assert.ok(firstBody.queueId);

  const dup = await fetch(BASE + url, { method: "POST", headers: signed(raw), body: raw });
  assert.equal(dup.status, 200);
  assert.equal((await dup.json()).queueId, firstBody.queueId);

  const bad = await fetch(BASE + url, { method: "POST", headers: signed(raw, "wrong-secret"), body: raw });
  assert.equal(bad.status, 401);
  const unknown = await fetch(BASE + "/intake/in-0000000000000000", { method: "POST", headers: signed(raw), body: raw });
  assert.equal(unknown.status, 404);

  const jobs = await (await fetch(BASE + "/jobs", { headers: auth })).json();
  const mine = jobs.jobs.filter((j) => j.id === firstBody.queueId);
  assert.equal(mine.length, 1, "exactly one queued job from two deliveries");
  assert.match(mine[0].prompt, /evt-42/);
  assert.equal(mine[0].source, "intake:webhook");

  const deliveries = await (await fetch(BASE + `/intake/endpoints/${endpoint.id}/deliveries`, { headers: auth })).json();
  assert.ok(deliveries.deliveries.some((d) => d.status === "queued" && d.queueId === firstBody.queueId));

  const disabled = await fetch(BASE + `/intake/endpoints/${endpoint.id}/disable`, { method: "POST", headers: auth, body: "{}" });
  assert.equal(disabled.status, 200);
  const afterDisable = await fetch(BASE + url, { method: "POST", headers: signed(JSON.stringify({ id: "evt-43" })), body: JSON.stringify({ id: "evt-43" }) });
  assert.equal(afterDisable.status, 404, "disabled endpoint is uniformly not found");
});
