import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeGuess, singularizeToken, canonicalForm, levenshtein, checkGuess, containsWord,
} from "../src/guess.js";

test("normalizeGuess folds accents, case and punctuation", () => {
  assert.equal(normalizeGuess("  Café!  "), "cafe");
  assert.equal(normalizeGuess("ICE-CREAM"), "ice cream");
  assert.equal(normalizeGuess("it's a cat."), "its a cat");
  assert.equal(normalizeGuess(""), "");
  assert.equal(normalizeGuess(null), "");
});

test("singularizeToken handles common plurals", () => {
  assert.equal(singularizeToken("cats"), "cat");
  assert.equal(singularizeToken("babies"), "baby");
  assert.equal(singularizeToken("boxes"), "box");
  assert.equal(singularizeToken("peaches"), "peach");
  assert.equal(singularizeToken("buses"), "bus");
  assert.equal(singularizeToken("glass"), "glass");
  assert.equal(singularizeToken("cat"), "cat");
});

test("canonicalForm singularizes every token", () => {
  assert.equal(canonicalForm("Hot Dogs!"), "hot dog");
  assert.equal(canonicalForm("bananas"), "banana");
});

test("levenshtein computes edit distance", () => {
  assert.equal(levenshtein("", ""), 0);
  assert.equal(levenshtein("cat", "cat"), 0);
  assert.equal(levenshtein("cat", "bat"), 1);
  assert.equal(levenshtein("cat", "cats"), 1);
  assert.equal(levenshtein("kitten", "sitting"), 3);
  assert.equal(levenshtein("", "abc"), 3);
});

test("checkGuess: exact (messy) guesses are correct", () => {
  assert.deepEqual(checkGuess("banana", "banana"), { correct: true, close: false });
  assert.equal(checkGuess("  BANANA!! ", "banana").correct, true);
  assert.equal(checkGuess("café", "cafe").correct, true);
  assert.equal(checkGuess("ice-cream", "ice cream").correct, true);
});

test("checkGuess: simple plurals are correct, not merely close", () => {
  assert.equal(checkGuess("bananas", "banana").correct, true);
  assert.equal(checkGuess("dogs", "dog").correct, true);
  assert.equal(checkGuess("babies", "baby").correct, true);
});

test("checkGuess: distance-1 guesses are close, farther guesses are wrong", () => {
  assert.deepEqual(checkGuess("banena", "banana"), { correct: false, close: true });
  assert.deepEqual(checkGuess("banan", "banana"), { correct: false, close: true });
  assert.deepEqual(checkGuess("apple", "banana"), { correct: false, close: false });
  assert.deepEqual(checkGuess("", "banana"), { correct: false, close: false });
});

test("containsWord detects the word as a whole phrase only", () => {
  assert.equal(containsWord("it is a banana split", "banana"), true);
  assert.equal(containsWord("BANANAS!", "banana"), true);
  assert.equal(containsWord("bandana", "banana"), false);
  assert.equal(containsWord("nice drawing", "banana"), false);
});
