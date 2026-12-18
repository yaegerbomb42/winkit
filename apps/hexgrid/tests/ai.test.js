import { test } from "node:test";
import assert from "node:assert/strict";
import { createState, applyMove, legalMoves, isLegalMove } from "../src/game.js";
import { chooseMove, evaluate } from "../src/ai.js";

const twoP = () => [{ name: "A", human: true }, { name: "B", human: true, ai: true }];

function seededRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (Math.imul(a, 1664525) + 1013904223) >>> 0;
    return a / 4294967296;
  };
}

test("AI never picks an illegal move (all difficulties, several boards)", () => {
  const rng = seededRng(7);
  for (const diff of ["easy", "medium", "hard"]) {
    let s = createState({ playerDefs: twoP() });
    // Play a few moves first to get a non-trivial board.
    for (let i = 0; i < 6; i++) {
      const moves = legalMoves(s);
      s = applyMove(s, moves[Math.floor(rng() * moves.length)]).state;
      if (s.status === "finished") break;
    }
    if (s.status === "finished") continue;
    const pick = chooseMove(s, diff, rng);
    assert.ok(pick, `${diff} returned a move`);
    assert.ok(isLegalMove(s, pick), `${diff} pick ${pick} must be legal (current=${s.current})`);
  }
});

test("AI picks a winning move when one exists (medium and hard)", () => {
  // Board: A (to move) has centre at cap-1; B's only cell is a neighbour at cap-1.
  // Exploding centre flips it, then chain eliminates B.
  const make = () => {
    const s = createState({
      playerDefs: twoP(),
      initial: {
        "0,0": { owner: 0, orbs: 5 },
        "1,0": { owner: 1, orbs: 5 },
      },
    });
    s.players[0].moves = 1;
    s.players[1].moves = 1;
    s.current = 0;
    return s;
  };
  for (const diff of ["medium", "hard"]) {
    const s = make();
    // Sanity: 0,0 is indeed winning.
    const testR = applyMove(s, "0,0");
    assert.equal(testR.state.status, "finished");
    assert.equal(testR.state.winner, 0);
    const pick = chooseMove(make(), diff, seededRng(99));
    assert.equal(pick, "0,0", `${diff} must take the winning move, got ${pick}`);
  }
});

test("evaluate favours a finished win and material advantage", () => {
  const s = createState({ playerDefs: twoP(), initial: { "0,0": { owner: 0, orbs: 3 }, "2,0": { owner: 1, orbs: 1 } } });
  assert.ok(evaluate(s, 0) > evaluate(s, 1));
  const won = createState({ playerDefs: twoP() });
  won.status = "finished"; won.winner = 0;
  assert.ok(evaluate(won, 0) > 50000);
  assert.ok(evaluate(won, 1) < -50000);
});

test("medium AI turn is fast (regression: reply guard used to simulate ~2000 moves, ~1s/turn)", () => {
  // Generous bound: the old guard took ~900ms for ONE medium move on an
  // empty board; 20 moves must now finish well inside 3s even on slow CI.
  const rng = seededRng(2026);
  const start = performance.now();
  for (let i = 0; i < 20; i++) {
    const s = createState({ playerDefs: twoP() });
    const pick = chooseMove(s, "medium", rng);
    assert.ok(isLegalMove(s, pick));
  }
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 3000, `20 medium moves took ${Math.round(elapsed)}ms`);
});

test("easy AI returns a legal move and is seeded-reproducible-ish (always legal over trials)", () => {
  const rng = seededRng(123);
  for (let trial = 0; trial < 10; trial++) {
    const s = createState({ playerDefs: twoP() });
    const pick = chooseMove(s, "easy", rng);
    assert.ok(isLegalMove(s, pick));
  }
});
