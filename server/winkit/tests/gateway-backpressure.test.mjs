import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { daemon, tmp } from './helpers.mjs';
import { armGatewayStreamIdle, writeGatewayChunk } from '../shared/provider-health.mjs';

const execFileP = promisify(execFile);

// Queued from #727: (1) the streaming idle timer was unref'd, so an
// otherwise-idle process could drain before the stall bound fired;
// (2) gateway res.write() return values were ignored, so a slow or
// dead-but-not-closed client meant unbounded Node-side buffering while
// the upstream kept being read at full speed. Both wedge a 24/7 run.

test('armGatewayStreamIdle: refd timer fires in an otherwise-idle process', async () => {
  const shared = new URL('../shared/provider-health.mjs', import.meta.url).href;
  const script = `import { armGatewayStreamIdle } from ${JSON.stringify(shared)};` +
    `armGatewayStreamIdle(() => console.log('idle-fired'), 50);`;
  const { stdout } = await execFileP(process.execPath,
    ['--input-type=module', '-e', script], { timeout: 5000 });
  assert.match(stdout, /idle-fired/);
});

test('armGatewayStreamIdle: reset postpones, clear disarms, 0 disables', async () => {
  let fired = 0;
  const idle = armGatewayStreamIdle(() => { fired += 1; }, 60);
  await new Promise((r) => setTimeout(r, 40));
  idle.reset();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(fired, 0, 'reset must postpone the bound');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(fired, 1);
  const cleared = armGatewayStreamIdle(() => { fired += 10; }, 30);
  cleared.clear();
  const disabled = armGatewayStreamIdle(() => { fired += 100; }, 0);
  disabled.reset();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(fired, 1, 'clear/disabled must never fire');
});

function fakeRes(writeImpl) {
  const res = new EventEmitter();
  res.body = '';
  res.writes = 0;
  res.writeHead = (s) => { res.status = s; };
  res.write = (c) => { res.writes += 1; res.body += String(c); return writeImpl(res); };
  res.end = (b) => { if (b) res.body += String(b); res.ended = true; };
  return res;
}

test('writeGatewayChunk: true resolves at once, drain waits, close/timeout/throw fail', async () => {
  assert.equal(await writeGatewayChunk(fakeRes(() => true), 'x'), true);

  const draining = fakeRes(() => false);
  let settled = false;
  const p = writeGatewayChunk(draining, 'x', { drainMs: 2000 })
    .then((v) => { settled = true; return v; });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(settled, false, 'must wait for drain, not buffer unboundedly');
  draining.emit('drain');
  assert.equal(await p, true);

  const closing = fakeRes(() => false);
  const pc = writeGatewayChunk(closing, 'x', { drainMs: 2000 });
  closing.emit('close');
  assert.equal(await pc, false, 'client close must free the wait');

  const stuck = fakeRes(() => false);
  const t0 = Date.now();
  assert.equal(await writeGatewayChunk(stuck, 'x', { drainMs: 60 }), false,
    'a client that never drains must not wedge the gateway');
  assert.ok(Date.now() - t0 < 1500);

  const throwing = fakeRes(() => { throw new Error('write after end'); });
  assert.equal(await writeGatewayChunk(throwing, 'x'), false);
});

function gateway(fetchImpl, res) {
  const real = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  const upstream = {
    profileId: 'bp', model: 'some-model', protocol: 'openai-chat',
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

function endlessBody(state) {
  let timer;
  return new ReadableStream({
    start(c) {
      const tick = () => {
        try {
          c.enqueue(new TextEncoder().encode(
            'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'));
        } catch { return; }
        timer = setTimeout(tick, 10);
      };
      tick();
    },
    cancel() { state.cancelled = true; clearTimeout(timer); },
  });
}

test('translated SSE: never-draining client bounds writes, cancels upstream, settles', async () => {
  const prev = process.env.WINKIT_GATEWAY_STREAM_IDLE_MS;
  process.env.WINKIT_GATEWAY_STREAM_IDLE_MS = '1000';
  try {
    const state = { cancelled: false };
    const res = fakeRes(() => false); // socket buffer full, never drains
    const p = gateway(async () => new Response(endlessBody(state),
      { status: 200, headers: { 'content-type': 'text/event-stream' } }), res);
    assert.equal(await settleWithin(p, 5000), true,
      'gateway must settle instead of buffering an endless stream');
    assert.equal(state.cancelled, true, 'upstream must be cancelled');
    assert.ok(res.writes <= 4, `writes must stay bounded, saw ${res.writes}`);
    assert.equal(res.ended, true);
  } finally {
    if (prev === undefined) delete process.env.WINKIT_GATEWAY_STREAM_IDLE_MS;
    else process.env.WINKIT_GATEWAY_STREAM_IDLE_MS = prev;
  }
});

test('translated SSE: slow-but-draining client still completes', async () => {
  const res = fakeRes((r) => { setTimeout(() => r.emit('drain'), 5); return false; });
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
  assert.equal(await settleWithin(p, 5000), true);
  assert.equal(res.ended, true);
  assert.doesNotMatch(res.body, /event: error/);
  assert.match(res.body, /hi/);
});
