// Pulse (Curaitor) smoke test — no dependencies, no browser.
//
//   node apps/curaitor/test/smoke.mjs
//
// Proves: the page serves with Pulse branding (no Lovable artifacts), every
// local reference exists, the enhancement layer loads and its PulseAPI
// degrades gracefully (offline-fallback shapes from the YAEGER_API_BRIDGE
// must never be reported as live AI), and the bridge block is canonical.
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';

const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = resolve(APP_DIR, '../..');
let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) failures++; };

const html = readFileSync(join(APP_DIR, 'index.html'), 'utf8');
const stripped = html.replace(/<!-- YAEGER_API_BRIDGE -->[\s\S]*?<!-- \/YAEGER_API_BRIDGE -->/, '');

ok(/<title>Pulse — Your Personal Feed Curator<\/title>/.test(html), 'title is Pulse (not Lovable)');
ok(!/lovable/i.test(stripped), 'no Lovable artifacts in meta (og/twitter/author)');
ok(stripped.includes('og:title" content="Pulse'), 'og:title is Pulse');
ok(stripped.includes('https://yaegerbomb42.github.io/apps/curaitor/assets/movies-hero'), 'og:image points at the live Pulse hero asset');
ok(stripped.includes('pulse-enhance.js'), 'enhancement layer is loaded');
// Rebuilt from source/ (the retired prebuilt bundle and its router
// subpath hacks are gone): the shell mounts #app, loads the staged
// bundle + WonderMP client, and the source tree is present to rebuild.
ok(stripped.includes('id="app"'), 'shell mounts #app for the rebuilt Pulse');
ok(stripped.includes('./assets/index-DJz2UR8G.js'), 'staged bundle from source/ is loaded');
ok(!stripped.includes('index-jgoX-sza'), 'retired prebuilt bundle is not referenced');
ok(stripped.includes('../../assets/wonder-mp.js'), 'WonderMP shared-room client is loaded');
ok(existsSync(join(APP_DIR, 'source/src/main.ts')), 'Pulse source is in-repo (source/src/main.ts)');
ok(!existsSync(join(APP_DIR, 'placeholder.svg')) || html.includes('placeholder.svg'), 'dead Lovable placeholder.svg removed (or referenced)');

// static serve + local references
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.svg': 'image/svg+xml' };
const server = createServer((req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = join(APP_DIR, urlPath === '/' ? 'index.html' : urlPath);
  if (!file.startsWith(APP_DIR) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404).end('not found'); return; }
  res.writeHead(200, { 'Content-Type': MIME[file.slice(file.lastIndexOf('.'))] || 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
try {
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const page of ['/', '/index.html', '/pulse-enhance.js']) {
    const res = await fetch(base + page);
    ok(res.status === 200 && (await res.text()).length > 100, `${page} serves 200`);
  }
  const missing = [];
  for (const ref of stripped.matchAll(/(?:src|href)="([^"]+)"/g)) {
    const u = ref[1];
    if (/^(https?:|data:|#)/.test(u) || u.startsWith('//')) continue;
    if (!existsSync(join(APP_DIR, u.split(/[?#]/)[0]))) missing.push(u);
  }
  ok(missing.length === 0, `all local references exist${missing.length ? ' — missing: ' + missing.join('; ') : ''}`);
} finally { server.close(); }

// PulseAPI unit behavior in a vm sandbox (no DOM mount: readyState=loading)
function loadPulseApi(fetchImpl) {
  const src = readFileSync(join(APP_DIR, 'pulse-enhance.js'), 'utf8');
  const sandbox = {
    console, setTimeout, clearTimeout, AbortController, JSON, Promise, fetch: fetchImpl,
    window: { YAEGER_API: 'https://example.invalid/api', fetch: fetchImpl, addEventListener() {} },
    document: { readyState: 'loading', addEventListener() {}, querySelectorAll: () => [], createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }), head: { appendChild() {} }, body: { appendChild() {} } },
    navigator: {},
  };
  sandbox.window.window = sandbox.window;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return sandbox.window.PulseAPI;
}

const api = loadPulseApi(() => Promise.reject(new Error('unused')));
ok(!!api, 'PulseAPI exposed');
const prompt = api.buildPrompt(['Film', 'Tech']);
ok(prompt.messages.length === 2 && prompt.messages[1].content.includes('Film, Tech'), 'buildPrompt includes picked interests');
ok(api.buildPrompt([]).messages[1].content.includes('interests:'), 'buildPrompt falls back to generic interests');
ok(api.apiBase === 'https://example.invalid/api', 'apiBase honors YAEGER_API bridge global');

const jsonRes = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });

// live-shaped success
let live = loadPulseApi(() => jsonRes({ content: '★ tonight: Sinners', model: 'smart-fast' }));
let r = await live.enhance(['Film']);
ok(r.ok && r.text.includes('Sinners'), 'enhance: live {content} reply passes through');

// bridge offline-fallback shape must NOT be reported as a briefing
live = loadPulseApi(() => jsonRes({ choices: [{ message: { content: 'Offline fallback active — connect Oracle VPS for live LiteLLM inference.' } }] }));
r = await live.enhance(['Film']);
ok(!r.ok && r.offlineFallback === true, 'enhance: bridge offline-fallback shape → unavailable (honest pill)');

// network failure degrades, never throws
live = loadPulseApi(() => Promise.reject(new Error('network down')));
r = await live.enhance(['Film']);
ok(!r.ok && r.text === null, 'enhance: network failure → graceful unavailable');
const h = await live.health();
ok(h.ok === false, 'health: network failure → offline');

// bridge fake-health must not read as live
live = loadPulseApi(() => jsonRes({ ok: true, status: 'ok', service: 'offline-fallback' }));
const h2 = await live.health();
ok(h2.ok === false && h2.offlineFallback === true, 'health: bridge offline-fallback → offline (honest pill)');

// canonical bridge intact
// check-bridge exits nonzero for unrelated apps too (known stickshot-orig
// FAIL), so judge only the curaitor lines, from stdout either way.
let bridgeOut = '';
try {
  bridgeOut = execFileSync(process.execPath, [join(REPO_ROOT, 'ops/scripts/check-bridge.mjs')], { encoding: 'utf8' });
} catch (e) {
  bridgeOut = e.stdout || '';
}
const curaitorLines = bridgeOut.split('\n').filter((l) => l.includes('apps/curaitor/index.html'));
ok(curaitorLines.some((l) => l.startsWith('OK')) && !curaitorLines.some((l) => /DRIFT|MISSING/.test(l)), 'bridge check: curaitor carries canonical bridge');

console.log(failures ? `\n${failures} failure(s)` : '\nsmoke OK');
process.exit(failures ? 1 : 0);
