import { beforeAll, describe, expect, it } from "vitest";
import { BTN, CAUSE, REGION, REPLAY, WP, fatalShot, type KillClip } from "@winkit/shared";
import { cutFor, hitShot, fallShot, openShot, rideShot, CLASSIC, type Line } from "../../client/src/film";
import { quip } from "../../client/src/quips";
import * as THREE from "three";
import { duel, loadWorlds, setup } from "./harness";

beforeAll(loadWorlds);

const shoot = (g: ReturnType<typeof duel>): void => { g.b.health = 1; g.input(g.a, { buttons: BTN.fire, ...g.aim(g.a, g.b) }); g.ticks(1); };
const replays = (g: { sent: ReturnType<typeof duel>["sent"] }): { to: number | null; msg: KillClip }[] => g.sent.filter((s) => s.type === "replay");

describe("the replay of your own death", () => {
  it("goes to the victim alone, while the others fight on", () => {
    const g = duel(); g.ticks(90); shoot(g); expect(g.b.alive).toBe(false); expect(g.m.phase).toBe("live");
    const [r, ...more] = replays(g); expect(more).toEqual([]); expect(r).toMatchObject({ to: g.b.id, msg: { killer: g.a.id, victim: g.b.id, weapon: { id: WP.rifle } } });
    expect(fatalShot(r!.msg)).toMatchObject({ tick: r!.msg.tick, hit: g.b.id }); for (const row of [r!.msg.frames[0]!, r!.msg.frames.at(-1)!]) expect(row.map((e) => e.id)).toEqual(expect.arrayContaining([g.a.id, g.b.id]));
  });
  it("is short, and shows few others", () => {
    const g = setup(20); g.live(); const [a, b] = g.p; g.p.forEach((p, i) => g.place(p, -30 + (i % 5) * 4, -30.5 + Math.floor(i / 5) * 4)); g.arm(a!, WP.rifle); g.ticks(170); g.m.harm(a!, b!, WP.rifle, 500);
    const clip = replays(g)[0]!.msg; expect(clip.tick - clip.start).toBe(REPLAY.ticks); for (const row of clip.frames) expect(row.length).toBeLessThanOrEqual(REPLAY.people); expect(JSON.stringify(clip).length).toBeLessThan(16_000);
  });
  it("is not recorded for bots", () => {
    const g = duel(), bot = g.m.join(20, "Tin", true); bot.alive = true; g.m.harm(g.a, bot, WP.rifle, 500); expect(bot.alive).toBe(false); expect(replays(g)).toEqual([]);
  });
  it("leaves the last kill to the film everybody sees", () => { const g = duel(); g.m.harm(g.a, g.c, WP.rifle, 500); g.sent.length = 0; shoot(g); expect(g.m.phase).toBe("ended"); expect(replays(g)).toEqual([]); });
  it("is not sent in the warm-up, where people are back in three seconds", () => { const g = setup(3), [a, b] = g.p; b!.protectedUntil = 0; g.m.harm(a!, b!, WP.rifle, 500); expect(b!.alive).toBe(false); expect(replays(g)).toEqual([]); });
  it("is not sent when nothing flew at them", () => { const g = duel(); g.m.harm(g.a, g.b, CAUSE.dog, 500); expect(g.b.alive).toBe(false); expect(replays(g)).toEqual([]); });
  it("follows a grenade to where it went off beside them", () => {
    const g = duel(WP.launcher); g.b.health = 1; const at = g.aim(g.a, g.b); g.input(g.a, { buttons: BTN.fire, yaw: at.yaw + 0.16, pitch: at.pitch - 0.3 }); g.ticks(120); expect(g.b.alive).toBe(false);
    const clip = replays(g)[0]!.msg, s = fatalShot(clip)!, v = clip.frames.at(-1)!.find((e) => e.id === g.b.id)!; expect(clip.weapon.id).toBe(WP.launcher); expect(Math.hypot(s.e[0] - v.x, s.e[2] - v.z)).toBeLessThan(6);
  });
});

describe("the shot that killed", () => {
  const shot = (tick: number, hit: number) => ({ tick, hit, o: [0, 0, 0] as [number, number, number], e: [1, 0, 0] as [number, number, number] });
  it("is the pellet that hit, not the last one fired", () => { expect(fatalShot({ tick: 9, victim: 2, shots: [shot(8, 2), shot(9, 2), shot(9, 0)] })).toEqual(shot(9, 2)); });
  it("may land beside the victim", () => { expect(fatalShot({ tick: 9, victim: 2, shots: [shot(9, 0)] })).toEqual(shot(9, 0)); });
  it("is missing when nothing was fired at that moment", () => { expect(fatalShot({ tick: 9, victim: 2, shots: [shot(8, 2)] })).toBeNull(); });
});

describe("the cut of a replay", () => {
  const facts = (tick: number, id: number = WP.rifle) => ({ tick, killer: 1, victim: 2, weapon: { id, ads: 0, ammo: 1, mega: false } }), ticks = Array.from({ length: 60 }, (_, i) => i * 7 + 100);
  it("keeps the bullet in the picture all the way, from every side", () => {
    const l = { o: new THREE.Vector3(), e: new THREE.Vector3(0, 0, -40), dir: new THREE.Vector3(0, 0, -1), side: new THREE.Vector3(1, 0, 0) }, p = new THREE.Vector3(0, 0, -20);
    for (const ride of ["orbit", "pov", "profile"] as const) for (let k = 0; k <= 1.001; k += 0.05) { const s = rideShot(ride, p, l, k), off = p.clone().sub(s.pos).angleTo(s.look.clone().sub(s.pos)); expect(off * 57.3, `${ride} ${k.toFixed(2)}`).toBeLessThan(ride === "orbit" ? 30 : 20); }
  });
  it("uses every view over many deaths, and the same one for the same death", () => {
    const cuts = ticks.map((t) => cutFor(facts(t))); expect(new Set(cuts.map((c) => c.open)).size).toBe(3); expect(new Set(cuts.map((c) => c.ride)).size).toBe(3); expect(new Set(cuts.map((c) => c.hit)).size).toBe(2); expect(new Set(cuts.map((c) => c.fall)).size).toBe(3);
    expect(cutFor(facts(123))).toEqual(cutFor(facts(123)));
  });
  it("is shorter than the film at the end of a match", () => { const sum = (a: readonly number[]): number => a.reduce((x, y) => x + y, 0); for (const t of ticks) expect(sum(cutFor(facts(t)).acts)).toBeLessThan(sum(CLASSIC.acts)); });
  it("follows no bullet out of a knife", () => { for (const t of ticks) expect(cutFor(facts(t, WP.knife)).acts[1]).toBe(0); });
  it("rides behind the bullet towards the person, whichever way it began", () => {
    const o = new THREE.Vector3(0, 1.6, 0), e = new THREE.Vector3(0, 1.4, -20), dir = e.clone().sub(o).normalize(), line: Line = { o, e, dir, side: new THREE.Vector3(1, 0, 0) }, p = o.clone().lerp(e, 0.86);
    for (const kind of ["orbit", "pov", "profile"] as const) { const s = rideShot(kind, p, line, 1); expect(s.pos.clone().sub(p).dot(dir)).toBeLessThan(0); expect(s.look.clone().sub(s.pos).normalize().dot(dir)).toBeGreaterThan(0.75); }
  });
  it("always has somewhere to put the camera", () => {
    const e = { id: 1, flags: 0, x: 1, y: 2, z: 3, yaw: 1, pitch: 0.2, eye: 1.6, size: 1, weapon: 1 }, line: Line = { o: new THREE.Vector3(), e: new THREE.Vector3(1, 0, 0), dir: new THREE.Vector3(1, 0, 0), side: new THREE.Vector3(0, 0, 1) };
    const all = [0, 0.5, 1].flatMap((k) => [...(["shoulder", "hero", "crane"] as const).map((n) => openShot(n, e, k)), ...(["eyes", "behind"] as const).map((n) => hitShot(n, e, line, k)), ...(["orbit", "low", "above"] as const).map((n) => fallShot(n, e, line, k))]);
    for (const s of all) { expect([...s.pos, ...s.look, s.fov].every(Number.isFinite)).toBe(true); expect(s.pos.distanceTo(s.look)).toBeGreaterThan(0.3); }
  });
});

describe("what the replay says about it", () => {
  const facts = (over: Partial<Parameters<typeof quip>[0]> = {}) => ({ tick: 5, region: REGION.chest, distance: 12, weapon: { id: WP.rifle, ads: 0, ammo: 1, mega: false }, ...over });
  it("fits how it happened", () => { const of = (over: Parameters<typeof facts>[0]): Set<string> => new Set(Array.from({ length: 12 }, (_, tick) => quip(facts({ ...over, tick })))); const plain = of({}), far = of({ distance: 90 }), knife = of({ weapon: { ...facts().weapon, id: WP.knife } }), head = of({ region: REGION.head }); for (const s of [far, knife, head]) expect([...s].some((q) => plain.has(q))).toBe(false); expect(plain.size).toBeGreaterThan(1); });
  it("is plain text, for it goes into the page as it is", () => { for (let tick = 0; tick < 12; tick++) for (const id of Object.values(WP)) expect(quip(facts({ tick, weapon: { ...facts().weapon, id } }))).toMatch(/^[\w ,.'?!-]+$/); });
});
