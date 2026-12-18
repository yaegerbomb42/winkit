import { test } from "node:test";
import assert from "node:assert/strict";
import { createMatch, stepMatch } from "../src/engine.js";
import {
  packInput,
  unpackInput,
  encodeSnapshot,
  decodeSnapshot,
  interpolateSnapshots,
} from "../src/net.js";

test("input packing round-trips and clamps", () => {
  assert.deepEqual(unpackInput(packInput({ mx: 0.5, my: -0.25, dash: true })), {
    mx: 0.5,
    my: -0.25,
    dash: true,
  });
  const clamped = unpackInput(packInput({ mx: 9, my: -9 }));
  // Packing quantises to 0.71; unpacking re-normalises to the unit vector.
  assert.ok(Math.abs(clamped.mx - 1 / Math.SQRT2) < 0.01);
  assert.ok(Math.abs(clamped.my + 1 / Math.SQRT2) < 0.01);
  assert.equal(clamped.dash, false);
  assert.deepEqual(unpackInput(null), { mx: 0, my: 0, dash: false });
  assert.deepEqual(unpackInput({}), { mx: 0, my: 0, dash: false });
  assert.deepEqual(packInput(null), { x: 0, y: 0, d: 0 });
});

test("snapshot encode/decode round-trips the world", () => {
  const s = createMatch({
    seed: "net-test",
    players: [
      { id: "p1", name: "You" },
      { id: "p2", name: "BYTE", isBot: true },
    ],
  });
  s.phase = "playing";
  const p1 = s.players[0];
  p1.x = 123.456; p1.y = 234.567; p1.score = 7; p1.wins = 1; p1.dashCd = 42;
  const events = [{ type: "pickup", playerId: "p1", value: 1 }];

  const snap = encodeSnapshot(s, events);
  // Wire-safe: survives JSON (what socket.io actually sends).
  const wire = JSON.parse(JSON.stringify(snap));
  const decoded = decodeSnapshot(wire);

  assert.equal(decoded.phase, "playing");
  assert.equal(decoded.players.length, 2);
  const d1 = decoded.players[0];
  assert.equal(d1.id, "p1");
  assert.equal(d1.name, "You");
  assert.ok(Math.abs(d1.x - 123.5) < 0.15, `x quantised: ${d1.x}`);
  assert.ok(Math.abs(d1.y - 234.6) < 0.15);
  assert.equal(d1.score, 7);
  assert.equal(d1.wins, 1);
  assert.equal(d1.dashCd, 42);
  assert.equal(decoded.gems.length, s.gems.length);
  assert.equal(decoded.hazards.length, s.hazards.length);
  assert.deepEqual(decoded.events, events);

  // Golden flags survive.
  const g = decoded.gems.find((x) => x.golden);
  if (g) assert.ok(s.gems.some((x) => x.id === g.id && x.golden && x.value === 3));
});

test("decodeSnapshot rejects junk", () => {
  assert.equal(decodeSnapshot(null), null);
  assert.equal(decodeSnapshot({}), null);
  assert.equal(decodeSnapshot({ players: "nope" }), null);
});

test("encode without events omits the ev field", () => {
  const s = createMatch({ seed: "ev", players: [{ id: "p1", name: "A" }, { id: "p2", name: "B" }] });
  const snap = encodeSnapshot(s);
  assert.equal(snap.ev, undefined);
});

test("interpolation blends positions and snaps scores to the newest", () => {
  const base = createMatch({
    seed: "interp",
    players: [{ id: "p1", name: "A" }, { id: "p2", name: "B" }],
  });
  base.phase = "playing";
  const snapA = encodeSnapshot(base);
  base.players[0].x += 100;
  base.players[0].score = 5;
  base.tickGlobal += 3;
  const snapB = encodeSnapshot(base);

  const a = decodeSnapshot(snapA);
  const b = decodeSnapshot(snapB);
  const mid = interpolateSnapshots(a, b, 0.5);
  assert.ok(Math.abs(mid.players[0].x - (a.players[0].x + 50)) < 0.2);
  assert.equal(mid.players[0].score, 5);
  assert.equal(mid.tickGlobal, b.tickGlobal);

  assert.equal(interpolateSnapshots(a, b, 0).players[0].x, a.players[0].x + 0 === a.players[0].x ? a.players[0].x : 0);
  assert.equal(interpolateSnapshots(null, b, 0.5), b);
  assert.equal(interpolateSnapshots(a, null, 0.5), a);
});

test("host -> wire -> client simulation stays in sync with the authoritative state", () => {
  const host = createMatch({
    seed: "sync-test",
    players: [{ id: "p1", name: "You" }, { id: "p2", name: "BYTE", isBot: true }],
  });
  host.phase = "playing";
  let lastDecoded = null;
  for (let i = 0; i < 120; i++) {
    const evs = stepMatch(host, { p1: { mx: 0.8, my: 0.3, dash: i === 10 } });
    if (i % 3 === 0) {
      lastDecoded = decodeSnapshot(JSON.parse(JSON.stringify(encodeSnapshot(host, evs))));
    }
  }
  assert.ok(lastDecoded);
  // Re-snapshot after the final tick so we compare like-for-like.
  lastDecoded = decodeSnapshot(JSON.parse(JSON.stringify(encodeSnapshot(host))));
  const hp = host.players[0];
  const cp = lastDecoded.players[0];
  // Client view tracks the host exactly (within quantisation).
  assert.ok(Math.abs(cp.x - hp.x) < 1.5, `x host=${hp.x} client=${cp.x}`);
  assert.ok(Math.abs(cp.y - hp.y) < 1.5);
  assert.equal(cp.score, hp.score);
  assert.equal(cp.matchScore, hp.matchScore);
});
