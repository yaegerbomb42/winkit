// Loop pod checks. Run: node --test apps/loop/tests/loop.test.mjs
// The pod is a hand-written single-file app (no build step), so these tests
// read the shipped HTML directly and exercise the pure gate logic extracted
// from it, rather than importing a bundle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const loopDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const index = readFileSync(path.join(loopDir, 'index.html'), 'utf8');
const watch = readFileSync(path.join(loopDir, 'watch/index.html'), 'utf8');

function bridgeOf(html) {
  const m = html.match(/<!-- YAEGER_API_BRIDGE -->\s*<script>([\s\S]*?)<\/script>/);
  return m && m[1];
}

test('YAEGER_API_BRIDGE injected verbatim, identical to sibling pods', () => {
  const bridge = bridgeOf(index);
  assert.ok(bridge, 'bridge block present');
  // Same bytes as every other pod (curaitor/drive/dweebs-orig/puckoff/...).
  const hash = createHash('sha256').update(bridge).digest('hex').slice(0, 12);
  assert.equal(hash, '680ca1e3dcef');
  assert.match(bridge, /window\.YAEGER_API = API/);
  assert.match(bridge, /offlineFallback/); // localStorage offline fallback
  assert.ok(index.indexOf('YAEGER_API_BRIDGE') < index.indexOf('<style>'),
    'bridge loads before app code so fetch/XHR/WebSocket are wrapped first');
});

test('watch/ deep-link copy is identical to index (no drift)', () => {
  assert.equal(watch, index);
});

test('age-gate logic: adult ids classified, safe ids pass', () => {
  const src = index.match(/const ADULT_PREFIXES = \[[\s\S]*?\n\}/)[0];
  const isAdultId = new Function(`${src}; return isAdultId;`)();
  assert.equal(isAdultId('ph_abc123'), true);
  assert.equal(isAdultId('xnxx_xyz'), true);
  assert.equal(isAdultId('yp_42'), true);
  assert.equal(isAdultId('yt_dQw4w9WgXcQ'), false);
  assert.equal(isAdultId('dQw4w9WgXcQ'), false);
  assert.equal(isAdultId(''), false);
  assert.equal(isAdultId(null), false);
});

test('age gate guards every adult entry point before rendering', () => {
  // openWatch (cards, related, deep links) gates before touching the player.
  const openWatch = index.slice(index.indexOf('function openWatch'));
  assert.ok(openWatch.indexOf('isAdultId(id) && !ageConfirmed()') <
            openWatch.indexOf('$("player")'),
    'gate check precedes player render');
  // Mode switch gates Void/Controls.
  assert.match(index, /mode === "void" \|\| mode === "controls"\) && !ageConfirmed\(\)/);
  // Confirmation persists; default mode is the safe one.
  assert.match(index, /localStorage\.setItem\("loop_age_ok", "1"\)/);
  assert.match(index, /mode: "discover"/);
  // Modal a11y: labelled, described, focus-trapped.
  assert.match(index, /aria-modal="true" aria-labelledby="ageTitle" aria-describedby="ageText"/);
  assert.match(index, /Focus trap/);
});

test('manifest is valid and scoped to the pod', () => {
  const m = JSON.parse(readFileSync(path.join(loopDir, 'manifest.webmanifest'), 'utf8'));
  assert.equal(m.scope, '/apps/loop/');
  assert.equal(m.start_url, '/apps/loop/');
  assert.ok(m.icons.some((i) => i.type === 'image/png'));
  assert.match(index, /<link rel="manifest" href="\/apps\/loop\/manifest\.webmanifest">/);
});

test('service worker: pod-scoped, same-origin only, registered with scope', () => {
  const sw = readFileSync(path.join(loopDir, 'sw.js'), 'utf8');
  assert.match(sw, /url\.origin !== self\.location\.origin/); // never cache API/thumbs/embeds
  assert.match(sw, /startsWith\('\/apps\/loop\/'\)/);
  assert.match(sw, /k\.startsWith\('loop-'\)/); // only drops its own caches
  assert.match(index, /serviceWorker\.register\("\/apps\/loop\/sw\.js", \{ scope: "\/apps\/loop\/" \}\)/);
});
