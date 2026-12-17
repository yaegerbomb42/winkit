import test from "node:test";
import assert from "node:assert/strict";
import { createMatch, step, faceoff, aiInput, setRoster, PERIOD_MS } from "../src/sim.mjs";

test("kickoff holds the puck", () => {
  const m = createMatch();
  step(m, 100, {});
  assert.equal(m.puck.x, 500);
  assert.equal(m.phase, "kickoff");
});

test("home scores on the right goal mouth", () => {
  const m = createMatch();
  m.freeze = 0;
  m.phase = "play";
  m.puck.x = 990;
  m.puck.y = 280;
  m.puck.vx = 400;
  step(m, 40, {});
  assert.equal(m.score[0], 1);
  assert.equal(m.phase, "goal");
});

test("tied clock becomes overtime", () => {
  const m = createMatch();
  m.freeze = 0;
  m.phase = "play";
  m.clock = 10;
  step(m, 40, {});
  assert.equal(m.ot, true);
  assert.equal(m.phase, "kickoff");
});

test("regulation win skips overtime", () => {
  const m = createMatch();
  m.freeze = 0;
  m.phase = "play";
  m.score = [1, 0];
  m.clock = 10;
  step(m, 40, {});
  assert.equal(m.winner, 0);
  assert.equal(m.phase, "end");
});

test("rematch resets", () => {
  const m = createMatch();
  m.score = [3, 1];
  m.winner = 0;
  m.phase = "end";
  m.ot = true;
  m.clock = 0;
  const fresh = createMatch();
  assert.equal(fresh.clock, PERIOD_MS);
  assert.equal(fresh.score[0], 0);
  faceoff(fresh);
  assert.equal(fresh.puck.x, 500);
});

test("AI returns a unit-ish vector while playing", () => {
  const m = createMatch();
  setRoster(m, 2);
  m.freeze = 0;
  m.phase = "play";
  const v = aiInput(m, 1);
  assert.ok(Math.hypot(v.x, v.y) > 0.9);
});
