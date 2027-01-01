import * as THREE from "three";
import { FL, shownName, type EntitySample } from "@winkit/shared";
import type { MatchState, PlayerRow } from "../net";
import type { Quality } from "../settings";
import { lookOf } from "../season";
import { Soldier } from "./soldier";

/** Places in the line, either side of the middle: metres sideways and back from the stage. Front row, then back row. */
const WING: [number, number][] = [[0, 0], [1.8, 0], [-1.8, 0], [3.6, 0], [5.4, 0], [0, 1.6], [1.8, 1.6], [-1.8, 1.6], [3.6, 1.6], [5.4, 1.6]];
/** Half the gap between the two wings, and where the camera stands and looks, in front of the stage. */
const GAP = 3.1, CAM = { out: 9.4, y: 2.5 }, LOOK = 0.05, FOV = 33;

/** Who stands there. Of a full house only as many as there are places, always with you among them; the list names the rest. */
export function onStage(rows: readonly PlayerRow[], me: number): PlayerRow[] {
  const first = [...rows].sort((a, b) => Number(b.id === me) - Number(a.id === me) || a.id - b.id).slice(0, WING.length * 2); return first.sort((a, b) => a.id - b.id);
}
/** Who stands where: metres sideways and back, filling both wings evenly. */
export function lobbyLineup(rows: PlayerRow[]) {
  const n = { 1: 0, 2: 0 }, out: { p: PlayerRow; side: number; back: number }[] = [];
  const put = (p: PlayerRow, t: 1 | 2) => { const [a, b] = WING[Math.min(n[t]++, WING.length - 1)]!; out.push({ p, side: (t === 1 ? 1 : -1) * (GAP + a), back: b }); };
  for (const p of rows) put(p, n[1] <= n[2] ? 1 : 2);
  return out;
}

export interface LobbyMark { id: number; x: number; y: number; z: number; name: string; host: boolean; weapon: number; me: boolean }

interface Slot { soldier: Soldier; pose: EntitySample; /** The pose of whoever won last. */ joy: number }

/** Standing figures for the waiting lobby. Reuses the match soldier meshes; no extra lights or passes. */
export class LobbyStage {
  readonly marks: LobbyMark[] = [];
  private people = new Map<number, Slot>();
  private pose: EntitySample = { id: 0, flags: FL.grounded, x: 0, y: 0, z: 0, yaw: Math.PI, pitch: 0, eye: 1.64, weapon: 0, size: 1 };
  active = false;

  /** Middle of the line and which way it faces; set from the map. */
  stage = { x: 0, z: 0, yaw: 0 };
  constructor(private scene: THREE.Scene, private quality: Quality) {}
  private at(side: number, back: number) { const c = Math.cos(this.stage.yaw), s = Math.sin(this.stage.yaw); return { x: this.stage.x + c * side + s * back, z: this.stage.z - s * side + c * back }; }

  sync(state: MatchState, me: number, host: number) {
    const all = [...state.players.values()], rows = onStage(state.isPrivate ? all.filter((p) => !p.bot) : all, me); // The bots of a private warmup leave when it starts: friends see who will really play
    const placed = lobbyLineup(rows).map((q) => ({ p: q.p, side: q.side, ...this.at(q.side, q.back) })); this.half = placed.reduce((h, q) => Math.max(h, Math.abs(q.side) + 1.3), GAP + 1.3);
    const seen = new Set<number>();
    this.marks.length = 0;
    for (const { p, x, z } of placed) {
      seen.add(p.id);
      let s = this.people.get(p.id);
      if (!s) {
        const soldier = new Soldier(this.quality.pbr, p.weapon);
        if (!this.quality.playerShadows) soldier.root.add(blob());
        this.scene.add(soldier.root);
        s = { soldier, pose: { ...this.pose, id: p.id }, joy: 0 };
        this.people.set(p.id, s);
      }
      s.pose.x = x; s.pose.z = z; s.pose.y = 0; s.pose.yaw = this.stage.yaw; s.pose.weapon = p.weapon;
      const look = lookOf(p), won = p.id === state.champion; s.soldier.setSkin(look.skin); s.soldier.setCrown(won, p.wins); s.joy = won || p.id === me ? look.pose : 0;
      this.marks.push({ id: p.id, x, y: 2.12, z, name: shownName(p), host: p.id === host, weapon: p.weapon, me: p.id === me });
    }
    for (const id of [...this.people.keys()]) if (!seen.has(id)) this.drop(id);
    this.active = true;
  }

  private t = 0;
  update(dt: number) { this.t += dt; for (const s of this.people.values()) { s.soldier.root.visible = true; s.soldier.update(s.pose, dt); if (s.joy) s.soldier.strike(s.joy, this.t); } }

  /** Half the width that has to be in the picture. */
  private half = GAP + 1.3;
  /** Widens the view when the window is narrow or the line is long, so everyone stays on screen. */
  camera(cam: THREE.PerspectiveCamera, t: number, motion: number) {
    const sway = motion * Math.sin(t * 0.18) * 0.35, p = this.at(sway, -CAM.out); cam.position.set(p.x, CAM.y, p.z); cam.up.set(0, 1, 0); cam.lookAt(this.stage.x, LOOK - Math.max(0, 1 - (cam.aspect || 1)) * 7, this.stage.z);
    const need = (2 * Math.atan((this.half + Math.abs(sway)) / CAM.out / Math.max(0.4, cam.aspect || 1)) * 180) / Math.PI, fov = Math.min(100, Math.max(FOV, need));
    if (Math.abs(cam.fov - fov) > 0.05) { cam.fov = fov; cam.updateProjectionMatrix(); } cam.updateMatrixWorld();
  }

  clear() {
    for (const id of [...this.people.keys()]) this.drop(id);
    this.marks.length = 0; this.active = false;
  }
  get count() { return this.people.size; }

  private drop(id: number) {
    const s = this.people.get(id); if (!s) return;
    s.soldier.dispose();
    this.people.delete(id);
  }
}

let blobMat: THREE.MeshBasicMaterial | null = null;
const blobGeo = new THREE.PlaneGeometry(1.15, 1.15).rotateX(-Math.PI / 2).translate(0, 0.02, 0);
/** A soft round shadow for where real ones are off. */
export function blob() {
  if (!blobMat) { const n = 32, d = new Uint8Array(n * n * 4); for (let i = 0; i < n * n; i++) { const r = Math.hypot((i % n) / (n - 1) * 2 - 1, Math.floor(i / n) / (n - 1) * 2 - 1); d[i * 4 + 3] = 150 * Math.max(0, 1 - r) ** 1.3; } const t = new THREE.DataTexture(d, n, n); t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true; blobMat = new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }); }
  const m = new THREE.Mesh(blobGeo, blobMat); m.renderOrder = 1; return m;
}
