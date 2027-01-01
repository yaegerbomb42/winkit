import { expect, it, vi } from "vitest";
import * as THREE from "three";
import { viewDir, type EntitySample } from "@winkit/shared";
import { chaseLength } from "../../client/src/spectator";
import { View } from "../../client/src/render/view";
import { flatWorld } from "./helpers";

// Gun meshes normally arrive over HTTP. The ownership test needs only the soldier and glow.
vi.mock("../../client/src/render/weapons", () => ({ addWorldWeapon(k: import("../../client/src/render/kit").Kit) { k.box(0.1, 0.1, 0.1, [0, 0, 0]); }, HOLDS: [] }));

it("keeps the spectator lens in front of tight walls and door frames", async () => {
  const world = await flatWorld(b => {
    b.span(-2, 2, 0, 3, 0.25, 0.3, "concrete");
    b.span(4.03, 5, 0, 3, 1, 1.2, "wood");
  });
  const length = (x: number) => chaseLength(world, { x, y: 1.65, z: 0 }, viewDir(0, 0), 0, 0.05, 2, 2.8);
  expect(length(0)).toBeCloseTo(0.05);
  expect(length(4)).toBeCloseTo(0.8);
  expect(length(8)).toBe(2.8);
});

it("releases actor-owned assets over ten round teardowns, keeping shared geometry", () => {
  const scene = new THREE.Scene();
  const view: View = Object.assign(Object.create(View.prototype), {
    scene, actors: new Map(), corpses: [], quality: { playerShadows: true, pbr: false },
  });
  for (let round = 0; round < 10; round++) {
    const { soldier } = view.actor(round);
    const glow = soldier.root.children.find(o => o instanceof THREE.Mesh && o.geometry instanceof THREE.CylinderGeometry) as THREE.Mesh;
    const shared = vi.spyOn(soldier.mesh.geometry, "dispose");
    const owned = [soldier.mesh.skeleton, soldier.mesh.material as THREE.Material, glow.geometry, glow.material as THREE.Material]
      .map(o => vi.spyOn(o, "dispose"));
    if (round % 2) view.kill(round, { y: 0 } as EntitySample, 1, 0);
    view.clearPeople();
    expect(view.actors.size).toBe(0);
    expect(scene.children).toHaveLength(0);
    for (const dispose of owned) expect(dispose).toHaveBeenCalledTimes(1);
    expect(shared).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  }
});
vi.mock("../../client/src/settings", () => ({ settings: {}, isTouch: false }));
