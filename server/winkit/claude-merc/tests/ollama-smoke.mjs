#!/usr/bin/env node
// Optional live smoke test: bridge.mjs -> local Ollama (OpenAI-compatible).
// Skips cleanly (exit 0) when Ollama is not running.
//   OLLAMA_BASE_URL=http://127.0.0.1:11434 OLLAMA_MODEL=llama3.2 node tests/ollama-smoke.mjs
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

// Env/model/response text is untrusted in logs: strip CR/LF so it cannot
// forge extra log lines (Sonar S5145).
const cleanLog = (v) => String(v ?? '').replace(/[\r\n\u2028\u2029]+/g, ' ');

const BRIDGE = fileURLToPath(new URL('../bridge.mjs', import.meta.url));
const OLLAMA = (process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');

async function getModels() {
  try {
    const res = await fetch(OLLAMA + '/api/tags', { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.models || []).map((m) => m.name);
  } catch {
    return [];
  }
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
  });
}

function sseText(text) {
  const out = { text: [], thinking: [] };
  for (const block of text.split('\n\n')) {
    let ev = null, data = null;
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) ev = line.slice(6).trim();
      else if (line.startsWith('data:')) { try { data = JSON.parse(line.slice(5).trim()); } catch {} }
    }
    if (ev !== 'content_block_delta') continue;
    if (data?.delta?.type === 'text_delta') out.text.push(data.delta.text);
    if (data?.delta?.type === 'thinking_delta') out.thinking.push(data.delta.thinking);
  }
  return { text: out.text.join(''), thinking: out.thinking.join('') };
}

const models = await getModels();
if (!models.length) {
  console.log(`skipped: no Ollama at ${cleanLog(OLLAMA)} (start it with: ollama serve)`);
  process.exit(0);
}
const model = process.env.OLLAMA_MODEL || models[0];
console.log(`Ollama: ${cleanLog(OLLAMA)}  model: ${cleanLog(model)}`);

const bridgeToken = randomBytes(32).toString('hex');
const bridge = await startBridge({
  CLAUDE_CC_BRIDGE_TOKEN: bridgeToken,
  CLAUDE_CC_NAME: 'claude-merc-ollama-smoke',
  CLAUDE_CC_BASE_URL: OLLAMA + '/v1',
  CLAUDE_CC_MODEL: model,
  CLAUDE_CC_KEY_REGEX: '^OLLAMA_API_KEY$',
  OLLAMA_API_KEY: 'ollama-local-not-a-real-key',
  CLAUDE_CC_MAX_TOKENS: '256',
});

try {
  const res = await fetch(bridge.url + '/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${bridgeToken}` },
    body: JSON.stringify({
      model: 'claude-haiku-4-5',
      max_tokens: 256,
      messages: [{ role: 'user', content: 'Reply with exactly: BRIDGE_OK' }],
      stream: true,
    }),
    signal: AbortSignal.timeout(180000),
  });
  const { text, thinking } = sseText(await res.text());
  if (res.ok && (text.trim() || thinking.trim())) {
    console.log(`ok: text=${cleanLog(JSON.stringify(text.trim().slice(0, 120)))} thinking=${thinking.length} chars`);
    process.exitCode = 0;
  } else {
    console.error(`fail: HTTP ${res.status}, text=${cleanLog(JSON.stringify(text))}, thinking=${thinking.length}`);
    process.exitCode = 1;
  }
} finally {
  bridge.child.kill();
}
