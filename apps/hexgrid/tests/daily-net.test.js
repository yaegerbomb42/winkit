import { test } from "node:test";
import assert from "node:assert/strict";
import { generateDaily, dailySeed, localDateString, updateStreak, dailyScore, dailyOutcome, fnv1a } from "../src/daily.js";
import { createState } from "../src/game.js";
import { buildSnapshot, parseSnapshot, validateIncomingMove, parseRoomCode, slotForPlayerId, playerDefsFromRoom } from "../src/net.js";

test("daily seed is deterministic and date-sensitive", () => {
  assert.equal(dailySeed("2026-12-16"), dailySeed("2026-12-16"));
  assert.notEqual(dailySeed("2026-12-16"), dailySeed("2026-12-17"));
  assert.equal(typeof fnv1a("x"), "number");
});

test("daily puzzle generation is deterministic for same date", () => {
  const a = generateDaily("2026-12-16");
  const b = generateDaily("2026-12-16");
  assert.deepEqual(a.initial, b.initial);
  assert.equal(a.seed, b.seed);
  assert.equal(a.moveLimit, b.moveLimit);
  const c = generateDaily("2027-01-01");
  assert.notDeepEqual(c.initial, a.initial);
});

test("daily puzzle has both players on board, safe orb counts, sane move limit", () => {
  for (const date of ["2026-12-16", "2026-01-01", "2027-06-30", localDateString(new Date(2026, 11, 16))]) {
    const p = generateDaily(date);
    assert.equal(p.date, date);
    assert.ok(p.moveLimit >= 8 && p.moveLimit <= 16);
    const s = createState({ playerDefs: p.playerDefs, initial: p.initial, moveLimit: p.moveLimit, kind: "daily" });
    const owners = new Set(Object.values(s.cells).filter((c) => c.owner >= 0).map((c) => c.owner));
    assert.deepEqual([...owners].sort(), [0, 1], date);
    for (const cell of Object.values(s.cells)) {
      if (cell.owner >= 0) {
        assert.ok(cell.orbs >= 1 && cell.orbs < cell.capacity, `${date} ${cell.key} orbs=${cell.orbs} cap=${cell.capacity}`);
      }
    }
    // At least one critical cell per side (cap-1), making chains available.
    for (const owner of [0, 1]) {
      const critical = Object.values(s.cells).some((c) => c.owner === owner && c.orbs === c.capacity - 1);
      assert.ok(critical, `${date} owner ${owner} should have a critical cell`);
    }
  }
});

test("localDateString formats YYYY-MM-DD in local time", () => {
  assert.equal(localDateString(new Date(2026, 0, 5)), "2026-01-05");
  assert.equal(localDateString(new Date(2026, 11, 31)), "2026-12-31");
});

test("streak: consecutive wins increment, gap resets to 1, loss resets to 0, same-day no double count", () => {
  let st = updateStreak(null, "2026-12-14", true);
  assert.deepEqual(st, { streak: 1, best: 1, lastDate: "2026-12-14" });
  st = updateStreak(st, "2026-12-15", true);
  assert.equal(st.streak, 2);
  st = updateStreak(st, "2026-12-15", true); // same day replay
  assert.equal(st.streak, 2);
  st = updateStreak(st, "2026-12-17", true); // gap day 16th missed
  assert.equal(st.streak, 1);
  assert.equal(st.best, 2);
  st = updateStreak(st, "2026-12-18", false);
  assert.equal(st.streak, 0);
  assert.equal(st.best, 2);
});

test("daily score rewards remaining moves on a win", () => {
  const fast = dailyScore({ won: true, movesUsed: 3, moveLimit: 12, myCells: 40, oppCells: 0, myOrbs: 50, oppOrbs: 0 });
  const slow = dailyScore({ won: true, movesUsed: 11, moveLimit: 12, myCells: 40, oppCells: 0, myOrbs: 50, oppOrbs: 0 });
  assert.ok(fast > slow);
  assert.ok(fast >= 100);
});

test("daily outcome: territory lead at the limit wins, tie loses, elimination decides immediately", () => {
  // Move limit reached, game not finished: more hexes wins.
  assert.equal(dailyOutcome({ status: "playing", winner: null, myCells: 20, oppCells: 17 }), true);
  assert.equal(dailyOutcome({ status: "playing", winner: null, myCells: 17, oppCells: 20 }), false);
  assert.equal(dailyOutcome({ status: "playing", winner: null, myCells: 18, oppCells: 18 }), false);
  // Elimination before the limit overrides territory.
  assert.equal(dailyOutcome({ status: "finished", winner: 0, myCells: 5, oppCells: 0 }), true);
  assert.equal(dailyOutcome({ status: "finished", winner: 1, myCells: 0, oppCells: 5 }), false);
});

test("net snapshot round trip", () => {
  const s = createState({ playerDefs: [{ name: "A" }, { name: "B" }], initial: { "0,0": { owner: 0, orbs: 2 } } });
  const snap = buildSnapshot(s, { lastMove: { q: 0, r: 0 } });
  const parsed = parseSnapshot(snap);
  assert.ok(parsed);
  assert.equal(parsed.state.cells["0,0"].owner, 0);
  assert.equal(parsed.state.cells["0,0"].orbs, 2);
  assert.deepEqual(parsed.lastMove, { q: 0, r: 0 });
  assert.equal(parseSnapshot({ nope: 1 }), null);
  assert.equal(parseSnapshot(null), null);
});

test("validateIncomingMove enforces turn and ownership", () => {
  const s = createState({ playerDefs: [{ name: "A" }, { name: "B" }], initial: { "0,0": { owner: 1, orbs: 1 } } });
  assert.equal(validateIncomingMove(s, { q: 1, r: 0, playerIndex: 0 }), "1,0");
  assert.equal(validateIncomingMove(s, { q: 1, r: 0, playerIndex: 1 }), null); // wrong turn
  assert.equal(validateIncomingMove(s, { q: 0, r: 0, playerIndex: 0 }), null); // opponent cell
  assert.equal(validateIncomingMove(s, { q: 99, r: 99, playerIndex: 0 }), null);
  assert.equal(validateIncomingMove(s, null), null);
});

test("room code parsing and slot mapping", () => {
  assert.equal(parseRoomCode("?room=abcd"), "ABCD");
  assert.equal(parseRoomCode("?x=1"), null);
  assert.equal(parseRoomCode(""), null);
  const room = { players: [{ id: "p1", name: "A" }, { id: "p2", name: "B" }] };
  assert.equal(slotForPlayerId(room, "p2"), 1);
  assert.equal(slotForPlayerId(room, "nope"), -1);
  const defs = playerDefsFromRoom(room);
  assert.equal(defs.length, 2);
  assert.equal(defs[1].mpId, "p2");
});
