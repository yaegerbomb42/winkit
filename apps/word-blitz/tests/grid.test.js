import { test } from "node:test";
import assert from "node:assert/strict";
import {
  generateBoard, validatePath, isValidPath, pathWord,
  neighbors, areAdjacent, tokenizeWord,
} from "../src/grid.js";

const FIXED = ["qu", "e", "e", "n", "a", "t", "s", "r",
  "d", "o", "g", "l", "b", "i", "n", "p"];

test("generation is deterministic for a seed", () => {
  const a = generateBoard("alpha");
  const b = generateBoard("alpha");
  assert.deepEqual(a.board, b.board);
  assert.equal(a.wordCount, b.wordCount);
});

test("generation guarantees at least 25 words for tested seeds", () => {
  for (const seed of ["alpha", "beta", "gamma", "delta"]) {
    const { wordCount } = generateBoard(seed);
    assert.ok(wordCount >= 25, `${seed} only has ${wordCount} words`);
  }
});

test("different seeds produce different boards", () => {
  const boards = ["seed-1", "seed-2", "seed-3"].map((s) => generateBoard(s).board.join(" "));
  assert.ok(new Set(boards).size > 1);
});

test("board shape and tile alphabet", () => {
  const { board } = generateBoard("shape-seed");
  assert.equal(board.length, 16);
  for (const t of board) assert.match(t, /^([a-z]|qu)$/);
});

test("letter distribution sanity: vowel share is plausible", () => {
  let vowels = 0;
  let total = 0;
  for (let i = 0; i < 60; i++) {
    for (const t of generateBoard(`dist-${i}`).board) {
      total++;
      if ("aeiou".includes(t)) vowels++;
    }
  }
  const share = vowels / total;
  assert.ok(share > 0.25 && share < 0.55, `vowel share ${share}`);
});

test("adjacency includes diagonals and rejects distance/self", () => {
  assert.deepEqual(neighbors(0).sort((a, b) => a - b), [1, 4, 5]);
  assert.equal(neighbors(5).length, 8);
  assert.equal(areAdjacent(0, 5), true);
  assert.equal(areAdjacent(0, 15), false);
  assert.equal(areAdjacent(3, 3), false);
});

test("path validation: reuse and jumps are rejected, Qu spells two letters", () => {
  assert.equal(isValidPath(FIXED, [0, 1, 2, 3]), true);
  assert.equal(pathWord(FIXED, [0, 1, 2, 3]), "queen");
  assert.equal(validatePath(FIXED, [0, 1, 0]).reason, "reused");
  assert.equal(validatePath(FIXED, [0, 15]).reason, "not-adjacent");
  assert.equal(validatePath(FIXED, []).valid, false);
  assert.equal(validatePath(FIXED, [99]).reason, "out-of-range");
  assert.deepEqual(tokenizeWord("queen"), ["qu", "e", "e", "n"]);
  assert.deepEqual(tokenizeWord("cat"), ["c", "a", "t"]);
});
