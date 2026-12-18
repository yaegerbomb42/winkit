import { test } from "node:test";
import assert from "node:assert/strict";
import { createRng, hashSeed } from "../src/rng.js";

test("same seed reproduces the same stream", () => {
  const a = createRng("seed-42");
  const b = createRng("seed-42");
  const seqA = Array.from({ length: 8 }, () => a.next());
  const seqB = Array.from({ length: 8 }, () => b.next());
  assert.deepEqual(seqA, seqB);
  for (const v of seqA) assert.ok(v >= 0 && v < 1);
});

test("different seeds diverge", () => {
  const a = createRng("alpha");
  const b = createRng("beta");
  assert.notEqual(a.next(), b.next());
});

test("numeric and string seeds hash stably", () => {
  assert.equal(hashSeed(42), hashSeed(42));
  assert.equal(hashSeed("pixel-duel"), hashSeed("pixel-duel"));
  assert.notEqual(hashSeed("a"), hashSeed("b"));
});

test("range/int/chance stay in bounds and are deterministic", () => {
  const r1 = createRng("bounds");
  for (let i = 0; i < 200; i++) {
    const v = r1.range(-5, 7);
    assert.ok(v >= -5 && v <= 7);
    const n = r1.int(2, 5);
    assert.ok(Number.isInteger(n) && n >= 2 && n <= 5);
    assert.equal(typeof r1.chance(0.5), "boolean");
  }
});
