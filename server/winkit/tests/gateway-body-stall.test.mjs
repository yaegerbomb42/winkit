import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readProviderBodyCapped, gatewayBodyIdleMs } from '../shared/provider-health.mjs';

// Byte caps alone don't bound time: a provider that sends headers then
// stalls (or trickles forever under the cap) wedges the gateway turn,
// the ledger hold, and failover — the header timer is already cleared
// and the client-abort listener removed by the time bodies are read.
// The capped read needs the same idle bound as the streaming paths:
// timeout cancels the reader and throws, so the error-body caller
// fails over and the non-stream caller settles ambiguous/502.

function stalledBody(firstChunk = 'partial') {
  const state = { cancelled: false };
  const body = new ReadableStream({
    start(controller) {
      if (firstChunk) controller.enqueue(new TextEncoder().encode(firstChunk));
      // never close, never enqueue again: mid-body stall
    },
    cancel() { state.cancelled = true; },
  });
  return { body, state };
}

test('stalled error/completion body rejects on idle bound and cancels reader', async () => {
  const { body, state } = stalledBody();
  const t0 = Date.now();
  await assert.rejects(
    readProviderBodyCapped(new Response(body, { status: 500 }), 64 * 1024, { idleMs: 60 }),
    /idle timeout/,
  );
  assert.ok(Date.now() - t0 < 5000, 'must not hang');
  assert.equal(state.cancelled, true);
});

test('trickling body under cap still times out between chunks', async () => {
  let timer;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('x'));
      timer = setTimeout(() => { try { controller.enqueue(new TextEncoder().encode('y')); controller.close(); } catch {} }, 400);
    },
    cancel() { clearTimeout(timer); },
  });
  await assert.rejects(
    readProviderBodyCapped(new Response(body), 1024, { idleMs: 60 }),
    /idle timeout/,
  );
});

test('steady chunks reset the idle bound and complete', async () => {
  const body = new ReadableStream({
    async start(controller) {
      for (const s of ['a', 'b', 'c']) {
        await new Promise((r) => setTimeout(r, 30));
        controller.enqueue(new TextEncoder().encode(s));
      }
      controller.close();
    },
  });
  const out = await readProviderBodyCapped(new Response(body), 1024, { idleMs: 120 });
  assert.equal(out.text, 'abc');
  assert.equal(out.truncated, false);
});

test('body-less text() fallback is idle-bounded too', async () => {
  const res = { body: null, text: () => new Promise(() => {}) };
  await assert.rejects(readProviderBodyCapped(res, 1024, { idleMs: 60 }), /idle timeout/);
});

test('idleMs 0 disables the bound; env default mirrors stream idle semantics', async () => {
  const out = await readProviderBodyCapped(new Response('ok'), 1024, { idleMs: 0 });
  assert.equal(out.text, 'ok');
  const prev = process.env.WINKIT_GATEWAY_STREAM_IDLE_MS;
  try {
    delete process.env.WINKIT_GATEWAY_STREAM_IDLE_MS;
    assert.equal(gatewayBodyIdleMs(), 300_000);
    process.env.WINKIT_GATEWAY_STREAM_IDLE_MS = '0';
    assert.equal(gatewayBodyIdleMs(), 0);
    process.env.WINKIT_GATEWAY_STREAM_IDLE_MS = '5000';
    assert.equal(gatewayBodyIdleMs(), 5000);
    process.env.WINKIT_GATEWAY_STREAM_IDLE_MS = '10';
    assert.equal(gatewayBodyIdleMs(), 1000);
  } finally {
    if (prev === undefined) delete process.env.WINKIT_GATEWAY_STREAM_IDLE_MS;
    else process.env.WINKIT_GATEWAY_STREAM_IDLE_MS = prev;
  }
});
