import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { daemon, tmp } from './helpers.mjs';

// A free/BYO provider that returns 200 + a few SSE deltas then stalls
// mid-body (socket open, no more bytes) must not wedge the gateway turn
// forever: the header timeout is cleared at headers, so the streaming
// body needs its own idle bound, and a client disconnect (stop run /
// harness timeout) must cancel the upstream read. Otherwise a 24/7 run
// hangs with no error, the ledger hold never finishes, and even an
// explicit stop does not free the slot.

function fakeRes() {
  const res = new EventEmitter();
  res.body = '';
  res.writeHead = (s) => { res.status = s; };
  res.write = (c) => { res.body += String(c); return true; };
  res.end = (b) => { if (b) res.body += String(b); res.ended = true; };
  return res;
}

function stalledBody(state) {
  return new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode(
        'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'));
      // then stalls forever: never enqueues, never closes
    },
    cancel() { state.cancelled = true; },
  });
}

function gateway(fetchImpl, res) {
  const real = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  const upstream = {
    profileId: 'stall', model: 'some-model', protocol: 'openai-chat',
    baseUrl: 'https://stall.example/v1', apiKey: 'test-key',
  };
  const p = daemon.gatewayMessages({}, res,
    { model: 'claude-sonnet-4', messages: [{ role: 'user', content: 'test' }],
      max_tokens: 100, stream: true },
    upstream, { id: 'stall', work: tmp('wk-stall-') });
  p.finally(() => { globalThis.fetch = real; }).catch(() => {});
  return p;
}

const settleWithin = (p, ms) => Promise.race([
  p.then(() => true, () => true),
  new Promise((r) => setTimeout(() => r(false), ms)),
]);

test('translated SSE: client disconnect cancels upstream and settles gateway', async () => {
  const state = { cancelled: false };
  const res = fakeRes();
  const p = gateway(async () => new Response(stalledBody(state),
    { status: 200, headers: { 'content-type': 'text/event-stream' } }), res);
  await new Promise((r) => setTimeout(r, 200)); // first delta delivered
  res.emit('close'); // stop-run / harness timeout
  assert.equal(await settleWithin(p, 1500), true,
    'gateway must settle after client disconnect');
  assert.equal(state.cancelled, true, 'upstream body must be cancelled');
});

test('translated SSE: idle stall settles with SSE error, upstream cancelled', async () => {
  const prev = process.env.WINKIT_GATEWAY_STREAM_IDLE_MS;
  process.env.WINKIT_GATEWAY_STREAM_IDLE_MS = '1000';
  try {
    const state = { cancelled: false };
    const res = fakeRes();
    const p = gateway(async () => new Response(stalledBody(state),
      { status: 200, headers: { 'content-type': 'text/event-stream' } }), res);
    assert.equal(await settleWithin(p, 4000), true,
      'gateway must settle when the provider stalls mid-body');
    assert.equal(state.cancelled, true, 'upstream body must be cancelled on idle stall');
    assert.match(res.body, /event: error/, 'stall surfaces as an SSE error, not a success trailer');
    assert.equal(res.ended, true);
  } finally {
    if (prev === undefined) delete process.env.WINKIT_GATEWAY_STREAM_IDLE_MS;
    else process.env.WINKIT_GATEWAY_STREAM_IDLE_MS = prev;
  }
});

test('translated SSE: healthy stream still completes untouched', async () => {
  const res = fakeRes();
  const body = new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode(
        'data: {"choices":[{"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\n' +
        'data: [DONE]\n\n'));
      c.close();
    },
  });
  const p = gateway(async () => new Response(body,
    { status: 200, headers: { 'content-type': 'text/event-stream' } }), res);
  assert.equal(await settleWithin(p, 4000), true);
  assert.equal(res.ended, true);
  assert.doesNotMatch(res.body, /event: error/);
});
