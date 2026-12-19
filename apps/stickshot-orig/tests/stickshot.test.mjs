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
    ['aimAngle', 'attack', 'bomb', 'dodge', 'fire', 'jump', 'left', 'right', 'seq', 'shield', 'weapon']);
  assert.equal(inp.weapon, 0, 'weapon defaults to pistol');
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

test('parseRoomCode: sanitizes invite codes, rejects junk', () => {
  const { parseRoomCode } = loadPure();
  assert.equal(parseRoomCode('?room=abc-123'), 'ABC-123');
  assert.equal(parseRoomCode('room=abc123'), 'ABC123');
  assert.equal(parseRoomCode('?foo=1&room=AbC-9&x=2'), 'ABC-9');
  assert.equal(parseRoomCode('https://x.test/apps/stickshot-orig/?room=kq7-2m4x'), 'KQ7-2M4X');
  assert.equal(parseRoomCode('?room=%20abc12'), 'ABC12'); // decoded + trimmed
  for (const bad of ['', '?menu=1', '?room=', '?room=ab', '?room=ABC!', '?room=---',
                     '?room=' + 'A'.repeat(13), '?room=%3Cscript%3E']) {
    assert.equal(parseRoomCode(bad), '', JSON.stringify(bad));
  }
});

test('genName/genRoomCode: deterministic defaults match the code grammar', () => {
  const { genName, genRoomCode } = loadPure();
  assert.match(genName(() => 0), /^Stick-[A-Z0-9]{4}$/);
  assert.equal(genName(() => 0), genName(() => 0));
  assert.notEqual(genName(() => 0), genName(() => 0.9));
  assert.equal(genName(() => 0).length, 10);
  assert.equal(genRoomCode(() => 0), 'AAA-AAAA');
  assert.match(genRoomCode(() => 0), /^[A-Z0-9][A-Z0-9-]{2,11}$/);
  assert.match(genRoomCode(Math.random), /^[A-Z0-9][A-Z0-9-]{2,11}$/);
});

test('buildJoinPayload: always v2, room only when valid', () => {
  const { buildJoinPayload } = loadPure();
  const p = buildJoinPayload('  Rex  ', 'abc-123');
  assert.equal(p.v, 2);
  assert.equal(p.name, 'Rex');
  assert.equal(p.room, 'ABC-123');
  const global = buildJoinPayload('Nova', '');
  assert.equal(global.v, 2);
  assert.equal(global.name, 'Nova');
  assert.equal(global.room, undefined);
  assert.equal(JSON.stringify(global), '{"v":2,"name":"Nova"}'); // room omitted
  assert.equal(buildJoinPayload('X', 'nope!').room, undefined);
  assert.equal(buildJoinPayload('', '').name, 'Player');
});

test('bootMode: auto-join by default, menu/practice opt-outs', () => {
  const { bootMode } = loadPure();
  assert.equal(bootMode(''), 'online');
  assert.equal(bootMode('?room=ABC-123'), 'online');
  assert.equal(bootMode('?menu=1'), 'menu');
  assert.equal(bootMode('?menu=1&room=ABC'), 'menu');
  assert.equal(bootMode('?practice=1'), 'practice');
  assert.equal(bootMode('?offline=1'), 'practice');
  assert.equal(bootMode('?menu=1&practice=1'), 'practice'); // practice wins
  assert.equal(bootMode('?menu=0'), 'online');
});

test('respawnSeconds: snap respawnIn wins (ceil), else 1s default', () => {
  const { respawnSeconds } = loadPure();
  assert.equal(respawnSeconds(2.2, 99999), 3);
  assert.equal(respawnSeconds(0.4, 99999), 1);
  assert.equal(respawnSeconds(0, 99999), 1);
  assert.equal(respawnSeconds(undefined, 1200), 2);
  assert.equal(respawnSeconds(null, -5), 1);
  assert.equal(respawnSeconds(NaN, 500), 1);
  assert.equal(respawnSeconds(undefined, undefined), 1);
});

test('inviteUrl: keeps current URL, swaps room, drops mode flags', () => {
  const { inviteUrl } = loadPure();
  assert.equal(inviteUrl('https://x.test/a/?menu=1', 'abc-123'),
    'https://x.test/a/?room=ABC-123');
  assert.equal(inviteUrl('https://x.test/a/?room=OLD&menu=1', ''),
    'https://x.test/a/');
  assert.equal(inviteUrl('https://x.test/a/', ''), 'https://x.test/a/');
  assert.equal(inviteUrl('https://x.test/a/?practice=1&room=OLD', 'kq7-2m4x'),
    'https://x.test/a/?room=KQ7-2M4X');
  assert.equal(inviteUrl('https://x.test/a/#frag', 'KQ7-2M4X'),
    'https://x.test/a/?room=KQ7-2M4X#frag');
});

test('zero-click wiring: auto-join, v2 join, invite, private room, fallback', () => {
  for (const needle of [
    's.emit("join", buildJoinPayload(myName, roomCode, sessionToken)',
    'bootMode(location.search)',
    'parseRoomCode(location.search)',
    'startOnline();',
    'id="btn-invite"',
    'id="private-room"',
    'history.replaceState',
    'goOfflineFallback',
    "Couldn't reach the arena",
    'respawnSeconds(me.respawnIn',
  ]) assert.ok(html.includes(needle), 'missing ' + needle);
  assert.ok(!html.includes('s.emit("join", { name: myName }'),
    'old versionless join payload is gone');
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

test('pickAim: touch auto-targets nearest living foe, never stale mouse', () => {
  const { pickAim } = loadPure();
  const me = { id: 1, x: 100, y: 100, vx: 50 };
  const players = [me,
    { id: 2, x: 400, y: 100, hp: 80 },          // far right
    { id: 3, x: 100, y: 0, hp: 80 },            // nearer, above
    { id: 4, x: 110, y: 100, hp: 0 }];          // dead: ignored despite closest
  // mouse fallback points left (stale); touch aim must point up at id 3
  assert.equal(pickAim(me, players, 1, Math.PI, true), -Math.PI / 2);
  // mouse mode keeps the mouse angle untouched
  assert.equal(pickAim(me, players, 1, 0.7, false), 0.7);
  // nobody alive to target: face movement direction, not the mouse
  assert.equal(pickAim(me, [me], 1, Math.PI, true), 0);
  assert.equal(pickAim({ ...me, vx: -5 }, [], 1, 0, true), Math.PI);
  assert.equal(pickAim(null, players, 1, NaN, true), 0);
  assert.equal(pickAim(me, null, 1, 1.2, true), 0); // vx>0 facing
});

test('gateInput: suspended (help open) drops every action, keeps aim', () => {
  const { gateInput } = loadPure();
  const raw = { left: true, jump: true, fire: true, bomb: true,
                shield: true, attack: true, dodge: true, right: true, aimAngle: -0.5 };
  const gated = gateInput(raw, true, 9);
  for (const k of ['left', 'right', 'jump', 'dodge', 'shield', 'attack', 'fire', 'bomb'])
    assert.equal(gated[k], false, k + ' suspended');
  assert.equal(gated.aimAngle, -0.5); assert.equal(gated.seq, 9);
  const live = gateInput(raw, false, 10);
  assert.equal(live.left, true); assert.equal(live.fire, true); assert.equal(live.seq, 10);
  assert.equal(gateInput(null, true, 0).aimAngle, 0);
});

test('scoreRows/scoreSignature: ordering, change detection for live refresh', () => {
  const { scoreRows, scoreSignature } = loadPure();
  const players = [
    { id: 1, name: 'Me', kills: 2, deaths: 1 },
    { id: 2, name: 'Ace', kills: 5, deaths: 3 },
    { id: 3, name: 'Bot', kills: 5, deaths: 0, bot: true },
  ];
  const rows = scoreRows(players);
  assert.deepEqual(rows.map((p) => p.id), [3, 2, 1]); // kills desc, deaths asc
  assert.deepEqual(players.map((p) => p.id), [1, 2, 3]); // input not mutated
  const sig = scoreSignature(rows, 1);
  assert.equal(scoreSignature(scoreRows(players), 1), sig); // stable when unchanged
  const afterKill = players.map((p) => p.id === 1 ? { ...p, kills: 3 } : p);
  assert.notEqual(scoreSignature(scoreRows(afterKill), 1), sig); // kill -> re-render
  const afterDeath = players.map((p) => p.id === 2 ? { ...p, hp: 0 } : p);
  assert.notEqual(scoreSignature(scoreRows(afterDeath), 1), sig); // 💀 marker -> re-render
  assert.equal(scoreSignature([], 1), '');
  assert.equal(scoreRows(null).length, 0); // vm-realm array: no deepEqual
});

test('manifest icons: 192/512 any + 512 maskable, files match declared sizes', () => {
  const man = JSON.parse(readFileSync(join(pod, 'manifest.webmanifest'), 'utf8'));
  const byPurpose = (pur) => man.icons.filter((i) => (i.purpose || 'any').split(' ').includes(pur));
  assert.ok(byPurpose('any').some((i) => i.sizes === '192x192'), '192 any icon');
  assert.ok(byPurpose('any').some((i) => i.sizes === '512x512'), '512 any icon');
  assert.ok(byPurpose('maskable').some((i) => i.sizes === '512x512'), '512 maskable icon');
  for (const icon of man.icons) {
    const buf = readFileSync(join(pod, icon.src.replace('./', '')));
    assert.equal(buf.toString('ascii', 1, 4), 'PNG', icon.src);
    const [w, h] = icon.sizes.split('x').map(Number);
    assert.equal(buf.readUInt32BE(16), w, icon.src + ' width');
    assert.equal(buf.readUInt32BE(20), h, icon.src + ' height');
  }
  const sw = readFileSync(join(pod, 'sw.js'), 'utf8');
  for (const icon of man.icons)
    assert.ok(sw.includes('/apps/stickshot-orig/' + icon.src.replace('./', '')),
      'SW shell caches ' + icon.src);
});

test('wiring: touch aim, live scoreboard, help suspends input', () => {
  for (const needle of [
      // touch aim: state claimed by touch, reclaimed by mouse, one aim path
      'touchAim = true', 'touchAim = false', 'pickAim(me, snap ? snap.players : []',
      'var aim = me ? currentAim(me) : 0',
      // scoreboard: frame-loop refresh while open, signature-gated render
      'renderScore()', 'scoreRenderedAt', 'scoreSignature(rows, myId)',
      // help: gate + held-input clear + event guards
      'gateInput({', 'helpOpen()', 'setHelp(false)', 'if (open) clearHeldInput()',
  ]) assert.ok(html.includes(needle), 'missing ' + needle);
  // the old stale-mouse render path and one-shot scoreboard are gone
  assert.ok(!html.includes('touch.fire || touch.bomb || touch.attack) {\n      var snap'),
    'input no longer has its own divergent touch-aim branch');
});

test('one-click arena: session token helpers and join payload', () => {
  const { buildJoinPayload, playerCountLabel } = loadPure();
  // join payload always carries protocol v2; room/session only when present
  const p = buildJoinPayload('  <b>Rex</b> ', '');
  assert.equal(p.v, 2); assert.equal(p.name, 'bRex/b'); assert.equal(p.room, undefined);
  const q = buildJoinPayload('Nova', 'KQ7-2M4X', 'tok');
  assert.equal(q.v, 2); assert.equal(q.name, 'Nova'); assert.equal(q.room, 'KQ7-2M4X'); assert.equal(q.session, 'tok');
  assert.equal(playerCountLabel(0, 0), '');
  assert.ok(playerCountLabel(1, 7).includes('8 fighting') && playerCountLabel(1, 7).includes('1 player'));
  assert.ok(playerCountLabel(2, 6).includes('2 players') && playerCountLabel(2, 6).includes('6 bots'));
  assert.ok(playerCountLabel(8, 0).includes('8 players') && !playerCountLabel(8, 0).includes('bot'));
});

test('one-click arena wiring: session reconnect, rename, visible player count', () => {
  for (const needle of [
      // session token round-trip for seamless reconnect (same room + score)
      'sessionStorage.getItem("stickshot_session")', 'saveSession(ack.session)',
      'buildJoinPayload(myName, roomCode, sessionToken)',
      // mid-session rename (auto-generated name stays editable)
      '"rename"', 'btn-rename', 'rename-bar', 'submitRename',
      // visible player count (humans + bots) in the HUD
      'playerCountLabel(humans, bots)', 'snap.humans', 'snap.bots',
      'room ' + '" + roomCode',
  ]) assert.ok(html.includes(needle), 'missing ' + needle);
});

test('weapons: clamp/name/cycle and shapeInput carries weapon 0..3', () => {
  const { clampWeapon, weaponName, cycleWeapon, shapeInput, gateInput } = loadPure();
  assert.deepEqual([0, 1, 2, 3].map(weaponName), ['Pistol', 'Shotgun', 'Sniper', 'Grenade']);
  assert.equal(clampWeapon(99), 3);
  assert.equal(clampWeapon(-2), 0);
  assert.equal(clampWeapon('x'), 0);
  assert.equal(cycleWeapon(3, 1), 0);
  assert.equal(cycleWeapon(0, -1), 3);
  assert.equal(shapeInput({ weapon: 2 }, 1).weapon, 2);
  assert.equal(shapeInput({ weapon: 42 }, 1).weapon, 3);
  // Help overlay suspends actions but keeps the selected weapon.
  const gated = gateInput({ fire: true, weapon: 1, aimAngle: 0.5 }, true, 9);
  assert.equal(gated.fire, false);
  assert.equal(gated.weapon, 1);
});

test('weapon/crate wiring: keys 1-4, wheel, touch cycle, HUD, crate render', () => {
  for (const needle of [
    'Digit1', 'Digit4', 'cycleWeapon(myWeapon', 'data-k="weapon"',
    'weapon: myWeapon', 'weaponName(me.weapon', 'drawCrates(snap.crates)',
    'clampWeapon(inp.weapon)', // offline sim honours weapon choice
  ]) assert.ok(html.includes(needle), 'missing ' + needle);
});
