import { test } from "node:test";
import assert from "node:assert/strict";
import {
  guessPoints, drawerPoints, sortedScores, winnerOf, addPoints,
  GUESS_BASE_POINTS, GUESS_TIME_BONUS, DRAWER_POINTS_PER_GUESS,
} from "../src/scoring.js";

test("guessPoints: instant guess earns base + full bonus", () => {
  assert.equal(guessPoints(0, 80), GUESS_BASE_POINTS + GUESS_TIME_BONUS);
  assert.equal(guessPoints(0, 80), 500);
});

test("guessPoints: decays to the base at the time limit and never below", () => {
  assert.equal(guessPoints(80, 80), GUESS_BASE_POINTS);
  assert.equal(guessPoints(1000, 80), GUESS_BASE_POINTS);
  assert.equal(guessPoints(40, 80), 300);
});

test("guessPoints: monotonically non-increasing over time", () => {
  let prev = Infinity;
  for (let t = 0; t <= 80; t += 5) {
    const p = guessPoints(t, 80);
    assert.ok(p <= prev, `t=${t} gave ${p} after ${prev}`);
    prev = p;
  }
});

test("drawerPoints pays per correct guesser", () => {
  assert.equal(drawerPoints(0), 0);
  assert.equal(drawerPoints(1), DRAWER_POINTS_PER_GUESS);
  assert.equal(drawerPoints(3), 3 * DRAWER_POINTS_PER_GUESS);
});

test("sortedScores sorts desc with name tie-break and does not mutate input", () => {
  const entries = [
    { id: "b", name: "Bo", score: 100 },
    { id: "a", name: "Al", score: 300 },
    { id: "c", name: "Cy", score: 100 },
  ];
  const sorted = sortedScores(entries);
  assert.deepEqual(sorted.map((e) => e.id), ["a", "b", "c"]);
  assert.deepEqual(entries.map((e) => e.id), ["b", "a", "c"]);
});

test("winnerOf and addPoints", () => {
  const entries = [
    { id: "a", name: "Al", score: 10 },
    { id: "b", name: "Bo", score: 20 },
  ];
  assert.equal(winnerOf(entries).id, "b");
  assert.equal(winnerOf([]), null);
  addPoints(entries, "a", 25);
  assert.equal(entries[0].score, 35);
  assert.equal(addPoints(entries, "nope", 5), null);
});
