import { test } from "node:test";
import assert from "node:assert/strict";
import { WORDS, WORD_SET, isWord, hasPrefix } from "../src/dictionary.js";

test("dictionary has at least 1500 unique words", () => {
  assert.ok(WORDS.length >= 1500, `only ${WORDS.length} words`);
  assert.equal(WORD_SET.size, WORDS.length, "duplicate entries found");
});

test("every entry is 3-8 lowercase letters", () => {
  for (const w of WORDS) assert.match(w, /^[a-z]{3,8}$/, `bad entry: ${w}`);
});

test("lookup is case-insensitive and rejects non-words", () => {
  assert.equal(isWord("cat"), true);
  assert.equal(isWord("CAT"), true);
  assert.equal(isWord(" queen "), true);
  assert.equal(isWord("zzzz"), false);
  assert.equal(isWord("qxj"), false);
  assert.equal(isWord(""), false);
});

test("prefix set supports solver pruning", () => {
  assert.equal(hasPrefix("ca"), true);
  assert.equal(hasPrefix("qu"), true);
  assert.equal(hasPrefix("que"), true);
  assert.equal(hasPrefix("zzz"), false);
  assert.equal(hasPrefix(""), true);
});
