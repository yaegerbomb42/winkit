import { beforeAll, describe, expect, it, vi } from "vitest";
import { BTN, WP } from "@winkit/shared";
import type { MatchState } from "../../client/src/net";
import { loadWorlds, duel, setup } from "./harness";

vi.hoisted(() => vi.stubGlobal("matchMedia", () => ({ matches: false })));
beforeAll(loadWorlds);

type Inner = { finish(reason: string): void };
const finish = (m: unknown, reason: string) => (m as Inner).finish(reason);

describe("when the clock runs out", () => {
  it("gives every survivor a place, healthiest first", () => {
    const g = duel(); g.a.health = 60; g.b.health = 90; g.c.health = 40; finish(g.m, "time");
    expect([g.b.place, g.a.place, g.c.place]).toEqual([1, 2, 3]);
  });
});

describe("a rematch vote", () => {
  const ended = (n: number) => { const g = setup(n); g.live(); finish(g.m, "time"); return g; };
  it("carries as soon as whoever held it up leaves", () => {
    const g = ended(4); g.m.vote(1, true); g.m.vote(2, true); expect(g.m.phase).toBe("ended");
    g.m.leave(4); expect(g.m.phase).toBe("countdown");
  });
  it("carries when they lose their connection", () => {
    const g = ended(4); g.m.vote(1, true); g.m.vote(2, true); g.m.setConnected(4, false); expect(g.m.phase).toBe("countdown");
  });
  it("does not carry because somebody in favour left", () => { const g = ended(4); g.m.vote(1, true); g.m.leave(1); expect(g.m.phase).toBe("ended"); });
});

describe("the killcam", () => {
  it("shows the weapon that killed, also when the killer has put it away since", () => {
    const g = duel(WP.bow); g.b.health = 1; g.input(g.a, { buttons: BTN.fire, ...g.aim(g.a, g.b) }); g.ticks(1);
    expect(g.of("fly")).toHaveLength(1); g.a.sim.weapon = WP.knife; g.ticks(30); expect(g.b.alive).toBe(false);
    finish(g.m, "time"); expect(g.of("end")[0].clip.weapon).toMatchObject({ id: WP.bow });
  });
});

describe("awards", () => {
  it("go to those who fought, not to somebody who came too late", () => {
    const g = setup(2); g.live(); g.p.forEach((q) => { q.kills = 1; }); g.m.join(9, "Late"); finish(g.m, "time");
    expect(g.of("end")[0].awards.map((a: { id: number }) => a.id)).not.toContain(9);
  });
});

describe("a muted voice", () => {
  const link = async () => { const { Voice } = await import("../../client/src/voice"); return new Voice(() => null, () => null, { voice: () => {}, rtc: () => {} }); };
  const room = (...ids: number[]) => ({ phase: "live", players: new Map(ids.map((id) => [String(id), { id }])) }) as unknown as MatchState;
  const nowhere = { x: 0, y: 0, z: 0, alive: true };
  it("stays muted while they are there, and not for the next person with their number", async () => {
    const v = await link(); v.me = 1; v.muted.add(2); const look = (s: MatchState) => v.update(s, 0, false, nowhere, () => null, () => true);
    look(room(1, 2)); expect(v.muted.has(2)).toBe(true); look(room(1)); expect(v.muted.has(2)).toBe(false);
  });
  it("is forgotten in the next match, but not over a lost connection", async () => {
    const v = await link(); v.muted.add(2); v.reset(); expect(v.muted.has(2)).toBe(true); v.leave(); expect(v.muted.size).toBe(0);
  });
});
