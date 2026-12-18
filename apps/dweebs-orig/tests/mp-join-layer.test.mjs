// Guards the additive WonderMP join layer for the staged Dweebs export.
//
// The export bundle is read-only in this repo, so multiplayer entry points are
// added as separate scripts. These tests pin the wiring (script order, URL
// auto-join, offline guard) without executing browser code: the companion is
// only compiled, never run.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => readFileSync(join(appDir, name), 'utf8');

const html = read('index.html');
const companion = read('wonder-dweebs.js');
const sw = read('sw.js');

test('index loads wonder-mp.js before the dweebs companion', () => {
  const lib = html.indexOf('src="/assets/wonder-mp.js"');
  const own = html.indexOf('src="./wonder-dweebs.js"');
  assert.ok(lib >= 0, 'index references the shared wonder-mp.js');
  assert.ok(own >= 0, 'index references wonder-dweebs.js');
  assert.ok(lib < own, 'wonder-mp.js loads first');
});

test('bridge block is still present and untouched by the join layer', () => {
  const open = html.indexOf('<!-- YAEGER_API_BRIDGE -->');
  const close = html.indexOf('<!-- /YAEGER_API_BRIDGE -->');
  assert.ok(open >= 0 && close > open, 'bridge markers present');
  const bridge = html.slice(open, close);
  assert.match(bridge, /147-224-158-118\.sslip\.io/);
  // The companion must sit after the bridge block, never inside it.
  assert.ok(html.indexOf('wonder-dweebs.js') > close);
});

test('companion compiles as a classic script', () => {
  assert.doesNotThrow(() => new Function(companion));
});

test('companion auto-joins ?room= and falls back to solo', () => {
  assert.match(companion, /URLSearchParams\(location\.search\)\.get\("room"\)/);
  assert.match(companion, /if \(urlRoom\) join\(\)/);
  assert.match(companion, /if \(!WonderMP\)/);
  assert.match(companion, /game:\s*GAME/);
  assert.match(companion, /const GAME = "dweebs"|var GAME = "dweebs"/);
});

test('companion exposes the opt-in state relay surface', () => {
  for (const eventName of ['dweebs:mp-state', 'dweebs:mp-msg', 'dweebs:mp-state-out', 'dweebs:mp-send']) {
    assert.ok(companion.includes(eventName), `relay event ${eventName}`);
  }
  assert.match(companion, /window\.DweebsMP\s*=/);
});

test('service worker pre-caches the companion for the offline shell', () => {
  assert.match(sw, /SHELL = \[[^\]]*'\.\/wonder-dweebs\.js'/);
});
