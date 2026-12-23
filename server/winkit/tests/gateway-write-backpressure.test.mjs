import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { daemon, tmp } from './helpers.mjs';

// Gateway stream writes must honor res.write backpressure. A slow or
// stalled client (full socket buffer, write() === false, no drain) must
// pause upstream reads — otherwise Node buffers the whole provider
// stream in memory while the reader keeps pulling, and one bad consumer
// on a long 24/7 run pins unbounded memory. Giving up (client close or
// the stream idle bound expiring while waiting for drain) must cancel
// the upstream body and settle the gateway.

function fakeRes(writeImpl) {
  const res = new EventEmitter();
  res.body = '';
  res.writes = 0;
  res.writeHead = (s) => { res.status = s; };
  res.write = (c) => { res.writes++; res.body += String(c); return writeImpl(res.writes); };
  res.end = (b) => { if (b) res.body += String(b); res.ended = true; };
  return res;
}

function pullCountingBody(state, chunk, maxPulls = 50) {
  return new ReadableStream({
    pull(c) {
      state.pulls++;
      if (state.pulls > maxPulls) { c.close(); return; }
      c.enqueue(new TextEncoder().encode(chunk));
    },
    cancel() { state.cancelled = true; },
  });
}

function gateway(fetchImpl, res, protocol = 'openai-chat') {
  const real = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  const upstream = {
    profileId: 'bp', model: 'some-model', protocol,
    baseUrl: 'https://bp.example/v1', apiKey: 'test-key',
  };
  const p = daemon.gatewayMessages({}, res,
    { model: 'claude-sonnet-4', messages: [{ role: 'user', content: 'test' }],
      max_tokens: 100, stream: true },
    upstream, { id: 'bp', work: tmp('wk-bp-') });
  p.finally(() => { globalThis.fetch = real; }).catch(() => {});
  return p;
}

const settleWithin = (p, ms) => Promise.race([
  p.then(() => true, () => true),
  new Promise((r) => setTimeout(() => r(false), ms)),
]);

const DELTA = 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n';

test('translated SSE: no drain pauses upstream pulls; close cancels and settles', async () => {
  const state = { pulls: 0, cancelled: false };
  const res = fakeRes(() => false); // socket buffer full, never drains
  const p = gateway(async () => new Response(pullCountingBody(state, DELTA),
    { status: 200, headers: { 'content-type': 'text/event-stream' } }), res);
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(state.pulls <= 4,
    `upstream must pause under backpressure, pulled ${state.pulls} chunks`);
  assert.equal(await settleWithin(p, 50), false,
    'gateway waits for drain instead of buffering the whole stream');
  res.emit('close');
  assert.equal(await settleWithin(p, 1500), true,
    'gateway must settle after client disconnect while backpressured');
  assert.equal(state.cancelled, true, 'upstream body must be cancelled');
});

test('translated SSE: drain resumes and healthy stream completes', async () => {
  const res = fakeRes((n) => n > 1); // first write backpressures, then flows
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
  await new Promise((r) => setTimeout(r, 200));
  res.emit('drain');
  assert.equal(await settleWithin(p, 4000), true);
  assert.equal(res.ended, true);
  assert.match(res.body, /hi/);
  assert.doesNotMatch(res.body, /event: error/);
});

test('anthropic passthrough: no drain pauses upstream pulls; close settles', async () => {
  const state = { pulls: 0, cancelled: false };
  const res = fakeRes(() => false);
  const p = gateway(async () => new Response(
    pullCountingBody(state, 'event: ping\ndata: {"type":"ping"}\n\n'),
    { status: 200, headers: { 'content-type': 'text/event-stream' } }), res, 'anthropic');
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(state.pulls <= 4,
    `passthrough must pause under backpressure, pulled ${state.pulls} chunks`);
  res.emit('close');
  assert.equal(await settleWithin(p, 1500), true,
    'passthrough must settle after client disconnect while backpressured');
  assert.equal(state.cancelled, true, 'upstream body must be cancelled');
});
