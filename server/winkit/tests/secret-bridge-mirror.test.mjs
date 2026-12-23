import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Mirror audit 2026-12-23 (queued slice after upgrade-mirror #752):
// secretBridge is serialized standalone via secretBridge.toString() into
// secret-bridge.cjs and run inside the container, where daemon-scope
// helpers do not exist. The apps mirror called logCatch() in readPort's
// catch, so a missing /run/winkit/secret-proxy.port (the normal case
// before the host writes it) threw ReferenceError out of the catch and
// the WINKIT_SECRET_PROXY_PORT env fallback was never reached — every
// bridged request died instead of falling back. The server mirror has
// the correct silent catch. Guard: both mirrors' secretBridge bodies
// byte-identical and free of daemon-scope helper references.
const apps = readFileSync(new URL('../../../apps/winkit/public/winkit.mjs', import.meta.url), 'utf8');
const server = readFileSync(new URL('../public/winkit.mjs', import.meta.url), 'utf8');

function secretBridgeBody(src) {
  const i = src.indexOf('function secretBridge() {');
  assert.ok(i >= 0, 'secretBridge present');
  let depth = 0;
  for (let j = src.indexOf('{', i); j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return src.slice(i, j + 1);
  }
  assert.fail('secretBridge body unterminated');
}

test('secretBridge is byte-identical across server/apps mirrors', () => {
  assert.equal(secretBridgeBody(apps), secretBridgeBody(server),
    'apps secretBridge drifted from server mirror');
});

test('serialized secretBridge references no daemon-scope helpers', () => {
  for (const [name, src] of [['server', server], ['apps', apps]]) {
    const body = secretBridgeBody(src);
    assert.ok(!/\blogCatch\b/.test(body),
      name + ': logCatch is undefined inside serialized secret-bridge.cjs');
    assert.match(body, /catch \(e\) \{\}/,
      name + ': readPort keeps the silent catch so env fallback is reached');
    assert.match(body, /WINKIT_SECRET_PROXY_PORT/,
      name + ': env port fallback present');
  }
});
// retrigger: winkit-ci paths filter skipped apps-only fix head
