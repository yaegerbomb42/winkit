// End-to-end tests for bridge.mjs: spawn the real bridge in serve mode
// against a mock OpenAI-compatible upstream. No network, no real keys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const BRIDGE = fileURLToPath(new URL('../bridge.mjs', import.meta.url));
const KEY = 'test-key-1234567890-abc';

function startUpstream(handler) {
  return new Promise((resolve) => {
    const requests = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        let json = null;
        try { json = JSON.parse(body || '{}'); } catch {}
        requests.push({ url: req.url, auth: req.headers.authorization || '', body: json });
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
    headers: { 'content-type': 'application/json' },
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
  CLAUDE_CC_KEY_REGEX: '^TEST_API_KEY$',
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
    const health = await fetch(bridge.url + '/health').then((r) => r.json());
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
