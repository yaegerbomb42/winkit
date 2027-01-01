import { describe, expect, it } from "vitest";
import type { PlayerRow } from "../../client/src/net";
import { leaderboard } from "../../client/src/leaderboard";
import { standings } from "../../client/src/standings";

const row = (id: number, over: Partial<PlayerRow> = {}): PlayerRow => ({ id, name: `P${id}`, weapon: 0, kills: 0, deaths: 0, alive: true, connected: true, vote: false, place: 0, voice: false, bot: false, look: 0, wins: 0, team: 0, ...over });
const out = (id: number, place: number, kills = 0): PlayerRow => row(id, { alive: false, deaths: 1, place, kills });
const ids = (rows: readonly { id: number }[]): number[] => rows.map((r) => r.id);

describe("standings", () => {
  it("lists survivors by kills and the fallen by place", () => {
    const s = standings([out(1, 5, 2), row(2, { kills: 1 }), out(3, 4), row(4, { kills: 3 }), row(5)], 1);
    expect(ids(s.survivors)).toEqual([4, 2, 5]); expect(ids(s.fallen)).toEqual([3, 1]); expect(s.mine).toMatchObject({ id: 1, place: 5, kills: 2 });
  });
  it("names the top killer, dead or alive", () => { expect(standings([out(1, 3, 4), row(2, { kills: 1 }), row(3)], 2).top?.id).toBe(1); });
  it("names no top killer before the first kill", () => { expect(standings([row(1), row(2)], 1).top).toBeNull(); });
  it("breaks a tie for top killer the same way in any order: survivors first, then the better place, then the lower number", () => {
    const rows = [out(1, 4, 2), out(2, 3, 2), row(4, { kills: 2 }), row(3, { kills: 2 })];
    expect(standings(rows, 1).top?.id).toBe(3); expect(standings([...rows].reverse(), 1).top?.id).toBe(3); expect(standings(rows.slice(0, 2), 1).top?.id).toBe(2);
  });
  it("keeps the podium open until each place is settled", () => {
    expect(standings([row(1), row(2), row(3), out(4, 4)], 4).podium.map((p) => p.state)).toEqual(["open", "open", "open"]);
    const s = standings([row(1), row(2), out(3, 3), out(4, 4)], 4); expect(s.podium.map((p) => p.state)).toEqual(["open", "open", "taken"]); expect(s.podium[2]?.who?.id).toBe(3);
  });
  it("does not promise a place that somebody took along when leaving", () => { expect(standings([row(1), row(2), out(4, 4)], 4).podium.map((p) => p.state)).toEqual(["open", "open", "empty"]); });
  it("leaves out those who came too late to play", () => {
    const s = standings([row(1), row(2), row(9, { alive: false, place: 3 })], 9); expect(s.fallen).toEqual([]); expect(s.mine).toBeNull(); expect(s.podium[2]?.state).toBe("empty");
  });
  it("does not reorder what it was given", () => { const rows = [out(1, 2), row(2)]; standings(rows, 1); expect(ids(rows)).toEqual([1, 2]); });
});

describe("the leaderboard", () => {
  const draw = (rows: PlayerRow[], me: number): string => leaderboard(standings(rows, me), me, () => "");
  it("tells how many are left, and how the viewer did", () => { const h = draw([row(1), row(2), out(3, 3, 1)], 3); expect(h).toMatch(/<b>2<\/b> left/); expect(h).toMatch(/3rd<\/b> place, 1 kill</); });
  it("escapes every name", () => {
    const bad = `<img src=x onerror="a">`, h = draw([row(1, { name: bad, kills: 1 }), row(2, { name: bad }), { ...out(3, 3), name: bad }, { ...out(4, 4), name: bad }], 4);
    expect(h).not.toContain("<img"); expect(h.match(/&#60;img/g)?.length).toBe(6);
  });
  it("marks the viewer, bots and lost connections", () => { const h = draw([row(1, { bot: true }), row(2, { connected: false }), out(3, 3)], 3); expect(h).toContain(`class="bot"`); expect(h).toContain("off"); expect(h).toMatch(/class="[^"]*\bme\b/); });
  it("adds the voice switch beside a name", () => { expect(leaderboard(standings([row(1), out(2, 2)], 2), 2, (id) => `<button data-mute="${id}"></button>`).match(/data-mute="1"/g)).toHaveLength(1); });
});
