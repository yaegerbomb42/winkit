import { beforeAll, describe, expect, it } from "vitest";
import {
  ARMOR_MAX, BTN, CAUSE, FL, HEALTH, MODE, MOVE, NET, POWER, PW, REGION, WEAPONS, WP, SURFACE_BODY, WorldPhysics, bodyJoints, rayBody, readCommand,
  readSnapshot, weaponDamage, writeCommand, Writer, quantizeCommand, type Command, type ServerMessages,
} from "@winkit/shared";
import type { Player } from "../../server/src/game/player";
import { cmd } from "./helpers";
import { ARENA, duel, loadWorlds, setup, type Sent } from "./harness";

const RIFLE = WEAPONS[WP.rifle]!;
beforeAll(loadWorlds);

describe("hit registration", () => {
  it("maps rays to body regions", () => {
    const pose = { x: 0, y: 0, z: -10, yaw: Math.PI, pitch: 0, eye: 1.64, lean: 0, size: 1 };
    const j = bodyJoints(pose, { hip: 0, hipZ: 0, chest: 0, neck: 0, head: 0, headZ: 0, shift: 0 });
    const at = (y: number, x = 0) => rayBody(pose, x, y, 0, 0, 0, -1, 100)?.region;
    expect(at(j.head)).toBe(REGION.head); expect(at(j.chest)).toBe(REGION.chest); expect(at(j.hip + 0.07)).toBe(REGION.stomach);
    expect(at(0.4, 0.11)).toBe(REGION.legs); expect(at(j.neck - 0.13, 0.27)).toBe(REGION.arms); expect(at(1.2, 0.8)).toBeUndefined(); expect(at(1.95)).toBeUndefined();
  });
  it("headshots outrank chest, limbs do least, distance reduces damage", () => {
    const d = (r: number) => weaponDamage(WP.rifle, r, 10);
    expect(d(REGION.head)).toBeGreaterThan(d(REGION.chest)); expect(d(REGION.chest)).toBeGreaterThan(d(REGION.arms)); expect(d(REGION.arms)).toBeGreaterThan(d(REGION.legs));
    expect(weaponDamage(WP.rifle, REGION.chest, 120)).toBeLessThan(d(REGION.chest)); expect(d(REGION.legs)).toBeLessThan(HEALTH / 3); expect(d(REGION.head)).toBeLessThan(HEALTH);
  });
  it("damages an enemy in the sights and reports it to both", () => {
    const g = duel(); g.input(g.a, { buttons: BTN.fire, ...g.aim(g.a, g.b) }); g.ticks(1);
    expect(g.b.health).toBe(HEALTH - RIFLE.damage.chest); expect(g.of("hit")[0]).toMatchObject({ region: REGION.chest, victim: 2 }); expect(g.of("hurt")).toHaveLength(1);
  });
  it("walls stop bullets", () => {
    const g = duel(); g.place(g.a, -39.5, -17.4); g.place(g.b, -34.7, -17.4); g.ticks(1);
    g.input(g.a, { buttons: BTN.fire, ...g.aim(g.a, g.b, 0.95) }); g.ticks(1); expect(g.b.health).toBe(HEALTH);
  });
  it("rewinds to what the shooter saw, but never beyond the limit", () => {
    for (const [lag, hits] of [[8, true], [NET.maxRewindTicks + 12, false]] as const) {
      const g = duel(); const aim = g.aim(g.a, g.b), view = g.m.tickNo;
      g.ticks(lag, () => { g.b.sim.z += 0.12; g.input(g.b, {}); g.input(g.a, aim); }); // Target walks off
      g.input(g.a, { buttons: BTN.fire, ...aim, view }); g.ticks(1);
      expect(g.b.health < HEALTH, `lag ${lag}`).toBe(hits);
    }
  });
  it("a shot claiming to see the future is treated as now", () => {
    const g = duel(); g.input(g.a, { buttons: BTN.fire, ...g.aim(g.a, g.b), view: 1e9 }); g.ticks(1); expect(g.b.health).toBeLessThan(HEALTH);
  });
  it("cannot exceed the rifle's rate of fire or magazine", () => {
    const g = duel(); let shots = 0; g.b.protectedUntil = 1e9;
    g.ticks(60, () => { g.b.protectedUntil = 1e9; g.input(g.a, { buttons: BTN.fire, yaw: 0, pitch: 0.5 }); });
    shots = RIFLE.magazine - g.a.sim.ammo; expect(shots).toBeLessThanOrEqual(12); expect(shots).toBeGreaterThanOrEqual(11);
    g.ticks(400, () => g.input(g.a, { buttons: 0 })); expect(g.a.sim.ammo).toBe(18);
    g.input(g.a, { buttons: BTN.reload }); g.ticks(60, () => g.input(g.a, {})); expect(g.a.sim.ammo).toBe(18);
    g.ticks(80, () => g.input(g.a, {})); expect(g.a.sim.ammo).toBe(30);
  });
  it("leg hits limp the target without killing it", () => {
    const g = duel(); const e = g.aim(g.a, g.b, 0.24);
    const s = e.yaw + 0.022; g.input(g.a, { buttons: BTN.fire, yaw: s, pitch: e.pitch }); g.ticks(1);
    expect(g.of("hit")[0].region).toBe(REGION.legs); expect(g.b.alive).toBe(true); expect(g.b.sim.leg).toBeGreaterThan(0.4); expect(g.b.flags(g.m.tickNo) & FL.limp).toBeTruthy();
  });
  it("spawn protection absorbs damage and ends when its owner fires", () => {
    const g = duel(); g.b.protectedUntil = g.m.tickNo + 90; g.input(g.a, { buttons: BTN.fire, ...g.aim(g.a, g.b) }); g.ticks(1); expect(g.b.health).toBe(HEALTH);
    g.input(g.b, { buttons: BTN.fire }); g.ticks(1); expect(g.b.protectedUntil).toBe(0);
  });
});

describe("cheating clients", () => {
  it("sending inputs faster than real time gains no distance", () => {
    const g = duel(); g.place(g.a, -43, -30.5); g.place(g.b, -43, -28);
    const x = g.a.sim.x; g.ticks(60, () => { for (let i = 0; i < 6; i++) g.input(g.a, { my: 1, yaw: -Math.PI / 2, buttons: BTN.sprint }); });
    expect(g.a.sim.x - x).toBeLessThan(MOVE.sprint * (1 + (NET.maxCommandBudget + 1) / 60));
  });
  it("rejects malformed, replayed and out-of-range commands", () => {
    const w = new Writer(); const enc = (c: Command) => { w.reset(); writeCommand(w, c); return w.bytes(); };
    expect(readCommand(new Uint8Array(5))).toBeNull(); expect(readCommand(enc(cmd({ yaw: NaN })))).toBeNull(); expect(readCommand(enc(cmd({ view: Infinity })))).toBeNull();
    expect(readCommand(enc(cmd({ pitch: 40 })))!.pitch).toBeLessThan(1.6);
    const c = cmd({ seq: 5, mx: 0.3, my: -1, yaw: 1.2345678, pitch: -0.5, view: 99.25 }); quantizeCommand(c); expect(readCommand(enc(c))).toEqual(c);
    const g = duel(); const n = g.a.lastSeq; g.m.command(1, cmd({ seq: n, my: 1 })); expect(g.a.queue).toHaveLength(0);
  });
  it("dead players cannot act and a kill counts once", () => {
    const g = duel(); g.b.health = 1;
    g.ticks(12, () => { g.input(g.a, { buttons: BTN.fire, ...g.aim(g.a, g.b) }); g.input(g.b, { my: 1, buttons: BTN.fire }); });
    expect(g.a.kills).toBe(1); expect(g.b.deaths).toBe(1); expect(g.of("kill")).toHaveLength(1); expect(g.a.health).toBe(HEALTH);
  });
});

describe("weapons", () => {
  it("one sniper round to the chest is enough; the axe too", () => {
    for (const w of [WP.sniper, WP.tomahawk]) expect(weaponDamage(w, REGION.chest, 20)).toBeGreaterThanOrEqual(HEALTH); expect(weaponDamage(WP.bow, REGION.head, 60)).toBeGreaterThanOrEqual(HEALTH); expect(weaponDamage(WP.minigun, REGION.chest, 60)).toBeLessThan(weaponDamage(WP.minigun, REGION.chest, 5));
  });
  it("arrows and tomahawks fly, then hit, for the weapon's damage", () => {
    for (const w of [WP.bow, WP.tomahawk]) { const g = duel(w); g.b.health = 175; g.ticks(20, () => g.input(g.a, { buttons: BTN.ads, ...g.aim(g.a, g.b, 0.8) })); g.input(g.a, { buttons: BTN.fire | BTN.ads, ...g.aim(g.a, g.b, 0.8) }); g.ticks(1); expect(g.of("fly")).toHaveLength(1); g.ticks(20, () => g.input(g.a, {})); expect(g.of("hit"), WEAPONS[w]!.name).toHaveLength(1); expect(g.b.health).toBeLessThan(110); expect(g.of("land")).toHaveLength(1); }
  });
  it("a thrown tomahawk stays where it lands until its owner walks over it", () => {
    const g = duel(WP.tomahawk); g.place(g.b, 30, 30); g.input(g.a, { buttons: BTN.fire, yaw: Math.PI / 2, pitch: -0.05 }); g.ticks(60, () => g.input(g.a, {})); expect(g.a.sim.ammo).toBe(4); expect(g.m.axes).toHaveLength(1);
    const x = g.m.axes[0]!; g.place(g.b, x.x + 0.6, x.z); g.ticks(12); expect(g.m.axes).toHaveLength(1); g.place(g.b, 30, 30); g.place(g.a, x.x + 0.6, x.z); g.ticks(12, () => g.input(g.a, {})); expect(g.m.axes).toHaveLength(1); g.ticks(4, () => g.input(g.a, { buttons: BTN.use })); expect(g.m.axes).toHaveLength(0); expect(g.a.sim.ammo).toBe(5); expect(g.of("axe").at(-1)).toMatchObject({ by: 1 });
  });
});

describe("powers and items", () => {
  it("Mega Rounds hit harder and bounce off a wall into someone out of sight", () => {
    const g = duel(); g.input(g.a, { buttons: BTN.mega }); g.ticks(2, () => g.input(g.a, {})); expect(g.of("power")[0]).toEqual({ id: 1, power: PW.mega }); g.input(g.a, { buttons: BTN.fire, ...g.aim(g.a, g.b) }); g.ticks(1); expect(g.b.health).toBe(HEALTH - Math.round(RIFLE.damage.chest * POWER.megaDamage));
    // Off the north wall, 2.5 m away: aim at the mirror image of the target
    const h = duel(); h.input(h.a, { buttons: BTN.mega }); h.ticks(1); h.input(h.a, { buttons: BTN.fire, yaw: -Math.atan2(5.2, 5), pitch: -0.03 }); h.ticks(1); expect(h.of("hit")).toHaveLength(1); expect(h.b.health).toBeLessThan(HEALTH);
  });
  it("a giant has 200 extra health while it lasts, and flattens whoever it lands on", () => {
    const g = duel(); g.input(g.a, { buttons: BTN.giant }); g.ticks(30, () => g.input(g.a, {})); expect(g.a.health).toBe(HEALTH + POWER.giantHealth); expect(g.a.flags(g.m.tickNo) & FL.giant).toBeTruthy(); g.place(g.b, g.a.sim.x + 1, g.a.sim.z); g.ticks(6, () => g.input(g.a, { my: 1, yaw: -Math.PI / 2 }));
    expect(g.b.alive).toBe(false); expect(g.of("kill")[0]).toMatchObject({ killer: 1, weapon: CAUSE.stomp }); g.ticks(60 * 7, () => g.input(g.a, {})); expect(g.a.sim.size).toBeCloseTo(1, 1); expect(g.a.health).toBeLessThanOrEqual(HEALTH);
  });
  describe("giant health does not stack", () => {
    const BIG = HEALTH + POWER.giantHealth;
    /** Player one, already a giant, able to press buttons for one tick at a time. */
    const giant = (health = HEALTH) => {
      const g = duel(), step = (buttons = 0) => { g.input(g.a, { buttons }); g.ticks(1); }; g.place(g.b, 30, 30);
      const grow = () => { step(BTN.giant); step(); }; g.a.health = health; grow(); expect(g.a.health).toBe(health + POWER.giantHealth); return { ...g, step, grow };
    };
    it("a power core taken mid-transformation resets the cooldown but allows no second one", () => {
      const g = giant(), it = ARENA.items.find((i) => i.kind === "core")!; g.place(g.a, it.x, it.z); g.a.sim.y = it.y; g.step(BTN.use); expect(g.a.sim.cdGiant).toBe(0); g.place(g.a, -30, -30.5); // Back where there is room to grow
      const left = g.a.sim.giantT; for (let i = 0; i < 5; i++) g.grow();
      expect(g.a.health).toBe(BIG); expect(g.a.sim.giantT).toBeLessThan(left); expect(g.a.sim.cdGiant).toBe(0); expect(g.of("power")).toHaveLength(1);
      while (g.a.sim.giantT > 0) g.step(); g.step(); expect(g.a.health).toBe(HEALTH); g.grow(); expect(g.a.health).toBe(BIG); expect(g.of("power")).toHaveLength(2);
    });
    it.each([["the same command", [BTN.giant]], ["the next command of the same tick", [0, BTN.giant]]])("activated again in %s it expires in", (_, presses) => {
      const g = giant(); g.a.sim.cdGiant = 0; g.a.sim.giantT = 0.001; g.a.budget = 3; for (const buttons of presses) g.input(g.a, { buttons }); g.ticks(1);
      expect(g.of("power")).toHaveLength(2); expect(g.a.sim.giantT).toBeGreaterThan(6); expect(g.a.health).toBe(BIG); g.ticks(60 * 7, () => g.input(g.a, {})); expect(g.a.health).toBe(HEALTH);
    });
    it("armour worn before is kept after, also across back-to-back transformations", () => {
      const g = giant(ARMOR_MAX); g.a.sim.cdGiant = 0; g.a.sim.giantT = 0.001; g.step(BTN.giant); expect(g.a.health).toBe(ARMOR_MAX + POWER.giantHealth);
      g.ticks(60 * 7, () => g.input(g.a, {})); expect(g.a.health).toBe(ARMOR_MAX);
    });
  });
  it("field kits heal, plates add armour, cores reset cooldowns, and they come back later", () => {
    const g = duel(), at = (k: string) => ARENA.items.findIndex((i) => i.kind === k), stand = (i: number) => { const it = ARENA.items[i]!; g.place(g.a, it.x, it.z); g.a.sim.y = it.y; g.ticks(4, () => g.input(g.a, { buttons: BTN.use })); };
    g.a.health = 20; const med = at("med"); g.place(g.a, ARENA.items[med]!.x, ARENA.items[med]!.z); g.a.sim.y = ARENA.items[med]!.y; g.ticks(2); expect(g.m.gone()).not.toContain(med); stand(med); expect(g.a.health).toBeGreaterThan(20); expect(g.of("item").at(-1)).toMatchObject({ on: false, by: 1 }); g.a.health = HEALTH; stand(at("armor")); expect(g.a.health).toBeGreaterThan(HEALTH); expect(g.a.health).toBeLessThanOrEqual(ARMOR_MAX);
    g.a.sim.cdGiant = 25; stand(at("core")); expect(g.a.sim.cdGiant).toBe(0); const n = g.m.gone().length; expect(n).toBe(3); g.place(g.a, -30, -30); g.ticks(60 * 45); expect(g.m.gone()).toHaveLength(3); g.ticks(60 * 140); expect(g.m.gone()).toHaveLength(0);
  });
});

describe("battle royale", () => {
  it("one life each, places are counted, and the last one standing wins", () => {
    const g = setup(3, "meridian"); g.live(); const [a, b, c] = g.p as [Player, Player, Player]; expect(g.of("zone")).toHaveLength(1); expect(g.m.left).toBe(3);
    const kill = (p: Player, q: Player) => { q.health = 1; g.place(p, 0, 0); g.place(q, 0, -6); g.ticks(1); g.input(p, { buttons: BTN.fire, ...g.aim(p, q) }); g.ticks(1); }; g.place(c, 60, -86);
    kill(a, b); expect(b.alive).toBe(false); expect(b.place).toBe(3); expect(g.of("kill")[0].left).toBe(2); g.ticks(300); expect(b.alive).toBe(false); expect(g.m.phase).toBe("live"); kill(a, c); g.ticks(1); expect(c.place).toBe(2); expect(g.m.phase).toBe("ended"); expect(g.of("end")[0]).toMatchObject({ winner: 1, reason: "last" });
  });
  it("starts everyone with a pistol and a knife, and hands over guns", () => {
    const g = setup(2, "meridian"); g.live();
    for (const p of g.p) { expect(p.sim.weapon).toBe(WP.pistol); expect(p.sim.holster).toBe(WP.knife); }
    const gun = g.m.phys.map.items.findIndex((i) => i.kind === "rifle"); expect(gun).toBeGreaterThanOrEqual(0);
    const it = g.m.phys.map.items[gun]!; g.place(g.p[0]!, it.x, it.z); g.p[0]!.sim.y = it.y; g.ticks(4, () => g.input(g.p[0]!, { buttons: BTN.use }));
    expect(g.p[0]!.sim.weapon, `${it.x},${it.y},${it.z} vs ${g.p[0]!.sim.x},${g.p[0]!.sim.y},${g.p[0]!.sim.z}`).toBe(WP.rifle); expect(g.m.gone()).toContain(gun);
    const p = g.p[0]!; expect(p.weapon).toBe(WP.rifle);
    for (const w of [WP.knife, WP.rifle]) { g.input(p, { buttons: BTN.swap }); g.ticks(1); g.input(p, {}); g.ticks(1); expect(p.sim.weapon).toBe(w); expect(p.weapon).toBe(w); }
  });
  describe("one Use press takes at most one weapon", () => {
    const USE = { buttons: BTN.use }, MAG = RIFLE.magazine, PISTOL_AMMO = 5;
    /** Everyone stands on a lone rifle with a part-used pistol; `extra` items lie on the same spot. */
    const armory = (n = 2, extra: string[] = []) => {
      const g = setup(n, "meridian"); g.live();
      const spot = g.m.phys.map.items.find((i) => i.kind === "rifle")!, kinds = ["rifle", ...extra];
      (g.m as { phys: WorldPhysics }).phys = Object.create(g.m.phys, { map: { value: { ...g.m.phys.map, items: kinds.map((kind) => ({ ...spot, kind })) } } });
      const stand = (q: Player) => { g.place(q, spot.x, spot.z); q.sim.y = spot.y; };
      const [a, b] = g.p as [Player, Player]; stand(a); a.sim.ammo = PISTOL_AMMO; g.sent.length = 0;
      const hold = (k: number, q = a) => g.ticks(k, () => g.input(q, USE)), release = (q = a) => { g.input(q, {}); g.ticks(1); };
      const takes = () => g.of("take").length + g.of("item").filter((i) => !i.on).length;
      return { ...g, a, b, stand, hold, release, takes };
    };
    const expectRifle = (g: ReturnType<typeof armory>) => {
      expect(g.a.sim).toMatchObject({ weapon: WP.rifle, ammo: MAG, holster: WP.knife, holsterAmmo: WEAPONS[WP.knife]!.magazine });
      expect(g.m.drops).toHaveLength(1); expect(g.m.drops[0]).toMatchObject({ weapon: WP.pistol, ammo: PISTOL_AMMO });
      expect(g.takes()).toBe(1); expect(g.of("drop")).toHaveLength(1);
    };
    it.each([1, 2, 3, 4, 5, 120])("held for %i ticks", (k) => { const g = armory(); g.hold(k); expectRifle(g); });
    it("pressing again exchanges once, with each gun's own ammunition", () => {
      const g = armory(); g.hold(5); g.a.sim.ammo = 17; g.release(); expect(g.a.sim.weapon).toBe(WP.rifle); g.hold(120);
      expect(g.a.sim).toMatchObject({ weapon: WP.pistol, ammo: PISTOL_AMMO, holster: WP.knife }); expect(g.m.drops).toHaveLength(1); expect(g.m.drops[0]).toMatchObject({ weapon: WP.rifle, ammo: 17 });
      expect(g.takes()).toBe(2); expect(g.of("drop")).toHaveLength(2);
      g.input(g.a, { buttons: BTN.swap }); g.ticks(1); expect(g.a.sim.weapon).toBe(WP.knife);
    });
    it("a tap pressed and released within one server tick still counts, once", () => {
      const g = armory(); g.ticks(3); g.input(g.a, USE); g.input(g.a, {}); g.ticks(1); expect(g.a.sim.prev & BTN.use).toBe(0); expectRifle(g);
      g.ticks(10, () => g.input(g.a, {})); expectRifle(g);
    });
    it("a tap within one server tick works on gear too", () => { const g = armory(2, ["med"]); g.a.health = 20; g.input(g.a, USE); g.input(g.a, {}); g.ticks(1); expect(g.a.health).toBe(80); expect(g.m.gone()).toEqual([0, 1]); });
    it("a release and new press within one server tick is a new press", () => {
      const g = armory(); g.hold(3); g.ticks(3); g.input(g.a, {}); g.input(g.a, USE); g.ticks(1); expect(g.a.sim.weapon).toBe(WP.pistol); g.hold(9); expect(g.takes()).toBe(2);
    });
    it("a network stall while holding is not a new press", () => { const g = armory(); g.hold(3); g.ticks(NET.starveTicks + 10); g.hold(5); expectRifle(g); });
    it("a tap away from any gun is not saved for later", () => { const g = armory(); g.place(g.a, 0, 0); g.input(g.a, USE); g.input(g.a, {}); g.ticks(3); g.stand(g.a); g.ticks(5, () => g.input(g.a, {})); expect(g.a.sim.weapon).toBe(WP.pistol); });
    it("holding Use while walking up to a gun takes it", () => { const g = armory(); g.place(g.a, 0, 0); g.hold(5); g.stand(g.a); g.hold(5); expectRifle(g); });
    it("overlapping guns come one per press, and gear does not use the press up", () => {
      const g = armory(2, ["sniper", "med"]); g.a.health = 20; g.hold(121); expect(g.a.sim.weapon).toBe(WP.rifle); expect(g.a.health).toBe(80); expect(g.m.gone()).toEqual([0, 2]);
      g.release(); g.hold(5); expect(g.a.sim.weapon).toBe(WP.sniper); expect(g.m.gone()).toEqual([0, 1, 2]);
    });
    it("two players contesting a gun: one gets it, and nobody trades back and forth", () => {
      const g = armory(); g.stand(g.b); g.ticks(121, () => { g.input(g.a, USE); g.input(g.b, USE); });
      expect([g.a.sim.weapon, g.b.sim.weapon]).toEqual([WP.rifle, WP.pistol]); expect(g.of("item")).toEqual([{ i: 0, on: false, by: 1 }]);
      const ids = g.of("take").map((t) => t.id); expect(new Set(ids).size).toBe(ids.length); expect(ids.length).toBeLessThanOrEqual(1);
    });
    it("respawning and reconnecting forget the press", () => {
      const g = armory(), clear = { useHeld: false, used: false, canTake: false };
      g.place(g.a, 0, 0); g.hold(2); expect(g.a.canTake).toBe(true); g.m.setConnected(1, false); expect(g.a).toMatchObject(clear);
      g.m.setConnected(1, true); g.hold(2); expect(g.a.canTake).toBe(true); (g.m as any).spawn(g.a); expect(g.a).toMatchObject(clear);
    });
  });
  it("fallout hurts whoever stands in it and nobody else, and ends every match", () => {
    const g = setup(2, "meridian"); g.live(); const [a, b] = g.p as [Player, Player], z = g.m.zone!, w = z.blasts.reduce((p, q) => (p.at < q.at ? p : q)); a.protectedUntil = b.protectedUntil = 0; z.start = g.m.tickNo - (w.at + 3) * 60;
    g.place(a, w.x, w.z); a.sim.y = 0; g.place(b, z.x, z.z); g.ticks(62); expect(a.health).toBeLessThan(HEALTH); expect(b.health).toBe(HEALTH); z.start = g.m.tickNo - (z.closeAt + 2) * 60; g.ticks(60 * 40); expect(g.m.phase).toBe("ended"); expect(g.of("kill").some((k) => k.killer === 0 && k.weapon === CAUSE.blast)).toBe(true);
  });
});

describe("match flow", () => {
  const fight = (g: ReturnType<typeof setup>, a: Player, b: Player) => { // One clean kill
    b.health = 1; g.place(a, -30, -30.5); g.place(b, -24.8, -30.5); g.ticks(1); a.sim.ammo = 30; a.sim.fireCd = 0; g.input(a, { buttons: BTN.fire, ...g.aim(a, b) }); g.ticks(1);
  };
  it("warm-up: respawns after three seconds at full health, and kills do not count", () => {
    const g = setup(2), [a, b] = g.p as [Player, Player]; g.arm(a, WP.rifle); fight(g, a, b); expect(b.alive).toBe(false); expect(a.kills).toBe(0); g.ticks(178); expect(b.alive).toBe(false); g.ticks(3); expect(b.alive).toBe(true); expect(b.health).toBe(HEALTH);
  });
  it("the kill that leaves one standing wins, and is replayable", () => {
    const g = duel(); fight(g, g.a, g.c); expect(g.m.phase).toBe("live"); fight(g, g.a, g.b);
    expect(g.m.phase).toBe("ended"); const end = g.of("end")[0] as ServerMessages["end"]; expect(end).toMatchObject({ winner: 1, reason: "last" });
    const clip = end.clip!; expect(clip).not.toBeNull(); expect(clip.killer).toBe(1); expect(clip.victim).toBe(2);
    // The recorded bullet really does pass through the recorded victim.
    const last = clip.shots.at(-1)!; expect(last.tick).toBe(clip.tick); expect(last.hit).toBe(2);
    const v = clip.frames.at(-1)!.find((e) => e.id === 2)!, d = last.e.map((n, i) => n - last.o[i]!), l = Math.hypot(...d);
    expect(rayBody(v, last.o[0], last.o[1], last.o[2], d[0]! / l, d[1]! / l, d[2]! / l, 50)?.region).toBe(clip.region);
  });
  it("everyone starts somewhere of their own", () => {
    const g = setup(20, "meridian"); g.live(); expect(new Set(g.p.map((p) => `${p.sim.x.toFixed(1)},${p.sim.z.toFixed(1)}`)).size).toBe(20);
  });
  it("when time runs out the healthiest survivor wins", () => {
    const g = duel(); g.a.health = 60; g.c.health = 40; g.ticks(60 * g.m.settings.timeLimit + 5); expect(g.m.phase).toBe("ended"); expect(g.of("end")[0]).toMatchObject({ reason: "time", winner: 2 });
  });
  it("someone who joins a running match watches until the next one", () => {
    const g = duel(), late = g.m.join(9, "Late"); g.ticks(300); expect(late.alive).toBe(false); expect(g.m.left).toBe(3);
  });
  it("majority vote starts a rematch with a clean slate", () => {
    const g = duel(); fight(g, g.a, g.b); (g.m as any).finish("time"); g.m.vote(1, true); expect(g.m.phase).toBe("ended"); g.m.vote(2, true); expect(g.m.phase).toBe("countdown"); expect(g.a.kills).toBe(0); expect(g.a.alive && g.b.alive).toBe(true);
  });
  it("survives players leaving, being shot at and dropping in mid-fight", () => {
    const g = setup(6, "meridian"); g.live(); g.m.leave(2); g.m.setConnected(3, false); g.ticks(120, () => g.input(g.p[0]!, { my: 1, buttons: BTN.fire }));
    g.m.join(2, "New"); g.ticks(60); expect(g.m.players.size).toBe(6); for (const p of g.m.players.values()) { expect(Number.isFinite(p.sim.x)).toBe(true); expect(p.sim.mode).toBeLessThanOrEqual(MODE.climb); }
    for (const id of [1, 2, 3, 4, 5, 6]) g.m.leave(id); g.ticks(700); expect(g.m.phase).not.toBe("live");
  });
  it("other people's shots reach a client with their surface", () => {
    const g = duel(); if (g.m.tickNo % 2) g.ticks(1); g.m.flushed(); g.input(g.a, { buttons: BTN.fire, ...g.aim(g.a, g.b) }); g.ticks(1);
    const s = readSnapshot(g.m.snapshot(2)).shots; expect(s).toHaveLength(1); expect(s[0]!.surface).toBe(SURFACE_BODY); expect(readSnapshot(g.m.snapshot(1)).shots).toHaveLength(0);
  });
});

describe("once the match is won, nothing more happens", () => {
  /** The last two: 1 is about to kill 2, who is next to nothing. */
  function brink(weapon: number = WP.rifle) {
    const g = duel(weapon); g.c.alive = false; g.b.health = 1; g.sent.length = 0; return g;
  }
  const giant = (q: Player) => { q.sim.size = POWER.giantSize; q.sim.giantT = 5; };
  /** Everything sent after "end" that would mean play went on. */
  const after = (g: { sent: Sent[] }) => { const i = g.sent.findIndex((s) => s.type === "end"); expect(i).toBeGreaterThanOrEqual(0); return g.sent.slice(i + 1).map((s) => s.type); };
  const over = (g: ReturnType<typeof brink>, kills = 1) => {
    expect(g.m.phase).toBe("ended"); expect(g.of("end")).toHaveLength(1); expect(g.of("kill")).toHaveLength(kills); expect(after(g)).toEqual([]);
    g.ticks(60, () => g.p.forEach((q) => g.input(q, { buttons: BTN.fire | BTN.use }))); expect(g.of("end")).toHaveLength(1); expect(g.of("kill")).toHaveLength(kills); expect(after(g)).toEqual([]);
  };
  it("a winning shot stops the Giant it kills from stomping the winner in the same tick", () => {
    const g = brink(); giant(g.b); g.place(g.b, g.a.sim.x + 1.2, g.a.sim.z, Math.PI / 2); g.a.health = 1; g.input(g.a, { buttons: BTN.fire, yaw: -Math.PI / 2, pitch: 1.19 }); g.ticks(1);
    expect(g.b.alive).toBe(false); expect(g.a.alive).toBe(true); expect(g.of("end")[0]).toMatchObject({ winner: 1, reason: "last", clip: { killer: 1, victim: 2 } }); expect(readSnapshot(g.m.snapshot(3)).shots).toHaveLength(1); over(g);
  });
  it("a winning shot leaves whatever its owner was reaching for", () => {
    const g = brink(), it = ARENA.items[0]!; g.place(g.a, it.x, it.z); g.place(g.b, it.x, it.z - 5); g.a.health = 50; g.input(g.a, { buttons: BTN.fire | BTN.use, ...g.aim(g.a, g.b) }); g.ticks(1);
    expect(g.b.alive).toBe(false); expect(g.a.health).toBe(50); expect(g.m.gone()).toEqual([]); over(g);
  });
  it("a winning shot stops the arrow that was about to hit the winner", () => {
    const g = brink(); g.arm(g.b, WP.bow); g.a.health = 1; const aim = g.aim(g.b, g.a, 0.8);
    g.ticks(20, () => g.input(g.b, { buttons: BTN.ads, ...aim })); g.input(g.b, { buttons: BTN.fire | BTN.ads, ...aim }); g.ticks(1); expect(g.of("fly")).toHaveLength(1);
    g.input(g.a, { buttons: BTN.fire, ...g.aim(g.a, g.b) }); g.ticks(1); expect(g.b.alive).toBe(false); expect(g.a.alive).toBe(true); expect(g.of("land")).toHaveLength(0); over(g);
  });
  it("a Giant landing on the last two wins once", () => {
    const g = duel(); giant(g.a); g.c.protectedUntil = 0; for (const [q, dx] of [[g.b, 0.6], [g.c, -0.6]] as const) { g.place(q, g.a.sim.x + dx, g.a.sim.z); q.health = 1; } g.ticks(1);
    expect(g.of("end")[0]).toMatchObject({ winner: 1 }); over(g, 2);
  });
  it("the last one standing is not hurt by fallout in the tick that wins", () => {
    const g = setup(3, "meridian"); g.live(); const z = g.m.zone!, w = z.blasts.reduce((p, q) => (p.at < q.at ? p : q)); z.start = g.m.tickNo - (w.at + 3) * 60; g.sent.length = 0;
    for (const q of g.p) { Object.assign(q.sim, { x: w.x, z: w.z }); q.health = 0.001; } g.ticks(6);
    expect(g.of("end")).toHaveLength(1); expect(g.of("end")[0]).toMatchObject({ reason: "last", winner: 3 }); expect(g.of("kill")).toHaveLength(2); expect(g.m.left).toBe(1); expect(after(g)).toEqual([]);
  });
  it("finishing twice counts once, and the next phase still follows", () => {
    const g = brink(); g.input(g.a, { buttons: BTN.fire, ...g.aim(g.a, g.b) }); g.ticks(1); const ends = g.m.phaseEnd; g.ticks(5);
    (g.m as unknown as { finish(r: string): void }).finish("time"); expect(g.of("end")).toHaveLength(1); expect(g.m.phaseEnd).toBe(ends);
    g.input(g.b, {}); g.input(g.b, {}); g.ticks(1); expect(g.b.queue).toHaveLength(0);
    g.ticks(ends - g.m.tickNo + 1); expect(g.m.phase).toBe("waiting"); expect(g.p.every((q) => q.alive && q.health === HEALTH)).toBe(true);
  });
});

describe("how far an arrow or tomahawk flew", () => {
  /** Lets go at a still target, then moves the thrower every tick. Returns what everyone was told. */
  const shoot = (weapon: number, along: number) => {
    const g = duel(weapon); g.place(g.b, -8, -30.5, Math.PI / 2); g.place(g.a, -20, -30.5, -Math.PI / 2); g.b.health = 175; g.ticks(1);
    const aim = { ...g.aim(g.a, g.b, 0.8) }; g.ticks(20, () => g.input(g.a, { buttons: BTN.ads, ...aim })); g.b.health = 1; g.sent.length = 0;
    g.input(g.a, { buttons: BTN.fire | BTN.ads, ...aim }); g.ticks(1);
    const from = { ...g.of("fly")[0] }; for (let i = 0; i < 60 && g.b.alive; i++) { g.a.sim.x += along; g.input(g.a, aim); g.ticks(1); }
    const land = g.of("land")[0], kill = g.of("kill")[0], flown = Math.hypot(land.x - from.x, land.y - from.y, land.z - from.z);
    return { land, kill, flown, clip: (g.m as any).bestClip.distance as number, gap: Math.hypot(g.a.sim.x - land.x, g.a.sim.z - land.z) };
  };
  for (const [name, w] of [["arrow", WP.bow], ["tomahawk", WP.tomahawk]] as const) it(`${name}: from launch to impact, wherever the thrower has gone since`, () => {
    const still = shoot(w, 0), near = shoot(w, 0.4), away = shoot(w, -0.4);
    expect(still.flown).toBeGreaterThan(8); expect(near.gap).toBeLessThan(still.gap - 1); expect(away.gap).toBeGreaterThan(still.gap + 1);
    for (const s of [still, near, away]) { expect(s.land).toMatchObject({ x: still.land.x, y: still.land.y, z: still.land.z }); expect(s.kill.distance).toBe(Math.round(s.flown)); expect(s.clip).toBeCloseTo(s.flown, 0); expect(s.clip).toBe(still.clip); }
  });
});

describe("the world below", () => {
  it("somebody who ever drops out of the map dies, so the match can end", () => {
    const g = setup(3, "meridian"); g.live(); g.p[0]!.sim.y = -40; g.p[0]!.sim.grounded = 0; g.ticks(12); expect(g.p[0]!.alive).toBe(false); expect(g.of("kill")[0]).toMatchObject({ killer: 0, victim: 1 });
  });
});
