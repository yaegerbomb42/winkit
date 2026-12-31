import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { BODY, FL, rayBody, type EntitySample } from "@winkit/shared";
import { B, FORE, SHIN, THIGH, UPPER, VARIANTS } from "../../client/src/render/body";
import { FALL_TIME } from "../../client/src/render/fall";
import type { Kit } from "../../client/src/render/kit";
import { Soldier } from "../../client/src/render/soldier";

/** The gun models are files that only a browser loads: any shape does here. */
vi.mock("../../client/src/render/weapons", async (original) => ({ ...(await original<object>()), addWorldWeapon: (k: Kit): void => { k.paint(0x222222, 1).box(0.1, 0.1, 0.6, [0, 0, 0]); } }));

const TICK = 1 / 60, somebody = (more: Partial<EntitySample> = {}): EntitySample => ({ id: 0, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, eye: BODY.standEye, size: 1, flags: FL.grounded, weapon: 0, ...more });
/** Somebody who has been in one pose for long enough to have settled in it. */
const settled = (e: EntitySample, seconds = 3): Soldier => { const s = new Soldier(true); for (let t = 0; t < seconds; t += TICK) s.update(e, TICK); return s; };
const POSES = { standing: { eye: BODY.standEye }, crouched: { eye: BODY.crouchEye }, sliding: { eye: BODY.slideEye, flags: FL.grounded | FL.slide } } as const;
const STEP = 5;
/** Points of the skin as drawn, by the bone that moves each the most. */
function skin(s: Soldier, use: (p: THREE.Vector3, bone: number) => void): void {
  s.root.updateMatrixWorld(true); s.mesh.skeleton.update(); const { skinIndex, skinWeight, position } = s.mesh.geometry.attributes, p = new THREE.Vector3();
  for (let i = 0; i < position!.count; i += STEP) use(s.mesh.getVertexPosition(i, p).applyMatrix4(s.mesh.matrixWorld), skinWeight!.getX(i) >= 0.5 ? skinIndex!.getX(i) : skinIndex!.getY(i));
}
const FROM = 1.6, WAYS = Array.from({ length: 80 }, (_, i) => { const y = 1 - (2 * i + 1) / 80, r = Math.sqrt(1 - y * y), a = i * 2.39996; return new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r); });
/** Whether a point is in the hitboxes grown by `spare`: from no side does a bullet reach it without having hit. */
const covered = (e: EntitySample, p: THREE.Vector3, spare: number): boolean => WAYS.every((w) => rayBody(e, p.x + w.x * FROM, p.y + w.y * FROM, p.z + w.z * FROM, -w.x, -w.y, -w.z, FROM, spare) !== null);

describe("the body and what counts as a hit", () => {
  /** Metres that parts may stand out of the hitboxes, kit included. */
  const TRUNK = { [B.hips]: 0.08, [B.chest]: 0.11, [B.head]: 0.09, [B.armUL]: 0.1, [B.armUR]: 0.13 }, FOREARMS = { [B.armLL]: 0.18, [B.armLR]: 0.15 };
  // The hitboxes know straight legs only, so knees and boots are held to them while standing and not when folded
  const LEGS = { [B.thighL]: 0.2, [B.shinL]: 0.21, [B.footL]: 0.2, [B.thighR]: 0.14, [B.shinR]: 0.15, [B.footR]: 0.11 };
  for (const [name, pose] of Object.entries(POSES)) it(`agree in every body, ${name}`, () => {
    const spare: Partial<Record<number, number>> = { ...TRUNK, ...FOREARMS, ...(name === "standing" ? LEGS : {}) };
    for (let id = 0; id < VARIANTS; id++) { const e = somebody({ id, ...pose }), out = new Set<number>(); skin(settled(e), (p, bone) => { const s = spare[bone]; if (s !== undefined && !covered(e, p, s)) out.add(bone); }); expect([...out]).toEqual([]); }
  }, 60000);
  for (const [name, pose] of Object.entries(POSES)) it(`agree closely for most of the head and trunk, ${name}`, () => {
    const e = somebody(pose); let all = 0, close = 0; skin(settled(e), (p, bone) => { if (bone > B.head) return; all++; if (covered(e, p, 0.04)) close++; }); expect(close / all).toBeGreaterThan(0.9);
  }, 60000);
});

describe("limbs", () => {
  const JOINTS = [[B.armUL, B.armLL, B.handL, UPPER, FORE], [B.armUR, B.armLR, B.handR, UPPER, FORE], [B.thighL, B.shinL, B.footL, THIGH, SHIN], [B.thighR, B.shinR, B.footR, THIGH, SHIN]] as const;
  const whole = (s: Soldier): void => { for (const [a, b, c, upper, lower] of JOINTS) { const [p, q, r] = [a, b, c].map((i) => s.bones[i]!.position) as [THREE.Vector3, THREE.Vector3, THREE.Vector3]; expect(p.distanceTo(q)).toBeCloseTo(upper, 2); expect(q.distanceTo(r)).toBeCloseTo(lower, 2); } };
  it("keep their length in every pose", () => { for (const pose of Object.values(POSES)) for (let weapon = 0; weapon < 12; weapon++) whole(settled(somebody({ ...pose, weapon }), 1)); });
  it("bend forwards at the knee, standing, kneeling and walking", () => {
    const front = new THREE.Vector3();
    for (const pose of Object.values(POSES)) { const s = settled(somebody(pose)); for (const [a, b, c] of JOINTS.slice(2)) { const [p, q, r] = [a, b, c].map((i) => s.bones[i]!.position) as [THREE.Vector3, THREE.Vector3, THREE.Vector3], out = q.clone().sub(p.clone().add(r).multiplyScalar(0.5)); expect(front.set(0, 0, -1).applyQuaternion(s.bones[a]!.quaternion).dot(out)).toBeGreaterThan(0); expect(front.set(0, 0, -1).applyQuaternion(s.bones[b]!.quaternion).dot(out)).toBeGreaterThan(0); } }
  });
});

describe("somebody who died", () => {
  for (const [name, x, z] of [["forwards", 0, -1], ["backwards", 0, 1], ["to the left", -1, 0], ["to the right", 1, 0]] as const) it(`ends up lying on the ground, ${name}, and stays there`, () => {
    const s = settled(somebody(), 1); s.die(x, z); for (let t = 0; t < FALL_TIME * 2; t += TICK) s.update(somebody(), TICK);
    let low = Infinity, high = 0; skin(s, (p) => { low = Math.min(low, p.y); high = Math.max(high, p.y); }); expect(high).toBeLessThan(0.65); expect(low).toBeGreaterThan(-0.13);
    const head = s.bones[B.head]!.position.clone(); expect(Math.sign(head.x * x + head.z * z)).toBe(1); for (let i = 0; i < 60; i++) s.update(somebody(), TICK); expect(s.bones[B.head]!.position.distanceTo(head)).toBeLessThan(0.01);
  });
  it("stands up straight again in the next life", () => { const s = settled(somebody(), 1); s.die(0, 1); for (let i = 0; i < 90; i++) s.update(somebody(), TICK); s.revive(); for (let i = 0; i < 60; i++) s.update(somebody(), TICK); expect(s.bones[B.head]!.position.y).toBeGreaterThan(1.6); });
});
