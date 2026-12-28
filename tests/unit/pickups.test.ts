import { beforeAll, describe, expect, it } from "vitest";
import { ARMOR_MAX, BTN, HEALTH, ITEM_REACH, POWER, WEAPONS, WP, WorldPhysics, canTakeAxe, canTakeDrop, canTakeItem, createSim, initPhysics, mapAt, type Drop, type ItemKind, type Resting, type SimState, type Taker } from "@winkit/shared";
import { Match } from "../../server/src/game/match";
import { cmd } from "./helpers";

const HAIR = 1e-6, SIZES = [["normal", 1], ["Giant", POWER.giantSize]] as const;
const taker = (sim: Partial<SimState> = {}, rest: Partial<Taker> = {}): Taker => ({ id: 1, health: HEALTH, collects: true, sim: { ...createSim(WP.pistol), ...sim }, ...rest });
const item = (kind: ItemKind, x = 0, y = 0, z = 0) => ({ kind, x, y, z });
const drop = (x: number, y = 0, z = 0): Drop => ({ id: 1, weapon: WP.rifle, ammo: 30, x, y, z });
const axe = (x: number, y = 0, z = 0, owner = 1): Resting => ({ id: 1, owner, x, y, z, nx: 0, ny: 1, nz: 0 });

describe.each(SIZES)("reach of a %s player", (_, size) => {
  const at = (sim: Partial<SimState> = {}) => taker({ size, weapon: WP.tomahawk, ...sim });
  it("map items: a square around them, a little up and down", () => {
    const r = ITEM_REACH * Math.max(1, size * 0.45), ok = (x: number, y: number, z: number) => canTakeItem(at({ x, y, z }), item("rifle"));
    expect(ok(r - HAIR, 0, r - HAIR)).toBe(true); expect(ok(r + HAIR, 0, 0)).toBe(false); expect(ok(0, 0, -r - HAIR)).toBe(false);
    expect(ok(0, 1.6, 0)).toBe(true); expect(ok(0, 1.6 + HAIR, 0)).toBe(false); expect(ok(0, -1.2, 0)).toBe(true); expect(ok(0, -1.2 - HAIR, 0)).toBe(false);
  });
  it("dropped weapons: a circle", () => {
    const r = ITEM_REACH * size; expect(canTakeDrop(at(), drop(r - HAIR))).toBe(true); expect(canTakeDrop(at(), drop(r + HAIR))).toBe(false); expect(canTakeDrop(at(), drop(r * 0.8, 0, r * 0.8))).toBe(false);
    expect(canTakeDrop(at(), drop(0, -1.2))).toBe(true); expect(canTakeDrop(at(), drop(0, -1.2 - HAIR))).toBe(false); expect(canTakeDrop(at(), drop(0, 1.8))).toBe(true); expect(canTakeDrop(at(), drop(0, 1.8 + HAIR))).toBe(false);
  });
  it("tomahawks: a circle as tall as the player", () => {
    const r = 1.5 * size, top = 2.7 * size; expect(canTakeAxe(at(), axe(r - HAIR))).toBe(true); expect(canTakeAxe(at(), axe(r + HAIR))).toBe(false);
    expect(canTakeAxe(at(), axe(0, -1))).toBe(true); expect(canTakeAxe(at(), axe(0, -1 - HAIR))).toBe(false); expect(canTakeAxe(at(), axe(0, top))).toBe(true); expect(canTakeAxe(at(), axe(0, top + HAIR))).toBe(false);
  });
});

describe("only what does some good", () => {
  it("field kits need a wound", () => { expect(canTakeItem(taker(), item("med"))).toBe(false); expect(canTakeItem(taker({}, { health: HEALTH - 1 }), item("med"))).toBe(true); expect(canTakeItem(taker({ leg: 0.1 }), item("med"))).toBe(true); expect(canTakeItem(taker({ leg: 0.1 }, { health: ARMOR_MAX }), item("med"))).toBe(true); });
  it("plates need room", () => { expect(canTakeItem(taker({}, { health: ARMOR_MAX - 1 }), item("armor"))).toBe(true); expect(canTakeItem(taker({}, { health: ARMOR_MAX }), item("armor"))).toBe(false); expect(canTakeItem(taker({}, { health: HEALTH + POWER.giantHealth }), item("armor"))).toBe(false); });
  it("cores need a cooldown", () => { expect(canTakeItem(taker(), item("core"))).toBe(false); for (const cd of ["cdPounce", "cdFlash", "cdMega", "cdGiant"] as const) expect(canTakeItem(taker({ [cd]: 0.1 }), item("core")), cd).toBe(true); });
  it("weapons need a mode that collects them", () => { for (const collects of [true, false]) { expect(canTakeItem(taker({}, { collects }), item("rifle"))).toBe(collects); expect(canTakeDrop(taker({}, { collects }), drop(0))).toBe(collects); } });
  it("tomahawks need their owner, tomahawk in hand", () => { const p = taker({ weapon: WP.tomahawk }); expect(canTakeAxe(p, axe(0))).toBe(true); expect(canTakeAxe(p, axe(0, 0, 0, 2))).toBe(false); expect(canTakeAxe(taker({ weapon: WP.rifle }), axe(0))).toBe(false); });
});

/** What the HUD would offer against what the server then does, on the many-storeyed map. */
describe.each(SIZES)("the server gives a %s player exactly what is offered", (_, size) => {
  let big: WorldPhysics;
  beforeAll(async () => { await initPhysics(); big = new WorldPhysics(mapAt(1)); });
  const game = () => {
    const taken: string[] = [], m = new Match({ mode: "br", isPrivate: true, seed: 7 }, big, { send: (_to, type, msg) => { const by = (msg as { by?: number }).by; if ((type === "item" || type === "take" || type === "axe") && by) taken.push(type); } });
    const p = m.join(1, "P1", 0); let seq = 0;
    /** One fresh press, standing exactly here. */
    const press = (sim: Partial<SimState>) => { m.command(1, cmd({ seq: ++seq })); m.tick(); Object.assign(p.sim, { vx: 0, vy: 0, vz: 0, size, giantT: size > 1 ? 5 : 0, ...sim }); p.giant = size > 1; taken.length = 0; m.command(1, cmd({ seq: ++seq, buttons: BTN.use })); m.tick(); return [...taken]; };
    return { m, p, press, me: (): Taker => ({ id: 1, health: p.health, collects: true, sim: p.sim }) };
  };
  it("map items, on their floor and on the ones above and below", () => {
    const g = game(), seen = { yes: 0, no: 0 };
    for (const kind of ["med", "armor", "core", "rifle"] as const) for (const [i, it] of big.map.items.entries()) {
      if (it.kind !== kind || i % 3) continue;
      for (const dy of [3.2, -3.2, 0]) for (const health of [ARMOR_MAX, HEALTH - 40]) {
        const gone = new Set(g.m.gone()); if (gone.has(i)) continue; g.p.health = health; const holding = { x: it.x + 0.5, y: it.y + dy, z: it.z, weapon: WP.pistol, holster: WP.knife, leg: 0, cdPounce: 0, cdFlash: 0, cdMega: 0, cdGiant: health === ARMOR_MAX ? 0 : 9 };
        const got = g.press(holding).includes("item"), after = g.m.gone().filter((k) => !gone.has(k));
        // Judge from where the press left the body, before anything was handed over.
        const offered = big.map.items.some((q, k) => !gone.has(k) && canTakeItem({ ...g.me(), health, sim: { ...g.p.sim, cdGiant: holding.cdGiant } }, q));
        expect(got, `${kind} ${i} dy ${dy} health ${health}`).toBe(offered); expect(after.length > 0).toBe(offered); seen[offered ? "yes" : "no"]++;
      }
    }
    expect(seen.yes).toBeGreaterThan(5); expect(seen.no).toBeGreaterThan(5);
  });
  it("a weapon upstairs is neither offered nor taken from below", () => {
    const g = game(), up = big.map.items.find((i) => i.kind === "rifle" && i.y > 2.5)!; expect(up).toBeDefined(); g.m.drops.push({ ...drop(up.x, up.y, up.z), id: 99 });
    const got = g.press({ x: up.x, y: up.y - 3, z: up.z }); expect(canTakeItem(g.me(), up)).toBe(false); expect(canTakeDrop(g.me(), g.m.drops[0]!)).toBe(false); expect(got).not.toContain("take"); expect(g.m.gone()).not.toContain(big.map.items.indexOf(up));
  });
  it("tomahawks", () => {
    const g = game(), s = g.p.sim, spot = { x: s.x, y: s.y, z: s.z };
    for (const [d, offered] of [[1.4 * size, true], [1.6 * size, false]] as const) { g.m.axes = [axe(spot.x + d, spot.y, spot.z)]; const got = g.press({ ...spot, weapon: WP.tomahawk, ammo: 0 }); expect(canTakeAxe(g.me(), axe(spot.x + d, spot.y, spot.z))).toBe(offered); expect(got.includes("axe")).toBe(offered); expect(g.p.sim.ammo).toBe(offered ? 1 : 0); }
    expect(WEAPONS[WP.tomahawk]!.magazine).toBeGreaterThan(1);
  });
});
