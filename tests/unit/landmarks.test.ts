import { beforeAll, describe, expect, it } from "vitest";
import { BODY, CANYON, MapBuilder, WorldPhysics, initPhysics, meridian } from "@winkit/shared";

const map = meridian(); let w: WorldPhysics; beforeAll(async () => { await initPhysics(); w = new WorldPhysics(map); });
interface Area { name: string; x0: number; x1: number; z0: number; z1: number; from: [number, number] }
const STEP = 0.3, NEAR = 0.9;

/** Every place someone can get to on foot, without jumping, climbing or powers. */
function walk(a: Area): { x: number; y: number; z: number }[] {
  const key = (p: { x: number; y: number; z: number }) => `${Math.round(p.x / STEP)},${Math.round(p.y / 0.6)},${Math.round(p.z / STEP)}`, start = { x: a.from[0], y: 0.02, z: a.from[1] };
  const seen = new Set([key(start)]), found = [start]; expect(w.fits(start.x, start.y, start.z, BODY.standHeight, BODY.radius), `${a.name}: start is clear`).toBe(true);
  for (let i = 0; i < found.length; i++) for (const [dx, dz] of [[STEP, 0], [-STEP, 0], [0, STEP], [0, -STEP]] as const) {
    const p = { ...found[i]! }; w.move(p, dx, 0, dz, BODY.standHeight, BODY.radius, true); if (!w.grounded) w.move(p, 0, -0.03, 0, BODY.standHeight, BODY.radius, true); /* the top of a ramp lifts a stride: land it */ if (!w.grounded || p.x < a.x0 || p.x > a.x1 || p.z < a.z0 || p.z > a.z1) continue;
    const k = key(p); if (!seen.has(k)) { seen.add(k); found.push(p); }
  }
  return found;
}
/** Where things stand once the canyon has pushed the halves of the map apart. */
const apart = (x: number) => x + Math.sign(x) * CANYON.half;
const AREAS: (Area & { ladder?: number; few?: boolean })[] = ([
  { name: "cinema", x0: -40, x1: -4, z0: -77, z1: -53, from: [-22, -53.6] }, { name: "observatory", x0: -185, x1: -167, z0: -76, z1: -56, from: [-176, -57] },
  { name: "terminal", x0: -152, x1: -108, z0: -79, z1: -55, from: [-130, -55.6] }, { name: "lodge", x0: -66, x1: -40, z0: -107, z1: -91, from: [-51.4, -92] },
  { name: "lighthouse", x0: 161, x1: 175, z0: 126, z1: 141, from: [168, 140] }, { name: "windmill", x0: -96, x1: -82, z0: 71, z1: 86, from: [-89, 85] },
  { name: "fire station", x0: 75, x1: 94, z0: 12, z1: 42, from: [76, 20], ladder: 6 },
  { name: "diner", x0: 76, x1: 91, z0: -114, z1: -92, from: [77, -103], ladder: 3 }, { name: "glasshouse", x0: -193, x1: -163, z0: 54, z1: 69, from: [-191, 61.5] },
  { name: "graveyard", x0: -109, x1: -86, z0: 7.5, z1: 27, from: [-99, 26.5] }, { name: "hedge maze", x0: -144, x1: -104, z0: 131, z1: 146.5, from: [-143, 138.6] },
  { name: "treetop walk", x0: -78, x1: -6, z0: -143, z1: -136, from: [-77, -139] },
  { name: "museum", x0: -104, x1: -76, z0: -45, z1: -19, from: [-90, -44.5] }, { name: "baths", x0: 74, x1: 92, z0: -42, z1: -8, from: [75, -36.6] },
  { name: "pagoda", x0: -99.5, x1: -76.5, z0: 29, z1: 45.5, from: [-92, 45.2] },
  { name: "church", x0: -130, x1: -114, z0: -7, z1: 26, from: [-122, -5], ladder: 6 },
  { name: "school", x0: -107, x1: -79, z0: -84, z1: -54, from: [-94.4, -55], ladder: 6.5 },
  { name: "building site", x0: 10, x1: 31, z0: -113, z1: -71, from: [14, -92], ladder: 10.5 },
  { name: "park", x0: 1, x1: 53, z0: -146.6, z1: -129.2, from: [20, -130], ladder: 2 },
] as (Area & { ladder?: number; few?: boolean })[]).map((a) => ({ ...a, x0: apart(a.x0), x1: apart(a.x1), from: [apart(a.from[0]), a.from[1]] }));

describe("landmarks", () => {
  for (const a of AREAS) it(`every room of the ${a.name} can be walked to from the street`, () => {
    const places = walk(a), items = map.items.filter((i) => i.x > a.x0 && i.x < a.x1 && i.z > a.z0 && i.z < a.z1 && i.y < (a.ladder ?? Infinity)); expect(items.length).toBeGreaterThan(a.few ? 0 : 3);
    const lost = items.filter((i) => !places.some((p) => Math.hypot(p.x - i.x, p.z - i.z) < NEAR && Math.abs(p.y - i.y) < 0.6)); expect(lost).toEqual([]);
  });
  it("pitched roofs are highest in the middle", () => {
    const top = (x: number, z: number) => 40 - w.rayDistance(x, 40, z, 0, -1, 0, 45);
    for (const [name, x, z, out] of [["barn", -176, 92, 5], ["second barn", -136, 112, 5], ["tent", -44, 82, 1.6], ["museum front", -90, -41.3, 5], ["church", -122, 16, 5]] as const) for (const s of [-1, 1]) expect(top(apart(x) + s * 0.5, z + 0.3), name).toBeGreaterThan(top(apart(x) + s * out, z + 0.3) + 0.5);
  });
  it("a door under a window stays open", () => {
    const b = new MapBuilder("Wall", "wall", 10, 10); b.wallX(-3, 3, 0, 0, 6, 0.3, "brick", [{ at: 0, w: 1.4, h: 2.3 }, { at: 0.3, w: 1.6, y: 3.5, h: 1.2 }]); const solid = (x: number, y: number) => b.map.boxes.some((q) => Math.abs(x - q.x) < q.sx / 2 && Math.abs(y - q.y) < q.sy / 2);
    expect([solid(0, 1), solid(0, 3), solid(0, 4), solid(0, 5.5), solid(2, 1), solid(1, 4), solid(1, 1)]).toEqual([false, true, false, true, true, false, true]);
  });
  it("ordinary houses keep every floor and both rooms reachable once furnished", () => {
    for (const [at, z, floors, gap] of [[-20, -14, 3, 9], [20, 35, 3, 9], [-94, 106, 2, 9], [184, 120, 3, 9], [-160, -32, 1, 8], [16, 90, 2, 9]] as const) {
      const x = apart(at), places = walk({ name: `house ${x},${z}`, x0: x - 11, x1: x + 11, z0: z - gap, z1: z + gap, from: [x - 5, z + (z > 0 && x > 100 ? 8 : gap - 1)] });
      for (let k = 0; k < floors; k++) for (const side of [-2.4, 2.4]) expect(places.some((p) => Math.abs(p.y - k * 3.25) < 0.3 && Math.hypot(p.x - x - side, p.z - z + 0.6) < 0.8), `house ${x},${z} floor ${k} side ${side}`).toBe(true);
    }
  });
});

// Keep the walk inside the footprint so a path around the outside cannot pass.
describe("Meridian combat landmarks", () => {
  for (const [name, x, z, hx, hz, entry, exit, offset] of [
    ["laundry", -90, -39, 4, 5, -2, 2, 0],
    ["signals", -70, 113, 5.8, 5, -3.6, 3.6, 0],
    ["dispatch", 208, -38, 6, 4.5, -3.8, 3.8, 1.65],
    ["market", 154, 135, 7.3, 5, -2, 2, 3.7],
  ] as const) {
    it(name + " connects both approaches and both pickups", () => {
      const places = walk({ name, x0: x - hx, x1: x + hx, z0: z - hz - 0.5, z1: z + hz + 0.5, from: [x + entry, z - hz - 0.45] });
      const reached = (u: number, v: number) => places.some(p => Math.hypot(p.x - u, p.z - v) < 0.4);
      expect(reached(x + exit, z + hz + 0.4)).toBe(true);
      const inside = (p: { x: number; z: number }) => Math.abs(p.x - x) < hx && Math.abs(p.z - z) < hz;
      const items = map.items.filter(inside);
      expect(items).toHaveLength(2);
      for (const p of items) expect(reached(p.x, p.z)).toBe(true);
      expect([...map.spawns, ...map.props, ...map.fuel].filter(inside)).toEqual([]);
    });
    it(name + " shields a crouched player and leaves a standing firing lane", () => {
      const shot = (height: number) => w.castShot(x + offset, height, z + (name === "market" ? 1.7 : 0) - 2.4, 0, 0, 1, 4.8);
      expect(shot(BODY.crouchEye)).not.toBeNull();
      expect(shot(BODY.standEye)).toBeNull();
    });
  }
});
