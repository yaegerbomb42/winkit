/* DNS-rebinding IP pinning for web.fetch / URL watchers: one resolution,
   connect only to a validated public address, TLS SNI + certificate
   checked against the original hostname. Failing-first: pinned-fetch.mjs
   did not exist; web.fetch checked DNS answers then global fetch
   re-resolved (TOCTOU).
   Run: node --test tests/pinned-fetch.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { createPinnedFetch } from "../daemon/tools/pinned-fetch.mjs";
import { webFetch } from "../shared/web-tools.mjs";

const PUBLIC = "93.184.216.34";
const PUBLIC6 = "2606:4700:4700::1111";

/** Fake node http(s).request: records options, replies or errors per host. */
function fakeTransport(handler) {
  const calls = [];
  const impl = (options, onResponse) => {
    calls.push(options);
    const req = new EventEmitter();
    req.destroyed = false;
    req.destroy = (err) => { req.destroyed = true; if (err) queueMicrotask(() => req.emit("error", err)); };
    req.end = () => {
      queueMicrotask(() => {
        const out = handler(options);
        if (out instanceof Error) req.emit("error", out);
        else onResponse(out);
      });
    };
    return req;
  };
  return { calls, impl };
}
function fakeRes(body = "hello", { status = 200, headers = { "content-type": "text/plain" } } = {}) {
  const res = Readable.from([Buffer.from(body)]);
  res.statusCode = status;
  res.headers = headers;
  return res;
}
const lookupTo = (rows) => async () => rows;

test("pinned: connects to validated IP, Host+SNI stay the hostname, cert validation on", async () => {
  const t = fakeTransport(() => fakeRes("pinned-ok"));
  const pinned = createPinnedFetch({
    lookupImpl: lookupTo([{ address: PUBLIC, family: 4 }]),
    httpsRequestImpl: t.impl, httpRequestImpl: t.impl,
  });
  const res = await pinned("https://example.com:8443/a?b=c", {
    method: "GET", headers: { accept: "text/plain", host: "evil.internal", connection: "keep-alive" },
  });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "pinned-ok");
  assert.equal(t.calls.length, 1);
  const o = t.calls[0];
  assert.equal(o.host, PUBLIC); // socket target is the validated address, never re-resolved
  assert.equal(o.port, 8443);
  assert.equal(o.path, "/a?b=c");
  assert.equal(o.servername, "example.com");
  assert.equal(o.rejectUnauthorized, true);
  assert.equal(o.setHost, false);
  assert.equal(o.headers.host, "example.com:8443"); // caller Host header cannot override
  assert.equal(o.headers.connection, "close");
  assert.equal(o.headers["accept-encoding"], "identity");
});

test("pinned: any private/mixed DNS answer refuses before connecting", async () => {
  for (const rows of [
    [{ address: "127.0.0.1", family: 4 }],
    [{ address: PUBLIC, family: 4 }, { address: "169.254.169.254", family: 4 }],
    [{ address: "::ffff:127.0.0.1", family: 6 }],
    [{ address: "not-an-ip", family: 4 }],
    [],
  ]) {
    const t = fakeTransport(() => fakeRes());
    const pinned = createPinnedFetch({ lookupImpl: lookupTo(rows), httpsRequestImpl: t.impl, httpRequestImpl: t.impl });
    await assert.rejects(() => pinned("https://rebind.example/"), /pinned fetch refused|could not resolve/);
    assert.equal(t.calls.length, 0, JSON.stringify(rows));
  }
});

test("pinned: blocked literal / local name refused without lookup; public literal needs no lookup", async () => {
  const t = fakeTransport(() => fakeRes("literal-ok"));
  let lookups = 0;
  const pinned = createPinnedFetch({
    lookupImpl: async () => { lookups++; return [{ address: PUBLIC, family: 4 }]; },
    httpsRequestImpl: t.impl, httpRequestImpl: t.impl,
  });
  await assert.rejects(() => pinned("http://127.0.0.1/admin"), /refused loopback/);
  await assert.rejects(() => pinned("https://metadata.google.internal/"), /refused metadata-host/);
  await assert.rejects(() => pinned("https://user:pass@example.com/"), /refused credentials-in-url/);
  const res = await pinned(`https://[${PUBLIC6}]/x`);
  assert.equal(await res.text(), "literal-ok");
  assert.equal(lookups, 0);
  assert.equal(t.calls[0].host, PUBLIC6);
  assert.equal(t.calls[0].family, 6);
  assert.equal(t.calls[0].servername, undefined); // IP literal: cert checked against IP SAN
  assert.equal(t.calls[0].headers.host, `[${PUBLIC6}]`);
});

test("pinned: connect failure falls through validated addresses only; abort does not retry", async () => {
  const t = fakeTransport((o) => (o.host === PUBLIC ? new Error("ECONNREFUSED") : fakeRes("second")));
  const pinned = createPinnedFetch({
    lookupImpl: lookupTo([{ address: PUBLIC, family: 4 }, { address: "93.184.216.35", family: 4 }]),
    httpsRequestImpl: t.impl, httpRequestImpl: t.impl,
  });
  const res = await pinned("https://example.com/");
  assert.equal(await res.text(), "second");
  assert.deepEqual(t.calls.map((c) => c.host), [PUBLIC, "93.184.216.35"]);

  const ac = new AbortController();
  ac.abort();
  await assert.rejects(() => pinned("https://example.com/", { signal: ac.signal }), /abort/i);
  assert.equal(t.calls.length, 2); // no new attempt
});

test("pinned: GET/POST only, bounded address fan-out, response headers/body contract for webFetch", async () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ address: `93.184.216.${10 + i}`, family: 4 }));
  const t = fakeTransport(() => new Error("down"));
  const pinned = createPinnedFetch({ lookupImpl: lookupTo(rows), httpsRequestImpl: t.impl, httpRequestImpl: t.impl });
  await assert.rejects(() => pinned("https://example.com/", { method: "DELETE" }), /GET or POST only/);
  await assert.rejects(() => pinned("https://example.com/"), /pinned fetch failed/);
  assert.ok(t.calls.length <= 8, `fan-out ${t.calls.length}`);

  const t2 = fakeTransport((o) => (o.path === "/start"
    ? fakeRes("", { status: 302, headers: { location: "https://other.example/end" } })
    : fakeRes("<html><title>T</title><body>done</body></html>", { headers: { "content-type": "text/html" } })));
  const pinned2 = createPinnedFetch({
    lookupImpl: async (host) => [{ address: host === "other.example" ? "93.184.216.35" : PUBLIC, family: 4 }],
    httpsRequestImpl: t2.impl, httpRequestImpl: t2.impl,
  });
  // End to end through webFetch: each redirect hop re-resolves + re-pins.
  const out = await webFetch("https://example.com/start", { fetchImpl: pinned2 });
  assert.equal(out.url, "https://other.example/end");
  assert.match(out.text, /done/);
  assert.deepEqual(t2.calls.map((c) => [c.host, c.servername]), [[PUBLIC, "example.com"], ["93.184.216.35", "other.example"]]);
});
