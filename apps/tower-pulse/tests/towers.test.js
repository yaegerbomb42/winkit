import { test } from "node:test";
import assert from "node:assert/strict";
import { createTower, getStats, pickTarget, resolveShot, upgradeCost, sellValue, canUpgrade } from "../src/towers.js";
import { createEnemy, applySlow, applyDamage, effectiveSpeed } from "../src/enemies.js";

function fakeEnemy(id, x, y, props = {}) {
  return {
    id, x, y, hp: 30, maxHp: 30, shield: 0, maxShield: 0,
    progress: 0, dead: false, leaked: false, ...props,
  };
}

// Tower at (5,5), pulse range 2.7. A is furthest along + closest (tie-safe),
// B is strongest / least progress, C mid.
function targetingScene() {
  const A = fakeEnemy(1, 6, 5, { progress: 10, hp: 10 });
  const B = fakeEnemy(2, 5, 6, { progress: 2, hp: 999 });
  const C = fakeEnemy(3, 7, 5, { progress: 7, hp: 50 });
  const far = fakeEnemy(4, 12, 5, { progress: 99, hp: 5000 }); // out of range
  return { A, B, C, far, list: [A, B, C, far] };
}

test("targeting: first picks furthest-along enemy in range", () => {
  const { A, list } = targetingScene();
  const t = createTower("pulse", 5, 5, 1);
  t.targetMode = "first";
  assert.equal(pickTarget(t, list).id, A.id);
});

test("targeting: last picks least-progressed enemy in range", () => {
  const { B, list } = targetingScene();
  const t = createTower("pulse", 5, 5, 1);
  t.targetMode = "last";
  assert.equal(pickTarget(t, list).id, B.id);
});

test("targeting: strongest picks max HP+shield", () => {
  const { B, list } = targetingScene();
  const t = createTower("pulse", 5, 5, 1);
  t.targetMode = "strongest";
  assert.equal(pickTarget(t, list).id, B.id);
});

test("targeting: closest picks nearest enemy (ignores out-of-range)", () => {
  const { A, list } = targetingScene();
  const t = createTower("pulse", 5, 5, 1);
  t.targetMode = "closest";
  assert.equal(pickTarget(t, list).id, A.id);
});

test("targeting: dead/leaked/out-of-range enemies are never picked", () => {
  const dead = fakeEnemy(9, 5.5, 5, { progress: 50, dead: true });
  const t = createTower("pulse", 5, 5, 1);
  assert.equal(pickTarget(t, [dead]), null);
  assert.equal(pickTarget(t, []), null);
});

test("pulse shot damages only the primary target", () => {
  const a = fakeEnemy(1, 5, 5);
  const b = fakeEnemy(2, 5.5, 5);
  const t = createTower("pulse", 5, 4, 1);
  const res = resolveShot(t, a, [a, b]);
  assert.equal(res.hits.length, 1);
  assert.equal(res.hits[0].enemyId, 1);
  assert.equal(res.hits[0].damage, getStats(t).damage);
});

test("arc chains to N nearby enemies with falloff, then stops", () => {
  const t = createTower("arc", 5, 5, 1); // L1: chain 3, falloff 0.7
  const e1 = fakeEnemy(1, 6, 5);
  const e2 = fakeEnemy(2, 7, 5);       // 1.0 from e1
  const e3 = fakeEnemy(3, 8, 5);       // 1.0 from e2
  const e4 = fakeEnemy(4, 9, 5);       // would be 4th jump — must not be hit
  const isolated = fakeEnemy(5, 5, 9); // far from everyone
  const res = resolveShot(t, e1, [e1, e2, e3, e4, isolated]);
  assert.equal(res.hits.length, 3);
  assert.deepEqual(res.hits.map((h) => h.enemyId), [1, 2, 3]);
  const d = res.hits.map((h) => h.damage);
  assert.ok(Math.abs(d[0] - 20) < 1e-9);
  assert.ok(Math.abs(d[1] - 14) < 1e-9);
  assert.ok(Math.abs(d[2] - 9.8) < 1e-9);
});

test("frost shot slows primary and neighbours in radius, damages primary only", () => {
  const t = createTower("frost", 5, 3, 1); // L1 slowRadius 1.4
  const p = fakeEnemy(1, 5, 5);
  const near = fakeEnemy(2, 5.8, 5);
  const far = fakeEnemy(3, 8, 5);
  const res = resolveShot(t, p, [p, near, far]);
  const byId = new Map(res.hits.map((h) => [h.enemyId, h]));
  assert.ok(byId.has(1) && byId.get(1).damage > 0);
  assert.ok(byId.has(2) && byId.get(2).damage === 0, "neighbour slowed, not damaged");
  assert.equal(byId.get(2).slowFactor, 0.55);
  assert.ok(!byId.has(3), "far enemy untouched");
});

test("nova shot splashes all enemies within radius of the impact", () => {
  const t = createTower("nova", 5, 3, 1); // L1 splashRadius 1.6
  const p = fakeEnemy(1, 5, 5);
  const inside = fakeEnemy(2, 6.2, 5);   // dist 1.2 from p
  const edge = fakeEnemy(3, 6.6, 5);     // dist 1.6 exactly: inside
  const outside = fakeEnemy(4, 7, 5);    // dist 2.0: outside
  const res = resolveShot(t, p, [p, inside, edge, outside]);
  assert.deepEqual(res.hits.map((h) => h.enemyId).sort(), [1, 2, 3]);
  assert.ok(res.hits.every((h) => h.damage === 38));
});

test("slow application: strongest slow wins, expiry restores speed", () => {
  const e = createEnemy("grunt", 1, { id: 1 });
  const base = effectiveSpeed(e, 0);
  applySlow(e, 0.55, 2, 0);
  assert.ok(Math.abs(effectiveSpeed(e, 0.5) - base * 0.55) < 1e-9);
  applySlow(e, 0.8, 1, 0.5); // weaker slow must not override
  assert.ok(Math.abs(effectiveSpeed(e, 0.6) - base * 0.55) < 1e-9);
  applySlow(e, 0.3, 1, 0.5); // stronger slow takes over
  assert.ok(Math.abs(effectiveSpeed(e, 0.6) - base * 0.3) < 1e-9);
  // after the latest expiry (1.5s), full speed is restored
  assert.ok(Math.abs(effectiveSpeed(e, 2.0) - base) < 1e-9);
});

test("armor reduces damage (floor 1), shield absorbs first", () => {
  const tank = createEnemy("tank", 1, { id: 1 }); // armor 4
  const before = tank.hp;
  const r1 = applyDamage(tank, 14, 0); // 14 - 4 = 10 through
  assert.equal(r1.hpDamage, 10);
  assert.equal(tank.hp, before - 10);
  const r2 = applyDamage(tank, 2, 0); // below armor: floor of 1
  assert.equal(r2.hpDamage, 1);

  const aegis = createEnemy("shielded", 1, { id: 2 }); // shield 45
  const hpBefore = aegis.hp;
  const r3 = applyDamage(aegis, 30, 0);
  assert.equal(r3.shieldDamage, 30);
  assert.equal(r3.hpDamage, 0);
  assert.equal(aegis.hp, hpBefore);
  assert.equal(aegis.shield, 15);
});

test("upgrade costs and sell refund follow the definitions", () => {
  const t = createTower("pulse", 0, 0, 1);
  assert.equal(t.level, 1);
  assert.equal(upgradeCost(t), 65);
  assert.equal(sellValue(t), Math.floor(50 * 0.7)); // 35
  assert.equal(canUpgrade(t), true);
  t.level = 3;
  assert.equal(upgradeCost(t), null);
  assert.equal(canUpgrade(t), false);
  const nova = createTower("nova", 0, 0, 2);
  assert.equal(sellValue(nova), Math.floor(155 * 0.7));
});
