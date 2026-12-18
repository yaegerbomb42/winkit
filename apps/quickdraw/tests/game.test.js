import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createGame, startGame, chooseWord, tick, submitGuess, endRound, nextRound,
  hintRevealCount, hintPattern, publicSnapshot, HINT_FRACTIONS,
} from "../src/game.js";

const PLAYERS = [
  { id: "p1", name: "Ada" },
  { id: "p2", name: "Bo" },
  { id: "p3", name: "Cy" },
];

/** Deterministic rng that cycles through varied values (distinct word picks). */
function cycleRng() {
  const seq = [0.13, 0.37, 0.61, 0.83, 0.29, 0.71, 0.05, 0.53];
  let i = 0;
  return () => seq[i++ % seq.length];
}

/** Start a 3-player game, force known choices, drawer picks `word`. */
function drawingGame(word = "banana", { roundTimeSec = 80 } = {}) {
  const state = createGame({ players: PLAYERS, roundTimeSec });
  assert.equal(startGame(state, cycleRng()).ok, true);
  state.wordChoices = [word, "apple", "cat"];
  assert.equal(chooseWord(state, state.drawerId, word).ok, true);
  return state;
}

const scoreOf = (state, id) => state.players.find((p) => p.id === id).score;

test("startGame needs at least 2 players and enters choosing", () => {
  const solo = createGame({ players: [{ id: "x", name: "X" }] });
  assert.equal(startGame(solo).ok, false);
  const state = createGame({ players: PLAYERS });
  assert.equal(state.phase, "lobby");
  assert.equal(startGame(state, cycleRng()).ok, true);
  assert.equal(state.phase, "choosing");
  assert.equal(state.drawerId, "p1");
  assert.equal(state.wordChoices.length, 3);
  assert.equal(new Set(state.wordChoices).size, 3);
  assert.equal(state.word, null);
});

test("chooseWord only accepts the drawer picking an offered word", () => {
  const state = createGame({ players: PLAYERS });
  startGame(state, cycleRng());
  const [w] = state.wordChoices;
  assert.equal(chooseWord(state, "p2", w).ok, false); // not the drawer
  assert.equal(chooseWord(state, "p1", "not-a-choice-xyz").ok, false);
  assert.equal(state.phase, "choosing");
  const res = chooseWord(state, "p1", w);
  assert.equal(res.ok, true);
  assert.equal(state.phase, "drawing");
  assert.equal(state.word, w);
  assert.equal(state.timeLeftSec, state.roundTimeSec);
});

test("timer end finishes the round with reason time", () => {
  const state = drawingGame("banana", { roundTimeSec: 80 });
  tick(state, 79);
  assert.equal(state.phase, "drawing");
  const events = tick(state, 2);
  assert.equal(state.phase, "roundEnd");
  assert.equal(state.roundEndReason, "time");
  assert.ok(events.some((e) => e.type === "roundEnd"));
  // Guesses after the round are just chat.
  assert.equal(submitGuess(state, "p2", "banana").result, "chat");
});

test("correct guess scores the guesser and the drawer; time decays points", () => {
  const fast = drawingGame("banana");
  const r1 = submitGuess(fast, "p2", "banana");
  assert.equal(r1.result, "correct");
  assert.equal(r1.points, 500); // instant
  assert.equal(scoreOf(fast, "p2"), 500);
  assert.equal(scoreOf(fast, "p1"), 150); // drawer earns per correct guesser

  const slow = drawingGame("banana");
  tick(slow, 40);
  const r2 = submitGuess(slow, "p2", "banana");
  assert.equal(r2.points, 300); // halfway through 80s
});

test("close guesses earn nothing but are flagged; already-guessed is a no-op", () => {
  const state = drawingGame("banana");
  assert.equal(submitGuess(state, "p2", "banena").result, "close");
  assert.equal(scoreOf(state, "p2"), 0);
  assert.equal(submitGuess(state, "p2", "bananas").result, "correct"); // plural tolerance
  assert.equal(submitGuess(state, "p2", "banana").result, "already");
  assert.equal(scoreOf(state, "p2"), 500); // not double-counted
});

test("drawer chat containing the word is blocked, other drawer chat passes", () => {
  const state = drawingGame("banana");
  assert.equal(submitGuess(state, state.drawerId, "it is a banana!").result, "blocked");
  assert.equal(submitGuess(state, state.drawerId, "good luck all").result, "chat");
});

test("non-player (late spectator) guesses are treated as chat, never scored", () => {
  const state = drawingGame("banana");
  assert.equal(submitGuess(state, "spectator", "banana").result, "chat");
  assert.equal(scoreOf(state, state.drawerId), 0);
});

test("round ends early when every guesser has guessed", () => {
  const state = drawingGame("banana");
  submitGuess(state, "p2", "banana");
  assert.equal(state.phase, "drawing");
  const r = submitGuess(state, "p3", "banana");
  assert.equal(r.roundEnded, true);
  assert.equal(state.phase, "roundEnd");
  assert.equal(state.roundEndReason, "all-guessed");
});

test("hints reveal at 25/50/75% and never reveal the whole word", () => {
  const state = drawingGame("banana", { roundTimeSec: 80 });
  assert.equal(state.hintCount, 0);
  tick(state, 19);
  assert.equal(state.hintCount, 0);
  tick(state, 1); // 20s = 25%
  assert.equal(state.hintCount, 1);
  tick(state, 20); // 40s = 50%
  assert.equal(state.hintCount, 2);
  tick(state, 20); // 60s = 75%
  assert.equal(state.hintCount, 3);
  for (const f of HINT_FRACTIONS) assert.ok(f > 0 && f < 1);
  // Even long past the end, reveal count stays below the letter count.
  assert.ok(hintRevealCount("ox", 10000, 80) < 2);
  assert.equal(hintRevealCount("banana", 0, 80), 0);
});

test("hintPattern hides letters, reveals vowels first, keeps spaces", () => {
  assert.equal(hintPattern("banana", 0), "______");
  assert.equal(hintPattern("banana", 1), "_a____");
  assert.equal(hintPattern("ice cream", 0), "___ _____");
  assert.equal(hintPattern("cat", 1), "_a_");
});

test("drawer rotation advances each round and the game ends after the last", () => {
  const state = createGame({ players: PLAYERS, roundsPerPlayer: 1 });
  startGame(state, cycleRng());
  assert.equal(state.totalRounds, 3);
  const drawers = [];
  for (let r = 0; r < 3; r++) {
    assert.equal(state.phase, "choosing");
    drawers.push(state.drawerId);
    chooseWord(state, state.drawerId, state.wordChoices[0]);
    tick(state, 1000); // run out the clock
    assert.equal(state.phase, "roundEnd");
    const nxt = nextRound(state, cycleRng());
    if (r < 2) assert.equal(nxt.gameEnd, false);
  }
  assert.deepEqual(drawers, ["p1", "p2", "p3"]);
  assert.equal(state.phase, "gameEnd");
});

test("roundsPerPlayer multiplies total rounds", () => {
  const state = createGame({ players: PLAYERS, roundsPerPlayer: 2 });
  startGame(state, cycleRng());
  assert.equal(state.totalRounds, 6);
});

test("publicSnapshot never leaks the word to guessers, reveals it when ended", () => {
  const state = drawingGame("banana");
  const guesserView = publicSnapshot(state, { forDrawer: false });
  assert.ok(!JSON.stringify(guesserView).includes("banana"));
  assert.equal(guesserView.word, undefined);
  assert.equal(guesserView.hintPattern, "______");
  assert.equal(guesserView.wordLength, 6);

  const drawerView = publicSnapshot(state, { forDrawer: true });
  assert.equal(drawerView.word, "banana");

  tick(state, 1000);
  const endedView = publicSnapshot(state, { forDrawer: false });
  assert.equal(endedView.word, "banana");
  assert.equal(endedView.hintPattern, "banana");
});

test("word choices are only exposed to the drawer while choosing", () => {
  const state = createGame({ players: PLAYERS });
  startGame(state, cycleRng());
  assert.equal(publicSnapshot(state, { forDrawer: true }).wordChoices.length, 3);
  assert.equal(publicSnapshot(state, { forDrawer: false }).wordChoices, undefined);
  chooseWord(state, state.drawerId, state.wordChoices[0]);
  assert.equal(publicSnapshot(state, { forDrawer: true }).wordChoices, undefined);
});
