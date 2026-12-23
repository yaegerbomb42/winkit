import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Apps gateway parity with server (#727): provider error bodies and
// non-stream completions must be byte-capped + idle-bounded. Uncapped
// r.text()/r.json() lets a stalled or huge free-provider body wedge or
// OOM a 24/7 run after the header timer has already cleared.
const src = readFileSync(new URL('../../../apps/winkit/public/winkit.mjs', import.meta.url), 'utf8');

test('apps gateway imports capped-body helpers from shared provider-health', () => {
  assert.match(src, /readProviderBodyCapped[^\n]*from "..\/shared\/provider-health\.mjs"/);
  assert.match(src, /PROVIDER_ERROR_BODY_BYTES/);
  assert.match(src, /PROVIDER_COMPLETION_BODY_BYTES/);
  assert.match(src, /safeFailure/);
});

test('apps gateway has no uncapped provider body reads', () => {
  assert.doesNotMatch(src, /await r\.text\(\)/);
  assert.doesNotMatch(src, /await r\.json\(\)\.catch/);
});

test('apps non-stream completion fails closed on truncated/idle body', () => {
  assert.match(src, /readProviderBodyCapped\(r, PROVIDER_COMPLETION_BODY_BYTES\)/);
  assert.match(src, /capped\.truncated/);
  assert.match(src, /aerr\(502, safeFailure\(502\)\)/);
  assert.match(src, /readProviderBodyCapped\(r, PROVIDER_ERROR_BODY_BYTES\)/);
});
