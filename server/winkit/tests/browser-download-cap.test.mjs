import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { browserTools } from "../daemon/tools/browser.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "winkit-dl-"));
const CAP = 2 * 1024 * 1024; // WEB_FETCH_LIMITS.maxBytes

test("download stops pulling an oversized streaming body at the cap", async () => {
  const root = tmp();
  let pulled = 0;
  const chunk = new Uint8Array(1024 * 1024).fill(7);
  const body = new ReadableStream({
    pull(controller) {
      pulled += chunk.byteLength;
      if (pulled > 64 * 1024 * 1024) controller.close();
      else controller.enqueue(chunk);
    },
  });
  const tools = browserTools({
    root,
    fetchImpl: async () => new Response(body, { status: 200, headers: { "content-type": "application/octet-stream" } }),
  });
  const dl = tools.find((t) => t.id === "browser.download");
  await assert.rejects(() => dl.handler({ url: "https://example.com/big.bin", file: "big.bin" }), /exceeds byte cap|too large/);
  assert.ok(pulled <= CAP + 2 * 1024 * 1024, `pulled ${pulled} bytes for a ${CAP} cap`);
  assert.equal(fs.existsSync(path.join(root, "big.bin")), false);
});

test("download refuses declared-oversized content-length without reading body", async () => {
  const root = tmp();
  let read = false;
  const tools = browserTools({
    root,
    fetchImpl: async () => ({
      ok: true, status: 200,
      headers: { get: (n) => (n === "content-length" ? String(CAP + 1) : "application/octet-stream") },
      arrayBuffer: async () => { read = true; return new ArrayBuffer(CAP + 1); },
    }),
  });
  const dl = tools.find((t) => t.id === "browser.download");
  await assert.rejects(() => dl.handler({ url: "https://example.com/big.bin", file: "big.bin" }), /exceeds byte cap|too large/);
  assert.equal(read, false);
});

test("download preserves binary bytes exactly", async () => {
  const root = tmp();
  const payload = Buffer.from([0, 255, 254, 128, 10, 13, 0, 66]);
  const tools = browserTools({
    root,
    fetchImpl: async () => new Response(payload, { status: 200 }),
  });
  const dl = tools.find((t) => t.id === "browser.download");
  const got = await dl.handler({ url: "https://example.com/x.bin", file: "x.bin" });
  assert.equal(got.bytes, payload.length);
  assert.deepEqual(fs.readFileSync(path.join(root, "x.bin")), payload);
});

test("upload refuses oversized file by stat, before reading it whole", async () => {
  const root = tmp();
  const big = path.join(root, "big.bin");
  fs.writeFileSync(big, "");
  fs.truncateSync(big, 64 * 1024 * 1024); // sparse; cap is 8 MiB
  const tools = browserTools({
    root,
    driver: { upload: async () => { throw new Error("driver must not be called"); } },
  });
  const up = tools.find((t) => t.id === "browser.upload");
  const started = Date.now();
  await assert.rejects(() => up.handler({ file: "big.bin" }), /exceeds byte cap/);
  assert.ok(Date.now() - started < 5000);
});
