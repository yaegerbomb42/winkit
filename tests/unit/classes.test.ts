import { beforeAll, describe, expect, it } from "vitest";
import { BTN, CLASS_CALL, CLASS_NAME_LENGTH, CRATE, MAX_CLASSES, NO_POWER, STARTING_CLASSES, TICK_RATE, WEAPONS, WP, canOpenCrate, cleanClass, cleanClassName, cleanClasses, crateName, gunsFor, packPerks, type ClassSetup, type Crate, type KitState } from "@winkit/shared";
import { duel, loadWorlds, setup } from "./harness";

beforeAll(loadWorlds, 60000);
const RUSHER: ClassSetup = { name: "Rusher", primary: { weapon: WP.smg, fit: [0, 0, 0, 0] }, secondary: { weapon: WP.revolver, fit: [0, 0, 0, 0] }, perks: [1, 2, 3], lethal: 1 };

describe("what may be saved and sent", () => {
  it("keeps a good class as it is, and starts everybody off with good ones", () => { expect(cleanClass(RUSHER)).toEqual(RUSHER); expect(cleanClasses(STARTING_CLASSES)).toEqual(STARTING_CLASSES); expect(STARTING_CLASSES.length).toBeLessThan(MAX_CLASSES); });
  it.each([[null], [undefined], ["x"], [7], [[]]])("refuses what is no class at all: %j", (v) => { expect(cleanClass(v)).toBeNull(); });
  it("makes something playable out of nonsense", () => {
    const c = cleanClass({ name: 5, primary: { weapon: 999, fit: "x" }, secondary: { weapon: WP.sniper, fit: [1e9, -1, NaN, {}] }, perks: "all", health: 1e6 })!;
    expect(c).toEqual({ name: "Class", primary: { weapon: WP.rifle, fit: [0, 0, 0, 0] }, secondary: { weapon: WP.pistol, fit: [0, 0, 0, 0] }, perks: [0, 0, 0], lethal: 1 });
  });
  it("cleans names the way it cleans those of players", () => { expect(cleanClassName("  <b>Run & gun</b>  ")).toBe("bRun  gunb"); expect(cleanClassName("x".repeat(50))).toHaveLength(CLASS_NAME_LENGTH); expect(cleanClassName("shit")).toBe("Class"); expect(cleanClassName("")).toBe("Class"); });
  it("keeps no more than ten", () => { expect(cleanClasses(Array(40).fill(RUSHER))).toHaveLength(MAX_CLASSES); expect(cleanClasses([null, RUSHER, 3])).toEqual([RUSHER]); expect(cleanClasses("x")).toEqual([]); });
  it("sorts every gun there is into one of the two hands", () => { expect([...gunsFor("primary"), ...gunsFor("secondary")].sort((a, b) => a - b)).toEqual(WEAPONS.map((_, i) => i)); });
});

/** A live match in which `a` has set up a class. */
const live = () => { const g = duel(WP.rifle); g.m.classes.choose(1, RUSHER); g.sent.length = 0; return { ...g, kit: () => g.sent.filter((s) => s.type === "kit" && s.to === 1).at(-1)?.msg as KitState }; };
const wait = (g: ReturnType<typeof live>, seconds: number) => { g.m.tickNo += seconds * TICK_RATE; };
/** Lets the crate land and stands `who` at it. */
const land = (g: ReturnType<typeof live>, who = g.a): Crate => { const c = g.m.crates.list.find((q) => q.owner === 1)!; g.ticks(Math.ceil((CRATE.height / CRATE.fall) * TICK_RATE) + 2); g.place(who, c.x, c.z); return c; };
const press = (g: ReturnType<typeof live>, who = g.a) => { g.input(who, { buttons: BTN.use }); g.ticks(1); g.input(who, {}); g.ticks(1); };

describe("calling a class in", () => {
  it("everybody drops with a pistol, whatever they set up", () => { const g = setup(2); g.m.classes.choose(1, RUSHER); g.live(); expect(g.p[0]!.sim).toMatchObject({ weapon: WP.pistol, holster: WP.knife, perks: 0 }); });
  it("has to wait two minutes, and says how long", () => {
    const g = live(); expect(g.m.classes.callIn(1)).toBe(false); expect(g.of("notice").at(-1).text).toMatch(/120 seconds|119 seconds/); expect(g.m.crates.list.some((c) => c.owner)).toBe(false);
    wait(g, CLASS_CALL.after); expect(g.m.classes.callIn(1)).toBe(true); expect(g.of("crate").at(-1)).toMatchObject({ owner: 1, power: NO_POWER });
  });
  it("or two eliminations", () => { const g = live(); g.a.kills = CLASS_CALL.kills; expect(g.m.classes.callIn(1)).toBe(true); });
  it("brings both guns, loaded, and the perks, and leaves the old gun behind", () => {
    const g = live(); wait(g, 200); g.m.classes.callIn(1); expect(g.kit()).toMatchObject({ sent: true, worn: false }); land(g); expect(g.a.sim.perks).toBe(0); press(g);
    expect(g.a.sim).toMatchObject({ weapon: WP.smg, ammo: WEAPONS[WP.smg]!.magazine, holster: WP.revolver, holsterAmmo: WEAPONS[WP.revolver]!.magazine, perks: packPerks([1, 2, 3]) });
    expect(g.a.weapon).toBe(WP.smg); expect(g.kit()).toEqual({ ready: 0, sent: false, worn: true }); expect(g.m.drops.map((d) => d.weapon)).toEqual([WP.rifle]); expect(g.m.crates.list.some((c) => c.owner)).toBe(false);
  });
  it("once per match", () => { const g = live(); wait(g, 200); g.m.classes.callIn(1); expect(g.m.classes.callIn(1)).toBe(false); land(g); press(g); expect(g.m.classes.callIn(1)).toBe(false); expect(g.of("notice").at(-1).text).toMatch(/already/); });
  it("everybody sees it fall, and nobody else can open it", () => {
    const g = live(); wait(g, 200); g.m.classes.callIn(1); expect(g.sent.find((s) => s.type === "crate")!.to).toBeNull(); const c = land(g, g.b); press(g, g.b); expect(g.m.crates.list).toContain(c); expect(g.b.sim.weapon).toBe(WP.rifle);
    expect(canOpenCrate({ id: 2, health: 1, sim: g.b.sim }, c, g.m.tickNo)).toBe(false); expect(crateName(c)).toBe("your class");
  });
  it("holds what was chosen when it was called, not after", () => { const g = live(); wait(g, 200); g.m.classes.callIn(1); g.m.classes.choose(1, { ...RUSHER, primary: { weapon: WP.sniper, fit: [0, 0, 0, 0] } }); land(g); press(g); expect(g.a.sim.weapon).toBe(WP.smg); });
  it("goes with whoever dies, and comes again when the fallout takes it", () => {
    const g = live(); wait(g, 200); g.m.classes.callIn(1); g.m.crates.take(g.a.kit.crate); expect(g.m.classes.callIn(1)).toBe(true);
    g.m.harm(g.b, g.a, 103, 999); expect(g.m.crates.list).toHaveLength(0); expect(g.m.classes.callIn(1)).toBe(false);
  });
  it("does nothing for strangers, the dead, and those without one", () => { const g = live(); wait(g, 200); expect(g.m.classes.callIn(9)).toBe(false); expect(g.m.classes.callIn(2)).toBe(false); g.a.alive = false; expect(g.m.classes.callIn(1)).toBe(false); g.m.classes.choose(9, RUSHER); g.m.classes.choose(1, "junk"); expect(g.a.setup).toEqual(RUSHER); });
  it("is there at once where nothing counts, also after a change and after dying", () => {
    const g = setup(1), p = g.p[0]!; g.m.classes.choose(1, RUSHER); expect(p.sim.weapon).toBe(WP.smg); g.m.classes.choose(1, { ...RUSHER, perks: [4, 0, 0] }); expect(p.sim.perks).toBe(4); g.m["spawn"](p); expect(p.sim).toMatchObject({ weapon: WP.smg, perks: 4 });
  });
});
describe("found guns and class guns", () => {
  const armed = () => { const g = live(); wait(g, 200); g.m.classes.callIn(1); land(g); press(g); Object.assign(g.a.sim, { fit: 5, holsterFit: 9 }); return g; };
  it("a found gun has nothing on it, and the one at the side stays as it was", () => {
    const g = armed(); g.m["giveWeapon"](g.a, WP.sniper, 5); expect(g.a.sim).toMatchObject({ weapon: WP.sniper, fit: 0, holster: WP.revolver, holsterFit: 9, ammo: 5 }); expect(g.m.drops.at(-1)!.weapon).toBe(WP.smg);
  });
  it("without a class it is one gun and a knife, as ever", () => { const g = live(); g.m["giveWeapon"](g.a, WP.sniper, 5); expect(g.a.sim).toMatchObject({ weapon: WP.sniper, holster: WP.knife, fit: 0, holsterFit: 0 }); });
  it("rounds for a gun one carries leave its attachments on", () => { const g = armed(); g.a.sim.ammo = 1; g.m["giveWeapon"](g.a, WP.smg, 20); expect(g.a.sim).toMatchObject({ weapon: WP.smg, fit: 5, ammo: 20 }); });
});
