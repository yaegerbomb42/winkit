import { test } from "node:test";
import assert from "node:assert/strict";
import { hpScale, bountyFor } from "../src/enemies.js";
import { generateWave, waveCount, isBossWave } from "../src/waves.js";
import { dailySeed, utcDateString, createRng } from "../src/rng.js";

test("HP scaling is monotonically increasing across waves", () => {
  let prev = -Infinity;
  for (let w = 1; w <= 40; w++) {
    const v = hpScale(w);
    assert.ok(v > prev, `hpScale(${w})=${v} > ${prev}`);
    prev = v;
  }
  assert.equal(hpScale(1), 1);
});

test("wave counts grow monotonically (with a soft cap)", () => {
  let prev = -Infinity;
  for (let w = 1; w <= 40; w++) {
    const c = waveCount(w);
    assert.ok(c >= prev, `waveCount(${w})=${c} >= ${prev}`);
    prev = c;
  }
  assert.ok(waveCount(30) > waveCount(1) * 2);
});

test("bounty grows slowly with wave", () => {
  assert.ok(bountyFor("tank", 20) > bountyFor("tank", 1));
  assert.equal(bountyFor("grunt", 1), 6);
});

test("boss waves every 10 waves contain a boss, and only those do", () => {
  for (const w of [10, 20, 30]) {
    assert.equal(isBossWave(w), true);
    const spawns = generateWave(w, "seed-boss-check");
    assert.ok(spawns.some((s) => s.type === "boss"), `wave ${w} has a boss`);
    const bossAt = spawns.findIndex((s) => s.type === "boss");
    assert.equal(bossAt, spawns.length - 1, "boss spawns last");
  }
  for (const w of [1, 9, 11, 29]) {
    assert.equal(isBossWave(w), false);
    assert.ok(!generateWave(w, "seed-boss-check").some((s) => s.type === "boss"));
  }
});

test("wave composition is deterministic for (seed, wave)", () => {
  const a = generateWave(7, "deterministic-seed");
  const b = generateWave(7, "deterministic-seed");
  assert.deepEqual(a, b);
  // Spawn times are sorted and non-negative.
  for (let i = 1; i < a.length; i++) assert.ok(a[i].spawnAt >= a[i - 1].spawnAt);
  assert.ok(a.length >= waveCount(7));
});

test("daily seed derives from the UTC date and is deterministic", () => {
  const d1 = new Date(Date.UTC(2026, 11, 16, 23, 59));
  const d2 = new Date(Date.UTC(2026, 11, 16, 0, 1));
  assert.equal(utcDateString(d1), "2026-12-16");
  assert.equal(dailySeed(d1).seed, dailySeed(d2).seed);
  assert.equal(dailySeed(d1).dateStr, "2026-12-16");
  const next = dailySeed(new Date(Date.UTC(2026, 11, 17)));
  assert.notEqual(next.seed, dailySeed(d1).seed);
  // Same daily seed => same wave 1 composition all day.
  assert.deepEqual(
    generateWave(1, dailySeed(d1).seed),
    generateWave(1, dailySeed(d2).seed),
  );
});

test("different seeds produce different wave compositions", () => {
  const a = generateWave(12, "seed-one");
  const b = generateWave(12, "seed-two");
  assert.notDeepEqual(a, b);
});

test("later waves are bigger than early waves overall", () => {
  const early = generateWave(2, "growth-seed").length;
  const late = generateWave(25, "growth-seed").length;
  assert.ok(late > early * 1.5, `wave25 (${late}) >> wave2 (${early})`);
});

test("new enemy types unlock over time", () => {
  const typesAt = (w) => new Set(generateWave(w, "unlock-seed").map((s) => s.type));
  assert.ok(!typesAt(1).has("tank"), "no tanks on wave 1");
  assert.ok(typesAt(12).has("tank"), "tanks appear later");
  assert.ok(typesAt(12).has("shielded"), "shielded appear later");
});

test("rng is deterministic per seed", () => {
  const r1 = createRng("same-seed");
  const r2 = createRng("same-seed");
  const seq1 = [r1(), r1(), r1(), r1.int(1, 100)];
  const seq2 = [r2(), r2(), r2(), r2.int(1, 100)];
  assert.deepEqual(seq1, seq2);
});
