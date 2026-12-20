// End-to-end tests for bridge.mjs: spawn the real bridge in serve mode
// against a mock OpenAI-compatible upstream. No network, no real keys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const BRIDGE = fileURLToPath(new URL('../bridge.mjs', import.meta.url));
const KEY = 'test-key-1234567890-abc';
const TOKEN = 'test-bridge-token-1234567890';

function startUpstream(handler) {
  return new Promise((resolve) => {
    const requests = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        let json = null;
        try { json = JSON.parse(body || '{}'); } catch {}
        requests.push({ url: req.url, auth: req.headers.authorization || '', headers: req.headers, body: json });
        handler(req, res, json, requests.length);
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}/v1`,
        requests,
        close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
      });
    });
  });
}

function sse(res, chunks) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.write('data: [DONE]\n\n');
  res.end();
}

function startBridge(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BRIDGE, '--cc-serve', '0'], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let buf = '';
    const timer = setTimeout(() => reject(new Error(`bridge did not start:\n${buf}`)), 10000);
    child.stdout.on('data', (d) => {
      buf += d;
      const m = buf.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) { clearTimeout(timer); resolve({ url: `http://127.0.0.1:${m[1]}`, child }); }
    });
    child.stderr.on('data', (d) => { buf += d; });
    child.on('error', reject);
    child.on('exit', (code) => { if (code && code !== 0) reject(new Error(`bridge exited ${code}:\n${buf}`)); });
  });
}

async function post(url, path, body) {
  const res = await fetch(url + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body),
  });
  return { status: res.status, text: await res.text(), headers: res.headers };
}

function parseSse(text) {
  const events = [];
  for (const block of text.split('\n\n')) {
    const ev = { event: null, data: null };
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) ev.event = line.slice(6).trim();
      else if (line.startsWith('data:')) ev.data = JSON.parse(line.slice(5).trim());
    }
    if (ev.event) events.push(ev);
  }
  return events;
}

const baseEnv = (upstreamUrl, extra = {}) => ({
  CLAUDE_CC_BASE_URL: upstreamUrl,
  CLAUDE_CC_MODEL: 'mock-model',
  CLAUDE_CC_BRIDGE_TOKEN: TOKEN,
  CLAUDE_CC_KEY_REGEX: '^TEST_API_KEY$',
  CLAUDE_CC_KEYS_FILES: '',
  CLAUDE_CC_RAW_KEY_FILES: '',
  CLAUDE_CC_EXTRA_HEADERS: '',
  TEST_API_KEY: KEY,
  ...extra,
});

test('translates a streaming text turn and reports usage', async () => {
  const upstream = await startUpstream((req, res) => sse(res, [
    { choices: [{ delta: { content: 'Hello ' } }] },
    { choices: [{ delta: { content: 'from mock' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 4 } },
  ]));
  const bridge = await startBridge(baseEnv(upstream.url));
  try {
    const r = await post(bridge.url, '/v1/messages', {
      model: 'claude-sonnet-4-5',
      max_tokens: 128,
      system: 'You are terse.',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
    });
    assert.equal(r.status, 200);

    const sent = upstream.requests[0];
    assert.equal(sent.url, '/v1/chat/completions');
    assert.equal(sent.body.model, 'mock-model', 'claude alias resolves to CLAUDE_CC_MODEL');
    assert.deepEqual(sent.body.messages[0], { role: 'system', content: 'You are terse.' });
    assert.deepEqual(sent.body.messages[1], { role: 'user', content: 'hi' });
    assert.equal(sent.body.stream, true);
    assert.equal(sent.auth, `Bearer ${KEY}`);

    const events = parseSse(r.text);
    const types = events.map((e) => e.event);
    assert.ok(types.includes('message_start'));
    assert.ok(types.includes('content_block_start'));
    assert.ok(types.includes('content_block_delta'));
    assert.ok(types.includes('message_delta'));
    assert.ok(types.includes('message_stop'));

    const text = events
      .filter((e) => e.event === 'content_block_delta' && e.data.delta.type === 'text_delta')
      .map((e) => e.data.delta.text).join('');
    assert.equal(text, 'Hello from mock');

    const start = events.find((e) => e.event === 'message_start');
    assert.ok(start.data.message.usage.input_tokens > 0);

    const delta = events.find((e) => e.event === 'message_delta');
    assert.equal(delta.data.delta.stop_reason, 'end_turn');
    assert.equal(delta.data.usage.output_tokens, 4);
    assert.equal(delta.data.usage.input_tokens, 12);
  } finally {
    bridge.child.kill();
    await upstream.close();
  }
});

test('translates tools, tool_use history and tool_result blocks', async () => {
  const upstream = await startUpstream((req, res) => sse(res, [
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'Bash', arguments: '{"command":' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"ls"}' } }] } }] },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 30, completion_tokens: 8 } },
  ]));
  const bridge = await startBridge(baseEnv(upstream.url));
  try {
    const r = await post(bridge.url, '/v1/messages', {
      model: 'claude-sonnet-4-5',
      max_tokens: 128,
      tools: [{ name: 'Bash', description: 'Run a command', input_schema: { $schema: 'x', type: 'object', properties: { command: { type: 'string' } } } }],
      tool_choice: { type: 'any' },
      messages: [
        { role: 'user', content: 'list files' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'pwd' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '/tmp' }] },
      ],
      stream: true,
    });
    assert.equal(r.status, 200);

    const sent = upstream.requests[0].body;
    assert.equal(sent.tools[0].type, 'function');
    assert.equal(sent.tools[0].function.name, 'Bash');
    assert.equal(sent.tools[0].function.parameters.$schema, undefined, '$schema is stripped');
    assert.equal(sent.tool_choice, 'required', 'tool_choice any -> required');
    const toolMsg = sent.messages.find((m) => m.role === 'tool');
    assert.deepEqual(toolMsg, { role: 'tool', tool_call_id: 'toolu_1', content: '/tmp' });
    const assistant = sent.messages.find((m) => m.role === 'assistant');
    assert.equal(assistant.tool_calls[0].function.name, 'Bash');

    const events = parseSse(r.text);
    const toolStart = events.find((e) => e.event === 'content_block_start' && e.data.content_block.type === 'tool_use');
    assert.equal(toolStart.data.content_block.name, 'Bash');
    const jsonDeltas = events.filter((e) => e.event === 'content_block_delta' && e.data.delta.type === 'input_json_delta');
    assert.equal(jsonDeltas.map((e) => e.data.delta.partial_json).join(''), '{"command":"ls"}');
    const delta = events.find((e) => e.event === 'message_delta');
    assert.equal(delta.data.delta.stop_reason, 'tool_use');
  } finally {
    bridge.child.kill();
    await upstream.close();
  }
});

test('serves health, count_tokens and non-streaming messages', async () => {
  const upstream = await startUpstream((req, res) => sse(res, [
    { choices: [{ delta: { content: 'plain answer' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2 } },
  ]));
  const bridge = await startBridge(baseEnv(upstream.url));
  try {
    const health = await fetch(bridge.url + '/health', { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.model, 'mock-model');
    assert.equal(health.healthy, 1);

    const count = await post(bridge.url, '/v1/messages/count_tokens', {
      messages: [{ role: 'user', content: 'count me' }],
    });
    assert.equal(count.status, 200);
    assert.ok(JSON.parse(count.text).input_tokens > 0);

    const r = await post(bridge.url, '/v1/messages', {
      model: 'claude-haiku-4-5',
      max_tokens: 64,
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
    });
    assert.equal(r.status, 200);
    const msg = JSON.parse(r.text);
    assert.equal(msg.type, 'message');
    assert.equal(msg.content[0].text, 'plain answer');
    assert.equal(msg.stop_reason, 'end_turn');
    assert.equal(msg.usage.output_tokens, 2);
  } finally {
    bridge.child.kill();
    await upstream.close();
  }
});

test('rotates past a rate-limited key', async () => {
  const upstream = await startUpstream((req, res, body, n) => {
    if (n === 1) {
      res.writeHead(429, { 'retry-after': '0', 'content-type': 'application/json' });
      return res.end('{"error":"rate limited"}');
    }
    sse(res, [
      { choices: [{ delta: { content: 'second key works' } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 3 } },
    ]);
  });
  const bridge = await startBridge({
    CLAUDE_CC_BASE_URL: upstream.url,
    CLAUDE_CC_MODEL: 'mock-model',
    CLAUDE_CC_BRIDGE_TOKEN: TOKEN,
    CLAUDE_CC_KEYS_FILES: '',
    CLAUDE_CC_RAW_KEY_FILES: '',
    CLAUDE_CC_EXTRA_HEADERS: '',
    CLAUDE_CC_KEY_REGEX: '^TEST_API_KEY(_[0-9]+)?$',
    TEST_API_KEY_1: 'first-key-1234567890-abc',
    TEST_API_KEY_2: 'second-key-1234567890-abc',
  });
  try {
    const r = await post(bridge.url, '/v1/messages', {
      model: 'claude-sonnet-4-5',
      max_tokens: 64,
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
    });
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.text).content[0].text, 'second key works');
    assert.equal(upstream.requests.length, 2);
    assert.match(upstream.requests[0].auth, /first-key/);
    assert.match(upstream.requests[1].auth, /second-key/);
  } finally {
    bridge.child.kill();
    await upstream.close();
  }
});

test('requires bridge token and loopback Host', async () => {
  const upstream = await startUpstream((req, res) => sse(res, [
    { choices: [{ delta: { content: 'ok' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
  ]));
  const bridge = await startBridge(baseEnv(upstream.url));
  try {
    const noToken = await fetch(bridge.url + '/health');
    assert.equal(noToken.status, 401);
    const wrong = await fetch(bridge.url + '/health', { headers: { authorization: 'Bearer wrong-token-1234567890' } });
    assert.equal(wrong.status, 401);
    const viaApiKey = await fetch(bridge.url + '/health', { headers: { 'x-api-key': TOKEN } });
    assert.equal(viaApiKey.status, 200);
    // Raw request: fetch forbids overriding Host.
    const badHost = await new Promise((resolve, reject) => {
      const u = new URL(bridge.url);
      const req = http.request({
        hostname: u.hostname, port: u.port, path: '/health', method: 'GET',
        headers: { host: 'evil.example.com', authorization: `Bearer ${TOKEN}` },
      }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', reject);
      req.end();
    });
    assert.equal(badHost, 403);
  } finally {
    bridge.child.kill();
    await upstream.close();
  }
});

test('default key regex only loads CLAUDE_CC_API_KEY(_N)', async () => {
  const upstream = await startUpstream((req, res) => sse(res, [
    { choices: [{ delta: { content: 'ok' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
  ]));
  const bridge = await startBridge(baseEnv(upstream.url, {
    CLAUDE_CC_KEY_REGEX: '',
    TEST_API_KEY: '',
    CLAUDE_CC_API_KEY: 'own-key-1234567890-abc',
    OTHER_PROVIDER_API_KEY: 'other-key-1234567890-abc',
  }));
  try {
    const health = await fetch(bridge.url + '/health', { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.json());
    assert.equal(health.keys, 1, 'other *_API_KEY vars are not swept into the pool');
    const r = await post(bridge.url, '/v1/messages', {
      model: 'claude-sonnet-4-5', max_tokens: 16,
      messages: [{ role: 'user', content: 'hi' }], stream: false,
    });
    assert.equal(r.status, 200);
    assert.equal(upstream.requests[0].auth, 'Bearer own-key-1234567890-abc');
  } finally {
    bridge.child.kill();
    await upstream.close();
  }
});

test('rejects oversized bodies with 413', async () => {
  const upstream = await startUpstream((req, res) => sse(res, [
    { choices: [{ delta: { content: 'ok' } }] },
  ]));
  const bridge = await startBridge(baseEnv(upstream.url, { CLAUDE_CC_MAX_BODY_BYTES: '1024' }));
  try {
    const r = await post(bridge.url, '/v1/messages', {
      model: 'claude-sonnet-4-5', max_tokens: 16,
      messages: [{ role: 'user', content: 'x'.repeat(4096) }], stream: false,
    });
    assert.equal(r.status, 413);
    assert.equal(upstream.requests.length, 0);
    // Chunked (no content-length) bodies are capped while streaming too.
    const chunked = await new Promise((resolve, reject) => {
      const u = new URL(bridge.url);
      const req = http.request({
        hostname: u.hostname, port: u.port, path: '/v1/messages', method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', reject);
      req.write('x'.repeat(2048));
      req.end();
    });
    assert.equal(chunked, 413);
    assert.equal(upstream.requests.length, 0);
  } finally {
    bridge.child.kill();
    await upstream.close();
  }
});

test('extra headers cannot override authorization; loaded keys are redacted from errors', async () => {
  const upstream = await startUpstream((req, res) => {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: `bad request echoing ${KEY} and ${TOKEN}` }));
  });
  const bridge = await startBridge(baseEnv(upstream.url, {
    CLAUDE_CC_EXTRA_HEADERS: JSON.stringify({
      authorization: 'Bearer evil-override', 'X-Api-Key': 'evil', 'x-test': 'kept',
    }),
  }));
  try {
    const r = await post(bridge.url, '/v1/messages', {
      model: 'claude-sonnet-4-5', max_tokens: 16,
      messages: [{ role: 'user', content: 'hi' }], stream: false,
    });
    assert.equal(r.status, 400);
    assert.equal(upstream.requests[0].auth, `Bearer ${KEY}`);
    assert.equal(upstream.requests[0].headers['x-api-key'], undefined);
    assert.equal(upstream.requests[0].headers['x-test'], 'kept');
    assert.ok(!r.text.includes(KEY), 'loaded key redacted from upstream error');
    assert.ok(!r.text.includes(TOKEN), 'bridge token redacted from upstream error');
    assert.ok(r.text.includes('***'));
  } finally {
    bridge.child.kill();
    await upstream.close();
  }
});

function runBridgeExpectExit(env, args = ['--cc-serve', '0']) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BRIDGE, ...args], {
      env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error(`bridge did not exit:\n${out}`)); }, 10000);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('error', reject);
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, out }); });
  });
}

test('refuses non-loopback http upstream and serve mode without a token', async () => {
  const httpUpstream = await runBridgeExpectExit(baseEnv('http://api.example.com/v1'));
  assert.notEqual(httpUpstream.code, 0);
  assert.match(httpUpstream.out, /must be https/);
  const noToken = await runBridgeExpectExit(baseEnv('https://api.example.com/v1', { CLAUDE_CC_BRIDGE_TOKEN: '' }));
  assert.notEqual(noToken.code, 0);
  assert.match(noToken.out, /CLAUDE_CC_BRIDGE_TOKEN is required/);
});

test('run mode strips CLAUDE_CC_* from the spawned child env', async () => {
  const { mkdtempSync, writeFileSync, chmodSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'claude-merc-test-'));
  const fakeClaude = join(dir, 'fake-claude');
  writeFileSync(fakeClaude, `#!/usr/bin/env node
const leaked = Object.keys(process.env).filter((k) => k.startsWith('CLAUDE_CC_'));
console.log(JSON.stringify({
  leaked,
  authToken: process.env.ANTHROPIC_AUTH_TOKEN || '',
  baseUrl: process.env.ANTHROPIC_BASE_URL || '',
}));
`);
  chmodSync(fakeClaude, 0o755);
  const upstream = await startUpstream((req, res) => sse(res, [
    { choices: [{ delta: { content: 'ok' } }] },
  ]));
  try {
    const r = await runBridgeExpectExit(baseEnv(upstream.url, {
      CLAUDE_BIN: fakeClaude,
      CLAUDE_CC_API_KEY: 'own-key-1234567890-abc',
    }), []);
    assert.equal(r.code, 0, r.out);
    const childEnv = JSON.parse(r.out.trim().split('\n').pop());
    assert.deepEqual(childEnv.leaked, []);
    assert.equal(childEnv.authToken, TOKEN);
    assert.match(childEnv.baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
  } finally {
    await upstream.close();
  }
});
