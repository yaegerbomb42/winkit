import * as THREE from "three";
import { expect, it } from "vitest";
import { THING, type ThingRow, thingsAtHome } from "@winkit/shared";
import { ThingView } from "../../client/src/render/thing-view";

const spot = (kind: number, x: number) => ({ kind, x, y: 0, z: 0, yaw: 0 });
const SPOTS = [spot(THING.chair, 0), spot(THING.chair, 500), spot(THING.crate, 502)] as unknown as Parameters<typeof thingsAtHome>[0];
const drawn = (scene: THREE.Scene): number => scene.children.reduce((n, g) => n + (g.visible ? (g as THREE.InstancedMesh).count : 0), 0);
const setUp = () => { const scene = new THREE.Scene(), view = new ThingView(scene, SPOTS, false, true, () => {}), rows = thingsAtHome(SPOTS); view.set(rows, () => 1, true); return { scene, view, rows }; };

it("only what is near the eye is drawn, and the rest comes back when the eye does", () => {
  const { scene, view } = setUp(); view.update(0.016, null, new THREE.Vector3(0, 2, 0)); expect(drawn(scene)).toBe(1);
  view.update(0.016, null, new THREE.Vector3(500, 2, 0)); expect(drawn(scene)).toBe(2);
  view.update(0.016, null, new THREE.Vector3(250, 2, 0)); expect(drawn(scene)).toBe(0);
});
it("something knocked away is drawn where it ends up", () => {
  const { scene, view, rows } = setUp(), eye = new THREE.Vector3(500, 2, 0); view.update(0.016, null, eye); const row = [...rows[1]!] as unknown as ThingRow, was = new THREE.Matrix4(), now = new THREE.Matrix4();
  const chairs = scene.children.find((g) => g.visible && (g as THREE.InstancedMesh).count === 1) as THREE.InstancedMesh; chairs.getMatrixAt(0, was);
  (row as number[])[1]! += 2000; view.set([row], () => 1, true); view.update(0.016, null, eye); chairs.getMatrixAt(0, now); expect(now.elements[12]).not.toBe(was.elements[12]);
});
