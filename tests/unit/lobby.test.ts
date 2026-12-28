import { beforeAll, describe, expect, it } from "vitest";
import { MODES, OUTPOST, SCORE_CHOICES, TIME_CHOICES, TEAM, WorldPhysics, defaultSettings, initPhysics, sanitizeSettings } from "@winkit/shared";
import { Match } from "../../server/src/game/match";
import { lobbyLineup } from "../../client/src/render/lobby";
import type { PlayerRow } from "../../client/src/net";

let phys: WorldPhysics;
beforeAll(async () => { await initPhysics(); phys = new WorldPhysics(OUTPOST); });

function room(mode: "tdm" | "ffa" = "tdm", n = 2, isPrivate = true) {
  const m = new Match({ mode, isPrivate, seed: 3 }, phys, { send: () => {} });
  for (let i = 1; i <= n; i++) m.join(i, `P${i}`, 0);
  return m;
}

describe("settings validation", () => {
  it("keeps defaults and accepts only listed modes, scores and times", () => {
    expect(defaultSettings("tdm")).toEqual({ mode: "tdm", scoreToWin: 50, timeLimit: 600 });
    expect(sanitizeSettings(defaultSettings("tdm"), { mode: "ffa" })).toEqual({ mode: "ffa", scoreToWin: 25, timeLimit: 600 });
    expect(sanitizeSettings(defaultSettings("ffa"), { scoreToWin: 10, timeLimit: 180 })).toEqual({ mode: "ffa", scoreToWin: 10, timeLimit: 180 });
    for (const bad of [null, [], "tdm", { mode: "ctf" }, { scoreToWin: 7 }, { scoreToWin: "50" }, { timeLimit: 90 }, { timeLimit: 601 }, { scoreToWin: 50.5 }])
      expect(sanitizeSettings(defaultSettings("tdm"), bad)).toBeNull();
    expect(SCORE_CHOICES.tdm).toContain(MODES.tdm.scoreToWin); expect(SCORE_CHOICES.ffa).toContain(MODES.ffa.scoreToWin);
    expect(TIME_CHOICES).toContain(MODES.tdm.timeLimit); expect(TIME_CHOICES).toContain(MODES.ffa.timeLimit);
  });
});

describe("mode switching", () => {
  it("lets the private host change mode and rules while waiting, and reseats teams", () => {
    const m = room("tdm", 4);
    expect([...m.players.values()].map((p) => p.team).sort()).toEqual([1, 1, 2, 2]);
    expect(m.applySettings(1, { mode: "ffa", scoreToWin: 10, timeLimit: 180 })).toBe(true);
    expect(m.settings).toEqual({ mode: "ffa", scoreToWin: 10, timeLimit: 180 });
    expect(m.rules.teams).toBe(false); expect([...m.players.values()].every((p) => p.team === TEAM.none)).toBe(true);
    expect(m.applySettings(1, { mode: "tdm" })).toBe(true);
    expect(m.rules.teams).toBe(true); expect(m.count(1)).toBe(2); expect(m.count(2)).toBe(2);
    expect(m.settings.scoreToWin).toBe(50);
  });
  it("refuses guests, public rooms, live matches and illegal values", () => {
    const m = room("tdm", 2);
    expect(m.applySettings(2, { mode: "ffa" })).toBe(false); expect(m.settings.mode).toBe("tdm");
    expect(m.applySettings(1, { scoreToWin: 3 })).toBe(false); expect(m.settings.scoreToWin).toBe(50);
    const pub = room("ffa", 2, false); expect(pub.applySettings(1, { scoreToWin: 10 })).toBe(false);
    m.requestStart(1); expect(m.phase).toBe("countdown"); expect(m.applySettings(1, { timeLimit: 180 })).toBe(false);
  });
  it("uses the chosen kill target and time limit once the match is live", () => {
    const m = room("ffa", 2); m.applySettings(1, { scoreToWin: 5, timeLimit: 180 });
    m.requestStart(1); for (let i = 0; i < 60 * 5 + 2; i++) m.tick();
    expect(m.phase).toBe("live"); expect(m.phaseEnd - m.tickNo).toBeGreaterThan(60 * 180 - 5); expect(m.phaseEnd - m.tickNo).toBeLessThanOrEqual(60 * 180);
    const a = m.players.get(1)!, b = m.players.get(2)!;
    a.kills = 5; (m as unknown as { finish: (r: string) => void }).finish("score");
    expect(m.phase).toBe("ended"); expect(b.kills).toBe(0);
  });
});

describe("host handoff", () => {
  it("passes host to the next player when the host leaves, including mid-lobby", () => {
    const m = room("tdm", 3); expect(m.hostId).toBe(1);
    m.leave(1); expect(m.hostId).toBe(2); expect(m.players.has(1)).toBe(false);
    expect(m.applySettings(2, { mode: "ffa" })).toBe(true);
    expect(m.requestStart(3)).toBe(false); expect(m.requestStart(2)).toBe(true);
  });
  it("clears host when the last player leaves", () => {
    const m = room("ffa", 1); m.leave(1); expect(m.hostId).toBe(0);
  });
});

describe("lobby lineup", () => {
  const row = (id: number, team: number): PlayerRow => ({ id, name: `P${id}`, team, weapon: 0, kills: 0, deaths: 0, alive: true, connected: true, vote: false, voice: false, place: 0 });
  it("gives teamless players their own slots instead of Alpha's", () => {
    const placed = lobbyLineup([row(1, 1), row(2, 0), row(3, 2)], true);
    const keys = placed.map((p) => `${p.side},${p.back}`);
    expect(new Set(keys).size).toBe(3);
    expect(placed.find((p) => p.p.id === 1)!.side).toBeGreaterThan(0);
    expect(placed.find((p) => p.p.id === 3)!.side).toBeLessThan(0);
  });
});
