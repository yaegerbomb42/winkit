import * as THREE from "three";
import { KIND, KINDS, LEVEL, boxesOf, middleOf, type PieceRow, type Place } from "@winkit/shared";
import type { Ghost } from "../build-mode";
import { placeIn } from "../built";
import type { Quality } from "../settings";
import { DoorView } from "./door-view";
import { Kit } from "./kit";

/** How many ways a piece can look: whole, cracked, nearly gone. */
const STATES = 3, FIRST_ROOM = 32;
/** Width of a plank, the gap between two, and how far the battens stand out, in metres. */
const PLANK = 0.3, GAP = 0.012, PROUD = 0.025;
const TONES = [0x9c7446, 0x8d683d, 0xa67d4e, 0x94703f], BATTEN = 0x75532f, SPLINTER = 0xd2b07c, CORE = 0x2c1e12;
const GHOST = { fits: 0x6fc3ff, asked: 0xbfe6ff, not: 0xff5a3c } as const;

/** Sawn boards: every piece has its planks along its own X, and so runs the grain. */
function boardMaterial(pbr: boolean): THREE.Material {
  const m = pbr ? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0, envMapIntensity: 0.6 }) : new THREE.MeshLambertMaterial({ vertexColors: true });
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vBoard;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvBoard = position;");
    s.fragmentShader = s.fragmentShader.replace("#include <common>", `#include <common>
      varying vec3 vBoard;
      float bh(vec3 p){ return fract(sin(dot(p, vec3(127.1,311.7,74.7))) * 43758.5453); }
      float bn(vec3 p){ vec3 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
        return mix(mix(mix(bh(i),bh(i+vec3(1,0,0)),f.x),mix(bh(i+vec3(0,1,0)),bh(i+vec3(1,1,0)),f.x),f.y),
                   mix(mix(bh(i+vec3(0,0,1)),bh(i+vec3(1,0,1)),f.x),mix(bh(i+vec3(0,1,1)),bh(i+vec3(1,1,1)),f.x),f.y),f.z); }`)
      .replace("#include <color_fragment>", `#include <color_fragment>
        float bend = bn(vBoard * vec3(1.6, 5., 5.)) * 1.4, ring = bn(vec3(vBoard.x * 1.2, vBoard.yz * 42. + bend * 5.)), pore = bn(vec3(vBoard.x * 9., vBoard.yz * 210.)), near = smoothstep(26., 6., length(vViewPosition));
        diffuseColor.rgb *= mix(.95, mix(.74, 1.16, ring) * (.88 + .2 * pore), near) * (.9 + .2 * bn(vBoard * vec3(.8, 3.3, 3.3)));`);
  };
  m.customProgramCacheKey = () => `board${pbr}`; return m;
}
/** A piece at the origin, facing north. */
const model = (kind: number): Place => ({ kind, i: 0, j: 0, turn: 0, h: 0 });
const QUARTER = Math.PI / 2, UP = new THREE.Vector3(0, 1, 0), ONE = new THREE.Vector3(1, 1, 1), q = new THREE.Quaternion(), at = new THREE.Vector3();

/** Where the shape of a piece goes. */
export function pieceMatrix(p: Place, out: THREE.Matrix4): THREE.Matrix4 { const { x, z } = middleOf(p); return out.compose(at.set(x, p.h / 100, z), q.setFromAxisAngle(UP, p.turn * QUARTER), ONE); }

/** Planks across one solid of a piece. With damage some are split short, and the pale wood inside shows. */
function planks(k: Kit, kind: number, crack: number): void {
  const o = middleOf(model(kind)); let n = kind;
  for (const b of boxesOf(model(kind))) {
    const lying = kind >= KIND.floor, long = b.sx, deep = lying ? b.sz : b.sy, thick = lying ? b.sy : b.sz, count = Math.max(1, Math.round(deep / PLANK)), wide = deep / count;
    k.base.makeRotationFromEuler(new THREE.Euler(b.pitch, b.yaw, 0, "YXZ")).setPosition(b.x - o.x, b.y, b.z - o.z);
    k.paint(CORE, 0.95).box(long - GAP, lying ? thick * 0.3 : deep - GAP, lying ? deep - GAP : thick * 0.3, [0, 0, 0]); // Bullets do not pass, so nobody may see through either
    for (let a = 0; a < count; a++, n++) {
      const off = (a + 0.5) * wide - deep / 2, split = crack > 0 && (n * 7) % 5 < crack * 1.5 && long > 1, cut = split ? long * (0.16 + ((n * 3) % 4) * 0.05) : 0, put = (len: number, x: number, color: number, t: number): void => { k.paint(color, 0.85).box(len, lying ? t : wide - GAP, lying ? wide - GAP : t, lying ? [x, 0, off] : [x, off, 0]); };
      const left = split ? long * 0.45 - cut / 2 : long; put(left, (left - long) / 2, TONES[n % 4]!, thick); if (!split) continue;
      const right = long - left - cut; put(right, (long - right) / 2, TONES[n % 4]!, thick); put(0.07, left - long / 2 + 0.03, SPLINTER, thick * 0.7); put(0.07, long / 2 - right - 0.03, SPLINTER, thick * 0.7);
    }
    if (long > 1) for (const x of [-long / 2 + 0.16, long / 2 - 0.16]) k.paint(BATTEN, 0.9).box(0.12, lying ? thick + PROUD : deep, lying ? deep : thick + PROUD, [x, 0, 0]);
  }
  k.base.identity();
}
export function pieceShape(kind: number, crack: number): THREE.BufferGeometry { const k = new Kit(); planks(k, kind, crack); return k.build(); }

/** The plain solids of a piece, a hair larger so that they do not flicker against what stands there. */
function ghostShape(kind: number): THREE.BufferGeometry { const k = new Kit(), o = middleOf(model(kind)); for (const b of boxesOf(model(kind))) { k.base.makeRotationFromEuler(new THREE.Euler(b.pitch, b.yaw, 0, "YXZ")).setPosition(b.x - o.x, b.y, b.z - o.z); k.box(b.sx + 0.02, b.sy + 0.02, b.sz + 0.02, [0, 0, 0]); } return k.build(); }

/** The outlines of those solids: standing right before a wall, its edges are all that tells where it is. */
function rimShape(kind: number): THREE.BufferGeometry { const g = ghostShape(kind), rim = new THREE.EdgesGeometry(g); g.dispose(); return rim; }

/** Everything built in this match, and the piece in hand. One draw for each kind and state that is there. */
export class BuiltView {
  private meshes = new Map<number, THREE.InstancedMesh>(); private shapes = new Map<number, THREE.BufferGeometry>(); private seen = -1;
  private ghosts: THREE.Mesh[]; private edge = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.9, depthWrite: false }); private glass = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.2, depthWrite: false, side: THREE.DoubleSide });
  readonly doors: DoorView; private wood: THREE.Material; private m = new THREE.Matrix4(); private c = new THREE.Color();
  constructor(private readonly scene: THREE.Scene, quality: Quality) {
    this.wood = boardMaterial(quality.pbr); this.doors = new DoorView(scene, this.wood);
    this.ghosts = Array.from({ length: KINDS }, (_, kind) => { const g = new THREE.Mesh(ghostShape(kind), this.glass); g.visible = false; g.renderOrder = 2; g.matrixAutoUpdate = false; g.frustumCulled = false; const rim = new THREE.LineSegments(rimShape(kind), this.edge); rim.frustumCulled = false; rim.renderOrder = 3; g.add(rim); scene.add(g); return g; });
  }
  /** Whether anything changed, so that the shadows can follow. */
  sync(version: number, rows: () => readonly PieceRow[], now = 0): boolean {
    if (version === this.seen) return this.doors.update(now); this.seen = version;
    const groups = new Map<number, PieceRow[]>(); const all = rows(); this.doors.sync(all, now); this.doors.update(now); for (const r of all) { const key = r[1] * STATES + r[6], g = groups.get(key); if (g) g.push(r); else groups.set(key, [r]); }
    for (const [key, mesh] of this.meshes) if (!groups.has(key)) { mesh.count = 0; mesh.visible = false; }
    for (const [key, list] of groups) this.fill(this.room(key, list.length), list);
    return true;
  }
  show(g: Ghost | null): void {
    for (const [kind, mesh] of this.ghosts.entries()) mesh.visible = g?.place.kind === kind; if (!g) return;
    const mesh = this.ghosts[g.place.kind]!; pieceMatrix(g.place, mesh.matrix); mesh.matrixWorldNeedsUpdate = true; this.glass.color.setHex(g.why ? GHOST.not : g.asked ? GHOST.asked : GHOST.fits); this.edge.color.copy(this.glass.color); this.glass.opacity = g.asked ? 0.5 : 0.2;
  }
  /** Parts for the shaders to be made ready with, before the first piece stands. */
  warm(on: boolean): void { if (on) this.fill(this.room(0, 1), [[0, KIND.wall, 0, 0, 0, -LEVEL * 10, 0]]); else this.seen = -1; this.ghosts[0]!.visible = on; }

  private fill(mesh: THREE.InstancedMesh, list: readonly PieceRow[]): void {
    let n = 0; for (const r of list) { const p = placeIn(r); if (!p) continue; mesh.setMatrixAt(n, pieceMatrix(p, this.m)); mesh.setColorAt(n++, this.c.setScalar(0.88 + ((r[0] * 7) % 9) * 0.03)); }
    mesh.count = n; mesh.visible = n > 0; mesh.instanceMatrix.needsUpdate = true; if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }
  /** The mesh for one kind and state, with room for `n`. */
  private room(key: number, n: number): THREE.InstancedMesh {
    const old = this.meshes.get(key), had = old?.instanceMatrix.count ?? 0; if (old && had >= n) return old; if (old) { this.scene.remove(old); old.dispose(); }
    let shape = this.shapes.get(key); if (!shape) this.shapes.set(key, (shape = pieceShape(Math.floor(key / STATES), key % STATES)));
    const mesh = new THREE.InstancedMesh(shape, this.wood, Math.max(FIRST_ROOM, had * 2, n)); mesh.frustumCulled = false; mesh.castShadow = mesh.receiveShadow = true; this.scene.add(mesh); this.meshes.set(key, mesh); return mesh;
  }
}
