// StickShot Arena client tests: pure logic extracted from index.html,
// bridge byte-parity, manifest/SW scope, inline script syntax.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const pod = join(here, '..');
const html = readFileSync(join(pod, 'index.html'), 'utf8');

function bridgeOf(s) {
  const i = s.indexOf('<!-- YAEGER_API_BRIDGE -->');
  const j = s.indexOf('<!-- /YAEGER_API_BRIDGE -->');
  assert.ok(i >= 0 && j > i, 'bridge markers present');
  return s.slice(i, j + '<!-- /YAEGER_API_BRIDGE -->'.length);
}

// Load the pure helpers: run the game script in a sandbox with a module stub;
// it returns early (PURE export) before touching the DOM.
function loadPure() {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const game = scripts.find((s) => s.includes('StickShot Arena client'));
  assert.ok(game, 'game script found');
  const mod = { exports: {} };
  vm.runInNewContext(game, { module: mod, console });
  return mod.exports;
}

test('bridge is first in head and byte-identical to sibling pod', () => {
  assert.ok(html.indexOf('<!-- YAEGER_API_BRIDGE -->') < html.indexOf('<meta charset'),
    'bridge precedes other head content');
  const sibling = readFileSync(join(pod, '..', 'world', 'index.html'), 'utf8');
  const a = createHash('sha256').update(bridgeOf(html)).digest('hex');
  const b = createHash('sha256').update(bridgeOf(sibling)).digest('hex');
  assert.equal(a, b);
});

test('all inline scripts + sw.js parse', () => {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 2);
  for (const s of scripts) new vm.Script(s);
  new vm.Script(readFileSync(join(pod, 'sw.js'), 'utf8'));
});

test('interpEntity lerps position, keeps fresh fields, tolerates nulls', () => {
  const { interpEntity } = loadPure();
  const a = { id: 1, x: 0, y: 100, hp: 90 };
  const b = { id: 1, x: 100, y: 60, hp: 80 };
  const mid = interpEntity(a, b, 0.5);
  assert.equal(mid.x, 50); assert.equal(mid.y, 80); assert.equal(mid.hp, 80);
  assert.equal(interpEntity(null, b, 0.5), b);
  assert.equal(interpEntity(a, null, 0.5), a);
});

test('shapeInput coerces booleans, seq int, aim finite', () => {
  const { shapeInput } = loadPure();
  const inp = shapeInput({ left: 1, fire: 'yes', aimAngle: NaN }, 7.9);
  assert.deepEqual(Object.keys(inp).sort(),
    ['aimAngle', 'attack', 'bomb', 'dodge', 'fire', 'jump', 'left', 'right', 'seq', 'shield']);
  assert.equal(inp.left, true); assert.equal(inp.right, false);
  assert.equal(inp.fire, true); assert.equal(inp.aimAngle, 0); assert.equal(inp.seq, 7);
  assert.equal(shapeInput(null, 0).aimAngle, 0);
  assert.equal(shapeInput({ aimAngle: 1.25 }, 1).aimAngle, 1.25);
});

test('flag/isDead tolerate array flags, object flags, hp fallback', () => {
  const { flag, isDead } = loadPure();
  assert.equal(flag({ flags: ['shield'] }, 'shield'), true);
  assert.equal(flag({ flags: { shield: 1 } }, 'shield'), true);
  assert.equal(flag({ shield: true }, 'shield'), true);
  assert.equal(flag({}, 'shield'), false);
  assert.equal(flag(null, 'shield'), false);
  assert.equal(isDead({ flags: ['dead'], hp: 50 }), true);
  assert.equal(isDead({ hp: 0 }), true);
  assert.equal(isDead({ hp: 40 }), false);
  assert.equal(isDead(null), false);
});

test('cameraStep eases toward target and clamps to world', () => {
  const { cameraStep } = loadPure();
  const world = { width: 3200, height: 1400 };
  const cam = { x: 1600, y: 700 };
  cameraStep(cam, 1700, 700, 0, 0, 1280, 720, world, 1 / 60);
  assert.ok(cam.x > 1600 && cam.x < 1700, 'eases, does not snap: ' + cam.x);
  const edge = { x: 100, y: 100 };
  for (let i = 0; i < 600; i++) cameraStep(edge, 0, 0, -900, -900, 1280, 720, world, 1 / 60);
  assert.ok(edge.x >= 640 && edge.y >= 360, 'clamped inside world: ' + JSON.stringify(edge));
  const small = { x: 0, y: 0 };
  cameraStep(small, 999, 999, 0, 0, 1280, 720, { width: 800, height: 500 }, 1 / 60);
  assert.equal(small.x, 400); assert.equal(small.y, 250);
});

test('cleanName strips markup/control, caps length, defaults', () => {
  const { cleanName } = loadPure();
  assert.equal(cleanName('  <b>Rex</b>  '), 'bRex/b');
  assert.equal(cleanName(''), 'Player');
  assert.equal(cleanName(null), 'Player');
  assert.equal(cleanName('x'.repeat(40)).length, 20);
});

test('manifest + SW scoped to pod; old bundle/companion removed', () => {
  const man = JSON.parse(readFileSync(join(pod, 'manifest.webmanifest'), 'utf8'));
  assert.equal(man.scope, './'); // relative since the PWA manifest pass
  assert.equal(man.start_url, './');
  assert.ok(existsSync(join(pod, 'icon-256.png')));
  const sw = readFileSync(join(pod, 'sw.js'), 'utf8');
  assert.ok(sw.includes("startsWith('/apps/stickshot-orig/')"));
  assert.ok(sw.includes("startsWith('stickshot-')"));
  assert.equal(existsSync(join(pod, 'wonder-stickshot.js')), false);
  assert.equal(existsSync(join(pod, 'assets')), false);
});

test('reconnectDelay backs off exponentially, caps, jitters, tolerates junk', () => {
  const { reconnectDelay } = loadPure();
  assert.equal(reconnectDelay(0, 0.5), 800);
  assert.equal(reconnectDelay(1, 0.5), 1600);
  assert.equal(reconnectDelay(2, 0.5), 3200);
  assert.equal(reconnectDelay(3, 0.5), 6400);
  assert.equal(reconnectDelay(4, 0.5), 8000); // capped
  assert.equal(reconnectDelay(99, 0.5), 8000);
  assert.equal(reconnectDelay(0, 0), 600); // -25% jitter floor
  assert.equal(reconnectDelay(0, 1), 1000); // +25% jitter ceiling
  assert.equal(reconnectDelay(-3, NaN), 800); // junk inputs -> first retry
  assert.equal(reconnectDelay(0, 42), 1000); // rand clamped to [0,1]
});

test('contract wiring present: join/input/snap, routes, controls', () => {
  for (const needle of ['"join"', '"input"', '"snap"',
      '147-224-158-118.sslip.io', 'stickshot.swarmagents.codes', 'localhost:3790',
      'START FIGHTING', 'Practice vs bots',
      // reconnect resilience: banner, backoff scheduler, generation guard,
      // stuck-input clearing on blur/hide
      'conn-banner', 'scheduleReconnect', 'connectGen', 'clearHeldInput',
      'visibilitychange', 'MAX_RECONNECT']) {
    assert.ok(html.includes(needle), 'missing ' + needle);
  }
});
