// Loop pod checks (modular app: index.html + app.js + party.js).
// Replaces the single-file suite from the pre-modular export: the checks
// now read the shipped HTML/JS directly instead of one inline bundle.
// Run: node --test apps/loop/tests/loop.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const loopDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const index = readFileSync(path.join(loopDir, 'index.html'), 'utf8');
const watch = readFileSync(path.join(loopDir, 'watch/index.html'), 'utf8');
const appJs = readFileSync(path.join(loopDir, 'app.js'), 'utf8');

function bridgeOf(html) {
  const m = html.match(/<!-- YAEGER_API_BRIDGE -->\s*<script>([\s\S]*?)<\/script>/);
  return m && m[1];
}

test('YAEGER_API_BRIDGE present, identical to canonical (drive), before app code', () => {
  const bridge = bridgeOf(index);
  assert.ok(bridge, 'bridge block present');
  const drive = readFileSync(path.join(loopDir, '..', 'drive', 'index.html'), 'utf8');
  assert.equal(bridge, bridgeOf(drive), 'loop bridge must match canonical drive bridge');
  assert.match(bridge, /window\.YAEGER_API = API/);
  assert.ok(index.indexOf('YAEGER_API_BRIDGE') < index.indexOf('./app.js'), 'bridge loads before app code');
});

test('watch/ carries the canonical bridge and keeps the legacy redirect', () => {
  assert.equal(bridgeOf(watch), bridgeOf(index));
  assert.match(watch, /location\.replace/);
  assert.match(watch, /target\.searchParams\.set\("id", id\)/);
});

test('age-gate logic: adult prefixes classified from app.js', () => {
  const m = appJs.match(/const ADULT_PREFIXES = (\/.*\/);/);
  assert.ok(m, 'ADULT_PREFIXES regex present in app.js');
  const re = new Function(`return ${m[1]}`)();
  assert.equal(re.test('ph_abc123'), true);
  assert.equal(re.test('xnxx_xyz'), true);
  assert.equal(re.test('yp_42'), true);
  assert.equal(re.test('yt_dQw4w9WgXcQ'), false);
  assert.equal(re.test('dQw4w9WgXcQ'), false);
});

test('age gate persisted + SFW default in app.js', () => {
  assert.match(appJs, /localStorage\.setItem\(LS\.age, "1"\)|loop_age_ok/);
  assert.match(appJs, /mode: "sfw"/);
});

test('manifest is valid and scoped to the pod', () => {
  const m = JSON.parse(readFileSync(path.join(loopDir, 'manifest.webmanifest'), 'utf8'));
  assert.equal(m.scope, './');
  assert.ok(m.icons.some((i) => i.type === 'image/png'));
  assert.match(index, /<link rel="manifest" href=".\/manifest\.webmanifest">/);
});

test('service worker: pod-scoped, same-origin only, registered with scope', () => {
  const sw = readFileSync(path.join(loopDir, 'sw.js'), 'utf8');
  assert.match(sw, /url\.origin !== self\.location\.origin/);
  assert.match(sw, /startsWith\('\/apps\/loop\/'\)/);
  assert.match(index, /serviceWorker\.register\("\/apps\/loop\/sw\.js", \{ scope: "\/apps\/loop\/" \}\)/);
});
