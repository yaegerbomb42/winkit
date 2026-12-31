import * as THREE from "three";
import { DOOR, DOOR_TOP, FLING, LEAF, OPENING, SWING, hasDoor, leafPose, type PieceRow, type Place } from "@winkit/shared";
import { placeIn } from "../built";
import { Kit } from "./kit";

const STATES = 3, FIRST_ROOM = 16, BOARDS = 5, GAP = 0.012;
const TONES = [0x84592f, 0x7a5129, 0x8d6236, 0x74502c], BRACE = 0x5d4025, CORE = 0x2c1e12, IRON = 0x33363a;
/** How far a door that is kicked open swings past its end and comes back, as a share of its way. */
const BOUNCE = 0.12;

/** Upright boards on two braces, with a handle on both sides. Damaged ones have lost the end of a board. */
export function doorShape(crack: number): THREE.BufferGeometry {
  const k = new Kit(), wide = OPENING / BOARDS;
  k.paint(CORE, 0.95).box(OPENING - GAP, DOOR_TOP - GAP, LEAF * 0.4, [0, 0, 0]); // Bullets do not pass, so nobody may see through either
  for (let i = 0; i < BOARDS; i++) {
    const lost = (i * 3 + 1) % BOARDS < crack ? DOOR_TOP * (0.2 + 0.12 * (i % 3)) : 0; k.paint(TONES[i % 4]!, 0.85).box(wide - GAP, DOOR_TOP - lost, LEAF * 0.7, [(i + 0.5) * wide - OPENING / 2, (i % 2 ? -1 : 1) * (lost / 2), 0]);
  }
  for (const y of [-0.7, 0.7]) k.paint(BRACE, 0.9).box(OPENING - 0.1, 0.14, LEAF, [0, y, 0]);
  k.paint(BRACE, 0.9).box(1.72, 0.11, LEAF * 0.96, [0, 0, 0], [0, 0, 0.88]);
  for (const s of [-1, 1]) k.paint(IRON, 0.45, 0.8).box(0.03, 0.2, 0.03, [OPENING / 2 - 0.14, 0, s * (LEAF / 2 + 0.035)]).box(0.03, 0.03, 0.05, [OPENING / 2 - 0.14, 0.085, s * (LEAF / 2 + 0.015)]).box(0.03, 0.03, 0.05, [OPENING / 2 - 0.14, -0.085, s * (LEAF / 2 + 0.015)]);
  return k.build();
}
interface Leaf { place: Place; crack: number; /** How it stands, and the side it last hung to, which is where it comes back from. */ door: number; side: number; from: number; since: number; seconds: number }

/** How far open a door is, 0 to 1, `t` seconds after it began to move from `from`. */
export function swingAt(l: { door: number; from: number; seconds: number }, t: number): number {
  const to = l.door === DOOR.shut ? 0 : 1, k = Math.min(1, t / l.seconds), eased = l.seconds === FLING ? k : k * k * (3 - 2 * k), at = l.from + (to - l.from) * eased;
  const past = t - l.seconds; return l.seconds === FLING && past > 0 && past < SWING ? at - Math.sin((past / SWING) * Math.PI) * BOUNCE : at;
}
/** The doors of this match, one draw for each state of damage. They only cost anything while one of them swings. */
export class DoorView {
  private leaves = new Map<number, Leaf>(); private meshes: THREE.InstancedMesh[] = []; private moving = false; private kicked = new Set<number>();
  private m = new THREE.Matrix4(); private q = new THREE.Quaternion(); private at = new THREE.Vector3(); private readonly one = new THREE.Vector3(1, 1, 1); private readonly up = new THREE.Vector3(0, 1, 0);
  constructor(private readonly scene: THREE.Scene, private readonly wood: THREE.Material) {}

  /** The next time this door is seen to move, it flies. */
  fling(id: number): void { this.kicked.add(id); }
  sync(rows: readonly PieceRow[], now: number): void {
    const next = new Map<number, Leaf>();
    for (const r of rows) {
      if (!hasDoor(r[1])) continue; const place = placeIn(r), door = r[7] ?? DOOR.shut, was = this.leaves.get(r[0]); if (!place) continue;
      if (was?.door === door) { next.set(r[0], { ...was, crack: r[6] }); continue; }
      const seconds = this.kicked.has(r[0]) ? FLING : SWING, from = was ? swingAt(was, (now - was.since) / 1000) : door === DOOR.shut ? 0 : 1;
      next.set(r[0], { place, crack: r[6], door, side: door === DOOR.shut ? was?.side ?? DOOR.front : door, from, since: was ? now : -Infinity, seconds });
    }
    this.leaves = next; this.kicked.clear(); this.moving = true;
  }
  /** Every frame. Returns whether anything moved, so that the shadows can follow. */
  update(now: number): boolean {
    if (!this.moving) return false; this.moving = false; const lists: Leaf[][] = Array.from({ length: STATES }, () => []); for (const l of this.leaves.values()) lists[l.crack]?.push(l);
    for (const [crack, list] of lists.entries()) { const old = this.meshes[crack]; if (list.length) this.fill(this.room(crack, list.length), list, now); else if (old) old.visible = false; }
    return true;
  }
  private fill(mesh: THREE.InstancedMesh, list: readonly Leaf[], now: number): void {
    for (const [n, l] of list.entries()) {
      const t = (now - l.since) / 1000, pose = leafPose(l.place, l.side, swingAt(l, t)); if (t < l.seconds + SWING) this.moving = true;
      mesh.setMatrixAt(n, this.m.compose(this.at.set(pose.x, l.place.h / 100 + DOOR_TOP / 2, pose.z), this.q.setFromAxisAngle(this.up, pose.yaw), this.one));
    }
    mesh.count = list.length; mesh.visible = true; mesh.instanceMatrix.needsUpdate = true;
  }
  private room(crack: number, n: number): THREE.InstancedMesh {
    const old = this.meshes[crack], had = old?.instanceMatrix.count ?? 0; if (old && had >= n) return old; if (old) { this.scene.remove(old); old.dispose(); }
    const mesh = new THREE.InstancedMesh(old?.geometry ?? doorShape(crack), this.wood, Math.max(FIRST_ROOM, had * 2, n)); mesh.frustumCulled = false; mesh.castShadow = mesh.receiveShadow = true; this.scene.add(mesh); this.meshes[crack] = mesh; return mesh;
  }
}
