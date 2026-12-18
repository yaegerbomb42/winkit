import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createState, applyMove, legalMoves, isLegalMove, cellCount, orbCount, serializeState, deserializeState,
} from "../src/game.js";

const twoPlayers = () => [
  { name: "A", human: true },
  { name: "B", human: true },
];

test("placing on empty and own cell is legal; opponent cell is not", () => {
  const s = createState({ playerDefs: twoPlayers() });
  assert.ok(isLegalMove(s, "0,0"));
  const r1 = applyMove(s, "0,0");
  assert.equal(r1.ok, true);
  assert.equal(r1.state.cells["0,0"].owner, 0);
  assert.equal(r1.state.cells["0,0"].orbs, 1);
  // Now B's turn: cannot play on A's cell.
  assert.equal(isLegalMove(r1.state, "0,0"), false);
  assert.ok(!legalMoves(r1.state).includes("0,0"));
  // Illegal move is a no-op in state terms.
  const bad = applyMove(r1.state, "0,0");
  assert.equal(bad.ok, false);
});

test("single explosion: interior cell at capacity sends one orb to each neighbor and converts them", () => {
  // Center 0,0 capacity 6: give P0 five orbs, P0 plays there again.
  const s = createState({ playerDefs: twoPlayers(), initial: { "0,0": { owner: 0, orbs: 5 } } });
  s.players[0].moves = 1; // pretend already moved (irrelevant)
  const r = applyMove(s, "0,0");
  assert.equal(r.ok, true);
  assert.ok(r.explosions.length >= 1);
  assert.equal(r.explosions[0].key, "0,0");
  // Center emptied, all 6 neighbors now P0 with 1 orb each (unless they re-exploded).
  assert.equal(r.state.cells["0,0"].owner, -1);
  assert.equal(r.state.cells["0,0"].orbs, 0);
  for (const nk of r.state.cells["0,0"].neighbors) {
    assert.equal(r.state.cells[nk].owner, 0, nk);
    assert.ok(r.state.cells[nk].orbs >= 1, nk);
  }
});

test("corner capacity: corner cell explodes at 3 orbs (edge explodes sooner)", () => {
  const s = createState({ playerDefs: twoPlayers(), initial: { "4,0": { owner: 0, orbs: 2 } } });
  assert.equal(s.cells["4,0"].capacity, 3);
  const r = applyMove(s, "4,0");
  assert.ok(r.explosions.some((e) => e.key === "4,0"));
  assert.equal(r.state.cells["4,0"].orbs, 0);
  for (const nk of ["4,0"].flatMap((k) => s.cells[k].neighbors)) {
    assert.equal(r.state.cells[nk].owner, 0);
  }
  // Reached capacity-1 = 2 before exploding would NOT explode with just 2 total:
  const s2 = createState({ playerDefs: twoPlayers(), initial: { "4,0": { owner: 0, orbs: 1 } } });
  const r2 = applyMove(s2, "4,0");
  assert.equal(r2.state.cells["4,0"].orbs, 2);
  assert.equal(r2.explosions.length, 0);
});

test("multi cascade: chain flips a line of critical opponent cells", () => {
  // P0 has 5 at center; each neighbor belonging to P1 is at capacity-1, so explosion cascades.
  const initial = { "0,0": { owner: 0, orbs: 5 } };
  const center = createState({ playerDefs: twoPlayers() });
  for (const nk of center.cells["0,0"].neighbors) {
    initial[nk] = { owner: 1, orbs: center.cells[nk].capacity - 1 };
  }
  const s = createState({ playerDefs: twoPlayers(), initial });
  const before = cellCount(s, 1);
  assert.ok(before >= 6);
  const r = applyMove(s, "0,0");
  assert.ok(r.explosions.length >= 7, `expected cascade, got ${r.explosions.length}`);
  // Wave count recorded monotonically.
  for (let i = 1; i < r.explosions.length; i++) {
    assert.ok(r.explosions[i].wave > r.explosions[i - 1].wave);
  }
  assert.ok(cellCount(r.state, 0) > 6);
  // Steps snapshot count = place + explosions.
  assert.equal(r.steps.length, r.explosions.length + 1);
});

test("recordSteps:false yields identical final state and explosions, with no step snapshots", () => {
  const initial = { "0,0": { owner: 0, orbs: 5 } };
  const center = createState({ playerDefs: twoPlayers() });
  for (const nk of center.cells["0,0"].neighbors) {
    initial[nk] = { owner: 1, orbs: center.cells[nk].capacity - 1 };
  }
  const s = createState({ playerDefs: twoPlayers(), initial });
  const recorded = applyMove(s, "0,0");
  const fast = applyMove(s, "0,0", { recordSteps: false });
  assert.equal(fast.ok, true);
  assert.deepEqual(fast.steps, []);
  assert.deepEqual(fast.explosions, recorded.explosions);
  assert.deepEqual(
    Object.values(fast.state.cells).map((c) => [c.key, c.owner, c.orbs]),
    Object.values(recorded.state.cells).map((c) => [c.key, c.owner, c.orbs]),
  );
  assert.equal(fast.state.current, recorded.state.current);
  assert.equal(fast.state.status, recorded.state.status);
  // Input state is not mutated by either path.
  assert.equal(s.cells["0,0"].orbs, 5);
});

test("elimination/win: after everyone moved, player with no cells loses", () => {
  // B has a single corner cell one orb from flipping; A explodes center chain over it eventually.
  // Direct construction: everyone moved, B has cells, A move flips B's last cell.
  const initial = {
    "0,0": { owner: 0, orbs: 5 }, // A critical
    "1,0": { owner: 1, orbs: 5 }, // B neighbour at cap-1 (cap6) -> flips to A, then explodes onward
  };
  const s = createState({ playerDefs: twoPlayers(), initial });
  s.players[0].moves = 1;
  s.players[1].moves = 1;
  const r = applyMove(s, "0,0");
  // B started with 1 cell; after cascade B may still get orbs sent outward (to ring-2 cells -> B cells).
  // This specific line sends orbs to B's former neighbours as A, so B should be at 0.
  assert.equal(cellCount(r.state, 1), 0, JSON.stringify(r.explosions));
  assert.equal(r.state.status, "finished");
  assert.equal(r.state.winner, 0);
});

test("no elimination before everyone has moved", () => {
  const initial = {
    "0,0": { owner: 0, orbs: 5 },
    "1,0": { owner: 1, orbs: 5 },
  };
  const s = createState({ playerDefs: twoPlayers(), initial });
  s.players[0].moves = 0;
  s.players[1].moves = 0;
  const r = applyMove(s, "0,0");
  if (cellCount(r.state, 1) === 0) {
    assert.notEqual(r.state.status, "finished");
    assert.equal(r.state.players[1].alive, true);
  }
});

test("turn advances and skips eliminated players", () => {
  const s = createState({ playerDefs: [{ name: "A" }, { name: "B" }, { name: "C" }] });
  const r = applyMove(s, "0,0");
  assert.equal(r.state.current, 1);
  const r2 = applyMove(r.state, "0,1");
  assert.equal(r2.state.current, 2);
  const r3 = applyMove(r2.state, "0,-1");
  assert.equal(r3.state.current, 0);
});

test("serialization round trip preserves cells, players, turn", () => {
  let s = createState({ playerDefs: twoPlayers(), initial: { "0,0": { owner: 0, orbs: 3 }, "2,-1": { owner: 1, orbs: 2 } } });
  s.current = 1;
  const back = deserializeState(JSON.parse(JSON.stringify(serializeState(s))));
  assert.equal(back.cells["0,0"].owner, 0);
  assert.equal(back.cells["0,0"].orbs, 3);
  assert.equal(back.cells["2,-1"].owner, 1);
  assert.equal(back.current, 1);
  assert.equal(back.players.length, 2);
  assert.equal(orbCount(back, 0), 3);
});

test("long random self-play game terminates with a winner (cascade guard)", () => {
  let s = createState({ playerDefs: twoPlayers() });
  let seed = 42;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  let guard = 0;
  while (s.status !== "finished" && guard++ < 500) {
    const moves = legalMoves(s);
    assert.ok(moves.length > 0, "playing state must have a legal move");
    const pick = moves[Math.floor(rnd() * moves.length)];
    const r = applyMove(s, pick);
    assert.equal(r.ok, true);
    assert.ok(r.explosions.length <= 10000);
    s = r.state;
  }
  assert.equal(s.status, "finished", `game should finish within 500 moves (guard=${guard})`);
  assert.ok(s.winner === 0 || s.winner === 1);
});
