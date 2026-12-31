import { beforeAll, describe, expect, it } from "vitest";
import { BTN, DT, EV, WEAPONS, WP, gunOf, isWeaponItem, meridian, packFit, reloadTime, swapHands, type SimState, type WorldPhysics } from "@winkit/shared";
import { at, flatWorld, run } from "./helpers";

let flat: WorldPhysics; beforeAll(async () => { flat = await flatWorld(); });
/** The ticks on which a gun fired. */
const fired = (s: SimState, ticks: number, buttons: number): number[] => { const on: number[] = []; run(s, flat, ticks, { buttons }, (o, i) => { if (o.ev & EV.fire) on.push(i); }); return on; };
const seconds = (n: number) => Math.round(n / DT);

describe("bursts", () => {
  it("one short pull fires all three rounds, and the next three wait", () => {
    const s = at(0, 0, 0, WP.burst), first = [...fired(s, 1, BTN.fire), ...fired(s, 30, 0)]; expect(first.length).toBe(3); expect(s.volley).toBe(0);
    const held = fired(at(0, 0, 0, WP.burst), 60, BTN.fire), gaps = held.slice(1).map((t, i) => t - held[i]!); expect(Math.max(gaps[0]!, gaps[1]!)).toBeLessThan(6); expect(gaps[2]).toBeGreaterThanOrEqual(seconds(WEAPONS[WP.burst]!.salvo!.wait) - 1);
  });
  it("the machine pistol runs on from the hip and fires threes when aimed", () => {
    const s = at(0, 0, 0, WP.machine); expect(fired(s, 40, BTN.fire).length).toBeGreaterThan(10);
    const aimed = at(0, 0, 0, WP.machine); run(aimed, flat, 20, { buttons: BTN.ads }); expect([...fired(aimed, 1, BTN.fire | BTN.ads), ...fired(aimed, 20, BTN.ads)].length).toBe(3);
  });
  it("changing guns or running dry ends a burst", () => {
    const s = at(0, 0, 0, WP.burst); s.holster = WP.pistol; s.holsterAmmo = 5; fired(s, 1, BTN.fire); expect(s.volley).toBe(2); swapHands(s); expect(s.volley).toBe(0);
    const dry = at(0, 0, 0, WP.burst); dry.ammo = 2; fired(dry, 30, BTN.fire); expect(dry.volley).toBe(0);
  });
});
describe("the charge rifle", () => {
  it("has to be held before every shot, and lets go of the charge with the trigger", () => {
    const g = WEAPONS[WP.rail]!, on = fired(at(0, 0, 0, WP.rail), 100, BTN.fire); expect(on[0]).toBeGreaterThanOrEqual(seconds(g.spin) - 1); expect(on[1]! - on[0]!).toBeGreaterThanOrEqual(seconds(g.spin + g.interval) - 2);
    const s = at(0, 0, 0, WP.rail); expect(fired(s, 8, BTN.fire)).toEqual([]); expect(fired(s, 60, 0)).toEqual([]); expect(s.spin).toBe(0); expect(s.ammo).toBe(g.magazine);
  });
});
describe("guns fed one round at a time", () => {
  it.each(["shotgun", "launcher", "lever"] as const)("the %s takes as long as the rounds that are missing", (id) => {
    const g = WEAPONS[WP[id]]!, s = at(0, 0, 0, WP[id]); s.ammo = g.magazine - 1; expect(reloadTime(g, 0)).toBeCloseTo(g.reloadEmpty, 6);
    run(s, flat, 1, { buttons: BTN.reload }); run(s, flat, seconds(reloadTime(g, g.magazine - 1)) + 2, {}); expect(s.ammo).toBe(g.magazine); expect(s.reload).toBe(0);
  });
  it("rounds go in one after the other, and firing keeps those that are in", () => {
    const g = WEAPONS[WP.shotgun]!, s = at(0, 0, 0, WP.shotgun); s.ammo = 0; run(s, flat, 1, { buttons: BTN.reload });
    const seen = new Set<number>(); run(s, flat, seconds(g.reloadEmpty * 0.55), {}, () => { seen.add(s.ammo); }); expect(s.ammo).toBeGreaterThanOrEqual(2); expect(s.ammo).toBeLessThan(g.magazine); expect([...seen]).toEqual([...seen].sort((a, b) => a - b)); expect(seen.size).toBe(s.ammo + 1);
    const kept = s.ammo; expect(fired(s, 2, BTN.fire).length).toBe(1); expect(s.ammo).toBe(kept - 1); expect(s.reload).toBe(0);
  });
});
describe("attachments in the hand", () => {
  it("change how a gun behaves, and stay on it in the holster", () => {
    const s = at(0, 0, 0, WP.rifle), drum = packFit([0, 0, 3, 0]), g = gunOf(WP.rifle, drum); s.fit = drum; run(s, flat, 1, { buttons: BTN.fire }); run(s, flat, 1, { buttons: BTN.reload }); run(s, flat, seconds(g.reload) + 2, {}); expect(s.ammo).toBe(g.magazine); expect(g.magazine).toBeGreaterThan(WEAPONS[WP.rifle]!.magazine);
    s.holster = WP.pistol; s.holsterAmmo = 5; swapHands(s); expect([s.fit, s.holsterFit]).toEqual([0, drum]); swapHands(s); expect(s.fit).toBe(drum);
  });
});
describe("guns on the map", () => {
  it("every weapon but the knife lies about in several places, and always the same ones", () => {
    const kinds = meridian().items.map((i) => i.kind), count = (k: string): number => kinds.filter((q) => q === k).length;
    for (const g of WEAPONS) if (isWeaponItem(g.id as never) && g.id !== "knife") expect(count(g.id), g.id).toBeGreaterThanOrEqual(4);
    expect(meridian().items.map((i) => i.kind)).toEqual(kinds);
  });
});
