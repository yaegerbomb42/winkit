import { beforeAll, describe, expect, it } from "vitest";
import { ARMOR_MAX, BTN, HEALTH, ITEMS, ITEM_REACH, POWER, WEAPONS, WP, WorldPhysics, canTakeAxe, canTakeDrop, canTakeItem, createSim, initPhysics, meridian, readSnapshot, type Drop, type ItemKind, type Resting, type SimState, type Taker } from "@winkit/shared";
import { Match } from "../../server/src/game/match";
import { cmd } from "./helpers";

const HAIR = 1e-6;
const taker = (sim: Partial<SimState> = {}, rest: Partial<Taker> = {}): Taker => ({ id: 1, health: HEALTH, sim: { ...createSim(WP.pistol), ...sim }, ...rest });
const item = (kind: ItemKind, x = 0, y = 0, z = 0) => ({ kind, x, y, z });
const drop = (x: number, y = 0, z = 0): Drop => ({ id: 1, weapon: WP.rifle, fit: 0, ammo: 30, x, y, z, fallen: false });
const axe = (x: number, y = 0, z = 0, owner = 1): Resting => ({ id: 1, owner, x, y, z, nx: 0, ny: 1, nz: 0 });

describe("reach of a player", () => {
  const at = (sim: Partial<SimState> = {}) => taker({ weapon: WP.tomahawk, ...sim });
  it("map items: a square around them, a little up and down", () => {
    const r = ITEM_REACH, ok = (x: number, y: number, z: number) => canTakeItem(at({ x, y, z }), item("rifle"));
    expect(ok(r - HAIR, 0, r - HAIR)).toBe(true); expect(ok(r + HAIR, 0, 0)).toBe(false); expect(ok(0, 0, -r - HAIR)).toBe(false);
    expect(ok(0, 1.6, 0)).toBe(true); expect(ok(0, 1.6 + HAIR, 0)).toBe(false); expect(ok(0, -1.2, 0)).toBe(true); expect(ok(0, -1.2 - HAIR, 0)).toBe(false);
  });
  it("dropped weapons: a circle", () => {
    const r = ITEM_REACH; expect(canTakeDrop(at(), drop(r - HAIR))).toBe(true); expect(canTakeDrop(at(), drop(r + HAIR))).toBe(false); expect(canTakeDrop(at(), drop(r * 0.8, 0, r * 0.8))).toBe(false);
    expect(canTakeDrop(at(), drop(0, -1.2))).toBe(true); expect(canTakeDrop(at(), drop(0, -1.2 - HAIR))).toBe(false); expect(canTakeDrop(at(), drop(0, 1.8))).toBe(true); expect(canTakeDrop(at(), drop(0, 1.8 + HAIR))).toBe(false);
  });
  it("tomahawks: a circle as tall as the player", () => {
    const r = 1.5, top = 2.7; expect(canTakeAxe(at(), axe(r - HAIR))).toBe(true); expect(canTakeAxe(at(), axe(r + HAIR))).toBe(false);
    expect(canTakeAxe(at(), axe(0, -1))).toBe(true); expect(canTakeAxe(at(), axe(0, -1 - HAIR))).toBe(false); expect(canTakeAxe(at(), axe(0, top))).toBe(true); expect(canTakeAxe(at(), axe(0, top + HAIR))).toBe(false);
  });
});

describe("only what does some good", () => {
  it("field kits need a wound", () => { expect(canTakeItem(taker(), item("med"))).toBe(false); expect(canTakeItem(taker({}, { health: HEALTH - 1 }), item("med"))).toBe(true); expect(canTakeItem(taker({ leg: 0.1 }), item("med"))).toBe(true); expect(canTakeItem(taker({ leg: 0.1 }, { health: ARMOR_MAX }), item("med"))).toBe(true); });
  it("plates need room", () => { expect(canTakeItem(taker({}, { health: ARMOR_MAX - 1 }), item("armor"))).toBe(true); expect(canTakeItem(taker({}, { health: ARMOR_MAX }), item("armor"))).toBe(false); expect(canTakeItem(taker({}, { health: HEALTH + POWER.shieldHealth }), item("armor"))).toBe(false); });
  it("weapons one does not have are worth taking", () => { expect(canTakeItem(taker(), item("rifle"))).toBe(true); expect(canTakeDrop(taker(), drop(0))).toBe(true); });
  it("a weapon one already has is only worth its ammunition", () => {
    const full = WEAPONS[WP.rifle]!.magazine;
    for (const [ammo, useful] of [[full, false], [full - 1, true]] as const) for (const sim of [{ weapon: WP.rifle, fit: 0, ammo }, { weapon: WP.knife, holster: WP.rifle, holsterAmmo: ammo }]) {
      expect(canTakeItem(taker(sim), item("rifle"))).toBe(useful); expect(canTakeDrop(taker(sim), { ...drop(0), ammo: full })).toBe(useful);
    }
    expect(canTakeDrop(taker({ weapon: WP.rifle, fit: 0, ammo: 12 }), { ...drop(0), ammo: 12 })).toBe(false);
  });
  it("tomahawks need their owner, tomahawk in hand", () => { const p = taker({ weapon: WP.tomahawk }); expect(canTakeAxe(p, axe(0))).toBe(true); expect(canTakeAxe(p, axe(0, 0, 0, 2))).toBe(false); expect(canTakeAxe(taker({ weapon: WP.rifle }), axe(0))).toBe(false); });
});

/** What the HUD would offer against what the server then does, on the many-storeyed map. */
describe("the server gives a player exactly what is offered", () => {
  let big: WorldPhysics;
  beforeAll(async () => { await initPhysics(); big = new WorldPhysics(meridian()); });
  const game = () => {
    const taken: string[] = [], m = new Match({ isPrivate: true, seed: 7 }, big, { send: (_to, type, msg) => { const by = (msg as { by?: number }).by; if ((type === "item" || type === "take" || type === "axe") && by) taken.push(type); } });
    const p = m.join(1, "P1"); let seq = 0;
    /** One fresh press, standing exactly here. */
    const press = (sim: Partial<SimState>) => { m.command(1, cmd({ seq: ++seq })); m.tick(); Object.assign(p.sim, { vx: 0, vy: 0, vz: 0, ...sim }); taken.length = 0; m.command(1, cmd({ seq: ++seq, buttons: BTN.use })); m.tick(); return [...taken]; };
    return { m, p, press, me: (): Taker => ({ id: 1, health: p.health, sim: p.sim }) };
  };
  it("map items, on their floor and on the ones above and below", () => {
    const g = game(), seen = { yes: 0, no: 0 };
    for (const kind of ["med", "armor", "rifle", "shotgun"] as const) for (const [i, it] of big.map.items.entries()) {
      if (it.kind !== kind || i % 3) continue;
      for (const dy of [3.2, -3.2, 0]) for (const health of [ARMOR_MAX, HEALTH - 40]) {
        const gone = new Set(g.m.gone()); if (gone.has(i)) continue; g.p.health = health; const holding = { x: it.x + 0.5, y: it.y + dy, z: it.z, leg: 0 }, hands = { weapon: WP.pistol, ammo: WEAPONS[WP.pistol]!.magazine, holster: WP.knife };
        const got = g.press({ ...holding, ...hands }).includes("item"), after = g.m.gone().filter((k) => !gone.has(k));
        // Judge from where the press left the body, with what it held before anything was handed over.
        const offered = big.map.items.some((q, k) => !gone.has(k) && canTakeItem({ ...g.me(), health, sim: { ...g.p.sim, ...hands } }, q));
        expect(got, `${kind} ${i} dy ${dy} health ${health}`).toBe(offered); expect(after.length > 0).toBe(offered); seen[offered ? "yes" : "no"]++;
      }
    }
    expect(seen.yes).toBeGreaterThan(5); expect(seen.no).toBeGreaterThan(5);
  });
  it("a full gun leaves the same gun where it lies", () => {
    const g = game(), i = big.map.items.findIndex((q) => q.kind === "rifle"), it = big.map.items[i]!, at = { x: it.x, y: it.y, z: it.z, weapon: WP.rifle, holster: WP.knife };
    expect(g.press({ ...at, ammo: WEAPONS[WP.rifle]!.magazine })).toEqual([]); expect(g.m.gone()).not.toContain(i); expect(g.press({ ...at, ammo: 3 })).toEqual(["item"]); expect(g.p.sim.ammo).toBe(WEAPONS[WP.rifle]!.magazine);
  });
  it("a Shield keeps nobody from patching up or putting on plates", () => {
    for (const [kind, before, after] of [["med", 40, 100], ["armor", 100, 150]] as const) {
      const g = game(), it = big.map.items.find((q) => q.kind === kind)!; g.p.health = before; g.p.sim.shieldT = 20; g.p.raiseShield(POWER.shieldHealth);
      expect(g.press({ x: it.x, y: it.y, z: it.z })).toEqual(["item"]); expect(g.p.body).toBe(after); expect(g.p.health).toBe(after + POWER.shieldHealth);
    }
  });
  it("the browser learns how much of the health is a Shield, so it offers the same", () => {
    const g = game(); g.p.health = 40; g.p.raiseShield(POWER.shieldHealth); const s = readSnapshot(g.m.snapshot(1)); expect(s.health).toBe(40 + POWER.shieldHealth); expect(s.shield).toBe(POWER.shieldHealth);
  });
  it("a weapon upstairs is neither offered nor taken from below", () => {
    const g = game(), up = big.map.items.find((i) => i.kind === "rifle" && i.y > 2.5)!; expect(up).toBeDefined(); g.m.drops.push({ ...drop(up.x, up.y, up.z), id: 99 });
    const got = g.press({ x: up.x, y: up.y - 3, z: up.z }); expect(canTakeItem(g.me(), up)).toBe(false); expect(canTakeDrop(g.me(), g.m.drops[0]!)).toBe(false); expect(got).not.toContain("take"); expect(g.m.gone()).not.toContain(big.map.items.indexOf(up));
  });
  it("tomahawks", () => {
    const g = game(), s = g.p.sim, spot = { x: s.x, y: s.y, z: s.z };
    for (const [d, offered] of [[1.4, true], [1.6, false]] as const) { g.m.axes = [axe(spot.x + d, spot.y, spot.z)]; const got = g.press({ ...spot, weapon: WP.tomahawk, ammo: 0 }); expect(canTakeAxe(g.me(), axe(spot.x + d, spot.y, spot.z))).toBe(offered); expect(got.includes("axe")).toBe(offered); expect(g.p.sim.ammo).toBe(offered ? 1 : 0); }
    expect(WEAPONS[WP.tomahawk]!.magazine).toBeGreaterThan(1);
  });
});

describe("looking for things to pick up", () => {
  let phys: WorldPhysics;
  beforeAll(async () => { await initPhysics(); phys = new WorldPhysics(meridian()); });
  /** A match that counts how often it looks at an item, a drop or a player's eligibility. */
  const game = (n: number) => {
    const real = phys.map.items, looks = { items: 0, drops: 0 }, sent: { type: string; msg: any }[] = [];
    const count = <T extends object>(list: T, k: keyof typeof looks) => new Proxy(list, { get(t, p) { if (typeof p === "string" && /^\d+$/.test(p)) looks[k]++; return Reflect.get(t, p); } });
    const world = Object.create(phys, { map: { value: { ...phys.map, items: count(real, "items") } } }) as WorldPhysics;
    const m = new Match({ isPrivate: true, seed: 7 }, world, { send: (_to, type, msg) => { sent.push({ type, msg }); } });
    const p = Array.from({ length: n }, (_, i) => m.join(i + 1, `P${i + 1}`)); m.tick(); let seq = 0;
    const tick = (...users: number[]) => { seq++; for (const q of p) m.command(q.id, cmd({ seq, buttons: users.includes(q.id) ? BTN.use : 0 })); m.tick(); };
    const stand = (id: number, i: number) => Object.assign(p[id - 1]!.sim, { x: real[i]!.x + 0.3, y: real[i]!.y, z: real[i]!.z, vx: 0, vy: 0, vz: 0 });
    m.drops.push({ ...drop(0, -100), id: 77 }); m.drops = count(m.drops, "drops");
    tick(); looks.items = looks.drops = 0; sent.length = 0;
    return { m, p, looks, sent, tick, stand, first: (kind: ItemKind) => real.findIndex((i) => i.kind === kind) };
  };
  it("nobody pressing E: nothing is looked at", () => { const g = game(20); for (let i = 0; i < 30; i++) g.tick(); expect(g.looks).toEqual({ items: 0, drops: 0 }); });
  it("one pressing E: everything is looked at once, and only they get anything", () => {
    const g = game(20), i = g.first("med"); for (const q of [1, 2]) { g.stand(q, i); g.p[q - 1]!.health = 50; } g.tick(2);
    expect(g.looks).toEqual({ items: phys.map.items.length, drops: 1 }); expect(g.sent.filter((s) => s.type === "item")).toEqual([{ type: "item", msg: { i, on: false, by: 2 } }]); expect(g.p[0]!.health).toBe(50); expect(g.p[1]!.health).toBe(HEALTH);
  });
  it("several at once: whoever joined first gets it, and the rest get nothing", () => {
    for (const kind of ["med", "rifle"] as const) { const g = game(4), i = g.first(kind); for (const q of [4, 3, 2]) { g.stand(q, i); g.p[q - 1]!.health = 50; } g.tick(4, 3, 2); expect(g.sent.filter((s) => s.type === "item").map((s) => s.msg.by)).toEqual([2]); }
  });
  it("the dead do not pick things up, and a press is forgotten after its tick", () => {
    const g = game(3), i = g.first("rifle"); g.stand(1, i); g.p[0]!.alive = false; g.p[0]!.respawnTick = 1e9; g.p[0]!.sim.prev = BTN.use; g.tick(); expect(g.looks.items).toBe(0); expect(g.m.gone()).toEqual([]);
    g.p[1]!.sim.y = 200; g.tick(2); expect(g.p[1]!.canTake).toBe(true); g.tick(); expect(g.p[1]!.canTake).toBe(false); expect(g.p[1]!.using).toBe(false);
  });
  it("items come back while nobody is looking", () => {
    const g = game(2), i = g.first("med"); g.stand(1, i); g.p[0]!.health = 50; g.tick(1); expect(g.m.gone()).toEqual([i]); g.tick(); const before = g.looks.items; g.m.tickNo += 60 * ITEMS.med.respawn; for (let k = 0; k < 12; k++) g.tick();
    expect(g.m.gone()).toEqual([]); expect(g.looks.items).toBe(before); expect(g.sent.filter((s) => s.type === "item" && s.msg.on)).toHaveLength(1);
  });
});
