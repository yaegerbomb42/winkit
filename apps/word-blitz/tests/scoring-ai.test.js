import { test } from "node:test";
import assert from "node:assert/strict";
import { pointsForWord, scoreWordList, scorePlayers, sharedWords } from "../src/scoring.js";
import { aiPlan, aiFindWords, DIFFICULTIES } from "../src/ai.js";
import { generateBoard } from "../src/grid.js";
import { isWord } from "../src/dictionary.js";
import { createRng, dailySeed } from "../src/rng.js";
import { createSoundFX } from "../src/audio.js";

test("classic scoring table", () => {
  assert.equal(pointsForWord("cat"), 1);
  assert.equal(pointsForWord("cats"), 1);
  assert.equal(pointsForWord("cakes"), 2);
  assert.equal(pointsForWord("banana"), 3);
  assert.equal(pointsForWord("however"), 5);
  assert.equal(pointsForWord("elephant"), 11);
  assert.equal(pointsForWord("ab"), 0);
  // "queen" is 5 letters even though it traces only 4 tiles (Qu tile).
  assert.equal(pointsForWord("queen"), 2);
});

test("scoreWordList sums points", () => {
  assert.equal(scoreWordList(["cat", "cakes", "banana"]), 1 + 2 + 3);
  assert.equal(scoreWordList([]), 0);
});

test("duel scoring cancels shared words only when asked", () => {
  const lists = new Map([["you", ["cat", "dog"]], ["ai", ["cat", "bird"]]]);
  const cancelled = scorePlayers(lists, { cancelShared: true });
  assert.equal(cancelled.get("you"), 1);
  assert.equal(cancelled.get("ai"), 1);
  const counted = scorePlayers(lists, { cancelShared: false });
  assert.equal(counted.get("you"), 2);
  assert.equal(counted.get("ai"), 2);
  assert.deepEqual(sharedWords(lists), ["cat"]);
});

test("AI plan is deterministic for seed + difficulty", () => {
  const { board } = generateBoard("alpha");
  const a = aiPlan(board, "normal", "seed-7");
  const b = aiPlan(board, "normal", "seed-7");
  assert.deepEqual(a.words, b.words);
  assert.deepEqual(aiFindWords(board, "normal", "seed-7"), a.words.map((w) => w.word));
});

test("AI difficulty ordering: hard >= normal >= easy on same seed/board", () => {
  const { board } = generateBoard("gamma");
  const easy = aiPlan(board, "easy", "seed-9").count;
  const normal = aiPlan(board, "normal", "seed-9").count;
  const hard = aiPlan(board, "hard", "seed-9").count;
  assert.ok(hard >= normal && normal >= easy, `easy=${easy} normal=${normal} hard=${hard}`);
  assert.ok(DIFFICULTIES.easy.maxLength < DIFFICULTIES.hard.maxLength);
});

test("AI words are real, on-board lengths, and scheduled in order", () => {
  const { board } = generateBoard("delta");
  const plan = aiPlan(board, "easy", "seed-3");
  for (const item of plan.words) {
    assert.equal(isWord(item.word), true);
    assert.ok(item.word.length <= 4, `easy picked ${item.word}`);
    assert.ok(item.atMs > 0 && item.atMs <= 88000);
  }
  for (let i = 1; i < plan.words.length; i++) {
    assert.ok(plan.words[i].atMs > plan.words[i - 1].atMs);
  }
});

test("rng determinism and daily seed format", () => {
  const r1 = createRng("same");
  const r2 = createRng("same");
  assert.deepEqual([r1.next(), r1.next(), r1.next()], [r2.next(), r2.next(), r2.next()]);
  assert.match(dailySeed(new Date(Date.UTC(2026, 11, 16))), /^2026-12-16$/);
});

test("audio FX construct and run safely without a browser", () => {
  const sfx = createSoundFX({ muted: true });
  sfx.tick(2); sfx.valid(); sfx.invalid(); sfx.warning(); sfx.end(); sfx.start();
  sfx.setMuted(false);
  sfx.tick(1);
  assert.equal(sfx.isMuted(), false);
});
