import { test } from "node:test";
import assert from "node:assert/strict";
import { WORDS, CATEGORIES, wordsInCategory, pickWords, randomWord, difficultyFor } from "../src/words.js";
import { normalizeGuess } from "../src/guess.js";

test("word bank has at least 150 words", () => {
  assert.ok(WORDS.length >= 150, `got ${WORDS.length}`);
});

test("words are unique after normalization", () => {
  const seen = new Set();
  for (const w of WORDS) {
    const key = normalizeGuess(w.word);
    assert.ok(!seen.has(key), `duplicate word: ${w.word}`);
    seen.add(key);
  }
});

test("at least 8 categories, each with at least 10 words", () => {
  assert.ok(CATEGORIES.length >= 8);
  for (const c of CATEGORIES) {
    assert.ok(wordsInCategory(c).length >= 10, `${c} has ${wordsInCategory(c).length}`);
    assert.ok(wordsInCategory(c).every((w) => w.category === c));
  }
});

test("every word is non-empty lowercase-ish and has difficulty 1..3", () => {
  for (const w of WORDS) {
    assert.ok(w.word.trim().length > 0);
    assert.equal(w.word, w.word.trim());
    assert.ok(w.difficulty >= 1 && w.difficulty <= 3);
    assert.equal(w.difficulty, difficultyFor(w.word));
  }
  // All three difficulty tiers are represented.
  const tiers = new Set(WORDS.map((w) => w.difficulty));
  assert.deepEqual([...tiers].sort(), [1, 2, 3]);
});

test("pickWords returns distinct words and respects count", () => {
  const picks = pickWords(3);
  assert.equal(picks.length, 3);
  assert.equal(new Set(picks.map((p) => p.word)).size, 3);
  assert.equal(pickWords(0).length, 0);
});

test("pickWords is deterministic under an injected rng and honors exclude", () => {
  const seq = [0.01, 0.5, 0.99, 0.25];
  let i = 0;
  const rng = () => seq[i++ % seq.length];
  const a = pickWords(3, rng).map((w) => w.word);
  i = 0;
  const b = pickWords(3, rng).map((w) => w.word);
  assert.deepEqual(a, b);
  const c = pickWords(3, rng, a);
  for (const w of c) assert.ok(!a.includes(w.word));
});

test("randomWord returns an entry from the bank", () => {
  const w = randomWord(() => 0);
  assert.ok(WORDS.includes(w));
});
