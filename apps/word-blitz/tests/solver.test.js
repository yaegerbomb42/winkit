import { test } from "node:test";
import assert from "node:assert/strict";
import { solveBoard, solveBoardWithPaths, findPathForWord } from "../src/solver.js";
import { isWord } from "../src/dictionary.js";
import { pathWord, validatePath } from "../src/grid.js";

const BOARD = ["c", "a", "t", "s", "r", "e", "a", "d",
  "b", "l", "o", "w", "p", "i", "n", "e"];

test("solver finds expected words on a fixed board", () => {
  const words = solveBoard(BOARD);
  for (const expected of ["cat", "cats", "car", "care", "read", "blow", "pine", "pin"]) {
    assert.ok(words.includes(expected), `missing ${expected}`);
  }
});

test("solver output is sorted, unique, and every word is real", () => {
  const words = solveBoard(BOARD);
  assert.deepEqual(words, [...words].sort());
  assert.equal(new Set(words).size, words.length);
  for (const w of words) assert.equal(isWord(w), true, `${w} not in dictionary`);
});

test("every solved word has a valid path spelling it", () => {
  const withPaths = solveBoardWithPaths(BOARD);
  assert.ok(withPaths.size > 20);
  for (const [word, path] of withPaths) {
    assert.equal(validatePath(BOARD, path).valid, true, `bad path for ${word}`);
    assert.equal(pathWord(BOARD, path), word);
  }
});

test("findPathForWord handles the Qu tile and absent words", () => {
  const board = ["qu", "e", "e", "n", "a", "t", "s", "r",
    "d", "o", "g", "l", "b", "i", "n", "p"];
  assert.deepEqual(findPathForWord(board, "QUEEN"), [0, 1, 2, 3]);
  assert.equal(findPathForWord(board, "zebra"), null);
  assert.deepEqual(findPathForWord(BOARD, "cats"), [0, 1, 2, 3]);
});
