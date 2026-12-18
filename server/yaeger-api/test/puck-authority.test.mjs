/* Unit tests for the server-authoritative PuckOff match state. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createPuckAuthority, PUCK_LIMITS } from "../puck-authority.mjs";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function authority(overrides = {}) {
  let clock = 1_000;
  const events = [];
  const auth = createPuckAuthority({
    now: () => clock,
    limits: { ...PUCK_LIMITS, respawnMs: 25, hitCooldownMs: 100, knockoutCooldownMs: 200, ...overrides },
    onEvent: (event) => events.push(event),
  });
  return { auth, events, advance: (ms) => { clock += ms; }, now: () => clock };
}

describe("puck authority", () => {
  it("registers players with full health and forgets them on leave", () => {
    const { auth } = authority();
    assert.deepEqual(auth.join("ABCD", "a"), { hp: 100, scores: {} });
    assert.equal(auth.snapshot("ABCD").hp.a, 100);
    auth.join("ABCD", "b");
    auth.leave("ABCD", "a");
    const snap = auth.snapshot("ABCD");
    assert.equal(snap.hp.a, undefined);
    assert.equal(snap.hp.b, 100);
    auth.leave("ABCD", "b");
    assert.equal(auth.rooms.has("ABCD"), false);
  });

  it("caps damage per hit, rate limits attackers and scores knockouts", async () => {
    const { auth, events, advance } = authority();
    auth.join("ABCD", "a");
    auth.join("ABCD", "b");

    const first = auth.damage("ABCD", "a", "b", 9_999);
    assert.equal(first.ok, true);
    assert.equal(first.applied, PUCK_LIMITS.maxDamagePerHit);
    assert.equal(first.hp, 75);
    assert.equal(auth.damage("ABCD", "a", "b", 10).reason, "cooldown");

    advance(150);
    auth.damage("ABCD", "a", "b", 25); // hp 50
    advance(150);
    auth.damage("ABCD", "a", "b", 25); // hp 25
    advance(150);
    const final = auth.damage("ABCD", "a", "b", 25);
    assert.equal(final.hp, 0);
    assert.equal(final.knockedOut, true);
    assert.deepEqual(final.scores, { a: 1 });
    assert.equal(auth.damage("ABCD", "b", "a", 5).reason, "attacker_down");
    assert.equal(auth.damage("ABCD", "a", "b", 5).reason, "target_down");

    assert.equal(events.filter((e) => e.type === "knockout").length, 1);
    await delay(40);
    assert.equal(events.filter((e) => e.type === "respawn").length, 1);
    assert.equal(auth.snapshot("ABCD").hp.b, 100);
  });

  it("rejects self-damage, unknown targets and dead attackers", () => {
    const { auth } = authority();
    auth.join("ABCD", "a");
    auth.join("ABCD", "b");
    assert.equal(auth.damage("ABCD", "a", "a", 10).reason, "bad_target");
    assert.equal(auth.damage("ABCD", "a", "ghost", 10).reason, "bad_target");
    assert.equal(auth.damage("ABCD", "ghost", "b", 10).reason, "bad_target");
    assert.equal(auth.damage("ABCD", "a", "b", 0).reason, "bad_damage");
  });

  it("bounds the arena, rejects teleports and accepts normal movement", () => {
    const { auth, advance } = authority();
    auth.join("ABCD", "a");
    const first = auth.move("ABCD", "a", [2, 1, 0]);
    assert.equal(first.ok, true);
    assert.deepEqual(first.position, { x: 2, y: 1, z: 0 });

    advance(16);
    const normal = auth.move("ABCD", "a", [2.2, 1, 0]);
    assert.equal(normal.ok, true);

    const teleport = auth.move("ABCD", "a", [12, 7, 10]);
    assert.equal(teleport.ok, false);
    assert.equal(teleport.reason, "too_fast");
    assert.deepEqual(teleport.position, { x: 2.2, y: 1, z: 0 });

    advance(5_000);
    const outside = auth.move("ABCD", "a", [9_999, -999, -9_999]);
    assert.equal(outside.ok, false);
    assert.equal(outside.reason, "out_of_bounds");
    assert.deepEqual(outside.position, { x: 2.2, y: 1, z: 0 });

    const clamped = auth.move("ABCD", "a", [14.5, 8.5, -12.5]);
    assert.equal(clamped.ok, true);
    assert.deepEqual(clamped.position, { x: 14, y: 8, z: -12 });
    assert.equal(clamped.clamped, true);
  });

  it("scopes environmental knockouts to room members with a cooldown", () => {
    const { auth, events } = authority();
    auth.join("ABCD", "a");
    auth.join("ABCD", "b");
    assert.equal(auth.environmentalKnockout("ABCD", "ghost", "a").ok, false);
    const ringOut = auth.environmentalKnockout("ABCD", "a", "b");
    assert.equal(ringOut.ok, true);
    assert.deepEqual(ringOut.scores, { b: 1 });
    assert.equal(auth.environmentalKnockout("ABCD", "a", "b").reason, "already_down");
    assert.equal(events.at(-1).type, "knockout");
  });

  it("resets a room for a rematch and computes a winner from server scores", () => {
    const { auth, advance } = authority();
    auth.join("ABCD", "a");
    auth.join("ABCD", "b");
    for (let i = 0; i < 4; i++) {
      advance(200);
      auth.damage("ABCD", "a", "b", 100);
    }
    assert.equal(auth.winner("ABCD"), "a");
    assert.equal(auth.reset("ABCD", ["a", "b"]), true);
    assert.deepEqual(auth.scores("ABCD"), {});
    assert.deepEqual(auth.snapshot("ABCD").hp, { a: 100, b: 100 });
    assert.equal(auth.winner("ABCD"), "");
  });
});
