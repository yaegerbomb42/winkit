/* Notify webhook/email POST DNS pinning: the default transport used to be
   global fetch by hostname with zero DNS validation — an operator-configured
   name that rebinds (TTL-0 second answer, subdomain takeover) could deliver
   the signed payload / bearer token to a private/metadata address.
   Failing-first: sendNotification defaulted to globalThis.fetch and
   pinnedFetch was GET-only.
   Run: node --test tests/notify-dns-pin.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { sendNotification, notifySenderConfig } from "../daemon/runs/notify-sender.mjs";
import { createPinnedFetch } from "../daemon/tools/pinned-fetch.mjs";

const event = {
  type: "done", runId: "r1", taskTitle: "t", summary: "s",
  endedAt: 1, url: null, idempotencyKey: "k-pin",
};
const noSleep = async () => {};
const PUBLIC = "93.184.216.34";

function fakeTransport(handler = () => 200) {
  const calls = [];
  const impl = (options, onResponse) => {
    calls.push({ options, body: null });
    const req = new EventEmitter();
    req.destroy = (err) => { if (err) queueMicrotask(() => req.emit("error", err)); };
    req.end = (body) => {
      calls[calls.length - 1].body = body ?? null;
      queueMicrotask(() => {
        const res = Readable.from([Buffer.from("")]);
        res.statusCode = handler(options);
        res.headers = {};
        onResponse(res);
      });
    };
    return req;
  };
  return { calls, impl };
}

test("notify default transport: name resolving private/metadata refuses pre-connect, payload never sent", async () => {
  for (const rows of [
    [{ address: "127.0.0.1", family: 4 }],
    [{ address: PUBLIC, family: 4 }, { address: "169.254.169.254", family: 4 }],
  ]) {
    const t = fakeTransport();
    const r = await sendNotification(event, {
      config: {
        webhookUrl: "https://hooks.example.com/SECRET-PATH", webhookSecret: "signing-secret",
        emailTo: null, emailEndpoint: null, emailToken: null,
      },
      // No fetchImpl: default transport must be the pinned one.
      lookupImpl: async () => rows, httpsRequestImpl: t.impl,
      sleep: noSleep, attempts: 1,
    });
    assert.equal(r.delivered.webhook.ok, false, JSON.stringify(rows));
    assert.match(r.delivered.webhook.error, /refused/);
    assert.doesNotMatch(r.delivered.webhook.error, /SECRET-PATH|signing-secret/);
    assert.equal(t.calls.length, 0, "no socket to a rebinding answer");
  }
});

test("notify default transport: POST pinned to validated IP, Host+SNI hostname, body+signature intact", async () => {
  const t = fakeTransport();
  const r = await sendNotification(event, {
    config: {
      webhookUrl: "https://hooks.example.com:8443/hook?x=1", webhookSecret: "signing-secret",
      emailTo: "me@example.com", emailEndpoint: "https://mail.example.com/send", emailToken: "mail-token",
    },
    lookupImpl: async () => [{ address: PUBLIC, family: 4 }],
    httpsRequestImpl: t.impl,
    sleep: noSleep, attempts: 1,
  });
  assert.equal(r.delivered.webhook.ok, true);
  assert.equal(r.delivered.email.ok, true);
  assert.equal(t.calls.length, 2);
  const [hook, mail] = t.calls;
  assert.equal(hook.options.host, PUBLIC); // socket target pinned, never re-resolved
  assert.equal(hook.options.method, "POST");
  assert.equal(hook.options.port, 8443);
  assert.equal(hook.options.path, "/hook?x=1");
  assert.equal(hook.options.servername, "hooks.example.com");
  assert.equal(hook.options.rejectUnauthorized, true);
  assert.equal(hook.options.headers.host, "hooks.example.com:8443");
  assert.ok(hook.options.headers["x-winkit-signature"], "signed payload preserved");
  assert.equal(Number(hook.options.headers["content-length"]), Buffer.byteLength(hook.body));
  assert.match(String(hook.body), /k-pin|r1/);
  assert.equal(mail.options.host, PUBLIC);
  assert.equal(mail.options.headers.authorization, "Bearer mail-token");
});

test("operator opt-in allowPrivate: LAN name pinned to its private answer; metadata host still refused", async () => {
  const t = fakeTransport();
  const r = await sendNotification(event, {
    config: {
      webhookUrl: "https://ntfy.home.lan/hook", webhookSecret: null,
      emailTo: null, emailEndpoint: null, emailToken: null, allowPrivate: true,
    },
    lookupImpl: async () => [{ address: "192.168.1.50", family: 4 }],
    httpsRequestImpl: t.impl,
    sleep: noSleep, attempts: 1,
  });
  assert.equal(r.delivered.webhook.ok, true);
  assert.equal(t.calls[0].options.host, "192.168.1.50"); // still one resolution, pinned
  assert.equal(t.calls[0].options.servername, "ntfy.home.lan");

  const t2 = fakeTransport();
  const r2 = await sendNotification(event, {
    config: {
      webhookUrl: "https://metadata.google.internal/hook", webhookSecret: null,
      emailTo: null, emailEndpoint: null, emailToken: null, allowPrivate: true,
    },
    lookupImpl: async () => [{ address: PUBLIC, family: 4 }],
    httpsRequestImpl: t2.impl,
    sleep: noSleep, attempts: 1,
  });
  assert.equal(r2.delivered.webhook.ok, false);
  assert.equal(t2.calls.length, 0);

  assert.equal(notifySenderConfig({ WINKIT_NOTIFY_ALLOW_PRIVATE: "1" }).allowPrivate, true);
  assert.equal(notifySenderConfig({}).allowPrivate, false);
});

test("pinnedFetch POST contract: body sent once per validated address, other methods refused", async () => {
  const t = fakeTransport();
  const pinned = createPinnedFetch({
    lookupImpl: async () => [{ address: PUBLIC, family: 4 }],
    httpsRequestImpl: t.impl, httpRequestImpl: t.impl,
  });
  const res = await pinned("https://example.com/submit", {
    method: "POST", headers: { "content-type": "application/json" }, body: "{\"a\":1}",
  });
  assert.equal(res.status, 200);
  assert.equal(t.calls[0].options.method, "POST");
  assert.equal(t.calls[0].body, "{\"a\":1}");
  assert.equal(Number(t.calls[0].options.headers["content-length"]), 7);
  await assert.rejects(
    () => pinned("https://example.com/submit", { method: "DELETE" }),
    /GET or POST only/,
  );
});

test("allowPrivate: metadata IP in expanded/mapped form still refused; transfer-encoding stripped", async () => {
  // String-exact metadata set misses non-canonical forms a resolver or
  // literal could carry; classification must be by parsed address.
  for (const addr of ["fd00:0ec2:0000:0000:0000:0000:0000:0254", "FD00:EC2::254"]) {
    const t = fakeTransport();
    const pinned = createPinnedFetch({
      lookupImpl: async () => [{ address: addr, family: 6 }],
      httpsRequestImpl: t.impl, httpRequestImpl: t.impl, allowPrivate: true,
    });
    await assert.rejects(
      () => pinned("https://ntfy.home.lan/hook", { method: "POST", body: "{}" }),
      /metadata-ip/, addr,
    );
    assert.equal(t.calls.length, 0, addr);
  }
  const t = fakeTransport();
  const pinned = createPinnedFetch({
    lookupImpl: async () => [{ address: PUBLIC, family: 4 }],
    httpsRequestImpl: t.impl, httpRequestImpl: t.impl,
  });
  await pinned("https://example.com/submit", {
    method: "POST",
    headers: { "transfer-encoding": "chunked", "content-length": "999" },
    body: "{}",
  });
  assert.equal(t.calls[0].options.headers["transfer-encoding"], undefined);
  assert.equal(t.calls[0].options.headers["content-length"], "2");
});
