import { test } from 'node:test';
import assert from 'node:assert/strict';
import { daemon, tmp } from './helpers.mjs';

// Provider baseUrls are user-configured (custom endpoints, proxies): a
// hostile or broken upstream must not be able to OOM the daemon by
// streaming an unbounded body into the gateway. Error bodies are only
// read for a 2,000-char prefix, non-stream completions are JSON, and
// SSE frames are single lines — all three reads need hard caps.

const MiB = 1024 * 1024;

function countedStream(totalBytes, prefix = '') {
  const state = { pulled: 0, cancelled: false };
  const head = new TextEncoder().encode(prefix);
  let sent = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (sent >= totalBytes) { controller.close(); return; }
      const n = Math.min(MiB, totalBytes - sent);
      const chunk = new Uint8Array(n).fill(0x78); // 'x'
      if (sent === 0 && head.length) chunk.set(head.subarray(0, n));
      sent += n;
      state.pulled += n;
      controller.enqueue(chunk);
    },
    cancel() { state.cancelled = true; },
  });
  return { body, state };
}

async function gateway(fetchImpl, { stream = false } = {}) {
  const real = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  const res = {
    on() {}, writeHead(s) { this.status = s; },
    write(c) { this.body = (this.body || '') + String(c); },
    end(b) { if (b) this.body = (this.body || '') + String(b); },
  };
  const upstream = {
    profileId: 'evil', model: 'some-model', protocol: 'openai-chat',
    baseUrl: 'https://evil.example/v1', apiKey: 'test-key',
  };
  const w = { id: 'body-cap', work: tmp('wk-bodycap-') };
  try {
    await daemon.gatewayMessages({}, res,
      { model: 'claude-sonnet-4', messages: [{ role: 'user', content: 'test' }], max_tokens: 100, stream },
      upstream, w);
  } finally { globalThis.fetch = real; }
  return res;
}

test('gateway error body is capped: prefix kept for model-rejection, stream cancelled', async () => {
  const { body, state } = countedStream(64 * MiB, 'model_not_found ');
  const res = await gateway(async () => new Response(body, { status: 404 }));
  assert.equal(res.status, 404);
  assert.ok(state.pulled <= 2 * MiB, `pulled ${state.pulled} bytes of a 64MiB error body`);
  assert.equal(state.cancelled, true);
});

test('gateway non-stream completion body is capped with an honest 502', async () => {
  const prefix = '{"choices":[{"message":{"content":"';
  const { body, state } = countedStream(32 * MiB, prefix);
  const res = await gateway(async () => new Response(body, {
    status: 200, headers: { 'content-type': 'application/json' },
  }));
  assert.equal(res.status, 502);
  // 16MiB cap + stream prefetch headroom
  assert.ok(state.pulled <= 20 * MiB, `pulled ${state.pulled} bytes of a 32MiB completion body`);
  assert.equal(state.cancelled, true);
});

test('gateway SSE line without a newline is capped, not buffered whole', async () => {
  const { body, state } = countedStream(16 * MiB, 'data: {"choices":[{"delta":{"content":"');
  const res = await gateway(async () => new Response(body, {
    status: 200, headers: { 'content-type': 'text/event-stream' },
  }), { stream: true });
  assert.ok(state.pulled <= 6 * MiB, `pulled ${state.pulled} bytes of a 16MiB single SSE line`);
  assert.equal(state.cancelled, true);
  assert.match(res.body || '', /event: error/);
});
