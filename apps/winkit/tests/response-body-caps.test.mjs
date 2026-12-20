import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const http = await import("../src/lib/server/http.ts");
const here = path.dirname(fileURLToPath(import.meta.url));

/** Pull-based body recording pulls and cancellation (64 MiB ceiling). */
function bigBody(chunkSize = 64 * 1024, maxChunks = 1024) {
  const state = { pulls: 0, cancelled: false };
  const stream = new ReadableStream({
    pull(controller) {
      if (state.pulls >= maxChunks) return controller.close();
      state.pulls++;
      controller.enqueue(new Uint8Array(chunkSize).fill(0x78));
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { stream, state };
}

test("readResponseJsonCapped stops an oversized upstream body at the cap and returns {}", async () => {
  const { stream, state } = bigBody();
  const r = new Response(stream, { status: 200, headers: { "content-type": "application/json" } });
  assert.deepEqual(await http.readResponseJsonCapped(r, 64 * 1024), {});
  assert.ok(state.pulls <= 2, `pulled ${state.pulls} chunks; expected stop at the 64KiB cap`);
  assert.equal(state.cancelled, true);
});

test("readResponseJsonCapped refuses declared-oversized without pulling, parses small JSON, {} on garbage", async () => {
  const { stream, state } = bigBody(1024, 10);
  const declared = new Response(stream, { headers: { "content-length": String(64 * 1024 * 1024) } });
  assert.deepEqual(await http.readResponseJsonCapped(declared, 64 * 1024), {});
  assert.ok(state.pulls <= 1, `pulled ${state.pulls}; declared refusal must not read the body`);
  assert.equal(state.cancelled, true);
  assert.deepEqual(await http.readResponseJsonCapped(new Response('{"ok":true}'), 64 * 1024), { ok: true });
  assert.deepEqual(await http.readResponseJsonCapped(new Response("not json"), 64 * 1024), {});
  assert.deepEqual(await http.readResponseJsonCapped(new Response(null, { status: 204 }), 64 * 1024), {});
});

test("cancelUnreadBody cancels an unread error body", async () => {
  const { stream, state } = bigBody();
  const r = new Response(stream, { status: 503 });
  assert.equal(await http.cancelUnreadBody(r), true);
  assert.equal(state.cancelled, true);
  assert.equal(await http.cancelUnreadBody(new Response(null, { status: 204 })), true);
});

test("slack postSlack and compute vpsDaemonStatus read upstream JSON capped, never r.json()", () => {
  const slack = fs.readFileSync(path.join(here, "../src/app/api/connectors/slack/route.ts"), "utf8");
  const compute = fs.readFileSync(path.join(here, "../src/app/api/compute/mode/route.ts"), "utf8");
  assert.ok(!slack.includes("r.json()"), "slack route must not buffer the Slack ack unbounded");
  assert.ok(slack.includes("readResponseJsonCapped(r,"), "slack ack read is capped");
  assert.ok(!compute.includes("r.json()"), "compute route must not buffer daemon /state unbounded");
  assert.ok(compute.includes("readResponseJsonCapped(r,"), "daemon state read is capped");
  assert.ok(compute.includes("cancelUnreadBody(r)"), "non-ok daemon body is cancelled");
});
