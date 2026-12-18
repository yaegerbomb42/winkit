// tests/mp-protocol.test.mjs — shared multiplayer protocol helpers.
import test from 'node:test';
import assert from 'node:assert/strict';

const P = await import('../shared/protocol-v1.ts');

test('protocol: room codes normalise and validate', () => {
  assert.equal(P.normalizeRoomCode('abcd'), 'ABCD');
  assert.equal(P.normalizeRoomCode(' ab-cd '), 'ABCD');
  assert.equal(P.normalizeRoomCode('AB0D'), null, '0 is not in the alphabet');
  assert.equal(P.normalizeRoomCode('ABCDE'), null);
  assert.equal(P.normalizeRoomCode(42), null);
  assert.equal(P.normalizeRoomCode(undefined), null);
});

test('protocol: random codes are valid and use the rng', () => {
  let i = 0;
  const seq = [0, 0.5, 0.999, 0.25];
  const code = P.randomRoomCode(() => seq[i++ % seq.length]);
  assert.equal(code.length, P.ROOM_CODE_LENGTH);
  assert.equal(P.normalizeRoomCode(code), code);
  for (let n = 0; n < 200; n++) assert.ok(P.normalizeRoomCode(P.randomRoomCode()));
});

test('protocol: names are trimmed, capped and stripped of markup', () => {
  assert.equal(P.sanitizeName('  Jimmy  ', 'P1'), 'Jimmy');
  assert.equal(P.sanitizeName('<script>x</script>', 'P1'), 'scriptx/script');
  assert.equal(P.sanitizeName('a'.repeat(40), 'P1').length, P.MAX_NAME_LENGTH);
  assert.equal(P.sanitizeName('', 'P3'), 'P3');
  assert.equal(P.sanitizeName(null, 'P2'), 'P2');
  assert.equal(P.sanitizeName('\u0000\u0007', 'P2'), 'P2');
});

test('protocol: untrusted input is coerced and clamped', () => {
  assert.equal(P.sanitizeInput(null), null);
  assert.equal(P.sanitizeInput('x'), null);
  const inp = P.sanitizeInput({ left: 1, right: true, jump: 'yes', fire: true, aimX: 3, aimY: -2, extra: 9 });
  assert.deepEqual(inp, { left: false, right: true, jump: false, dash: false, fire: true, aimX: 1, aimY: 0 });
  assert.deepEqual(P.sanitizeInput({ aimX: NaN, aimY: Infinity }).aimX, 0);
});

test('protocol: inputsEqual ignores tiny aim jitter', () => {
  const a = { left: false, right: true, jump: false, dash: false, fire: false, aimX: 0.5, aimY: 0.5 };
  assert.ok(P.inputsEqual(a, { ...a, aimX: 0.5005 }));
  assert.ok(!P.inputsEqual(a, { ...a, fire: true }));
  assert.ok(!P.inputsEqual(a, { ...a, aimY: 0.6 }));
});

test('protocol: invite links round-trip through ?room=', () => {
  const link = P.roomLink('https://yaegerbomb42.github.io/?mp=x#top', 'QWER');
  assert.equal(link, 'https://yaegerbomb42.github.io/?mp=x&room=QWER');
  assert.equal(P.roomFromSearch(new URL(link).search), 'QWER');
  assert.equal(P.roomFromSearch('?room=bad!'), null);
  assert.equal(P.roomFromSearch(''), null);
});

test('protocol: server URL resolution order', () => {
  assert.equal(P.resolveServerUrl({ hostname: 'yaegerbomb42.github.io' }), P.DEFAULT_MP_SERVER_URL);
  assert.equal(P.resolveServerUrl({ hostname: 'localhost' }), P.DEFAULT_DEV_MP_SERVER_URL);
  assert.equal(P.resolveServerUrl({ hostname: 'x', envUrl: 'https://mp.example/' }), 'https://mp.example');
  assert.equal(P.resolveServerUrl({ hostname: 'x', envUrl: 'https://a', search: '?mp=http://127.0.0.1:4000' }), 'http://127.0.0.1:4000');
  assert.equal(P.resolveServerUrl({ hostname: 'x', search: '?mp=javascript:alert(1)' }), P.DEFAULT_MP_SERVER_URL);
  assert.ok(P.DEFAULT_MP_SERVER_URL.startsWith('https://'), 'production must be TLS (github.io is https)');
});

test('protocol: token bucket refills over time', () => {
  const b = new P.TokenBucket(3, 1, 0);
  assert.ok(b.take(0) && b.take(0) && b.take(0));
  assert.equal(b.take(0), false);
  assert.equal(b.take(500), false);
  assert.ok(b.take(1000));
  assert.ok(b.take(10_000) && b.take(10_000) && b.take(10_000));
  assert.equal(b.take(10_000), false, 'capped at capacity');
});

test('protocol: slot colours match the engine', async () => {
  const { PLAYER_SLOT_COLORS } = await import('./sim-harness.mjs').then(() => import('../src/game/engine.ts'));
  assert.deepEqual([...P.SLOT_COLORS], [...PLAYER_SLOT_COLORS]);
  assert.equal(P.SLOT_COLORS.length, P.MAX_PLAYERS);
});
