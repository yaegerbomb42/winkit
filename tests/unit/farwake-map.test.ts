import { beforeAll, describe, expect, it } from "vitest";
import { BODY, WorldPhysics, farwake, initPhysics, lowestGround } from "@winkit/shared";

const map = farwake(); let w: WorldPhysics; beforeAll(async () => { await initPhysics(); w = new WorldPhysics(map); });
const STEP = 0.4, LEVEL = 0.5;
/** Every place anybody can get to on foot from a spawn, without jumping or climbing ladders. */
function walk(): { x: number; y: number; z: number }[] {
  const key = (p: { x: number; y: number; z: number }) => `${Math.round(p.x / STEP)},${Math.round(p.y / LEVEL)},${Math.round(p.z / STEP)}`, s = map.spawns[0]!, start = { x: s.x, y: 0.02, z: s.z }, seen = new Set([key(start)]), found = [start];
  for (let i = 0; i < found.length; i++) for (const [dx, dz] of [[STEP, 0], [-STEP, 0], [0, STEP], [0, -STEP]] as const) {
    const p = { ...found[i]! }; w.move(p, dx, 0, dz, BODY.standHeight, BODY.radius, true); for (let k = 0; k < 2 && !w.grounded; k++) w.move(p, 0, -0.2, 0, BODY.standHeight, BODY.radius, true); if (!w.grounded) continue;
    const k = key(p); if (!seen.has(k)) { seen.add(k); found.push(p); }
  }
  return found;
}
describe("Farwake", () => {
  it("is a map of its own, without a canyon, and closed in", () => { expect(map.id).toBe("farwake"); expect(map.name).toBe("Farwake"); expect(map.canyon).toBeNull(); expect(lowestGround(map)).toBeGreaterThan(-1); });
  it("has room for a full match to start", () => { expect(map.spawns.length).toBeGreaterThan(60); for (const s of map.spawns) expect(w.fits(s.x, s.y + 0.05, s.z, BODY.standHeight, BODY.radius), `${s.x} ${s.z}`).toBe(true); });
  it("arms a full match, with most kinds of gun", () => { const guns = map.items.filter((i) => i.kind !== "med" && i.kind !== "armor"); expect(guns.length).toBeGreaterThan(45); expect(new Set(guns.map((g) => g.kind)).size).toBeGreaterThan(24); expect(map.items.length - guns.length).toBeGreaterThan(30); });
  it("lets everybody walk to every spawn and to all that lies about, but for what is up a ladder", () => {
    const places = walk(), cell = new Map<string, typeof places>(); for (const p of places) { const k = `${Math.round(p.x)},${Math.round(p.z)}`; cell.set(k, [...(cell.get(k) ?? []), p]); }
    const near = (q: { x: number; y: number; z: number }) => [-1, 0, 1].some((a) => [-1, 0, 1].some((c) => (cell.get(`${Math.round(q.x) + a},${Math.round(q.z) + c}`) ?? []).some((p) => Math.hypot(p.x - q.x, p.z - q.z) < 1 && Math.abs(p.y - q.y) < 0.6)));
    expect(map.spawns.filter((s) => !near(s))).toEqual([]); const upLadder = (i: { x: number; y: number; z: number }) => map.ladders.some((l) => Math.abs(l.y1 - i.y) < 0.3 && Math.hypot(l.x0 - i.x, l.z0 - i.z) < 5); expect(map.items.filter((i) => !near(i) && !upLadder(i))).toEqual([]);
  }, 60000);
});
