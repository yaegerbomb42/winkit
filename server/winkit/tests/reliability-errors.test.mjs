import test from "node:test";
import assert from "node:assert/strict";

const daemon = await import("../public/winkit.mjs");
const { releaseQueueItem, classifyAutonomousError, parseRetryAfterMs, autonomousBackoffMs } = daemon;
const { classifyError } = await import("../src/lib/errorInfo.ts");

test("releaseQueueItem: unstartable job terminates instead of retrying forever", () => {
  const store = { queue: [{ id: "q1", status: "running", attempts: 3, error: null }] };
  const item = releaseQueueItem(store, "q1", { error: "run could not start" }, 1_000_000);
  assert.equal(item.status, "error");
  assert.match(item.error, /could not start/);
  assert.ok(item.finishedAt, "terminal item carries finishedAt");
});

test("releaseQueueItem: early attempts still requeue with backoff", () => {
  const store = { queue: [{ id: "q1", status: "running", attempts: 1, error: null }] };
  const item = releaseQueueItem(store, "q1", { error: "run could not start" }, 1_000_000);
  assert.equal(item.status, "queued");
  assert.ok(item.retryAt > 1_000_000);
});

test("classifyAutonomousError: auth/billing failures are terminal, not transient", () => {
  for (const text of [
    "provider returned 401 Unauthorized",
    "402 Payment Required: insufficient credits",
    "403 Forbidden",
    "invalid x-api-key",
    "authentication_error: invalid api key",
    "billing hard limit reached",
  ]) {
    assert.equal(classifyAutonomousError(text), "auth", text);
  }
  assert.equal(classifyAutonomousError("429 rate limit"), "rate-limit");
  assert.equal(classifyAutonomousError("503 bad gateway"), "server");
});

test("parseRetryAfterMs: header and prose forms, capped", () => {
  assert.equal(parseRetryAfterMs("429 retry-after: 120"), 120_000);
  assert.equal(parseRetryAfterMs("Retry-After: 5s"), 5_000);
  assert.equal(parseRetryAfterMs("rate limited, try again in 30 seconds"), 30_000);
  assert.equal(parseRetryAfterMs("retry after 2 minutes"), 120_000);
  assert.equal(parseRetryAfterMs("no hint here"), null);
  assert.ok(parseRetryAfterMs("retry-after: 999999") <= 60 * 60_000, "capped at 1h");
});

test("autonomousBackoffMs: retry-after floors the wait", () => {
  const cfg = { backoffBaseMs: 1000, backoffMaxMs: 60_000 };
  const wait = autonomousBackoffMs(0, cfg, () => 0.5, 45_000);
  assert.ok(wait >= 45_000, `wait ${wait} respects retry-after`);
});

test("classifyError: 402 billing and 429 rate-limit get honest provider causes", () => {
  const billing = classifyError("402 insufficient credits for this model");
  assert.equal(billing.kind, "provider");
  assert.match(billing.cause, /credit|billing|balance/i);
  const limited = classifyError("429 rate limit exceeded, retry-after: 60");
  assert.equal(limited.kind, "provider");
  assert.match(limited.cause, /rate limit/i);
});

test("classifyError: detail never carries key material or raw provider bodies", () => {
  const info = classifyError('provider error {"error":{"message":"bad key sk-ant-abcdefgh12345678","api_key":"gsk_abcdefgh12345678"}}');
  assert.ok(!info.detail.includes("sk-ant-abcdefgh"), info.detail);
  assert.ok(!info.detail.includes("gsk_abcdefgh"), info.detail);
  assert.ok(!info.cause.includes("sk-ant-abcdefgh"), info.cause);
});
