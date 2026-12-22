/* browser.download DNS-rebinding TOCTOU: web.fetch and the URL watcher
   already resolve once, validate every answer and pin the socket
   (daemon/tools/pinned-fetch.mjs), but browser.download defaulted to
   global fetch after a hostname-literal check only — a name answering
   public at check time (or never checked at all) could rebind to a
   private/metadata address at connect time. Its capped reader also
   could not consume the pinned transport's async-iterable body.
   Failing-first: default-transport and pinned-body cases fail on the
   pre-fix code (global fetch called; res.arrayBuffer missing).
   Run: node --test tests/browser-download-dns-pin.test.mjs */
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { browserTools } from "../daemon/tools/browser.mjs";
import { createPinnedFetch } from "../daemon/tools/pinned-fetch.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "winkit-dl-pin-"));
const PUBLIC = "93.184.216.34";
const CAP = 2 * 1024 * 1024; // WEB_FETCH_LIMITS.maxBytes

function fakeTransport(handler) {
  const calls = [];
  const impl = (options, onResponse) => {
    calls.push(options);
    const req = new EventEmitter();
    req.destroy = (err) => { if (err) queueMicrotask(() => req.emit("error", err)); };
    req.end = () => queueMicrotask(() => {
      const out = handler(options);
      if (out instanceof Error) req.emit("error", out);
      else onResponse(out);
    });
    return req;
  };
  return { calls, impl };
}
function fakeRes(body, { status = 200, headers = { "content-type": "application/octet-stream" } } = {}) {
  const res = Readable.from(Array.isArray(body) ? body : [body]);
  res.statusCode = status;
  res.headers = headers;
  return res;
}
const downloadTool = (opts) => browserTools(opts).find((t) => t.id === "browser.download");

test("download default transport is DNS-pinned, never global fetch by name", async () => {
  const root = tmp();
  const realFetch = globalThis.fetch;
  let globalCalls = 0;
  globalThis.fetch = async () => {
    globalCalls++;
    return new Response(Buffer.from("rebound"), { status: 200 });
  };
  try {
    const dl = downloadTool({ root }); // no fetchImpl: production default
    // .invalid never resolves: pinned transport must fail closed on DNS
    // instead of handing the name to a second, unchecked resolution.
    await assert.rejects(
      () => dl.handler({ url: "https://rebind-check.invalid/file.bin", file: "file.bin" }),
      /could not resolve|pinned fetch/,
    );
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(globalCalls, 0);
  assert.equal(fs.existsSync(path.join(root, "file.bin")), false);
});

test("download through pinned transport connects to validated IP, writes exact bytes", async () => {
  const root = tmp();
  const payload = Buffer.from([0, 255, 254, 128, 10, 13, 0, 66]);
  const t = fakeTransport(() => fakeRes(payload));
  const pinned = createPinnedFetch({
    lookupImpl: async () => [{ address: PUBLIC, family: 4 }],
    httpsRequestImpl: t.impl, httpRequestImpl: t.impl,
  });
  const dl = downloadTool({ root, fetchImpl: pinned });
  const got = await dl.handler({ url: "https://example.com/x.bin", file: "x.bin" });
  assert.equal(got.bytes, payload.length);
  assert.deepEqual(fs.readFileSync(path.join(root, "x.bin")), payload);
  assert.equal(t.calls.length, 1);
  assert.equal(t.calls[0].host, PUBLIC); // socket pinned, name never re-resolved
  assert.equal(t.calls[0].servername, "example.com");
  assert.equal(t.calls[0].headers.host, "example.com");
});

test("download refuses rebinding answers (mixed public+metadata, private, v6-mapped) pre-connect", async () => {
  for (const rows of [
    [{ address: PUBLIC, family: 4 }, { address: "169.254.169.254", family: 4 }],
    [{ address: "10.0.0.5", family: 4 }],
    [{ address: "100.64.0.1", family: 4 }],
    [{ address: "::ffff:127.0.0.1", family: 6 }],
    [{ address: "fd00::1", family: 6 }],
    [{ address: "fe80::1", family: 6 }],
  ]) {
    const root = tmp();
    const t = fakeTransport(() => fakeRes(Buffer.from("secret")));
    const pinned = createPinnedFetch({
      lookupImpl: async () => rows,
      httpsRequestImpl: t.impl, httpRequestImpl: t.impl,
    });
    const dl = downloadTool({ root, fetchImpl: pinned });
    await assert.rejects(
      () => dl.handler({ url: "https://rebind.example/file.bin", file: "file.bin" }),
      /pinned fetch refused/,
      JSON.stringify(rows),
    );
    assert.equal(t.calls.length, 0, JSON.stringify(rows));
    assert.equal(fs.existsSync(path.join(root, "file.bin")), false);
  }
});

test("download resolution failure is honest, zero connects, no file", async () => {
  const root = tmp();
  const t = fakeTransport(() => fakeRes(Buffer.from("x")));
  const pinned = createPinnedFetch({
    lookupImpl: async () => { throw new Error("ENOTFOUND"); },
    httpsRequestImpl: t.impl, httpRequestImpl: t.impl,
  });
  const dl = downloadTool({ root, fetchImpl: pinned });
  await assert.rejects(
    () => dl.handler({ url: "https://gone.example/file.bin", file: "file.bin" }),
    /could not resolve/,
  );
  assert.equal(t.calls.length, 0);
  assert.equal(fs.existsSync(path.join(root, "file.bin")), false);
});

test("download refuses redirect hop (incl. to private) and caps pinned streaming body", async () => {
  const root = tmp();
  const t = fakeTransport(() => fakeRes(Buffer.from(""), {
    status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" },
  }));
  const pinned = createPinnedFetch({
    lookupImpl: async () => [{ address: PUBLIC, family: 4 }],
    httpsRequestImpl: t.impl, httpRequestImpl: t.impl,
  });
  const dl = downloadTool({ root, fetchImpl: pinned });
  await assert.rejects(
    () => dl.handler({ url: "https://example.com/redir", file: "r.bin" }),
    /refused redirect/,
  );
  assert.equal(t.calls.length, 1); // hop never followed
  assert.equal(fs.existsSync(path.join(root, "r.bin")), false);

  const chunk = Buffer.alloc(1024 * 1024, 7);
  const t2 = fakeTransport(() => fakeRes([chunk, chunk, chunk, chunk]));
  const pinned2 = createPinnedFetch({
    lookupImpl: async () => [{ address: PUBLIC, family: 4 }],
    httpsRequestImpl: t2.impl, httpRequestImpl: t2.impl,
  });
  const dl2 = downloadTool({ root, fetchImpl: pinned2 });
  await assert.rejects(
    () => dl2.handler({ url: "https://example.com/big.bin", file: "big.bin" }),
    /exceeds byte cap/,
  );
  assert.ok(CAP === 2 * 1024 * 1024);
  assert.equal(fs.existsSync(path.join(root, "big.bin")), false);
});
