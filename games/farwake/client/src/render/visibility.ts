import * as THREE from "three";
import { newHit, type Space } from "../../../shared/src/collide.ts";
import { shared } from "./shade.ts";

/**
 * How much sky every place can see, on a grid of one cell to a metre. It is worked out from the same solids that stop
 * a bullet, so a wall that somebody builds or shoots away changes the light behind it. Light that arrives bounces once.
 */
const N = 40, DIRS: [number, number, number, number][] = []; for (let i = 0; i < N; i++) { const y = 1 - ((i + 0.5) / N) * 1.25, r = Math.sqrt(Math.max(0, 1 - y * y)), a = i * 2.399963; DIRS.push([Math.cos(a) * r, y, Math.sin(a) * r, y > 0 ? 0.35 + y : 0]); }
const FULL = DIRS.reduce((n, d) => n + d[3], 0);
export interface Box3 { x: number; y: number; z: number; nx: number; ny: number; nz: number; cell: number }
export class SkyGrid {
  readonly tex: THREE.Data3DTexture; readonly data: Uint8Array; private first: Float32Array; private hit = newHit();
  constructor(readonly box: Box3, private space: Space) {
    const n = box.nx * box.ny * box.nz; this.data = new Uint8Array(n * 4); this.first = new Float32Array(n); for (let i = 0; i < n; i++) { this.data[i * 4] = this.data[i * 4 + 1] = this.data[i * 4 + 2] = 128; this.data[i * 4 + 3] = 255; this.first[i] = 1; }
    const t = (this.tex = new THREE.Data3DTexture(this.data, box.nx, box.ny, box.nz)); t.format = THREE.RGBAFormat; t.minFilter = t.magFilter = THREE.LinearFilter; t.wrapS = t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping; t.unpackAlignment = 1; t.needsUpdate = true;
  }
  use(): void { const b = this.box; shared.fwVis.value = this.tex; shared.fwVisMin.value.set(b.x, b.y, b.z); shared.fwVisSize.value.set(b.nx * b.cell, b.ny * b.cell, b.nz * b.cell); }
  private index(x: number, y: number, z: number): number { const b = this.box, i = Math.floor((x - b.x) / b.cell), j = Math.floor((y - b.y) / b.cell), k = Math.floor((z - b.z) / b.cell); return i < 0 || j < 0 || k < 0 || i >= b.nx || j >= b.ny || k >= b.nz ? -1 : i + b.nx * (j + b.ny * k); }
  /** One cell. Returns the share of sky it sees. */
  private look(i: number, j: number, k: number): void {
    const b = this.box, x = b.x + (i + 0.5) * b.cell, y = b.y + (j + 0.5) * b.cell, z = b.z + (k + 0.5) * b.cell, n = i + b.nx * (j + b.ny * k), h = this.hit; let see = 0, vx = 0, vy = 0, vz = 0, back = 0;
    if (y < this.space.ground.at(x, z) - 1.2 && !this.space.ground.terrain.carved(x, y, z)) { this.first[n] = 0; this.data[n * 4 + 3] = 0; return; }
    for (const [dx, dy, dz, w] of DIRS) { if (!this.space.ray(x, y, z, dx, dy, dz, 46, h, seeThrough)) { see += w; vx += dx * w; vy += dy * w; vz += dz * w; } else { const q = this.index(h.x + h.nx * 0.8, h.y + h.ny * 0.8, h.z + h.nz * 0.8); back += q < 0 ? 0.8 : this.first[q]!; } }
    const f = see / FULL, all = Math.min(1, f + (back / N) * 0.34 * (1 - f)), l = Math.max(1e-6, see); this.first[n] = all; const o = n * 4; this.data[o] = 128 + (vx / l) * 127; this.data[o + 1] = 128 + (vy / l) * 127; this.data[o + 2] = 128 + (vz / l) * 127; this.data[o + 3] = Math.round(Math.sqrt(all) * 255);
  }
  /** Works through part of the grid; `budget` in cells. True while there is more to do. */
  private queue: [number, number][] = []; private at = 0;
  begin(passes = 2): void { const n = this.box.nx * this.box.ny * this.box.nz; this.queue = Array.from({ length: passes }, () => [0, n]); this.at = 0; }
  /** Looks again around a place that changed. */
  touch(x: number, y: number, z: number, r = 7): void { const b = this.box, lo = (v: number, o: number): number => Math.max(0, Math.floor((v - r - o) / b.cell)), hi = (v: number, o: number, n: number): number => Math.min(n - 1, Math.ceil((v + r - o) / b.cell)); this.dirty.push([lo(x, b.x), hi(x, b.x, b.nx), lo(y, b.y), hi(y, b.y, b.ny), lo(z, b.z), hi(z, b.z, b.nz), 0]); if (this.dirty.length > 40) this.dirty.splice(0, 20); }
  private dirty: number[][] = [];
  work(budget: number): boolean {
    const b = this.box; let did = false;
    while (budget > 0 && this.dirty.length) { const d = this.dirty[0]! as [number, number, number, number, number, number, number], w = d[1] - d[0] + 1, h = d[3] - d[2] + 1, l = d[5] - d[4] + 1, n = d[6]; if (w < 1 || h < 1 || l < 1 || n >= w * h * l) { this.dirty.shift(); continue; } this.look(d[0] + (n % w), d[2] + (Math.floor(n / w) % h), d[4] + Math.floor(n / (w * h))); d[6]++; budget--; did = true; }
    while (budget > 0 && this.queue.length) { const q = this.queue[0]!; if (this.at >= q[1]) { this.queue.shift(); this.at = 0; continue; } const n = this.at++; this.look(n % b.nx, Math.floor(n / b.nx) % b.ny, Math.floor(n / (b.nx * b.ny))); budget--; did = true; }
    if (did) this.tex.needsUpdate = true; return this.queue.length > 0 || this.dirty.length > 0;
  }
  load(bytes: Uint8Array): boolean { if (bytes.length !== this.data.length) return false; this.data.set(bytes); for (let i = 0; i < this.first.length; i++) this.first[i] = (bytes[i * 4 + 3]! / 255) ** 2; this.tex.needsUpdate = true; return true; }
  /** For the eye: how bright it is around here. */
  at_(x: number, y: number, z: number): number { const i = this.index(x, y, z); return i < 0 ? 1 : this.first[i]!; }
}
const seeThrough = (s: { mat: number }): boolean => s.mat === 6;
export const ALDER_GRID: Box3 = { x: -30, y: 104, z: -56, nx: 88, ny: 32, nz: 90, cell: 1 };
