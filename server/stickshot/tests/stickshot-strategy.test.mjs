// tests/stickshot-strategy.test.mjs — weapon choice (pistol/shotgun/sniper/
// grenade), destructible crate cover, and bot strategy (weapon-by-range,
// cover-seeking when hurt). Adapted from the Astra zip's good parts only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Arena, CRATE_SPOTS, TUNING, mulberry32 } from '../server/sim.ts';
import { NEUTRAL_INPUT, WEAPON_NAMES, sanitizeArenaInput } from '../shared/protocol.ts';

const DT = 1 / 30;
const steps = (arena, n) => { for (let i = 0; i < n; i++) arena.step(DT); };
const input = (over = {}) => ({ ...NEUTRAL_INPUT, ...over });

/** Bot-free duel on open ground (x 1350 vs 1450, no crate between them). */
function duel(seed = 42) {
  const arena = new Arena({ botFill: false, rng: mulberry32(seed) });
  const a = arena.addHuman('Alice');
  const b = arena.addHuman('Bob');
  for (const [p, x, face] of [[a, 1350, 1], [b, 1450, -1]]) {
    p.x = x; p.y = 1048; p.vx = 0; p.vy = 0; p.face = face; p.spawnShield = 0;
  }
  steps(arena, 5);
  a.x = 1350; b.x = 1450; a.vx = 0; b.vx = 0;
  return { arena, a, b };
}

/** One bot + one human, both placed by the caller. */
function botVsHuman(seed = 7) {
  const arena = new Arena({ targetCombatants: 2, maxBots: 1, rng: mulberry32(seed) });
  const human = arena.addHuman('Human');
  const bot = [...arena.players.values()].find((p) => p.bot);
  assert.ok(bot, 'one bot fills the arena');
  human.spawnShield = 0; bot.spawnShield = 0;
  return { arena, human, bot };
}
const place = (p, x, y = 1048) => { p.x = x; p.y = y; p.vx = 0; p.vy = 0; };

test('protocol: weapon sanitises to 0..3, neutral is pistol', () => {
  assert.equal(NEUTRAL_INPUT.weapon, 0);
  assert.deepEqual([...WEAPON_NAMES], ['Pistol', 'Shotgun', 'Sniper', 'Grenade']);
  assert.equal(sanitizeArenaInput({ weapon: 2 }).weapon, 2);
  assert.equal(sanitizeArenaInput({ weapon: 99 }).weapon, 3);
  assert.equal(sanitizeArenaInput({ weapon: -4 }).weapon, 0);
  assert.equal(sanitizeArenaInput({ weapon: 1.9 }).weapon, 1);
  assert.equal(sanitizeArenaInput({ weapon: 'sniper' }).weapon, 0);
  assert.equal(sanitizeArenaInput({ weapon: NaN }).weapon, 0);
  assert.equal(sanitizeArenaInput({}).weapon, 0);
});

test('shotgun: 6 pellets, ammo cost 2, recoil, short range with falloff', () => {
  const { arena, a, b } = duel();
  place(b, 1900); // count pellets before any land
  const ammo0 = a.ammo;
  arena.setInput(a.id, input({ fire: true, weapon: 1, aimAngle: 0 }));
  arena.step(DT);
  const snap = arena.snapshot(0, 0);
  const pellets = snap.projectiles.filter((pr) => pr.kind === 'shotgun');
  assert.equal(pellets.length, TUNING.shotgunPellets, 'six pellets in flight');
  assert.equal(a.ammo, ammo0 - TUNING.shotgunAmmoCost);
  assert.equal(a.weapon, 1);
  assert.ok(a.vx < -100, `recoil knocked shooter back (vx=${a.vx})`);
  // Point-blank-ish target takes several pellets, each <= 6 dmg.
  place(b, 1450);
  arena.setInput(a.id, input({ weapon: 1 }));
  steps(arena, 12);
  const closeLoss = TUNING.maxHp - b.hp;
  assert.ok(closeLoss > TUNING.shotgunDamage, `multiple pellets hit (${closeLoss})`);
  assert.ok(closeLoss <= TUNING.shotgunPellets * TUNING.shotgunDamage + 0.01);

  // Range: pellets die after shotgunLife, so a target ~650px away is safe.
  const far = duel(43);
  far.b.x = 2000; // 650px from Alice, open ground (crate at 2052 is past Bob)
  far.arena.setInput(far.a.id, input({ fire: true, weapon: 1, aimAngle: 0 }));
  far.arena.step(DT);
  far.arena.setInput(far.a.id, input({ weapon: 1 }));
  steps(far.arena, 20);
  assert.equal(far.b.hp, TUNING.maxHp, 'pellets expired before reaching far target');

  // Falloff: same single blast hurts less at ~420px than at ~120px.
  const lossAt = (dist) => {
    const d = duel(44);
    // Open lane x2100 -> 2520 (crate 2052 behind Alice, wall 2528 behind Bob);
    // pin positions so pit gravity / recoil don't move the goalposts.
    place(d.a, 2100); place(d.b, 2100 + dist);
    d.arena.setInput(d.a.id, input({ fire: true, weapon: 1, aimAngle: 0 }));
    d.arena.step(DT);
    d.arena.setInput(d.a.id, input({ weapon: 1 }));
    for (let i = 0; i < 15; i++) { place(d.a, 2100); place(d.b, 2100 + dist); d.arena.step(DT); }
    return TUNING.maxHp - d.b.hp;
  };
  const near = lossAt(120);
  const mid = lossAt(420);
  assert.ok(near > 0 && mid > 0, `both ranges hit (near=${near}, mid=${mid})`);
  assert.ok(mid < near, `falloff: mid-range loss ${mid} < near loss ${near}`);
});

test('sniper: 42 dmg, ammo cost 3, long cooldown, recoil, kill weapon name', () => {
  const { arena, a, b } = duel();
  place(a, 1750); place(b, 1950); // clear lane right of tower, wall 1988 behind Bob
  const ammo0 = a.ammo;
  arena.setInput(a.id, input({ fire: true, weapon: 2, aimAngle: 0 }));
  arena.step(DT);
  assert.equal(a.ammo, ammo0 - TUNING.sniperAmmoCost);
  assert.ok(a.vx < -150, `sniper recoil (vx=${a.vx})`);
  const snap = arena.snapshot(0, 0);
  const shot = snap.projectiles.find((pr) => pr.kind === 'sniper');
  assert.ok(shot && Math.abs(shot.vx) > 2000, 'fast sniper round');
  // Holding fire during the 1.08s cooldown fires nothing more.
  steps(arena, 20); // ~0.67s
  assert.equal(a.ammo, ammo0 - TUNING.sniperAmmoCost, 'cooldown blocks refire');
  assert.ok(Math.abs((TUNING.maxHp - b.hp) - TUNING.sniperDamage) < 0.01,
    `exactly sniper damage dealt (hp=${b.hp})`);
  // After cooldown it can fire again; second hit kills with weapon 'sniper'.
  b.hp = 30;
  steps(arena, 20); // past 1.08s total
  arena.setInput(a.id, input({ fire: true, weapon: 2, aimAngle: 0 }));
  let guard = 0;
  while (!b.dead && guard++ < 60) arena.step(DT);
  assert.equal(b.dead, true);
  const kill = arena.snapshot(0, 0).events.find((e) => e.type === 'kill');
  assert.ok(kill && kill.weapon === 'sniper', `kill weapon is sniper (${kill?.weapon})`);
});

test('grenade weapon: fire throws a bomb arc, no bombCd gate, 1.15s cycle', () => {
  const { arena, a } = duel();
  a.bombCd = 3; // E-bomb on cooldown must not block the grenade weapon
  const ammo0 = a.ammo;
  arena.setInput(a.id, input({ fire: true, weapon: 3, aimAngle: -0.6 }));
  arena.step(DT);
  let snap = arena.snapshot(0, 0);
  assert.equal(snap.bombs.length, 1, 'fire threw a bomb');
  assert.equal(snap.projectiles.length, 0, 'no bullets from grenade weapon');
  assert.equal(a.ammo, ammo0, 'grenade costs no ammo');
  assert.ok(a.bombCd > 2, 'grenade throw did not consume/reset bombCd');
  // Held fire: no second bomb until the 1.15s gun cycle elapses.
  steps(arena, 20);
  snap = arena.snapshot(0, 0);
  assert.equal(snap.bombs.length, 1, 'still one bomb during grenade cooldown');
  steps(arena, 25); // past 1.15s; first bomb may have exploded by fuse 1.6s
  snap = arena.snapshot(0, 0);
  assert.ok(snap.bombs.length >= 1, 'second grenade thrown after cooldown');
});

test('rapid speeds shotgun cycle; triple only applies to pistol', () => {
  const { arena, a, b } = duel();
  place(b, 1900); // out of same-tick pellet reach so the count is visible
  a.effects.push({ kind: 'rapid', left: 10 }, { kind: 'triple', left: 10 });
  arena.setInput(a.id, input({ fire: true, weapon: 1, aimAngle: 0 }));
  arena.step(DT);
  assert.equal(arena.snapshot(0, 0).projectiles.length, 6,
    'triple does not multiply shotgun pellets');
  assert.ok(a.gunCd < TUNING.shotgunCooldown, `rapid shortened shotgun cd (${a.gunCd})`);
  const d = duel(45);
  place(d.b, 1900);
  d.a.effects.push({ kind: 'triple', left: 10 });
  d.arena.setInput(d.a.id, input({ fire: true, weapon: 0, aimAngle: 0 }));
  d.arena.step(DT);
  assert.equal(d.arena.snapshot(0, 0).projectiles.length, 3, 'triple pistol = 3 rounds');
});

test('crates: six in snapshot, block bullets, take damage, destroyed, respawn 20s', () => {
  const { arena, a, b } = duel();
  assert.equal(CRATE_SPOTS.length, 6);
  let snap = arena.snapshot(0, 0);
  assert.equal(snap.crates.length, 6);
  assert.ok(snap.crates.every((c) => c.hp === TUNING.crateHp));

  // Bob hides behind the crate at x1092..1148; Alice shoots from the left.
  place(a, 1040); place(b, 1200); // cover wall 1180 is behind Bob, crate in front
  b.x = 1170; // just right of crate, left of cover wall
  arena.setInput(a.id, input({ fire: true, weapon: 0, aimAngle: 0 }));
  steps(arena, 10);
  arena.setInput(a.id, input());
  assert.equal(b.hp, TUNING.maxHp, 'crate ate the bullets');
  snap = arena.snapshot(0, 0);
  const crate = snap.crates.find((c) => c.x === 1092);
  assert.ok(crate && crate.hp < TUNING.crateHp, `crate damaged (hp=${crate?.hp})`);

  // Destroy it (sniper rounds), it leaves the snapshot, Bob is exposed.
  const internal = arena.crates.find((c) => c.x === 1092);
  internal.hp = 20;
  arena.setInput(a.id, input({ fire: true, weapon: 2, aimAngle: 0 }));
  steps(arena, 8);
  arena.setInput(a.id, input());
  snap = arena.snapshot(0, 0);
  assert.equal(snap.crates.length, 5, 'destroyed crate omitted from snapshot');
  assert.ok(!snap.crates.some((c) => c.x === 1092));

  // Respawn after ~20s at full hp.
  steps(arena, Math.ceil(TUNING.crateRespawn * 30) + 5);
  snap = arena.snapshot(0, 0);
  const back = snap.crates.find((c) => c.x === 1092);
  assert.ok(back && back.hp === TUNING.crateHp, 'crate respawned full');
});

test('crates: bomb explosion damages crates in radius', () => {
  const { arena, a, b } = duel();
  place(a, 1040); place(b, 2600);
  const before = arena.crates.find((c) => c.x === 1092).hp;
  // Lob a bomb that lands by the crate (aim mostly up from 1040).
  arena.setInput(a.id, input({ bomb: true, aimAngle: -1.45 }));
  arena.step(DT);
  arena.setInput(a.id, input());
  steps(arena, 60);
  const after = arena.crates.find((c) => c.x === 1092).hp;
  assert.ok(after < before, `bomb damaged crate (${before} -> ${after})`);
});

test('bots choose weapon by target range, with hysteresis', () => {
  // Close target -> shotgun.
  {
    const { arena, human, bot } = botVsHuman(11);
    place(bot, 1350); place(human, 1550); // 200px, but tower base between? 1480..1720 blocks LOS; range still counts
    place(bot, 1050); place(human, 1250); // open ground, crate 1092 between (LOS blocked, range counts)
    // Pin the range each tick so bot movement doesn't change the band.
    const holdRange = (dist, n) => {
      for (let i = 0; i < n; i++) { place(bot, 1050); place(human, 1050 + dist); arena.step(DT); }
    };
    holdRange(200, 30);
    assert.equal(bot.weapon, 1, `close bot picked shotgun (got ${bot.weapon})`);
    // Hysteresis: target drifts to 340px, shotgun is kept (band to 360).
    holdRange(340, 30);
    assert.equal(bot.weapon, 1, 'shotgun kept inside hysteresis band');
    // Target at 720px: past grenade band, below sniper -> pistol.
    holdRange(720, 30);
    assert.equal(bot.weapon, 0, `mid-far bot back to pistol (got ${bot.weapon})`);
  }
  // Far target -> sniper.
  {
    const { arena, human, bot } = botVsHuman(12);
    place(bot, 1050); place(human, 1950); // 900px
    for (let i = 0; i < 30; i++) { place(bot, 1050); place(human, 1950); arena.step(DT); }
    assert.equal(bot.weapon, 2, `far bot picked sniper (got ${bot.weapon})`);
    const snap = arena.snapshot(0, 0);
    assert.equal(snap.players.find((p) => p.id === bot.id).weapon, 2,
      'snapshot carries bot weapon');
  }
  // Mid range -> grenade sometimes (deterministic seed sweep).
  {
    let sawGrenade = false;
    for (let seed = 1; seed <= 24 && !sawGrenade; seed++) {
      const { arena, human, bot } = botVsHuman(seed);
      place(bot, 1050); place(human, 1550); // 500px: grenade band (tower may block LOS, range counts)
      for (let i = 0; i < 90 && !sawGrenade; i++) {
        arena.step(DT);
        if (bot.weapon === 3) sawGrenade = true;
        place(human, bot.x + 500); // keep the range in-band while bot moves
      }
    }
    assert.ok(sawGrenade, 'some mid-range bot chose grenade');
  }
});

test('hurt bot seeks cover behind nearest crate, away from target', () => {
  const { arena, human, bot } = botVsHuman(21);
  // Crate at x500..556. Target to the left, bot hurt to the right of crate:
  // far side of crate from target is its right side (goal x ~ 528+54=582).
  place(human, 300);
  place(bot, 760);
  bot.hp = 30; // <45, and no health item has spawned yet -> cover, not heal
  const startX = bot.x;
  let minDistToGoal = Infinity;
  for (let i = 0; i < 30 * 4; i++) {
    arena.step(DT);
    bot.hp = Math.min(bot.hp, 30); // stay hurt (no regen exists; items might heal)
    place(human, 300); // target holds position left of the crate
    minDistToGoal = Math.min(minDistToGoal, Math.abs(bot.x - 582));
    if (Math.abs(bot.x - 582) < 30) break;
  }
  assert.ok(bot.x < startX - 80, `bot moved toward cover (${startX} -> ${bot.x})`);
  assert.ok(minDistToGoal < 60, `bot reached behind-crate spot (closest ${minDistToGoal})`);
  assert.ok(bot.x > 556, 'bot ended on far side of crate from target');
  // And the crate really is between them: LOS is blocked from there.
  place(bot, 582);
  assert.equal(arena.hasLos(human.x, human.y - 6, bot.x, bot.y - 6), false,
    'crate breaks line of sight to covered bot');
});

test('healthy bot does not hide behind crates', () => {
  const { arena, human, bot } = botVsHuman(22);
  place(human, 1050);
  place(bot, 760);
  bot.hp = 100;
  steps(arena, 45);
  // Healthy bot pushes toward the target instead of parking behind a crate.
  assert.ok(bot.x > 820, `healthy bot advanced toward fight (x=${bot.x})`);
});
