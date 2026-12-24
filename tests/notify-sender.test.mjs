import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const { sendNotification } = await import("../daemon/runs/notify-sender.mjs");

const event = {
  type: "done", runId: "r1", taskTitle: "t", summary: "s",
  endedAt: 1, url: null, idempotencyKey: "k1",
};
const config = {
  webhookUrl: "https://hooks.example.com/SECRET-PATH",
  webhookSecret: "signing-secret",
  emailTo: null, emailEndpoint: null, emailToken: null,
};
const noSleep = async () => {};

test("hung webhook endpoint is bounded by timeoutMs and retried, never blocks forever", async () => {
  let calls = 0;
  const hung = (url, opts) => {
    calls++;
    return new Promise((_, reject) => {
      opts.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
  };
  const t0 = Date.now();
  const r = await sendNotification(event, {
    config, fetchImpl: hung, sleep: noSleep, attempts: 2, timeoutMs: 60,
  });
  assert.ok(Date.now() - t0 < 1500, "send must settle near timeoutMs x attempts");
  assert.equal(calls, 2);
  assert.equal(r.delivered.webhook.ok, false);
  assert.equal(r.delivered.webhook.attempts, 2);
  assert.match(r.delivered.webhook.error, /timed out|abort/i);
});

test("redirects are not followed with the signed payload and count as failure", async () => {
  let seen;
  const redirecting = async (url, opts) => {
    seen = opts;
    return { status: 302, body: { cancel: async () => {} } };
  };
  const r = await sendNotification(event, {
    config, fetchImpl: redirecting, sleep: noSleep, attempts: 3,
  });
  assert.equal(seen.redirect, "manual");
  assert.equal(r.delivered.webhook.ok, false);
  assert.equal(r.delivered.webhook.status, 302);
  assert.equal(r.delivered.webhook.attempts, 1, "redirect is a config error, not retried");
  assert.match(r.delivered.webhook.error, /redirect/i);
});

test("response body is cancelled on success and on retryable failure", async () => {
  let cancels = 0;
  const body = { cancel: async () => { cancels++; } };
  const ok = await sendNotification(event, {
    config, fetchImpl: async () => ({ status: 200, body }), sleep: noSleep,
  });
  assert.equal(ok.delivered.webhook.ok, true);
  const failing = await sendNotification(event, {
    config, fetchImpl: async () => ({ status: 500, body }), sleep: noSleep, attempts: 2,
  });
  assert.equal(failing.delivered.webhook.ok, false);
  assert.equal(cancels, 3, "every response body cancelled, socket not held open");
});

test("delivery errors never carry the webhook URL, signing secret, or email token", async () => {
  const leaky = async () => {
    throw new Error("connect https://hooks.example.com/SECRET-PATH signing-secret mail-token failed");
  };
  const r = await sendNotification(event, {
    config: {
      ...config,
      emailTo: "me@example.com",
      emailEndpoint: "https://mail.example.com/send",
      emailToken: "mail-token",
    },
    fetchImpl: leaky, sleep: noSleep, attempts: 1,
  });
  for (const channel of ["webhook", "email"]) {
    assert.equal(r.delivered[channel].ok, false);
    assert.doesNotMatch(r.delivered[channel].error, /SECRET-PATH|signing-secret|mail-token/);
  }
});

test("degenerate attempts values still make exactly one honest attempt", async () => {
  for (const attempts of [0, Number.NaN, -2]) {
    let calls = 0;
    const r = await sendNotification(event, {
      config,
      fetchImpl: async () => { calls++; return { status: 200, body: { cancel: async () => {} } }; },
      sleep: noSleep, attempts,
    });
    assert.equal(calls, 1, `attempts=${attempts}`);
    assert.equal(r.delivered.webhook.attempts, 1);
    assert.equal(r.delivered.webhook.ok, true);
  }
});
