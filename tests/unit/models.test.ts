import { readFileSync } from "node:fs";
import * as THREE from "three";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FIT_SLOTS, WEAPONS, WP, partsFor } from "@winkit/shared";
import { loadGuns } from "../../client/src/render/gun";
import { Kit } from "../../client/src/render/kit";
vi.mock("../../client/src/render/brand", () => ({ engraving: () => new THREE.Object3D() })); // Writes on a canvas, which only a browser has
import { HOLDS, addWorldWeapon, held } from "../../client/src/render/weapons";

/** Most points of a first-person gun and of the copy others carry, with everything on them, scans left out. */
const MOST_NEAR = 60000, MOST_FAR = 8400, /** Parts of one gun that move on their own: each is a draw call or two. */ MOST_MESHES = 14;
beforeAll(async () => {
  vi.stubGlobal("fetch", async (url: string) => { const b = readFileSync(new URL(`../../client/public${url}`, import.meta.url)); return { ok: true, arrayBuffer: async () => new Uint8Array(b).buffer }; });
  vi.spyOn(THREE.TextureLoader.prototype, "loadAsync").mockImplementation(async () => new THREE.Texture()); await loadGuns(true, 1);
});
afterAll(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
/** Where every point is, added up: changes when anything is added, taken off, stretched, moved or painted. */
const print = (g: THREE.BufferGeometry): string => { const p = g.getAttribute("position").array; let a = 0; for (let i = 0; i < p.length; i++) a += p[i]! * ((i % 97) + 1); const c = g.getAttribute("color")?.array ?? []; for (let i = 0; i < c.length; i++) a += c[i]! * ((i % 89) + 1); return `${p.length}:${a.toFixed(4)}`; };
const meshes = (o: THREE.Object3D): THREE.Mesh[] => { const out: THREE.Mesh[] = []; o.traverse((m) => { if (m instanceof THREE.Mesh) out.push(m); }); return out; };
const near = (i: number, fit: number): string => meshes(held(i, true, fit).root).map((m) => print(m.geometry)).join("|") + held(i, true, fit).root.children.length;
const far = (i: number, fit: number): THREE.BufferGeometry => { const k = new Kit(); addWorldWeapon(k, i, fit); return k.build(); };
const each = WEAPONS.map((g, i) => ({ id: g.id, i })), parts = each.flatMap(({ id, i }) => FIT_SLOTS.flatMap((slot, n) => partsFor(i, slot).map((p) => ({ id, i, part: p.name, fit: p.id << (n * 4) }))));

describe("weapon models", () => {
  it("has a way to hold every weapon", () => expect(HOLDS).toHaveLength(WEAPONS.length));
  it.each(each)("builds $id for the hands and for others, within bounds", ({ i }) => {
    const all = meshes(held(i, true).root), points = all.reduce((n, m) => n + m.geometry.getAttribute("position").count, 0), g = far(i, 0).getAttribute("position");
    expect(all.length).toBeLessThanOrEqual(MOST_MESHES); expect(points).toBeGreaterThan(100); expect(points).toBeLessThan(MOST_NEAR); expect(g.count).toBeGreaterThan(20); expect(g.count).toBeLessThan(MOST_FAR); expect([...g.array].every(Number.isFinite)).toBe(true);
  });
  it.each(parts)("$part shows on the $id, in the hands and from outside", ({ i, fit }) => { expect(near(i, fit)).not.toBe(near(i, 0)); expect(print(far(i, fit))).not.toBe(print(far(i, 0))); });
  it.each(each.filter(({ i }) => partsFor(i, "optic").length && ![WP.bow, WP.knife, WP.tomahawk, WP.sniper].includes(i as never)))("looks through the middle of each sight of the $id, with nothing in the way", ({ i }) => {
    for (const p of partsFor(i, "optic")) {
      const { root, aim } = held(i, true, p.id); root.updateMatrixWorld(true); const ray = new THREE.Raycaster(new THREE.Vector3(aim.sightX, aim.sight + 0.0022, 0.6), new THREE.Vector3(0, 0, -1));
      expect(ray.intersectObjects(meshes(root).filter((m) => !(m.material as THREE.Material).transparent), false).map((h) => `${p.name} ${h.point.z.toFixed(3)}`)).toEqual([]);
    }
  });
  it("moves the flash to the end of a longer barrel", () => { const long = partsFor(WP.rifle, "barrel").find((p) => /suppressor|long/i.test(p.name))!; expect(held(WP.rifle, true, long.id << 4).muzzle.z).toBeLessThan(held(WP.rifle, true).muzzle.z); });
});
