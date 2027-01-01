import { beforeAll, describe, expect, it } from "vitest";
import * as THREE from "three";
import { BTN, NET, REPLAY, TICK_RATE, WP, castOf, fatalShot, packClip, unpackClip, type KillClip, type PackedClip } from "@winkit/shared";
import { SLOW, cutFor, leadTick, rideShot, type Line } from "../../client/src/film";
import { duel, loadWorlds, setup } from "./harness";

beforeAll(loadWorlds);

const TEN = 10 * TICK_RATE;
const clipOf = (g: { of: (t: "replay") => unknown[] }): KillClip => unpackClip(g.of("replay")[0] as PackedClip);

describe("the ten seconds before a death", () => {
  it("are all kept, also for somebody with a slow line", () => { expect(REPLAY.ticks).toBe(TEN); expect(NET.historyTicks).toBeGreaterThan(TEN + 20); });
  it("show where the killer was, from the first moment to the shot", () => {
    const g = duel(); g.b.protectedUntil = Infinity; g.ticks(60); const from = { x: g.a.sim.x, z: g.a.sim.z };
    for (let i = 0; i < TEN - 30; i++) { g.input(g.a, { mx: i < 60 ? 1 : 0, ...g.aim(g.a, g.b) }); g.ticks(1); }
    g.b.protectedUntil = 0; g.b.health = 1; g.input(g.a, { buttons: BTN.fire, ...g.aim(g.a, g.b) }); g.ticks(1); expect(g.b.alive).toBe(false);
    const clip = clipOf(g), at = (row: KillClip["frames"][number]) => row.find((e) => e.id === g.a.id)!; expect(clip.tick - clip.start).toBeGreaterThan(TEN - 8); expect(clip.start + (clip.frames.length - 1) * clip.step).toBe(clip.tick);
    expect(Math.hypot(at(clip.frames[0]!).x - from.x, at(clip.frames[0]!).z - from.z)).toBeLessThan(0.1); expect(at(clip.frames.at(-1)!).x).toBeCloseTo(g.a.sim.x, 1); expect(fatalShot(clip)).toMatchObject({ hit: g.b.id, tick: clip.tick });
  });
  it("hold the early shots too, however many came after", () => {
    const g = duel(WP.minigun); g.b.protectedUntil = Infinity; for (let i = 0; i < TEN; i++) { g.a.sim.ammo = 50; g.input(g.a, { buttons: BTN.fire, yaw: 1, pitch: 0.4 }); g.ticks(1); }
    g.b.protectedUntil = 0; g.m.harm(g.a, g.b, WP.minigun, 500); const { shots, tick } = clipOf(g); expect(tick - shots[0]!.tick).toBeGreaterThan(TEN - 150); expect(g.a.shots.every((s) => s.tick >= g.m.tickNo - NET.historyTicks)).toBe(true);
  });
  it("stay small enough to send", () => {
    const g = setup(20); g.live(); const [a, b] = g.p; g.p.forEach((p, i) => g.place(p, -30 + (i % 5) * 4, -30.5 + Math.floor(i / 5) * 4)); g.arm(a!, WP.rifle); g.ticks(TEN + 60); g.m.harm(a!, b!, WP.rifle, 500);
    const sent = g.of("replay")[0] as unknown as PackedClip; expect(JSON.stringify(sent).length).toBeLessThan(110_000); for (const row of unpackClip(sent).frames) expect(row.length).toBeLessThanOrEqual(REPLAY.people);
  });
  it("show everybody who was around, also those who fell or walked off before the end, and nobody from the far side of the map", () => {
    const g = setup(8); g.live(); const [a, b, near, fell, left, far, zoned] = g.p; g.p.forEach((p, i) => g.place(p, -30 + i * 3, -30.5)); g.place(far!, 200, 120); g.arm(a!, WP.rifle); for (const p of g.p) p.protectedUntil = Infinity; g.ticks(180);
    fell!.protectedUntil = 0; g.m.harm(zoned!, fell!, WP.rifle, 500); expect(fell!.alive).toBe(false); g.ticks(60); Object.assign(left!.sim, { x: 190, z: -120 }); g.ticks(120);
    b!.protectedUntil = 0; g.m.harm(a!, b!, WP.rifle, 500); const clip = unpackClip(g.of("replay").at(-1) as unknown as PackedClip), cast = castOf(clip), last = clip.frames.length - 1;
    for (const p of [a!, b!, near!, left!, zoned!]) expect(cast.get(p.id), p.name).toBe(last); expect(cast.has(far!.id)).toBe(false); expect(cast.get(fell!.id)).toBeLessThan(last - 30); expect(cast.get(fell!.id)).toBeGreaterThan(last - 55);
  });
  it("end on the dart when its poison did the rest", () => {
    const g = duel(WP.blowdart); g.ticks(30); const shotAt = g.m.tickNo; g.a.shots = [{ tick: shotAt, o: [0, 1.6, 0], e: [1, 1.4, 0], hit: g.b.id }]; g.ticks(120); g.m.harm(g.a, g.b, WP.blowdart, 500);
    const clip = clipOf(g); expect(clip.tick).toBe(shotAt); expect(fatalShot(clip)).toMatchObject({ hit: g.b.id });
  });
});

describe("packing a clip", () => {
  const clip: KillClip = { killer: 3, victim: 5, killerName: "A", victimName: "B", tick: 1004, start: 1000, step: 4, region: 0, distance: 12.5, weapon: { id: 1, fit: 0, ads: 0.5, ammo: 3, mega: false }, score: 4, reason: "best",
    frames: [[{ id: 3, flags: 65537, x: -101.23, y: 4.5, z: 99.99, yaw: -3.141, pitch: 0.123, eye: 1.6, size: 1, weapon: 1, fit: 300, head: 1.5 }], [{ id: 3, flags: 1, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, eye: 1.1, size: 0.5, weapon: 22, fit: 0, head: 0 }, { id: 5, flags: 0, x: 1, y: 2, z: 3, yaw: 1, pitch: -1, eye: 1.6, size: 1, weapon: 0, fit: 0, head: 0 }]],
    shots: [{ tick: 1000, o: [1.25, 2, 3], e: [-4, 5.01, 6], hit: 0 }, { tick: 1004, o: [1, 2, 3], e: [4, 5, 6], hit: 5 }] };
  it("loses nothing", () => expect(unpackClip(JSON.parse(JSON.stringify(packClip(clip))) as PackedClip)).toEqual(clip));
  it("leaves the clip as it was", () => { const before = structuredClone(clip); packClip(clip); expect(clip).toEqual(before); });
});

describe("the film of your own death", () => {
  const facts = (over = {}) => ({ start: 400, tick: 1000, victim: 2, killer: 1, weapon: { id: WP.rifle as number }, ...over });
  it("always looks through the killer's eyes and then rides the bullet", () => { for (let tick = 700; tick < 760; tick++) expect(cutFor(facts({ tick }))).toMatchObject({ open: "eyes", ride: "pov", hit: "ride" }); });
  it("runs the ten seconds at full speed, slows down at the end and arrives exactly at the shot", () => {
    const c = facts(), long = cutFor(c).acts[0], at = (t: number) => leadTick(c, long, t); expect(long).toBeCloseTo(10 + SLOW / 2); expect(at(0)).toBeCloseTo(c.start); expect(at(3) - at(2)).toBeCloseTo(TICK_RATE); expect(at(long)).toBe(c.tick);
    expect(at(long) - at(long - 0.2)).toBeLessThan(TICK_RATE * 0.05); for (let t = 0; t < long - 0.1; t += 0.1) expect(at(t + 0.1)).toBeGreaterThan(at(t));
  });
  it("gives the bullet time in slow motion, and a blade none", () => { expect(cutFor(facts()).acts[1]).toBeGreaterThan(2); expect(cutFor(facts({ weapon: { id: WP.knife } })).acts[1]).toBe(0); });
  it("keeps the camera inside the barrel while the bullet is", () => {
    const l: Line = { o: new THREE.Vector3(), e: new THREE.Vector3(0, 0, -40), dir: new THREE.Vector3(0, 0, -1), side: new THREE.Vector3(1, 0, 0) }, p = new THREE.Vector3(0, 0, 0.5), s = rideShot("pov", p, l, 0, true); expect(Math.hypot(s.pos.x, s.pos.y)).toBeLessThan(0.03); expect(s.pos.z).toBeGreaterThan(p.z);
  });
});
