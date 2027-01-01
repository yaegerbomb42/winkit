import { beforeAll, describe, expect, it } from "vitest";
import { RULES, TIME_CHOICES, WorldPhysics, defaultSettings, initPhysics, sanitizeSettings } from "@winkit/shared";
import { Match } from "../../server/src/game/match";
import { lobbyLineup, onStage } from "../../client/src/render/lobby";
import type { PlayerRow } from "../../client/src/net";
import { arena } from "./helpers";

let phys: WorldPhysics;
beforeAll(async () => { await initPhysics(); phys = new WorldPhysics(arena()); });

function room(n = 2, isPrivate = true) {
  const m = new Match({ isPrivate, seed: 3 }, phys, { send: () => {} });
  for (let i = 1; i <= n; i++) m.join(i, `P${i}`);
  return m;
}

describe("settings", () => {
  it("accepts only listed time limits, and leaves the original alone", () => {
    const start = defaultSettings(); expect(start).toEqual({ timeLimit: RULES.timeLimit }); expect(TIME_CHOICES).toContain(RULES.timeLimit);
    for (const timeLimit of TIME_CHOICES) expect(sanitizeSettings(start, { timeLimit })).toEqual({ timeLimit });
    for (const bad of [null, [], "br", { timeLimit: 91 }, { timeLimit: "480" }, { timeLimit: 480.5 }]) expect(sanitizeSettings(start, bad)).toBeNull();
    expect(start).toEqual(defaultSettings());
  });
  it("refuses guests, public rooms, illegal values and matches under way", () => {
    const m = room(), other = TIME_CHOICES.find((t) => t !== RULES.timeLimit)!;
    expect(m.applySettings(2, { timeLimit: other })).toBe(false); expect(m.applySettings(1, { timeLimit: 7 })).toBe(false); expect(m.settings).toEqual(defaultSettings());
    expect(room(2, false).applySettings(1, { timeLimit: other })).toBe(false);
    m.requestStart(1); expect(m.phase).toBe("countdown"); expect(m.applySettings(1, { timeLimit: other })).toBe(false);
  });
  it("the chosen time limit runs once the match is live", () => {
    const m = room(), timeLimit = TIME_CHOICES.find((t) => t !== RULES.timeLimit)!; expect(m.applySettings(1, { timeLimit })).toBe(true);
    m.requestStart(1); for (let i = 0; i < 60 * RULES.countdown + 2; i++) m.tick();
    expect(m.phase).toBe("live"); expect(m.phaseEnd - m.tickNo).toBeGreaterThan(60 * timeLimit - 5); expect(m.phaseEnd - m.tickNo).toBeLessThanOrEqual(60 * timeLimit);
  });
});

describe("host handoff", () => {
  it("passes host to the next player when the host leaves", () => {
    const m = room(3); expect(m.hostId).toBe(1);
    m.leave(1); expect(m.hostId).toBe(2); expect(m.players.has(1)).toBe(false);
    expect(m.requestStart(3)).toBe(false); expect(m.requestStart(2)).toBe(true);
  });
  it("clears host when the last player leaves", () => { const m = room(1); m.leave(1); expect(m.hostId).toBe(0); });
});

describe("lobby lineup", () => {
  const row = (id: number): PlayerRow => ({ id, name: `P${id}`, weapon: 0, kills: 0, deaths: 0, alive: true, connected: true, vote: false, voice: false, bot: false, place: 0, look: 0, wins: 0, team: 0 });
  it("fills both wings evenly, a place each", () => {
    const placed = lobbyLineup(Array.from({ length: 20 }, (_, i) => row(i + 1)));
    expect(new Set(placed.map((p) => `${p.side},${p.back}`)).size).toBe(20); expect(placed.filter((p) => p.side > 0)).toHaveLength(10);
  });
  it("has room for twenty of a full house, and you are always one of them", () => {
    const all = Array.from({ length: 50 }, (_, i) => row(i + 1)), shown = onStage(all, 47); expect(shown).toHaveLength(20); expect(shown.map((p) => p.id)).toContain(47);
    expect(new Set(lobbyLineup(shown).map((p) => `${p.side},${p.back}`)).size).toBe(20);
  });
});
