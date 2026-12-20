import test from "node:test";
import assert from "node:assert/strict";

const http = await import("../src/lib/server/http.ts");

/** A pull-based body that records how many chunks were actually requested. */
function chunkedBody(chunkSize, maxChunks) {
  const state = { pulls: 0 };
  const stream = new ReadableStream({
    pull(controller) {
      if (state.pulls >= maxChunks) return controller.close();
      state.pulls++;
      controller.enqueue(new Uint8Array(chunkSize).fill(0x61));
    },
  });
  return { stream, state };
}

const post = (body, headers = {}) => new Request("http://localhost/api/test", { method: "POST", body, duplex: "half", headers });

test("readJson stops reading a streamed body once it exceeds the cap", async () => {
  const { stream, state } = chunkedBody(8 * 1024, 1000);
  const req = post(stream, { "content-type": "application/json" });
  await assert.rejects(() => http.readJson(req, 16 * 1024), /request too large/);
  // 8 KiB chunks: the third chunk crosses 16 KiB. The remaining ~997 chunks
  // must never be pulled into memory.
  assert.ok(state.pulls <= 3, `pulled ${state.pulls} chunks; expected the reader to stop at the cap`);
});

test("readJson rejects an oversized declared Content-Length without reading the body", async () => {
  const { stream } = chunkedBody(1024, 10);
  const req = post(stream, { "content-length": String(10 * 1024 * 1024) });
  let opened = 0;
  const getReader = req.body.getReader.bind(req.body);
  req.body.getReader = (...args) => {
    opened++;
    return getReader(...args);
  };
  await assert.rejects(() => http.readJson(req, 16 * 1024), /request too large/);
  assert.equal(opened, 0, "readJson rejected on the declared length without opening the body");
});

test("readJson still parses a body at the cap and treats an empty body as {}", async () => {
  const payload = JSON.stringify({ hello: "world", n: 42 });
  const atCap = post(payload, { "content-type": "application/json" });
  assert.deepEqual(await http.readJson(atCap, Buffer.byteLength(payload)), { hello: "world", n: 42 });

  const empty = await http.readJson(post(""), 1024);
  assert.deepEqual(empty, {});
});

test("readJson counts bytes, not UTF-16 code units, so multibyte bodies cannot slip past", async () => {
  // "é" is 2 UTF-8 bytes but one JS string character; 10 of them are 20 bytes.
  const payload = JSON.stringify({ s: "é".repeat(10) });
  const bytes = Buffer.byteLength(payload);
  assert.ok(payload.length < bytes, "fixture is multibyte");
  const req = post(payload);
  await assert.rejects(() => http.readJson(req, bytes - 1), /request too large/);
  const ok = await http.readJson(post(payload), bytes);
  assert.equal(ok.s, "é".repeat(10));
});

test("readTextCapped stops a chunked body at the cap and returns text at/under it", async () => {
  const { stream, state } = chunkedBody(64 * 1024, 128);
  const req = post(stream, { "content-type": "application/json" });
  await assert.rejects(() => http.readTextCapped(req, 1_000_000), /request too large/);
  // 16 chunks = 1,048,576 bytes crosses 1,000,000; the other 112 must never be pulled.
  assert.ok(state.pulls <= 17, `pulled ${state.pulls} chunks; expected the reader to stop at the cap`);
  assert.equal(await http.readTextCapped(post("hello"), 5), "hello");
  assert.equal(await http.readTextCapped(post(""), 5), "");
});
