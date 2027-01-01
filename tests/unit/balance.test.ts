import { describe, expect, it } from "vitest";
import { HEALTH, REGION, RIDE, VEHICLES, WEAPONS, WP, defaultBuildRules, weaponDamage, type WeaponDef, type WeaponId } from "@winkit/shared";

const HIP = 10; // Nearer than this nobody aims
/** Seconds from the first shot until `shots` have gone: charging, waiting between bursts and reloading a gun that is empty all count. */
const salvoTime = (g: WeaponDef, shots: number, aimed: boolean): number => { let t = g.spin; for (let i = 1; i < shots; i++) t += (i % g.magazine === 0 ? g.reloadEmpty : g.salvo && (aimed || !g.salvo.aimed) && i % g.salvo.count === 0 ? g.salvo.wait : g.interval) + (g.charges ? g.spin : 0); return t; };
/** Seconds from the first shot, spin-up included, until a healthy person falls to hits on the chest. */
const toKill = (id: WeaponId, distance: number, region: number = REGION.chest) => {
  const g = WEAPONS[WP[id]]!, hit = weaponDamage(WP[id], region, distance) * (g.pellets?.count ?? 1) + (g.blast?.damage ?? 0), shots = Math.ceil(HEALTH / hit);
  return distance > g.range ? Infinity : salvoTime(g, shots, distance > HIP) + (g.flight ? distance / g.flight.speed : 0);
};
const FOUND: WeaponId[] = ["rifle", "sniper", "bow", "tomahawk", "minigun", "shotgun", "smg", "marksman", "revolver", "launcher", "lmg", "burst", "double", "crossbow", "carbine", "lever", "machine", "rail", "stars", "skyglass", "sixfoot", "desert", "slug", "whisper", "saddle", "coil", "stitch", "quarrel", "needle", "rivet"];

describe("no weapon is best everywhere", () => {
  it("nothing that fires fast kills quicker than people can answer", () => {
    for (const id of ["rifle", "minigun", "pistol", "smg", "marksman", "revolver", "lmg", "carbine", "lever", "machine", "rivet"] as const) for (const d of [3, 20, 60]) { expect(toKill(id, d), `${id} at ${d} m`).toBeGreaterThan(0.33); expect(toKill(id, d, REGION.head), `${id} to the head at ${d} m`).toBeGreaterThan(0.12); }
  });
  it("one bullet to the body kills from a sniper only, which pays with the slowest second shot", () => {
    const onceIds = new Set(["sniper", "skyglass", "sixfoot"]);
    for (const g of WEAPONS) { const once = weaponDamage(WP[g.id], REGION.chest, 1) >= HEALTH; expect(once, g.id).toBe(onceIds.has(g.id)); if (!once && !g.pellets && !g.blast && !g.poison) expect(g.interval, g.id).toBeLessThan(WEAPONS[WP.sniper]!.interval / 2); if (!once) expect(g.interval, g.id).toBeLessThan(WEAPONS[WP.sniper]!.interval); }
    expect(WEAPONS[WP.skyglass]!.zoom).toBeLessThan(WEAPONS[WP.sniper]!.zoom / 2); expect(WEAPONS[WP.sixfoot]!.interval).toBeGreaterThan(WEAPONS[WP.sniper]!.interval);
  });
  it("a shotgun ends it with one good hit across a room, and not across a street", () => { expect(toKill("shotgun", 5)).toBe(0); expect(toKill("shotgun", 14)).toBeGreaterThan(0.8); expect(toKill("shotgun", 24)).toBeGreaterThan(2); });
  it("a grenade has to touch somebody to kill, and flies slowly enough to dodge", () => { const g = WEAPONS[WP.launcher]!; expect(g.blast!.damage).toBeLessThan(HEALTH); expect(toKill("launcher", 30)).toBeGreaterThan(0.7); });
  it("the submachine gun beats the rifle in a room and loses to it across a field", () => { expect(toKill("smg", 8)).toBeLessThan(toKill("rifle", 8) * 1.1); expect(toKill("smg", 50)).toBeGreaterThan(toKill("rifle", 50) * 1.3); });
  it("the marksman rifle loses a room to the assault rifle and wins a field from it", () => { expect(toKill("marksman", 20)).toBeGreaterThan(toKill("rifle", 20)); expect(toKill("marksman", 80)).toBeLessThan(toKill("rifle", 80) * 0.9); });
  it("the pistol is worse than the rifle, but not hopeless up close", () => {
    for (const d of [5, 30, 60]) expect(toKill("pistol", d)).toBeGreaterThan(toKill("rifle", d)); expect(toKill("pistol", 10)).toBeLessThan(toKill("rifle", 10) * 1.7);
  });
  it("a quiet gun pays for it in the open, a burst for its group, and a sniper for its one shot", () => {
    for (const d of [5, 20, 45]) expect(toKill("carbine", d), `${d} m`).toBeGreaterThan(toKill("rifle", d)); expect(toKill("burst", 10)).toBeGreaterThan(toKill("rifle", 10) * 1.1);
    expect(WEAPONS[WP.sniper]!.adsTime).toBeGreaterThan(WEAPONS[WP.rifle]!.adsTime * 1.8); for (const id of ["skyglass", "sixfoot"] as const) expect(WEAPONS[WP[id]]!.adsTime).toBeGreaterThan(WEAPONS[WP.sniper]!.adsTime);
  });
  it("the minigun rules up close and fades, the rifle takes over further out", () => {
    const run = (d: number) => toKill("minigun", d) - WEAPONS[WP.minigun]!.spin; expect(run(8)).toBeLessThan(toKill("rifle", 8)); expect(toKill("minigun", 45)).toBeGreaterThan(toKill("rifle", 45) * 1.3);
  });
  it("everything found on the ground is within reach of the others at its own distance", () => {
    const home: Record<string, number> = { rifle: 30, sniper: 90, bow: 30, tomahawk: 10, minigun: 8, shotgun: 5, smg: 10, marksman: 70, revolver: 20, launcher: 15, lmg: 40, burst: 35, double: 4, crossbow: 25, carbine: 20, lever: 30, machine: 6, rail: 90, stars: 8, skyglass: 120, sixfoot: 140, desert: 35, slug: 40, whisper: 55, saddle: 50, coil: 100, stitch: 45, quarrel: 25, needle: 28, rivet: 8 };
    for (const id of FOUND) expect(toKill(id, home[id]!, id === "crossbow" || id === "quarrel" ? REGION.head : REGION.chest), id).toBeLessThan(0.9); // A crossbow has one bolt: it is for heads
  });
  it("a poison dart is slow and quiet, and one of them alone never kills", () => {
    const g = WEAPONS[WP.blowdart]!, whole = g.damage.chest + g.poison!.perSecond * g.poison!.seconds; expect(whole).toBeGreaterThan(HEALTH * 0.7); expect(whole).toBeLessThan(HEALTH); expect(g.sound).toBeLessThan(WEAPONS[WP.carbine]!.sound); expect(toKill("blowdart", 20)).toBeGreaterThan(toKill("rifle", 20) * 2);
  });
  it("the rivet gun opens walls and stops drivers faster than any rifle, and loses to one on foot", () => {
    const g = WEAPONS[WP.rivet]!, rifle = WEAPONS[WP.rifle]!, wall = defaultBuildRules().health, down = (w: WeaponDef): number => (Math.ceil(wall / (w.damage.chest * (w.breach ?? 1))) - 1) * w.interval;
    expect(down(g)).toBeLessThan(down(rifle) / 2); expect(toKill("rivet", 8)).toBeGreaterThan(toKill("smg", 8) * 1.3); expect(toKill("rivet", 30)).toBeGreaterThan(toKill("rifle", 30) * 1.8);
    const driver = (w: WeaponDef): number => (Math.ceil(HEALTH / Math.round(w.damage.chest * (w.pierces ? 1 : 1 - VEHICLES[RIDE.monster]!.armor))) - 1) * w.interval; expect(driver(g)).toBeLessThan(driver(rifle)); expect(WEAPONS.filter((w) => w.pierces).map((w) => w.id)).toEqual(["rivet"]);
  });
  it("each of the later weapons is the best of its kind at one thing and worse than its nearest neighbour at another", () => {
    const w = (id: WeaponId) => WEAPONS[WP[id]]!;
    expect(w("lmg").magazine).toBeGreaterThan(w("rifle").magazine * 2); expect(w("lmg").adsTime).toBeGreaterThan(w("rifle").adsTime * 1.5);
    expect(toKill("burst", 30, REGION.head)).toBeLessThan(toKill("rifle", 30, REGION.head)); expect(toKill("burst", 30)).toBeGreaterThan(toKill("rifle", 30));
    expect(toKill("double", 5)).toBe(0); expect(toKill("double", 14)).toBeGreaterThan(toKill("shotgun", 14)); expect(w("double").magazine).toBe(2);
    expect(w("carbine").sound).toBeLessThan(w("rifle").sound / 3); expect(toKill("carbine", 45)).toBeGreaterThan(toKill("rifle", 45));
    expect(w("lever").interval).toBeGreaterThan(w("marksman").interval); expect(w("lever").damage.chest).toBeGreaterThan(w("marksman").damage.chest);
    expect(w("machine").sprintOut).toBeLessThan(w("smg").sprintOut); expect(w("machine").speed).toBeGreaterThan(w("smg").speed); expect(toKill("machine", 25)).toBeGreaterThan(toKill("smg", 25));
    expect(toKill("rail", 120)).toBeLessThan(toKill("sniper", 120) + 1.2); expect(w("rail").damage.chest).toBeLessThan(HEALTH); expect(toKill("crossbow", 25)).toBeLessThan(0.9 + w("crossbow").reloadEmpty);
  });
});
