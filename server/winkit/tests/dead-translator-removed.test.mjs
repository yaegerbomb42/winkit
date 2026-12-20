import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The legacy proxyMessages/streamTranslate translator chain had no
// callers (live path is gatewayMessages via handleTranslatorRequest)
// but still carried unbounded upstream reads (r.text()/r.json() whole
// body, unbounded SSE line buffer) and raw provider-error echo.
// Deleted 2026-12-20 (CEO1, follow-up to #311 gateway body caps);
// this guard keeps the dead chain from creeping back into either
// monolith. rid/safeJson stay: live gateway code uses them.
const monoliths = [
  new URL('../public/winkit.mjs', import.meta.url),
  new URL('../../../apps/winkit/public/winkit.mjs', import.meta.url),
];
for (const url of monoliths) {
  const src = readFileSync(url, 'utf8');
  test(`dead translator chain absent: ${url.pathname.split('/').slice(-3).join('/')}`, () => {
    for (const dead of ['proxyMessages', 'streamTranslate', 'toOpenAI', 'fromOpenAI', 'imagePart'])
      assert.ok(!src.includes(dead), `${dead} must stay deleted`);
    assert.match(src, /async function gatewayMessages\(/, 'live gateway stays');
    assert.match(src, /async function handleTranslatorRequest\(/, 'live translator route stays');
    assert.match(src, /const rid =/, 'rid stays (live gateway use)');
    assert.match(src, /const safeJson =/, 'safeJson stays (live use)');
  });
}
