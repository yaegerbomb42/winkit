import * as THREE from "three";
import { FL, type EntitySample } from "@winkit/shared";
import type { Quality } from "../settings";
import { blob } from "./lobby";
import { Soldier } from "./soldier";

/** How far the camera stands off, how high, what height it looks at, and how wide it sees. */
const SHOT = { out: 5.2, y: 1.45, look: 1.02, fov: 32, sway: 0.22 };
/** Where they stand in the picture: a little left of the middle, as the right column is the wider one. */
const ASIDE = 0.14;

/** My own soldier on the start menu, holding what my class does. */
export class Hero {
  private soldier: Soldier | null = null; private t = 0;
  constructor(private readonly scene: THREE.Scene, private readonly quality: Quality) {}
  update(dt: number, stage: { x: number; z: number; yaw: number }, cam: THREE.PerspectiveCamera, weapon: number, motion: number): void {
    if (!this.soldier) { this.soldier = new Soldier(this.quality.pbr, weapon); if (!this.quality.playerShadows) this.soldier.root.add(blob()); this.scene.add(this.soldier.root); }
    this.t += dt; const pose: EntitySample = { id: 0, flags: FL.grounded, x: stage.x, y: 0, z: stage.z, yaw: stage.yaw + 0.32, pitch: 0, eye: 1.64, weapon, size: 1 };
    this.soldier.root.visible = true; this.soldier.update(pose, dt);
    const side = ASIDE + motion * Math.sin(this.t * 0.22) * SHOT.sway, c = Math.cos(stage.yaw), s = Math.sin(stage.yaw);
    cam.position.set(stage.x - s * SHOT.out + c * side, SHOT.y, stage.z - c * SHOT.out - s * side); cam.up.set(0, 1, 0); cam.lookAt(stage.x - c * ASIDE, SHOT.look, stage.z + s * ASIDE); cam.updateMatrixWorld();
  }
  get fov(): number { return SHOT.fov; }
  clear(): void { this.soldier?.dispose(); this.soldier = null; }
}
