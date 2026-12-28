import { beforeAll, describe, expect, it } from "vitest";
import {
  ARMOR_MAX, BTN, CAUSE, FL, HEALTH, MODE, MOVE, NET, OUTPOST, POWER, PW, REGION, WEAPONS, WP, SURFACE_BODY, WorldPhysics, bodyJoints, eyePosition, initPhysics, rayBody, readCommand,
  readSnapshot, mapAt, weaponDamage, writeCommand, Writer, quantizeCommand, type Command, type ModeId, type ServerMessages,
} from "@winkit/shared";
import { Match } from "../../server/src/game/match";
import type { Player } from "../../server/src/game/player";
import { cmd } from "./helpers";

const RIFLE = WEAPONS[WP.rifle]!;
let phys: WorldPhysics, big: WorldPhysics;
beforeAll(async () => { await initPhysics(); phys = new WorldPhysics(OUTPOST); big = new WorldPhysics(mapAt(1)); });

type Sent = { to: number | null; type: keyof ServerMessages; msg: any };
function setup(n: number, mode: ModeId = "ffa", weapons: number[] = []) {
  const sent: Sent[] = [];
  const m = new Match({ mode, isPrivate: true, seed: 7 }, mode === "br" ? big : phys, { send: (to, type, msg) => { sent.push({ to, type, msg }); } });
  const p: Player[] = [];
  for (let i = 1; i <= n; i++) p.push(m.join(i, `P${i}`, weapons[i - 1] ?? 0));
  const seq = new Map<number, number>();
  const input = (q: Player, c: Partial<Command>) => { const s = (seq.get(q.id) ?? 0) + 1; seq.set(q.id, s); m.command(q.id, cmd({ yaw: q.sim.yaw, pitch: q.sim.pitch, view: m.tickNo, ...c, seq: s })); };
  const ticks = (k: number, each?: () => void) => { for (let i = 0; i < k; i++) { each?.(); m.tick(); } };
  const live = () => { m.requestStart(1); ticks(60 * (mode === "br" ? 10 : 5) + 2, () => p.forEach((q) => input(q, {}))); expect(m.phase).toBe("live"); };
  /** Puts a player on open ground, settled and unprotected. */
  const place = (q: Player, x: number, z: number, yaw = 0) => {
    Object.assign(q.sim, { x, y: 0, z, vx: 0, vy: 0, vz: 0, yaw, pitch: 0, grounded: 1 }); q.protectedUntil = 0; q.clearHistory(); q.record(m.tickNo);
  };
  const aim = (a: Player, b: Player, h = 0.75) => {
    const e = eyePosition(a.sim), t = { x: b.sim.x, y: b.sim.y + b.sim.eye * h, z: b.sim.z };
    return { yaw: Math.atan2(-(t.x - e.x), -(t.z - e.z)), pitch: Math.atan2(t.y - e.y, Math.hypot(t.x - e.x, t.z - e.z)) };
  };
  return { m, p, sent, input, ticks, live, place, aim, of: (t: keyof ServerMessages) => sent.filter((s) => s.type === t).map((s) => s.msg) };
}
/** Two players 10 m apart in the open north yard. */
function duel(mode: ModeId = "ffa", weapons: number[] = []) {
  const g = setup(2, mode, weapons); g.live();
  const [a, b] = g.p as [Player, Player];
  g.place(a, -30, -30.5, -Math.PI / 2); g.place(b, -24.8, -30.5, Math.PI / 2);
  // Clear of the barrier at -22; settle one tick.
  g.ticks(1);
  g.sent.length = 0;
  return { ...g, a, b };
}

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
    for (const w of [WP.bow, WP.tomahawk]) { const g = duel("ffa", [w]); g.b.health = 175; g.ticks(20, () => g.input(g.a, { buttons: BTN.ads, ...g.aim(g.a, g.b, 0.8) })); g.input(g.a, { buttons: BTN.fire | BTN.ads, ...g.aim(g.a, g.b, 0.8) }); g.ticks(1); expect(g.of("fly")).toHaveLength(1); g.ticks(20, () => g.input(g.a, {})); expect(g.of("hit"), WEAPONS[w]!.name).toHaveLength(1); expect(g.b.health).toBeLessThan(110); expect(g.of("land")).toHaveLength(1); }
  });
  it("a thrown tomahawk stays where it lands until its owner walks over it", () => {
    const g = duel("ffa", [WP.tomahawk]); g.place(g.b, 30, 30); g.input(g.a, { buttons: BTN.fire, yaw: Math.PI / 2, pitch: -0.05 }); g.ticks(60, () => g.input(g.a, {})); expect(g.a.sim.ammo).toBe(4); expect(g.m.axes).toHaveLength(1);
    const x = g.m.axes[0]!; g.place(g.b, x.x + 0.6, x.z); g.ticks(12); expect(g.m.axes).toHaveLength(1); g.place(g.b, 30, 30); g.place(g.a, x.x + 0.6, x.z); g.ticks(12, () => g.input(g.a, {})); expect(g.m.axes).toHaveLength(1); g.ticks(4, () => g.input(g.a, { buttons: BTN.use })); expect(g.m.axes).toHaveLength(0); expect(g.a.sim.ammo).toBe(5); expect(g.of("axe").at(-1)).toMatchObject({ by: 1 });
  });
  it.each<ModeId>(["ffa", "tdm"])("a new weapon chosen in a %s fight arrives with the next life", (mode) => {
    const g = duel(mode), inputs: Partial<Command>[] = [{}, { my: 1 }, { buttons: BTN.fire, pitch: 0.5 }, { buttons: BTN.swap }];
    const play = (k: number) => { let i = 0; g.ticks(k, () => g.input(g.a, inputs[Math.floor(i++ / 10) % inputs.length]!)); };
    g.m.chooseWeapon(1, WP.sniper); play(120); expect(g.a.weapon).toBe(WP.sniper); expect(g.a.sim.weapon).toBe(WP.rifle);
    g.m.chooseWeapon(1, WP.bow); for (const bad of [999, 1.5, NaN, WP.knife]) g.m.chooseWeapon(1, bad); play(120);
    expect(g.a.weapon).toBe(WP.bow); expect(g.a.sim.weapon).toBe(WP.rifle); expect(g.a.sim.ammo).toBeLessThan(RIFLE.magazine);
    g.place(g.a, -30, -30.5, -Math.PI / 2); g.a.health = 1; g.input(g.b, { buttons: BTN.fire, ...g.aim(g.b, g.a) }); g.ticks(1); expect(g.a.alive).toBe(false); expect(g.a.sim.weapon).toBe(WP.rifle);
    g.ticks(185); expect(g.a.alive).toBe(true); expect(g.a.sim.weapon).toBe(WP.bow); expect(g.a.sim.ammo).toBe(WEAPONS[WP.bow]!.magazine);
    g.ticks(10, () => g.input(g.a, {})); expect(g.a.weapon).toBe(WP.bow); expect(g.a.sim.weapon).toBe(WP.bow);
  });
  it("a weapon chosen before the match is in hand at once", () => {
    const g = setup(2); g.m.chooseWeapon(1, WP.sniper); expect(g.p[0]!.sim.weapon).toBe(WP.sniper); expect(g.p[0]!.sim.ammo).toBe(WEAPONS[WP.sniper]!.magazine);
    g.live(); expect(g.p[0]!.weapon).toBe(WP.sniper); expect(g.p[0]!.sim.weapon).toBe(WP.sniper);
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
      const g = giant(), it = OUTPOST.items.find((i) => i.kind === "core")!; g.place(g.a, it.x, it.z); g.a.sim.y = it.y; g.step(BTN.use); expect(g.a.sim.cdGiant).toBe(0); g.place(g.a, -30, -30.5); // Back where there is room to grow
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
    const g = duel(), at = (k: string) => OUTPOST.items.findIndex((i) => i.kind === k), stand = (i: number) => { const it = OUTPOST.items[i]!; g.place(g.a, it.x, it.z); g.a.sim.y = it.y; g.ticks(4, () => g.input(g.a, { buttons: BTN.use })); };
    g.a.health = 20; const med = at("med"); g.place(g.a, OUTPOST.items[med]!.x, OUTPOST.items[med]!.z); g.a.sim.y = OUTPOST.items[med]!.y; g.ticks(2); expect(g.m.gone()).not.toContain(med); stand(med); expect(g.a.health).toBeGreaterThan(20); expect(g.of("item").at(-1)).toMatchObject({ on: false, by: 1 }); g.a.health = HEALTH; stand(at("armor")); expect(g.a.health).toBeGreaterThan(HEALTH); expect(g.a.health).toBeLessThanOrEqual(ARMOR_MAX);
    g.a.sim.cdGiant = 25; stand(at("core")); expect(g.a.sim.cdGiant).toBe(0); const n = g.m.gone().length; expect(n).toBe(3); g.place(g.a, -30, -30); g.ticks(60 * 45); expect(g.m.gone()).toHaveLength(3); g.ticks(60 * 140); expect(g.m.gone()).toHaveLength(0);
  });
});

describe("battle royale", () => {
  it("one life each, places are counted, and the last one standing wins", () => {
    const g = setup(3, "br"); g.live(); const [a, b, c] = g.p as [Player, Player, Player]; expect(g.of("zone")).toHaveLength(1); expect(g.m.left).toBe(3);
    const kill = (p: Player, q: Player) => { q.health = 1; g.place(p, 0, 0); g.place(q, 0, -6); g.ticks(1); g.input(p, { buttons: BTN.fire, ...g.aim(p, q) }); g.ticks(1); }; g.place(c, 60, -86);
    kill(a, b); expect(b.alive).toBe(false); expect(b.place).toBe(3); expect(g.of("kill")[0].left).toBe(2); g.ticks(300); expect(b.alive).toBe(false); expect(g.m.phase).toBe("live"); kill(a, c); g.ticks(1); expect(c.place).toBe(2); expect(g.m.phase).toBe("ended"); expect(g.of("end")[0]).toMatchObject({ winner: 1, reason: "last" });
  });
  it("starts everyone with a pistol and a knife, and ignores weapon choice", () => {
    const g = setup(2, "br", [WP.sniper, WP.minigun]); g.live();
    for (const p of g.p) { expect(p.sim.weapon).toBe(WP.pistol); expect(p.sim.holster).toBe(WP.knife); }
    g.m.chooseWeapon(1, WP.rifle); expect(g.p[0]!.sim.weapon).toBe(WP.pistol);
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
      const g = setup(n, "br"); g.live();
      const spot = g.m.phys.map.items.find((i) => i.kind === "rifle")!, kinds = ["rifle", ...extra];
      g.m.phys = Object.create(g.m.phys, { map: { value: { ...g.m.phys.map, items: kinds.map((kind) => ({ ...spot, kind })) } } });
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
    const g = setup(2, "br"); g.live(); const [a, b] = g.p as [Player, Player], z = g.m.zone!, w = z.blasts.reduce((p, q) => (p.at < q.at ? p : q)); a.protectedUntil = b.protectedUntil = 0; z.start = g.m.tickNo - (w.at + 3) * 60;
    g.place(a, w.x, w.z); a.sim.y = 0; g.place(b, z.x, z.z); g.ticks(62); expect(a.health).toBeLessThan(HEALTH); expect(b.health).toBe(HEALTH); z.start = g.m.tickNo - (z.closeAt + 2) * 60; g.ticks(60 * 40); expect(g.m.phase).toBe("ended"); expect(g.of("kill").some((k) => k.killer === 0 && k.weapon === CAUSE.blast)).toBe(true);
  });
});

describe("match flow", () => {
  const fight = (g: ReturnType<typeof setup>, a: Player, b: Player) => { // One clean kill
    b.health = 1; g.place(a, -30, -30.5); g.place(b, -24.8, -30.5); g.ticks(1); a.sim.ammo = 30; a.sim.fireCd = 0; g.input(a, { buttons: BTN.fire, ...g.aim(a, b) }); g.ticks(1);
  };
  it("respawns after three seconds at full health", () => {
    const g = duel(); fight(g, g.a, g.b); expect(g.b.alive).toBe(false); g.ticks(178); expect(g.b.alive).toBe(false); g.ticks(3); expect(g.b.alive).toBe(true); expect(g.b.health).toBe(HEALTH);
  });
  it("FFA: first to 25 wins, everyone is an enemy, and the winning kill is replayable", () => {
    const g = setup(3); g.live(); const [a, b] = g.p as [Player, Player];
    for (let i = 0; i < 25; i++) { expect(g.m.phase).toBe("live"); fight(g, a, b); if (i < 24) g.ticks(182); }
    expect(g.m.phase).toBe("ended"); const end = g.of("end")[0] as ServerMessages["end"]; expect(end.winner).toBe(1);
    const clip = end.clip!; expect(clip).not.toBeNull(); expect(clip.killer).toBe(1); expect(clip.victim).toBe(2);
    // The recorded bullet really does pass through the recorded victim.
    const last = clip.shots.at(-1)!; expect(last.tick).toBe(clip.tick); expect(last.hit).toBe(2);
    const v = clip.frames.at(-1)!.find((e) => e.id === 2)!, d = last.e.map((n, i) => n - last.o[i]!), l = Math.hypot(...d);
    expect(rayBody(v, last.o[0], last.o[1], last.o[2], d[0]! / l, d[1]! / l, d[2]! / l, 50)?.region).toBe(clip.region);
  });
  it("TDM: teams balance, friendly fire is off, team score counts", () => {
    const g = setup(4, "tdm"); g.live(); const [a, b, c] = g.p as [Player, Player, Player]; expect(g.m.count(1)).toBe(2); expect(g.m.count(2)).toBe(2);
    g.place(a, -30, -30.5); g.place(c, -24.8, -30.5); g.ticks(1); g.input(a, { buttons: BTN.fire, ...g.aim(a, c) }); g.ticks(1); expect(c.health).toBe(HEALTH);
    g.place(c, 30, 30.5); fight(g, a, b); expect(g.m.score[a.team]).toBe(1);
    g.m.score[a.team] = 49; g.ticks(200); fight(g, a, b); expect(g.m.phase).toBe("ended"); expect(g.of("end")[0].winnerTeam).toBe(a.team);
  });
  it("teams start on their own side", () => {
    const g = setup(20, "tdm"); g.live(); for (const p of g.p) expect(Math.sign(p.sim.x)).toBe(p.team === 1 ? -1 : 1);
    const spots = new Set(g.p.map((p) => `${p.sim.x.toFixed(1)},${p.sim.z.toFixed(1)}`)); expect(spots.size).toBe(20);
  });
  it("time limit ends the match on the higher score", () => {
    const g = duel("tdm"); fight(g, g.a, g.b); g.ticks(60 * 600 + 5); expect(g.m.phase).toBe("ended"); expect(g.of("end")[0]).toMatchObject({ reason: "time", winnerTeam: g.a.team });
  });
  it("majority vote starts a rematch with a clean slate", () => {
    const g = duel(); fight(g, g.a, g.b); (g.m as any).finish("time"); g.m.vote(1, true); expect(g.m.phase).toBe("ended"); g.m.vote(2, true); expect(g.m.phase).toBe("countdown"); expect(g.a.kills).toBe(0); expect(g.a.alive && g.b.alive).toBe(true);
  });
  it("survives players leaving, being shot at and dropping in mid-fight", () => {
    const g = setup(6, "tdm"); g.live(); g.m.leave(2); g.m.setConnected(3, false); g.ticks(120, () => g.input(g.p[0]!, { my: 1, buttons: BTN.fire }));
    g.m.join(2, "New", 3); g.ticks(60); expect(g.m.players.size).toBe(6); for (const p of g.m.players.values()) { expect(Number.isFinite(p.sim.x)).toBe(true); expect(p.sim.mode).toBeLessThanOrEqual(MODE.climb); }
    for (const id of [1, 2, 3, 4, 5, 6]) g.m.leave(id); g.ticks(700); expect(g.m.phase).not.toBe("live");
  });
  it("other people's shots reach a client with their surface", () => {
    const g = duel(); if (g.m.tickNo % 2) g.ticks(1); g.m.flushed(); g.input(g.a, { buttons: BTN.fire, ...g.aim(g.a, g.b) }); g.ticks(1);
    const s = readSnapshot(g.m.snapshot(2)).shots; expect(s).toHaveLength(1); expect(s[0]!.surface).toBe(SURFACE_BODY); expect(readSnapshot(g.m.snapshot(1)).shots).toHaveLength(0);
  });
});

describe("once the match is won, nothing more happens", () => {
  /** Three or more in the open: 1 is one kill short of winning, about to kill 2, and 3 (a Giant) stands over 4. */
  function brink(weapon = 0) {
    const g = setup(4, "ffa", [weapon]); g.live(); const [a, b, c, d] = g.p as [Player, Player, Player, Player];
    g.place(a, -30, -30.5, -Math.PI / 2); g.place(b, -24.8, -30.5, Math.PI / 2); g.place(c, 20, 30.5); g.place(d, 20.5, 30.5); g.ticks(1);
    a.kills = g.m.rules.scoreToWin - 1; b.health = 1; g.sent.length = 0;
    return { ...g, a, b, c, d };
  }
  const giant = (q: Player) => { q.sim.size = POWER.giantSize; q.sim.giantT = 5; };
  /** Everything sent after "end" that would mean play went on. */
  const after = (g: { sent: Sent[] }) => { const i = g.sent.findIndex((s) => s.type === "end"); expect(i).toBeGreaterThanOrEqual(0); return g.sent.slice(i + 1).map((s) => s.type); };
  const over = (g: ReturnType<typeof brink>, kills = 1) => {
    expect(g.m.phase).toBe("ended"); expect(g.of("end")).toHaveLength(1); expect(g.of("kill")).toHaveLength(kills); expect(after(g)).toEqual([]);
    g.ticks(60, () => g.p.forEach((q) => g.input(q, { buttons: BTN.fire | BTN.use }))); expect(g.of("end")).toHaveLength(1); expect(g.of("kill")).toHaveLength(kills); expect(after(g)).toEqual([]);
  };
  it("a winning shot stops a Giant from stomping someone in the same tick", () => {
    const g = brink(); giant(g.c); g.d.health = 1; g.input(g.a, { buttons: BTN.fire, ...g.aim(g.a, g.b) }); g.ticks(1);
    expect(g.b.alive).toBe(false); expect(g.d.alive).toBe(true); expect(g.of("end")[0]).toMatchObject({ winner: 1, reason: "score", clip: { killer: 1, victim: 2 } }); expect(readSnapshot(g.m.snapshot(4)).shots).toHaveLength(1); over(g);
  });
  it("a winning shot stops commands still to come from taking anything", () => {
    const g = brink(), i = g.m.phys.map.items.findIndex((q) => q.kind === "med"), it = g.m.phys.map.items[i]!; g.d.health = 50; g.place(g.d, it.x, it.z); g.d.sim.y = it.y;
    g.input(g.d, { buttons: BTN.use }); g.input(g.a, { buttons: BTN.fire, ...g.aim(g.a, g.b) }); g.ticks(1);
    expect(g.d.health).toBe(50); expect(g.m.gone()).toEqual([]); over(g);
  });
  it("a winning arrow stops the stomps, the healing and the other arrows", () => {
    const g = brink(WP.bow), aim = () => g.aim(g.a, g.b, 0.8);
    g.ticks(20, () => g.input(g.a, { buttons: BTN.ads, ...aim() })); g.input(g.a, { buttons: BTN.fire | BTN.ads, ...aim() }); g.ticks(1); g.d.hurtTick = -999;
    for (let i = 0; i < 40 && g.m.phase === "live"; i++) { giant(g.c); g.d.protectedUntil = g.m.tickNo + 1; const f = (g.m as any).flyers[0]; if (f && Math.abs(f.x - g.b.sim.x) < f.vx / 60 + 0.6) { g.d.protectedUntil = 0; g.d.health = 1; } g.input(g.a, aim()); g.ticks(1); }
    expect(g.b.alive).toBe(false); expect(g.d.alive).toBe(true); expect(g.d.health).toBe(1); expect(g.of("land")).toHaveLength(1); over(g);
  });
  it("a winning stomp is the last one, even with others underfoot and other Giants about", () => {
    const g = brink(); g.a.kills = 0; g.c.kills = g.m.rules.scoreToWin - 1; giant(g.c); giant(g.a); g.b.health = g.d.health = 1; g.place(g.b, 19.5, 30.5); g.place(g.d, 20.5, 30.5); g.ticks(1);
    expect([g.b, g.d].filter((q) => q.alive)).toHaveLength(1); expect(g.of("end")[0]).toMatchObject({ winner: 3 }); over(g);
    const h = brink(); h.a.kills = 0; h.c.kills = h.m.rules.scoreToWin - 1; giant(h.c); giant(h.d); h.place(h.d, 0, 30.5); h.place(h.a, 20.5, 30.5); h.place(h.b, 0.5, 30.5); h.a.health = h.b.health = 1; h.ticks(1);
    expect(h.a.alive).toBe(false); expect(h.b.alive).toBe(true); over(h);
  });
  it("the last one standing is not hurt by fallout in the tick that wins", () => {
    const g = setup(3, "br"); g.live(); const z = g.m.zone!, w = z.blasts.reduce((p, q) => (p.at < q.at ? p : q)); z.start = g.m.tickNo - (w.at + 3) * 60; g.sent.length = 0;
    for (const q of g.p) { Object.assign(q.sim, { x: w.x, z: w.z }); q.health = 0.001; } g.ticks(6);
    expect(g.of("end")).toHaveLength(1); expect(g.of("end")[0]).toMatchObject({ reason: "last", winner: 3 }); expect(g.of("kill")).toHaveLength(2); expect(g.m.left).toBe(1); expect(after(g)).toEqual([]);
  });
  it("finishing twice counts once, and the next phase still follows", () => {
    const g = brink(); g.input(g.a, { buttons: BTN.fire, ...g.aim(g.a, g.b) }); g.ticks(1); const ends = g.m.phaseEnd; g.ticks(5);
    (g.m as unknown as { finish(r: string): void }).finish("time"); expect(g.of("end")).toHaveLength(1); expect(g.m.phaseEnd).toBe(ends);
    g.input(g.d, {}); g.input(g.d, {}); g.ticks(1); expect(g.d.queue).toHaveLength(0);
    g.ticks(ends - g.m.tickNo + 1); expect(g.m.phase).toBe("waiting"); expect(g.p.every((q) => q.alive && q.health === HEALTH)).toBe(true);
  });
});

describe("how far an arrow or tomahawk flew", () => {
  /** Lets go at a still target, then moves the thrower every tick. Returns what everyone was told. */
  const shoot = (weapon: number, along: number) => {
    const g = duel("ffa", [weapon]); g.place(g.b, -8, -30.5, Math.PI / 2); g.place(g.a, -20, -30.5, -Math.PI / 2); g.b.health = 175; g.ticks(1);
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
