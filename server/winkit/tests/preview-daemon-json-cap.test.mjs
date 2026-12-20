import test from "node:test";
import assert from "node:assert/strict";

// The preview bridge's daemon JSON replies (ticket, port list, error) are
// tiny by contract, but were read with r.json() — a compromised or broken
// daemon could make the app server buffer an unbounded body before any
// check, and non-ok bodies were left uncancelled. Reads must be capped
// while streaming; oversized/invalid yields {} (the prior parse-failure
// verdict), and unread bodies must be cancelled.
const vm = await import("../src/app/api/preview/_vm.ts");

function countingResponse(totalBytes, chunkBytes = 65536) {
  let pulled = 0;
  let cancelled = false;
  const stream = new ReadableStream({
    pull(controller) {
      if (pulled >= totalBytes) {
        controller.close();
        return;
      }
      pulled += chunkBytes;
      controller.enqueue(new Uint8Array(chunkBytes).fill(97));
    },
    cancel() {
      cancelled = true;
    },
  });
  return {
    response: new Response(stream, { headers: { "content-type": "application/json" } }),
    pulled: () => pulled,
    cancelled: () => cancelled,
  };
}

test("daemon JSON caps are small (ticket/error 64KiB, ports 256KiB)", () => {
  assert.equal(vm.MAX_DAEMON_TICKET_BYTES, 64 * 1024);
  assert.equal(vm.MAX_DAEMON_PORTS_BYTES, 256 * 1024);
});

test("readDaemonJson stops pulling shortly past the cap and yields {}", async () => {
  const { response, pulled } = countingResponse(64 * 1024 * 1024);
  const j = await vm.readDaemonJson(response, vm.MAX_DAEMON_TICKET_BYTES);
  assert.deepEqual(j, {});
  assert.ok(pulled() <= vm.MAX_DAEMON_TICKET_BYTES + 65536, `pulled ${pulled()}`);
});

test("readDaemonJson returns small valid JSON intact, {} on invalid", async () => {
  const ok = new Response(JSON.stringify({ ticket: "t", wsPath: "/ws" }), {
    headers: { "content-type": "application/json" },
  });
  assert.deepEqual(await vm.readDaemonJson(ok, vm.MAX_DAEMON_TICKET_BYTES), { ticket: "t", wsPath: "/ws" });
  const bad = new Response("not json", { headers: { "content-type": "application/json" } });
  assert.deepEqual(await vm.readDaemonJson(bad, vm.MAX_DAEMON_TICKET_BYTES), {});
});

test("cancelDaemonBody cancels an unread response body", async () => {
  const { response, cancelled } = countingResponse(64 * 1024 * 1024);
  await vm.cancelDaemonBody(response);
  assert.equal(cancelled(), true);
});
