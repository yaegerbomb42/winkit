import { beforeAll, describe, expect, it } from "vitest";
import { BTN, CAUSE, HEALTH, MODE, MOVE, NOISE, PERK_GROUPS, WEAPONS, cleanPerks, packPerks, perkGun, readSnapshot, simDiffers, createSim, tuningOf, type Perks, type WorldPhysics } from "@winkit/shared";
import { duel, loadWorlds } from "./harness";
import { at, flatWorld, run, speed } from "./helpers";

let flat: WorldPhysics;
beforeAll(async () => { flat = await flatWorld(); await loadWorlds(); }, 60000);
const having = (perks: Perks, z = 20) => Object.assign(at(0, z), { perks: packPerks(perks) });
const NONE: Perks = [0, 0, 0];

describe("the list of perks", () => {
  it("has three groups of at least five, with ids that fit the four bits they travel in", () => {
    expect(PERK_GROUPS).toHaveLength(3);
    for (const g of PERK_GROUPS) { expect(g.perks.length).toBeGreaterThanOrEqual(5); expect(new Set(g.perks.map((p) => p.id)).size).toBe(g.perks.length); for (const p of g.perks) { expect(p.id).toBeGreaterThan(0); expect(p.id).toBeLessThan(16); expect(Object.keys(p.effect).length).toBeGreaterThan(0); expect(p.summary).toMatch(/\d|half/); } }
  });
  it("lets only one group touch each number, so three perks never undo each other", () => {
    const keys = PERK_GROUPS.map((g) => new Set(g.perks.flatMap((p) => Object.keys(p.effect)))); for (const [i, a] of keys.entries()) for (const b of keys.slice(i + 1)) expect([...a].filter((k) => b.has(k))).toEqual([]);
  });
  it("says the numbers it works with", () => { expect(PERK_GROUPS[1]!.perks[0]!.summary).toContain("15%"); expect(PERK_GROUPS[2]!.perks[0]!.summary).toContain("40%"); });
  it.each([[undefined], ["1"], [[99, -1, 1.5]], [["1", null, {}]], [{}]])("leaves out nonsense: %j", (v) => { expect(cleanPerks(v)).toEqual(NONE); });
  it("keeps what is right among what is not", () => { expect(cleanPerks([1, 77, 5, 4])).toEqual([1, 0, 5]); });
  it("changes nothing without perks", () => { for (const w of WEAPONS) expect(perkGun(w, 0)).toBe(w); expect(perkGun(WEAPONS[0]!, packPerks([1, 0, 1])).reload).toBe(WEAPONS[0]!.reload); });
});

describe("perks of the body", () => {
  const sprinting = (p: Perks): number => { const s = having(p, 30); let n = 0; s.tac = 99; run(s, flat, 1, {}); while (n < 900) { s.x = s.z = 0; run(s, flat, 1, { my: 1, buttons: BTN.sprint | BTN.tac }); if (s.sprint !== 2) break; n++; } return n; };
  it("Long Wind lasts half as long again", () => { expect(sprinting([1, 0, 0]) / sprinting(NONE)).toBeCloseTo(1.5, 1); });
  it("Slick Knees carries a slide about a quarter further", () => {
    const slide = (p: Perks): number => { const s = having(p, 30); run(s, flat, 40, { my: 1, buttons: BTN.sprint }); const z = s.z; run(s, flat, 1, { my: 1, buttons: BTN.sprint | BTN.crouch }); expect(s.mode).toBe(MODE.slide); let n = 0; while (s.mode === MODE.slide && n++ < 200) run(s, flat, 1, { my: 1, buttons: BTN.crouch }); return z - s.z; };
    const k = slide([3, 0, 0]) / slide(NONE); expect(k).toBeGreaterThan(1.15); expect(k).toBeLessThan(1.4);
  });
  it("Tough Legs halves the limp, and heals it in half the time", () => {
    const limp = (p: Perks) => { const s = having(p); s.leg = 1; s.legFloor = 1; run(s, flat, 60, { my: 1 }); return MOVE.walk - speed(s); }; expect(limp([4, 0, 0]) / limp(NONE)).toBeCloseTo(0.5, 1);
    const left = (p: Perks) => { const s = having(p); s.leg = 1; run(s, flat, 60, {}); return 1 - s.leg; }; expect(left([4, 0, 0]) / left(NONE)).toBeCloseTo(2, 2);
  });
  it("Stalker is quicker crouched and aiming, and no quicker otherwise", () => {
    const v = (p: Perks, buttons: number) => { const s = having(p); run(s, flat, 90, { my: 1, buttons }); return speed(s); };
    expect(v([5, 0, 0], BTN.crouch) / v(NONE, BTN.crouch)).toBeCloseTo(1.2, 2); expect(v([5, 0, 0], BTN.ads) / v(NONE, BTN.ads)).toBeCloseTo(1.2, 1); expect(v([5, 0, 0], BTN.sprint)).toBeCloseTo(v(NONE, BTN.sprint), 5);
  });
  it("nobody walks, sprints or jumps higher for a perk", () => { for (const q of PERK_GROUPS[0]!.perks) { const s = having([q.id, 0, 0]); run(s, flat, 60, { my: 1, buttons: BTN.sprint | BTN.tac }); expect(speed(s), q.name).toBeCloseTo(MOVE.tacSprint, 1); } });
});

describe("perks of the hands", () => {
  const ticks = (p: Perks, buttons: number, done: (s: ReturnType<typeof at>) => boolean, prepare: (s: ReturnType<typeof at>) => void = () => {}) => { const s = having(p); prepare(s); for (let i = 1; i < 400; i++) { run(s, flat, 1, { buttons }); if (done(s)) return i; } return 400; };
  it("Fast Hands reloads sooner", () => { const f = (p: Perks) => ticks(p, BTN.reload, (s) => s.ammo === WEAPONS[0]!.magazine, (s) => { s.ammo = 3; }); expect(f([0, 1, 0]) / f(NONE)).toBeCloseTo(0.85, 1); });
  it("Quick Aim aims sooner", () => { const f = (p: Perks) => ticks(p, BTN.ads, (s) => s.ads >= 1); expect(f([0, 2, 0])).toBeLessThan(f(NONE)); });
  it("Ready Up fires sooner after a sprint", () => { const f = (p: Perks) => ticks(p, BTN.fire, (s) => s.shots > 0, (s) => run(s, flat, 20, { my: 1, buttons: BTN.sprint })); expect(f([0, 3, 0])).toBeLessThan(f(NONE)); });
  it("Hip Shooter and Sure Grip change spread and kick, and nothing else of the gun", () => {
    const g = WEAPONS[0]!, h = perkGun(g, packPerks([0, 4, 0])), k = perkGun(g, packPerks([0, 5, 0]));
    expect(h.hipSpreadMax).toBeCloseTo(g.hipSpreadMax * 0.8); expect(h.adsSpread).toBe(g.adsSpread); expect(h.recoil).toBe(g.recoil); expect(k.recoil[0]![0]).toBeCloseTo(g.recoil[0]![0] * 0.88); expect({ ...k, recoil: g.recoil }).toEqual(g); expect(perkGun(g, packPerks([0, 5, 0]))).toBe(k);
  });
  it("no perk makes a gun hit harder, fire faster or hold more", () => { for (const q of PERK_GROUPS[1]!.perks) for (const g of WEAPONS) { const { damage, interval, magazine } = perkGun(g, packPerks([0, q.id, 0])); expect([damage, interval, magazine]).toEqual([g.damage, g.interval, g.magazine]); } });
});

describe("perks in the field", () => {
  const give = (q: { sim: { perks: number } }, id: number) => { q.sim.perks = packPerks([0, 0, id]); };
  it("Soft Soles is told to those who see them, and heard from less far by those who do not", () => {
    const g = duel(); give(g.b, 1); expect(g.b.flags(g.m.tickNo) & (1 << 22)).toBeTruthy();
    const heard = (id: number, far: number): number => { const n = g.m["noises"]; n.clear(); give(g.b, id); g.place(g.a, 0, 0); g.place(g.b, far, 0); n["add"](g.b, NOISE.sprint); const w = g.m["writer"]; w.reset(); n.write(w, g.a, new Set(), [], 1); return w.bytes()[0]!; };
    const at = 20; expect(heard(0, at)).toBe(1); expect(heard(1, at)).toBe(0); expect(heard(1, 8)).toBe(1);
  });
  it("Blast Vest takes the edge off an explosion", () => {
    const hurt = (id: number): number => { const g = duel(); give(g.b, id); const s = g.b.sim; g.m.burst(g.a.id, s.x + 2.5, 1, s.z); return HEALTH - g.b.health; }; const k = hurt(2) / hurt(0); expect(k).toBeGreaterThan(0.6); expect(k).toBeLessThan(0.8);
  });
  it("Second Wind heals for an elimination, never past full health", () => {
    const after = (health: number, id: number): number => { const g = duel(); give(g.a, id); g.a.health = health; g.m.harm(g.a, g.b, CAUSE.dog, 500); return g.a.health; };
    expect(after(40, 5)).toBe(55); expect(after(95, 5)).toBe(HEALTH); expect(after(150, 5)).toBe(150); expect(after(40, 0)).toBe(40);
  });
  it("Hazard Suit slows the fallout, but nobody lives in it", () => { expect(tuningOf(packPerks([0, 0, 4])).fallout).toBe(0.65); });
  it("a page that did not expect a class corrects itself", () => { for (const f of ["fit", "holsterFit", "perks"] as const) expect(simDiffers(createSim(0), { ...createSim(0), [f]: 1 }), f).toBe(true); });
  it("a snapshot carries them to their owner", () => { const g = duel(); g.a.sim.perks = packPerks([5, 4, 3]); expect(readSnapshot(g.m.snapshot(g.a.id)).self!.perks).toBe(packPerks([5, 4, 3])); });

});
