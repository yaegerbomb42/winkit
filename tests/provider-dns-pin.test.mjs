/* DNS-rebinding TOCTOU on provider model calls (probe / extract / campaign):
   checkProbeUrlResolved validated DNS answers, then callers fetched by
   hostname — global fetch re-resolved, so a TTL-0 second answer could swap
   in a private/metadata address between check and connect, with the user's
   provider key in the headers. Failing-first: pinnedProviderFetch did not
   exist and the validated addresses were discarded.
   Run: node --import ./tests/register-ts-loader.mjs --test tests/provider-dns-pin.test.mjs */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import path from "node:path";
import { fileURLToPath } from "node:url";

const probe = await import("../src/lib/providers/probe.ts");
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = "93.184.216.34";

/** Fake node http(s).request: records options + body, replies or errors. */
function fakeTransport(handler) {
  const calls = [];
  const impl = (options, onResponse) => {
    const call = { options, body: "" };
    calls.push(call);
    const req = new EventEmitter();
    req.destroy = (err) => { if (err) queueMicrotask(() => req.emit("error", err)); };
    req.write = (chunk) => { call.body += String(chunk); return true; };
    req.end = (chunk) => {
      if (chunk) call.body += String(chunk);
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
function fakeRes(body = "{}", { status = 200, headers = { "content-type": "application/json" } } = {}) {
  const res = Readable.from([Buffer.from(body)]);
  res.statusCode = status;
  res.headers = headers;
  return res;
}
const lookupTo = (rows) => async () => rows;

test("pinned: POST connects to the validated address, Host+SNI stay the hostname, key headers pass through", async () => {
  const check = await probe.checkProbeUrlResolved("https://provider.example/v1", {
    lookup: lookupTo([{ address: PUBLIC, family: 4 }]),
  });
  assert.equal(check.ok, true);
  assert.deepEqual(check.addresses, [PUBLIC]);
  const t = fakeTransport(() => fakeRes('{"ok":true}'));
  const r = await probe.pinnedProviderFetch(
    "https://provider.example/v1/chat/completions?x=1",
    { method: "POST", headers: { authorization: "Bearer k", "content-type": "application/json", host: "evil.internal" }, body: '{"model":"m"}' },
    check,
    { httpsRequestImpl: t.impl, httpRequestImpl: t.impl },
  );
  assert.equal(r.status, 200);
  assert.equal(await r.text(), '{"ok":true}');
  assert.equal(t.calls.length, 1);
  const o = t.calls[0].options;
  assert.equal(o.host, PUBLIC); // socket target is the validated address, never re-resolved
  assert.equal(o.servername, "provider.example"); // TLS authenticates the name
  assert.equal(o.rejectUnauthorized, true);
  assert.equal(o.headers.host, "provider.example");
  assert.equal(o.headers.authorization, "Bearer k");
  assert.equal(o.path, "/v1/chat/completions?x=1");
  assert.equal(t.calls[0].body, '{"model":"m"}');
  assert.equal(o.headers["content-length"], String(Buffer.byteLength('{"model":"m"}')));
});

test("pinned: mixed public+private answers refuse before any connect (rebinding smell)", async () => {
  const check = await probe.checkProbeUrlResolved("https://provider.example/v1", {
    lookup: lookupTo([{ address: PUBLIC, family: 4 }, { address: "10.0.0.7", family: 4 }]),
  });
  assert.equal(check.ok, false);
  // Even a fabricated check carrying mixed answers must not connect.
  const t = fakeTransport(() => fakeRes());
  await assert.rejects(
    probe.pinnedProviderFetch("https://provider.example/v1/models", { method: "GET" },
      { ok: true, url: new URL("https://provider.example/v1"), local: false, addresses: [PUBLIC, "192.168.1.9"] },
      { httpsRequestImpl: t.impl, httpRequestImpl: t.impl }),
    /mixed|private/i,
  );
  assert.equal(t.calls.length, 0);
});

test("pinned: private and metadata answers refuse pre-connect for a public name", async () => {
  for (const addr of ["169.254.169.254", "10.0.0.7", "127.0.0.1", "100.100.100.200", "fd00:ec2::254", "::ffff:7f00:1"]) {
    const t = fakeTransport(() => fakeRes());
    await assert.rejects(
      probe.pinnedProviderFetch("https://provider.example/v1/models", { method: "GET" },
        { ok: true, url: new URL("https://provider.example/v1"), local: false, addresses: [addr] },
        { httpsRequestImpl: t.impl, httpRequestImpl: t.impl }),
      /private|blocked|metadata|loopback/i,
      addr,
    );
    assert.equal(t.calls.length, 0, addr);
  }
});

test("pinned: legit local provider (Ollama) still pins to its validated loopback address", async () => {
  const check = await probe.checkProbeUrlResolved("http://localhost:11434/v1", {
    lookup: lookupTo([{ address: "127.0.0.1", family: 4 }]),
  });
  assert.equal(check.ok, true);
  assert.equal(check.local, true);
  const t = fakeTransport(() => fakeRes('{"data":[]}'));
  const r = await probe.pinnedProviderFetch("http://localhost:11434/v1/models", { method: "GET" }, check,
    { httpsRequestImpl: t.impl, httpRequestImpl: t.impl });
  assert.equal(r.status, 200);
  assert.equal(t.calls[0].options.host, "127.0.0.1");
  assert.equal(t.calls[0].options.headers.host, "localhost:11434");
  assert.equal(t.calls[0].options.servername, undefined);
});

test("pinned: could-not-resolve is honest and never falls back to a hostname fetch", async () => {
  const throwing = await probe.checkProbeUrlResolved("https://provider.example/v1", {
    lookup: async () => { throw new Error("ENOTFOUND"); },
  });
  assert.equal(throwing.ok, false);
  assert.match(throwing.reason, /could not be resolved/);
  const empty = await probe.checkProbeUrlResolved("https://provider.example/v1", { lookup: lookupTo([]) });
  assert.equal(empty.ok, false);
  assert.match(empty.reason, /could not be resolved/);
  const t = fakeTransport(() => fakeRes());
  await assert.rejects(
    probe.pinnedProviderFetch("https://provider.example/v1/models", { method: "GET" },
      { ok: true, url: new URL("https://provider.example/v1"), local: false, addresses: [] },
      { httpsRequestImpl: t.impl, httpRequestImpl: t.impl }),
    /could not be resolved/,
  );
  assert.equal(t.calls.length, 0);
});

test("pinned: request host must match the validated host; redirects are returned, never followed", async () => {
  const check = { ok: true, url: new URL("https://provider.example/v1"), local: false, addresses: [PUBLIC] };
  const t = fakeTransport(() => fakeRes("", { status: 302, headers: { location: "http://169.254.169.254/" } }));
  await assert.rejects(
    probe.pinnedProviderFetch("https://other.example/v1/models", { method: "GET" }, check,
      { httpsRequestImpl: t.impl, httpRequestImpl: t.impl }),
    /does not match|validated/i,
  );
  assert.equal(t.calls.length, 0);
  const r = await probe.pinnedProviderFetch("https://provider.example/v1/models", { method: "GET", redirect: "manual" }, check,
    { httpsRequestImpl: t.impl, httpRequestImpl: t.impl });
  assert.equal(r.status, 302);
  assert.equal(t.calls.length, 1); // the private redirect hop is never dialed
});

test("wiring: probe/extract/campaign model calls use the pin, no bare hostname fetch (both mirrors)", () => {
  const roots = [path.join(HERE, ".."), path.join(HERE, "..", "..", "..", "apps", "winkit")];
  for (const root of roots) {
    const probeSrc = fs.readFileSync(path.join(root, "src/lib/providers/probe.ts"), "utf8");
    assert.match(probeSrc, /pinnedProviderFetch\(url, init, check\)/, root);
    const ollama = fs.readFileSync(path.join(root, "src/app/api/connectors/ollama/route.ts"), "utf8");
    assert.match(ollama, /pinnedProviderFetch\(url, init, resolved\.check\)/, `${root} ollama discovery`);
    for (const rel of ["src/app/api/providers/extract/route.ts", "src/app/api/campaigns/_model.ts"]) {
      const src = fs.readFileSync(path.join(root, rel), "utf8");
      assert.match(src, /pinnedProviderFetch\(spec\.url/, `${root} ${rel}`);
      assert.doesNotMatch(src, /await fetch\(spec\.url/, `${root} ${rel} still fetches by hostname`);
    }
  }
});
