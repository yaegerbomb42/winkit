import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import type { Kit } from "../../client/src/render/kit";
import { Soldier } from "../../client/src/render/soldier";
import { keepStill } from "../../client/src/render/still";

/** The gun models are files that only a browser loads: any shape does here. */
vi.mock("../../client/src/render/weapons", async (original) => ({ ...(await original<object>()), addWorldWeapon: (k: Kit): void => { k.paint(0x222222, 1).box(0.1, 0.1, 0.6, [0, 0, 0]); } }));

describe("scenery that never moves", () => {
  const scenery = (): { scene: THREE.Scene; group: THREE.Group; wall: THREE.Mesh } => {
    const scene = new THREE.Scene(), group = new THREE.Group(), wall = new THREE.Mesh(); group.position.set(3, 0, 0); wall.position.set(0, 2, 0); group.add(wall); scene.add(group); return { scene, group, wall };
  };
  it("stands where it was put", () => {
    const { scene, group, wall } = scenery(); keepStill(group); scene.updateMatrixWorld();
    expect(new THREE.Vector3().setFromMatrixPosition(wall.matrixWorld).toArray()).toEqual([3, 2, 0]);
  });
  it("is not worked out again every frame, while everything else is", () => {
    const { scene, group, wall } = scenery(), person = new THREE.Object3D(); scene.add(person); keepStill(group);
    const again = vi.spyOn(wall.matrixWorld, "multiplyMatrices"); person.position.x = 5; scene.updateMatrixWorld();
    expect(again).not.toHaveBeenCalled(); expect(person.matrixWorld.elements[12]).toBe(5);
  });
});

describe("somebody coming into view", () => {
  it("does not have every point of their body walked through first", () => {
    const { mesh } = new Soldier(false), walked = vi.spyOn(mesh, "getVertexPosition"); if (mesh.boundingSphere === null) mesh.computeBoundingSphere();
    expect(walked).not.toHaveBeenCalled();
  });
  it("is still sorted by where they are: the middle given for them is inside the body", () => {
    const { y } = new Soldier(false).mesh.boundingSphere?.center ?? { y: NaN }; expect(y).toBeGreaterThan(0.5); expect(y).toBeLessThan(1.5);
  });
});
