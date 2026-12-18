import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Arena, TUNING, mulberry32 } from '../server/sim.ts';
import {
  NEUTRAL_INPUT,
  PROTOCOL_VERSION,
  RESPAWN_SECONDS,
  WORLD,
  sanitizeArenaInput,
  sanitizeName,
} from '../shared/protocol.ts';

const DT = 1 / 30;
const steps = (arena, n) => { for (let i = 0; i < n; i++) arena.step(DT); };
const input = (over = {}) => ({ ...NEUTRAL_INPUT, ...over });

/** Bot-free arena with two humans placed on open ground facing each other. */
function duel(seed = 42) {
  const arena = new Arena({ botFill: false, rng: mulberry32(seed) });
  const a = arena.addHuman('Alice');
  const b = arena.addHuman('Bob');
  for (const [p, x, face] of [[a, 1350, 1], [b, 1450, -1]]) {
    p.x = x; p.y = 1048; p.vx = 0; p.vy = 0; p.face = face; p.spawnShield = 0;
  }
  steps(arena, 5); // settle on ground
  return { arena, a, b };
}

test('protocol validation sanitises hostile input', () => {
  assert.equal(sanitizeArenaInput(null), null);
  assert.equal(sanitizeArenaInput('x'), null);
  assert.equal(sanitizeArenaInput([1, 2]), null);
  const inp = sanitizeArenaInput({
    seq: 1e30, left: 'yes', right: true, jump: 1, aimAngle: Math.PI * 7,
  });
  assert.equal(inp.left, false);
  assert.equal(inp.right, true);
  assert.equal(inp.jump, false);
  assert.ok(inp.seq <= 2 ** 31 - 1);
  assert.ok(Math.abs(inp.aimAngle) <= Math.PI);
  assert.equal(sanitizeArenaInput({ aimAngle: NaN }).aimAngle, 0);
  assert.equal(sanitizeName('<script>x</script>  A very long name here', 'P'), 'scriptx/script A');
  assert.equal(sanitizeName(42, 'Fallback'), 'Fallback');
  assert.equal(PROTOCOL_VERSION, 2);
  assert.equal(RESPAWN_SECONDS, 1);
  assert.equal(TUNING.respawnTime, RESPAWN_SECONDS);
});

test('world geometry is sane', () => {
  assert.equal(WORLD.width, 3200);
  assert.ok(WORLD.platforms.length >= 15);
  assert.ok(WORLD.spawns.length >= 8);
  assert.ok(WORLD.itemSpawns.length >= 8);
  assert.ok(WORLD.hazards.length >= 2);
  assert.ok(WORLD.pads.length >= 3);
});

test('gravity, landing, jump and double jump', () => {
  const { arena, a } = duel();
  assert.equal(a.grounded, true);
  const groundY = a.y;
  arena.setInput(a.id, input({ jump: true }));
  arena.step(DT);
  assert.ok(a.vy < -500, 'jump impulse');
  steps(arena, 6); // hold jump for a full-height hop
  assert.ok(a.y < groundY - 60, 'rose into the air');
  arena.setInput(a.id, input({ jump: false }));
  arena.step(DT);
  // Double jump mid-air
  arena.setInput(a.id, input({ jump: true }));
  arena.step(DT);
  assert.ok(a.vy < -600, 'double jump impulse');
  assert.equal(a.jumps, 2);
  // No third jump
  arena.setInput(a.id, input({ jump: false }));
  steps(arena, 3);
  const vyBefore = a.vy;
  arena.setInput(a.id, input({ jump: true }));
  arena.step(DT);
  assert.ok(a.vy > vyBefore - 50, 'third jump denied');
  // Eventually lands again
  arena.setInput(a.id, input());
  steps(arena, 90);
  assert.equal(a.grounded, true);
  assert.ok(Math.abs(a.y - groundY) < 2);
});

test('movement is capped and walls block', () => {
  const { arena, a } = duel();
  arena.setInput(a.id, input({ right: true }));
  steps(arena, 30);
  assert.ok(a.vx <= TUNING.moveSpeed + 1);
  assert.ok(a.x > 1400, 'ran right (tower base stops at ~1462)');
  a.x = 60;
  arena.setInput(a.id, input({ left: true }));
  steps(arena, 60);
  assert.ok(a.x >= TUNING.playerW / 2 - 0.1, 'clamped inside world');
});

test('dodge grants i-frames and respects cooldown', () => {
  const { arena, a, b } = duel();
  // Bob fires point blank while Alice dodges: no damage.
  arena.setInput(a.id, input({ dodge: true, right: true }));
  arena.setInput(b.id, input({ fire: true, aimAngle: Math.PI }));
  arena.step(DT);
  assert.ok(a.dodgeT > 0);
  steps(arena, 5);
  assert.equal(a.hp, TUNING.maxHp, 'dodged bullets');
  // After dodge ends she can be hit (stand still in the open).
  arena.setInput(a.id, input());
  a.x = b.x - 140; a.y = b.y; a.vx = 0;
  steps(arena, 40);
  assert.ok(a.hp < TUNING.maxHp, 'hit after dodge');
});

test('shield blocks frontal damage, not from behind', () => {
  const { arena, a, b } = duel();
  a.face = 1; // facing Bob
  arena.setInput(a.id, input({ shield: true }));
  arena.setInput(b.id, input({ fire: true, aimAngle: Math.PI }));
  steps(arena, 30);
  const frontalLoss = TUNING.maxHp - a.hp;
  assert.ok(frontalLoss < 12, `frontal block leaked ${frontalLoss}`);

  const d2 = duel(7);
  d2.a.face = -1; // back to Bob
  d2.arena.setInput(d2.a.id, input({ shield: true, aimAngle: Math.PI }));
  d2.arena.setInput(d2.b.id, input({ fire: true, aimAngle: Math.PI }));
  steps(d2.arena, 30);
  assert.ok(TUNING.maxHp - d2.a.hp > frontalLoss + 10, 'back shots hurt more');
});

test('gun: ammo, reload, kill, respawn with spawn shield', () => {
  const { arena, a, b } = duel();
  b.hp = 20;
  arena.setInput(a.id, input({ fire: true, aimAngle: 0 }));
  let killSteps = 0;
  while (!b.dead && killSteps < 90) { arena.step(DT); killSteps++; }
  assert.equal(b.dead, true);
  assert.equal(b.deaths, 1);
  assert.equal(a.kills, 1);
  assert.ok(b.respawnIn > 0 && b.respawnIn <= TUNING.respawnTime, `respawn timer ${b.respawnIn}`);
  const snap = arena.snapshot(0, Date.now());
  assert.ok(snap.events.some((e) => e.type === 'kill' && e.victim === b.id));
  // Respawn after ~1s (RESPAWN_SECONDS), full hp, spawn shield
  let respawnSteps = 0;
  while (b.dead && respawnSteps < 90) { arena.step(DT); respawnSteps++; }
  assert.equal(b.dead, false);
  assert.ok(respawnSteps <= Math.ceil(TUNING.respawnTime * 30) + 1,
    `respawned after ~1s (${respawnSteps} ticks)`);
  assert.equal(b.hp, TUNING.maxHp);
  assert.ok(b.spawnShield > 0);
  // Magazine empties and reloads
  const d = duel(9);
  d.arena.setInput(d.a.id, input({ fire: true, aimAngle: -Math.PI / 2 }));
  steps(d.arena, 30 * 4);
  assert.ok(d.a.ammo > 0, 'reloaded after emptying');
});

test('melee and bomb damage with knockback', () => {
  const { arena, a, b } = duel();
  a.x = 1390; b.x = 1450;
  arena.setInput(a.id, input({ attack: true, aimAngle: 0 }));
  arena.step(DT);
  assert.ok(b.hp <= TUNING.maxHp - TUNING.meleeDamage + 1);
  assert.ok(b.vx > 100, 'melee knockback');

  const d = duel(11);
  d.a.x = 1050; d.b.x = 1310;
  d.arena.setInput(d.a.id, input({ bomb: true, aimAngle: -0.5 }));
  d.arena.step(DT);
  const snap1 = d.arena.snapshot(0, 0);
  assert.equal(snap1.bombs.length, 1);
  steps(d.arena, 30 * 2);
  const snap2 = d.arena.snapshot(0, 0);
  assert.equal(snap2.bombs.length, 0, 'bomb exploded');
  assert.ok(snap2.events.some((e) => e.type === 'explosion'));
});

test('hazard pit damages and can kill', () => {
  const { arena, a } = duel();
  a.x = 900; a.y = 1120; a.vx = 0; a.vy = 0; // spike pit
  steps(arena, 30);
  assert.ok(a.hp < TUNING.maxHp - 30, `spikes hurt (${a.hp})`);
});

test('bounce pad launches', () => {
  const { arena, a } = duel();
  a.x = 1268; a.y = 1000; a.vy = 100; // above tower-approach pad
  let minVy = 0;
  for (let i = 0; i < 12; i++) { arena.step(DT); minVy = Math.min(minVy, a.vy); }
  assert.ok(minVy < -900, `launched minVy=${minVy}`);
});

test('items spawn, pickup applies effects', () => {
  const arena = new Arena({ botFill: false, rng: mulberry32(3) });
  const a = arena.addHuman('Alice');
  steps(arena, 30 * 6);
  const snap = arena.snapshot(0, 0);
  assert.ok(snap.items.length >= 4, `items spawned (${snap.items.length})`);
  // Teleport onto a health item after hurting self
  a.hp = 40;
  const health = snap.items.find((i) => i.kind === 'health') ?? snap.items[0];
  a.x = health.x; a.y = health.y; a.vx = 0; a.vy = 0;
  arena.step(DT);
  const snap2 = arena.snapshot(0, 0);
  assert.ok(snap2.events.some((e) => e.type === 'pickup' && e.id === a.id));
  if (health.kind === 'health') assert.ok(a.hp > 40);
});

test('bot fill: empty world gets bots, humans displace them', () => {
  const arena = new Arena({ rng: mulberry32(5) });
  assert.equal(arena.humans, 0);
  assert.ok(arena.bots >= 5 && arena.bots <= 10, `bots=${arena.bots}`);
  const total0 = arena.players.size;
  const h1 = arena.addHuman('H1');
  assert.equal(arena.players.size, total0, 'bot left as human joined');
  for (let i = 0; i < 7; i++) arena.addHuman(`H${i + 2}`);
  assert.equal(arena.humans, 8);
  assert.equal(arena.bots, 0, 'no bots at 8 humans');
  arena.removePlayer(h1.id);
  steps(arena, 35);
  assert.ok(arena.bots >= 1, 'bot refills after human leaves');
});

test('bots fight headlessly: movement, damage, kills, no NaN/stuck', () => {
  const arena = new Arena({ rng: mulberry32(1234) });
  const start = new Map([...arena.players.values()].map((p) => [p.id, { x: p.x, y: p.y }]));
  const maxDisp = new Map([...arena.players.keys()].map((id) => [id, 0]));
  for (let i = 0; i < 30 * 25; i++) { // 25 simulated seconds
    arena.step(DT);
    if (i % 15 === 0) {
      for (const p of arena.players.values()) {
        const s0 = start.get(p.id);
        if (s0) maxDisp.set(p.id, Math.max(maxDisp.get(p.id), Math.hypot(p.x - s0.x, p.y - s0.y)));
      }
    }
  }
  let moved = 0;
  let totalKills = 0;
  for (const p of arena.players.values()) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), 'finite pos');
    assert.ok(p.x >= 0 && p.x <= WORLD.width, 'inside world x');
    assert.ok(p.y > -400 && p.y < WORLD.height + 100, 'inside world y');
    if ((maxDisp.get(p.id) ?? 0) > 200) moved++;
    totalKills += p.kills;
  }
  assert.ok(moved >= arena.players.size - 2, `most bots moved (${moved}/${arena.players.size})`);
  assert.ok(totalKills >= 2, `bots got kills (${totalKills})`);
  const snap = arena.snapshot(0, 0);
  assert.equal(snap.players.length, arena.players.size);
  assert.ok(snap.bots >= 5);
});

test('snapshot shape matches protocol', () => {
  const arena = new Arena({ rng: mulberry32(8) });
  arena.addHuman('Zed');
  steps(arena, 10);
  const snap = arena.snapshot(0, 123);
  assert.equal(snap.arena, 0);
  assert.equal(snap.humans, 1);
  for (const p of snap.players) {
    for (const k of ['id', 'name', 'color', 'bot', 'x', 'y', 'vx', 'vy', 'hp', 'overshield',
      'face', 'aimAngle', 'grounded', 'dead', 'respawnIn', 'dodging', 'shielding',
      'spawnShield', 'ammo', 'reloading', 'bombReady', 'effects', 'kills', 'deaths']) {
      assert.ok(k in p, `player snap missing ${k}`);
    }
  }
  assert.ok(Array.isArray(snap.projectiles) && Array.isArray(snap.bombs));
  assert.ok(Array.isArray(snap.items) && Array.isArray(snap.events));
});
