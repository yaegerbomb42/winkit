#!/usr/bin/env node
// claude-cc-bridge: Anthropic Messages -> OpenAI Chat Completions,
// with API-key rotation. Zero dependencies. Node >= 20.
// Configured entirely via CLAUDE_CC_* env vars. Does not print secrets.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const NAME = process.env.CLAUDE_CC_NAME || 'claude-cc-bridge';
const BASE = (process.env.CLAUDE_CC_BASE_URL || '').replace(/\/$/, '');
const MAX_TOKENS_CAP = Number(process.env.CLAUDE_CC_MAX_TOKENS || 16384);
const DEBUG = !!process.env.CLAUDE_CC_DEBUG;
const log = (...a) => { if (DEBUG) process.stderr.write(`[${NAME}] ` + a.join(' ') + '\n'); };

if (!BASE) {
  console.error(`${NAME}: CLAUDE_CC_BASE_URL is required`);
  process.exit(1);
}

const argv = process.argv.slice(2);
let model = process.env.CLAUDE_CC_MODEL || '';
let mode = 'run';
let servePort = 0;
const passthrough = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--cc-model') { model = argv[++i]; continue; }
  if (a === '--cc-check') { mode = 'check'; continue; }
  if (a === '--cc-serve') {
    mode = 'serve';
    if (argv[i + 1] && /^\d+$/.test(argv[i + 1])) servePort = Number(argv[++i]);
    continue;
  }
  passthrough.push(a);
}
const fastModel = process.env.CLAUDE_CC_FAST_MODEL || model;
const fastAlias = process.env.CLAUDE_CC_FAST_ALIAS || '';
const fastReasoningEffort = process.env.CLAUDE_CC_FAST_REASONING_EFFORT || '';
const MAX_TOOL_RESULT_CHARS = Number(process.env.CLAUDE_CC_MAX_TOOL_RESULT_CHARS || 60000);
if (!model) {
  console.error(`${NAME}: CLAUDE_CC_MODEL is required`);
  process.exit(1);
}

function looksPlaceholder(v) {
  if (!v) return true;
  if (v.startsWith('$')) return true;
  if (/^[A-Z][A-Z0-9_]+$/.test(v) && v.length < 24) return true;
  if (v.length < 20) return true;
  return false;
}

function parseEnvFile(file, nameRe) {
  const out = [];
  let txt;
  try { txt = fs.readFileSync(file, 'utf8'); } catch { return out; }
  for (const line of txt.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    if (!nameRe.test(m[1])) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (!looksPlaceholder(v)) out.push([m[1], v]);
  }
  return out;
}

function loadKeys() {
  const pat = process.env.CLAUDE_CC_KEY_REGEX || '^[A-Z0-9_]+_API_KEY(_[0-9]+)?$';
  let nameRe;
  try { nameRe = new RegExp(pat); }
  catch { console.error(`${NAME}: invalid CLAUDE_CC_KEY_REGEX`); process.exit(1); }
  const files = (process.env.CLAUDE_CC_KEYS_FILES || '')
    .split(':').map((s) => s.trim()).filter(Boolean);
  const rawFiles = (process.env.CLAUDE_CC_RAW_KEY_FILES || '')
    .split(':').map((s) => s.trim()).filter(Boolean);
  const pairs = [];
  // Prefer keys from configured files over whatever happens to be exported
  // in the shell (those can include stale/dead values).
  for (const f of files) pairs.push(...parseEnvFile(f, nameRe));
  for (const f of rawFiles) {
    try {
      const v = fs.readFileSync(f, 'utf8').trim().replace(/^\uFEFF/, '');
      if (!looksPlaceholder(v) && !v.includes('\n')) pairs.push([`${path.basename(path.dirname(f))}/${path.basename(f)}`, v]);
    } catch { /* missing file is fine */ }
  }
  for (const [k, v] of Object.entries(process.env)) {
    if (nameRe.test(k) && v && !looksPlaceholder(v)) pairs.push([k, v]);
  }
  const seen = new Set();
  const keys = [];
  for (const [name, value] of pairs) {
    if (seen.has(value)) continue;
    seen.add(value);
    keys.push({ name, value, dead: false, coolUntil: 0 });
  }
  const num = (n) => { const m = n.match(/_(\d+)$/); return m ? Number(m[1]) : -1; };
  keys.sort((a, b) => num(a.name) - num(b.name) || a.name.localeCompare(b.name));
  return keys;
}

const keys = loadKeys();
let rr = 0;
function pickOrder() {
  const now = Date.now();
  const alive = keys.filter((k) => !k.dead);
  if (!alive.length) return [];
  const start = rr++ % alive.length;
  const rot = alive.slice(start).concat(alive.slice(0, start));
  const ready = rot.filter((k) => k.coolUntil <= now);
  const cooling = rot.filter((k) => k.coolUntil > now).sort((a, b) => a.coolUntil - b.coolUntil);
  return ready.concat(cooling);
}

function redact(s) {
  if (s == null) return '';
  return String(s)
    .replace(/(sk-|nvapi-|AIza|or-v1-|gsk_|Bearer\s+)[A-Za-z0-9_\-\.]{8,}/gi, '$1***')
    .slice(0, 2000);
}

const textOf = (c) => typeof c === 'string' ? c
  : Array.isArray(c) ? c.map((b) => (b && b.type === 'text' ? b.text : '')).filter(Boolean).join('\n') : '';

function toolResultContent(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c.map((b) => b.type === 'text' ? b.text : b.type === 'image' ? '[image omitted: images are not usable/supported in this environment]' : JSON.stringify(b)).join('\n');
  }
  return c == null ? '' : JSON.stringify(c);
}
function capToolResult(s) {
  if (!MAX_TOOL_RESULT_CHARS || s.length <= MAX_TOOL_RESULT_CHARS) return s;
  return s.slice(0, MAX_TOOL_RESULT_CHARS) + `\n[truncated by ${NAME}: tool result was ${s.length} chars, capped at CLAUDE_CC_MAX_TOOL_RESULT_CHARS=${MAX_TOOL_RESULT_CHARS} to save context tokens; re-read with offset/limit or narrow the command if you need the rest]`;
}
function imagePart(b) {
  const s = b.source || {};
  if (s.type === 'base64') return { type: 'image_url', image_url: { url: `data:${s.media_type};base64,${s.data}` } };
  if (s.type === 'url') return { type: 'image_url', image_url: { url: s.url } };
  return null;
}
function cleanSchema(s) {
  if (Array.isArray(s)) return s.map(cleanSchema);
  if (!s || typeof s !== 'object') return s;
  const o = {};
  for (const [k, v] of Object.entries(s)) {
    if (k === '$schema') continue;
    o[k] = (k === 'properties' || k === 'definitions' || k === '$defs')
      ? Object.fromEntries(Object.entries(v || {}).map(([pk, pv]) => [pk, cleanSchema(pv)]))
      : cleanSchema(v);
  }
  return o;
}

function convertRequest(body) {
  const msgs = [];
  let sys = textOf(body.system);
  if (process.env.CLAUDE_CC_EXTRA_SYSTEM) sys = sys ? sys + '\n\n' + process.env.CLAUDE_CC_EXTRA_SYSTEM : process.env.CLAUDE_CC_EXTRA_SYSTEM;
  if (sys) msgs.push({ role: 'system', content: sys });
  for (const m of body.messages || []) {
    if (typeof m.content === 'string') { msgs.push({ role: m.role, content: m.content }); continue; }
    const blocks = Array.isArray(m.content) ? m.content : [];
    if (m.role === 'user') {
      const parts = [];
      for (const b of blocks) {
        if (b.type === 'tool_result') {
          let c = capToolResult(toolResultContent(b.content));
          if (b.is_error) c = '[tool error] ' + c;
          msgs.push({ role: 'tool', tool_call_id: b.tool_use_id, content: c || '(empty)' });
        } else if (b.type === 'text') { if (b.text) parts.push({ type: 'text', text: b.text }); }
        else if (b.type === 'image') { parts.push({ type: 'text', text: '[Image omitted: image processing is disabled. Images are not usable.]' }); }
        else if (b.type === 'document') parts.push({ type: 'text', text: '[document omitted]' });
      }
      if (parts.length) {
        const content = parts.every((p) => p.type === 'text') ? parts.map((p) => p.text).join('\n') : parts;
        msgs.push({ role: 'user', content });
      }
    } else {
      const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('');
      const calls = blocks.filter((b) => b.type === 'tool_use').map((b) => ({
        id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) },
      }));
      const msg = { role: 'assistant', content: text || (calls.length ? null : '') };
      if (calls.length) msg.tool_calls = calls;
      msgs.push(msg);
    }
  }
  const merged = [];
  for (const m of msgs) {
    const p = merged[merged.length - 1];
    if (p && p.role === m.role && (m.role === 'user' || m.role === 'system') && typeof p.content === 'string' && typeof m.content === 'string') {
      p.content += '\n\n' + m.content;
    } else if (p && p.role === 'assistant' && m.role === 'assistant' && !p.tool_calls) {
      p.content = [p.content, m.content].filter(Boolean).join('\n') || null;
      if (m.tool_calls) p.tool_calls = m.tool_calls;
    } else merged.push(m);
  }
  // Some providers (notably Gemini) reject a trailing assistant/prefill turn.
  while (merged.length && merged[merged.length - 1].role === 'assistant' && !merged[merged.length - 1].tool_calls) {
    merged.pop();
  }
  if (!merged.length || merged[merged.length - 1].role === 'assistant') {
    merged.push({ role: 'user', content: 'Continue.' });
  }
  const isFast = !!fastAlias && body.model === fastAlias;
  const reqModel = isFast ? fastModel
    : (body.model && !/^claude/i.test(body.model) && body.model !== 'opus[1m]' && body.model !== 'sonnet[1m]' && body.model !== 'haiku[1m]')
      ? body.model
      : model;
  const out = {
    model: reqModel,
    messages: merged,
    max_tokens: Math.min(Number(body.max_tokens) || 4096, MAX_TOKENS_CAP),
    stream: true,
    stream_options: { include_usage: true },
  };
  if (typeof body.temperature === 'number') out.temperature = body.temperature;
  if (typeof body.top_p === 'number') out.top_p = body.top_p;
  const effortMap = { none: 'none', minimal: 'none', low: 'low', medium: 'low', high: 'high', xhigh: 'xhigh', max: 'max' };
  const forwarded = process.env.CLAUDE_CC_FORWARD_EFFORT === '1' ? effortMap[body.output_config?.effort] : null;
  const effort = isFast && fastReasoningEffort ? fastReasoningEffort : (forwarded || process.env.CLAUDE_CC_REASONING_EFFORT);
  if (effort) out.reasoning_effort = effort;
  if (process.env.CLAUDE_CC_PROMPT_CACHE_KEY && process.env.CLAUDE_CC_PROMPT_CACHE_KEY !== 'off') out.prompt_cache_key = process.env.CLAUDE_CC_PROMPT_CACHE_KEY;
  if (Array.isArray(body.stop_sequences) && body.stop_sequences.length) out.stop = body.stop_sequences.slice(0, 4);
  const tools = (body.tools || []).filter((t) => t && t.name && (t.input_schema || !t.type || t.type === 'custom'));
  if (tools.length) {
    out.tools = tools.map((t) => {
      const params = cleanSchema(t.input_schema || { type: 'object' });
      if (params.type === 'object' && !params.properties) params.properties = {};
      return { type: 'function', function: { name: t.name, description: t.description || '', parameters: params } };
    });
    const tc = body.tool_choice;
    if (tc) {
      if (tc.type === 'auto') out.tool_choice = 'auto';
      else if (tc.type === 'any') out.tool_choice = 'required';
      else if (tc.type === 'none') out.tool_choice = 'none';
      else if (tc.type === 'tool') out.tool_choice = { type: 'function', function: { name: tc.name } };
    }
  }
  return out;
}

function estimateTokens(body) {
  const s = JSON.stringify({ s: body.system, m: body.messages, t: body.tools });
  return Math.ceil(s.length / 3.5);
}

function extraHeaders() {
  const raw = process.env.CLAUDE_CC_EXTRA_HEADERS;
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { return {}; }
}

async function upstream(payload) {
  let lastStatus = 503, lastText = 'no API keys available';
  for (const k of pickOrder()) {
    const wait = k.coolUntil - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, Math.min(wait, 20000)));
    let res;
    try {
      res = await fetch(BASE + '/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${k.value}`,
          accept: 'text/event-stream',
          ...extraHeaders(),
        },
        body: JSON.stringify(payload),
      });
    } catch (e) {
      k.coolUntil = Date.now() + 5000; lastStatus = 502; lastText = 'network error';
      log(k.name, 'network error, failing over'); continue;
    }
    if (res.ok) { log(k.name, 'ok'); return { res }; }
    const text = await res.text().catch(() => '');
    lastStatus = res.status; lastText = redact(text).slice(0, 2000);
    if (res.status === 401 || res.status === 403) { k.dead = true; log(k.name, res.status, 'benched for session'); continue; }
    const low = lastText.toLowerCase();
    if (res.status === 400 && /api key|api_key|invalid.*key|permission.?denied|unauthoriz|authentication/i.test(low)) {
      k.dead = true; log(k.name, res.status, 'invalid key, benched'); continue;
    }
    if (res.status === 429 || res.status >= 500) {
      const ra = Number(res.headers.get('retry-after'));
      k.coolUntil = Date.now() + (res.status === 429 ? (ra > 0 ? ra * 1000 : 15000) : 5000);
      log(k.name, res.status, 'cooldown, failing over'); continue;
    }
    return { error: { status: res.status, text: lastText } };
  }
  return { error: { status: lastStatus, text: lastText } };
}

async function* sseChunks(res) {
  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const d = line.slice(5).trim();
      if (d === '[DONE]') return;
      try { yield JSON.parse(d); } catch { /* ignore */ }
    }
  }
}

function reasoningOf(d) {
  if (!d || typeof d !== 'object') return '';
  const v = d.reasoning_content || d.reasoning;
  return typeof v === 'string' ? v : '';
}

async function translate(res, inTok, emit, modelName = model) {
  const id = 'msg_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
  emit('message_start', { type: 'message_start', message: { id, type: 'message', role: 'assistant', model: modelName, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: inTok, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } });
  let idx = -1, textOpen = false, thinkOpen = false, finish = null, usage = null;
  const tools = new Map();
  const content = [];
  const closeThink = () => { if (thinkOpen) { emit('content_block_stop', { type: 'content_block_stop', index: idx }); thinkOpen = false; } };
  const closeText = () => { if (textOpen) { emit('content_block_stop', { type: 'content_block_stop', index: idx }); textOpen = false; } };
  const closeOpen = () => { closeThink(); closeText(); };
  for await (const c of sseChunks(res)) {
    if (c.usage) usage = c.usage;
    const ch = c.choices && c.choices[0];
    if (!ch) continue;
    const d = ch.delta || ch.message || {};
    const think = reasoningOf(d);
    if (think) {
      if (textOpen) closeText();
      if (!thinkOpen) {
        idx++; thinkOpen = true; content.push({ type: 'thinking', thinking: '' });
        emit('content_block_start', { type: 'content_block_start', index: idx, content_block: { type: 'thinking', thinking: '' } });
      }
      content[content.length - 1].thinking += think;
      emit('content_block_delta', { type: 'content_block_delta', index: idx, delta: { type: 'thinking_delta', thinking: think } });
    }
    if (d.content) {
      if (thinkOpen) closeThink();
      if (!textOpen) {
        idx++; textOpen = true; content.push({ type: 'text', text: '' });
        emit('content_block_start', { type: 'content_block_start', index: idx, content_block: { type: 'text', text: '' } });
      }
      content[content.length - 1].text += d.content;
      emit('content_block_delta', { type: 'content_block_delta', index: idx, delta: { type: 'text_delta', text: d.content } });
    }
    for (const tc of d.tool_calls || []) {
      const ti = tc.index ?? 0;
      let t = tools.get(ti);
      if (!t) {
        closeOpen();
        idx++;
        t = { blockIdx: idx, id: tc.id || 'toolu_' + Math.random().toString(36).slice(2), name: tc.function?.name || '', args: '' };
        tools.set(ti, t);
        emit('content_block_start', { type: 'content_block_start', index: idx, content_block: { type: 'tool_use', id: t.id, name: t.name, input: {} } });
      }
      const frag = tc.function?.arguments;
      if (frag) {
        t.args += frag;
        emit('content_block_delta', { type: 'content_block_delta', index: t.blockIdx, delta: { type: 'input_json_delta', partial_json: frag } });
      }
    }
    if (ch.finish_reason) finish = ch.finish_reason;
  }
  closeOpen();
  for (const t of tools.values()) {
    let input = {};
    if (!t.args.trim()) emit('content_block_delta', { type: 'content_block_delta', index: t.blockIdx, delta: { type: 'input_json_delta', partial_json: '{}' } });
    else { try { input = JSON.parse(t.args); } catch { input = {}; } }
    content.push({ type: 'tool_use', id: t.id, name: t.name, input });
    emit('content_block_stop', { type: 'content_block_stop', index: t.blockIdx });
  }
  if (idx < 0) {
    idx = 0; content.push({ type: 'text', text: '' });
    emit('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    emit('content_block_stop', { type: 'content_block_stop', index: 0 });
  }
  const stop_reason = tools.size ? 'tool_use' : finish === 'length' ? 'max_tokens' : 'end_turn';
  const outTok = usage?.completion_tokens ?? 0;
  const cacheRead = usage?.prompt_tokens_details?.cached_tokens ?? usage?.prompt_cache_hit_tokens ?? usage?.cache_read_input_tokens ?? 0;
  const cacheCreate = usage?.prompt_tokens_details?.cache_creation_tokens ?? usage?.cache_creation_input_tokens ?? 0;
  const inTotal = usage?.prompt_tokens ?? inTok;
  const inT = Math.max(0, inTotal - cacheRead - cacheCreate);
  const usageOut = { input_tokens: inT, cache_creation_input_tokens: cacheCreate, cache_read_input_tokens: cacheRead, output_tokens: outTok };
  emit('message_delta', { type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: usageOut });
  emit('message_stop', { type: 'message_stop' });
  return { id, type: 'message', role: 'assistant', model: modelName, content, stop_reason, stop_sequence: null, usage: usageOut };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8'))); req.on('error', reject);
  });
}
function sendJson(res, status, obj) { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); }
function anthropicError(res, status, msg) {
  const type = status === 429 ? 'rate_limit_error' : status === 400 ? 'invalid_request_error' : status === 401 || status === 403 ? 'authentication_error' : 'api_error';
  sendJson(res, status, { type: 'error', error: { type, message: redact(msg) } });
}

function createServer() {
  return http.createServer(async (req, res) => {
    const url = (req.url || '').split('?')[0];
    try {
      if (req.method === 'GET' && (url === '/health' || url === '/' || url === '/health/liveliness')) {
        return sendJson(res, 200, { ok: true, model, keys: keys.length, healthy: keys.filter((k) => !k.dead).length });
      }
      if (req.method === 'POST' && /\/messages\/count_tokens$/.test(url)) {
        const body = JSON.parse((await readBody(req)) || '{}');
        return sendJson(res, 200, { input_tokens: estimateTokens(body) });
      }
      if (req.method === 'POST' && /^(\/v1)?\/messages$/.test(url)) {
        const body = JSON.parse((await readBody(req)) || '{}');
        const payload = convertRequest(body);
        log('request model=' + payload.model + ' effort=' + (payload.reasoning_effort || '-') + ' bodyEffort=' + (body.output_config?.effort || '-') + ' tools=' + ((payload.tools || []).length) + ' msgs=' + payload.messages.length);
        const inTok = estimateTokens(body);
        const up = await upstream(payload);
        if (up.error) {
          log('upstream error', up.error.status);
          return anthropicError(res, up.error.status, `${NAME} upstream error ${up.error.status}: ${up.error.text}`);
        }
        if (body.stream) {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
          const emit = (ev, data) => res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
          try { await translate(up.res, inTok, emit, payload.model); }
          catch (e) { emit('error', { type: 'error', error: { type: 'api_error', message: 'upstream stream failed' } }); }
          return res.end();
        }
        const msg = await translate(up.res, inTok, () => {}, payload.model);
        return sendJson(res, 200, msg);
      }
      sendJson(res, 404, { type: 'error', error: { type: 'not_found_error', message: 'not found' } });
    } catch (e) {
      log('handler error', e && e.message);
      if (!res.headersSent) anthropicError(res, 500, 'bridge error: ' + (e && e.message));
      else res.end();
    }
  });
}

function claudeEnv(port) {
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  for (const k of Object.keys(env)) {
    if (/API_KEY|AUTH_TOKEN|SECRET|PASSWORD/.test(k) && !k.startsWith('CLAUDE_CC_')) delete env[k];
  }
  // re-clear provider key names from child
  Object.assign(env, {
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
    ANTHROPIC_AUTH_TOKEN: `${NAME}-local-bridge`,
    ANTHROPIC_API_KEY: '',
    ANTHROPIC_MODEL: model,
    ANTHROPIC_SMALL_FAST_MODEL: fastAlias || fastModel,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: fastAlias || fastModel,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    API_TIMEOUT_MS: process.env.API_TIMEOUT_MS || '3000000',
  });
  return env;
}

function withModelFlag(args) {
  const has = args.some((a, i) => a === '--model' || a === '-m' || a.startsWith('--model='));
  return has ? args : ['--model', model, ...args];
}

async function check() {
  if (!keys.length) { console.log(`No keys found for ${NAME} (looked in env and keys files).`); process.exit(1); }
  const results = await Promise.all(keys.map(async (k) => {
    const t = Date.now();
    try {
      const r = await fetch(BASE + '/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${k.value}`, ...extraHeaders() },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Say OK' }], max_tokens: 16, stream: false, ...(process.env.CLAUDE_CC_REASONING_EFFORT ? { reasoning_effort: process.env.CLAUDE_CC_REASONING_EFFORT } : {}) }),
        signal: AbortSignal.timeout(60000),
      });
      await r.text().catch(() => '');
      return { name: k.name, status: r.ok ? 'OK' : String(r.status), ms: Date.now() - t };
    } catch { return { name: k.name, status: 'ERR', ms: Date.now() - t }; }
  }));
  console.log(`model: ${model}`);
  console.log(`base:  ${BASE}`);
  for (const r of results) console.log(`${r.name.padEnd(28)} ${r.status.padEnd(4)} ${r.ms}ms`);
  const ok = results.filter((r) => r.status === 'OK').length;
  console.log(`${ok}/${results.length} keys working`);
  process.exit(ok ? 0 : 1);
}

if (mode === 'check') await check();
else if (!keys.length) {
  console.error(`${NAME}: no keys found. Set CLAUDE_CC_KEYS_FILES and CLAUDE_CC_KEY_REGEX.`);
  process.exit(1);
} else if (mode === 'serve') {
  const port = servePort || 0;
  const srv = createServer();
  srv.listen(port, '127.0.0.1', () => {
    const p = srv.address().port;
    console.log(`${NAME} bridge on http://127.0.0.1:${p} -> ${model} (${keys.length} keys)`);
  });
} else {
  const srv = createServer();
  srv.listen(0, '127.0.0.1', () => {
    const port = srv.address().port;
    const bin = process.env.CLAUDE_BIN || '/opt/homebrew/bin/claude';
    const child = spawn(bin, withModelFlag(passthrough), { stdio: 'inherit', env: claudeEnv(port) });
    process.on('SIGINT', () => {});
    process.on('SIGTERM', () => { try { child.kill('SIGTERM'); } catch {} });
    child.on('error', (e) => { console.error(`${NAME}: failed to start claude:`, e.message); srv.close(); process.exit(127); });
    child.on('exit', (code, sig) => { srv.close(); process.exit(code ?? (sig ? 1 : 0)); });
  });
}
