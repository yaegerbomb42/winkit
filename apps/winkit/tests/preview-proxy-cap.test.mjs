import test from "node:test";
import assert from "node:assert/strict";

// Preview proxy bodies must be capped while streaming, matching the
// daemon's PREVIEW_MAX_REQUEST_BYTES (25 MiB) and the docker transport's
// MAX_PROXY_BYTES. Buffering whole first (req.arrayBuffer() in the route,
// r.arrayBuffer() in proxyViaDaemon) let a caller / dev server force the
// app server to pull and hold an unbounded body before any size check.
const vm = await import("../src/app/api/preview/_vm.ts");

function countingStream(totalBytes, chunkBytes = 65536) {
  let pulled = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (pulled >= totalBytes) {
        controller.close();
        return;
      }
      pulled += chunkBytes;
      controller.enqueue(new Uint8Array(chunkBytes).fill(97));
    },
  });
  return { stream, pulled: () => pulled };
}

test("preview proxy cap is the daemon's 25 MiB", () => {
  assert.equal(vm.MAX_PROXY_BYTES, 25 * 1024 * 1024);
});

test("readStreamCapped stops pulling shortly past the cap", async () => {
  const { stream, pulled } = countingStream(64 * 1024 * 1024);
  const out = await vm.readStreamCapped(stream, 1024 * 1024);
  assert.equal(out, null);
  // At most cap + one chunk may be pulled from the source.
  assert.ok(pulled() <= 1024 * 1024 + 65536, `pulled ${pulled()}`);
});

test("readStreamCapped returns bodies at or under the cap intact", async () => {
  const { stream } = countingStream(3 * 65536);
  const out = await vm.readStreamCapped(stream, 3 * 65536);
  assert.equal(out.length, 3 * 65536);
  assert.equal(out[0], 97);
  const empty = await vm.readStreamCapped(null, 1024);
  assert.equal(empty.length, 0);
});

test("declaredOversized rejects declared lengths past the cap only", () => {
  assert.equal(vm.declaredOversized(new Headers({ "content-length": String(25 * 1024 * 1024 + 1) }), vm.MAX_PROXY_BYTES), true);
  assert.equal(vm.declaredOversized(new Headers({ "content-length": String(25 * 1024 * 1024) }), vm.MAX_PROXY_BYTES), false);
  assert.equal(vm.declaredOversized(new Headers(), vm.MAX_PROXY_BYTES), false);
  assert.equal(vm.declaredOversized(new Headers({ "content-length": "junk" }), vm.MAX_PROXY_BYTES), false);
});
