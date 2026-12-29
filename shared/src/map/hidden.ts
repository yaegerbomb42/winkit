import type { MapBox } from "./builder";

/** Six numbers: min and max along x, y and z. */
type Extent = readonly [x0: number, x1: number, y0: number, y1: number, z0: number, z1: number];
const CELL = 8, SLACK = 0.002, LARGEST = 60;

/** The space a box fills, if it stands square to the world. */
export function extentOf(b: MapBox): Extent | null {
  if (b.pitch !== 0) return null; const s = Math.abs(Math.sin(b.yaw)), c = Math.abs(Math.cos(b.yaw)); if (s > 1e-6 && c > 1e-6) return null;
  const hx = (s < 0.5 ? b.sx : b.sz) / 2, hz = (s < 0.5 ? b.sz : b.sx) / 2; return [b.x - hx, b.x + hx, b.y - b.sy / 2, b.y + b.sy / 2, b.z - hz, b.z + hz];
}
/** Finds faces that lie wholly against another solid, always-drawn box: nobody can ever see them, so they are neither drawn, lit nor loaded. */
export class HiddenFaces {
  private cells = new Map<number, Extent[]>();
  constructor(solid: readonly MapBox[]) {
    for (const b of solid) { const e = extentOf(b); if (!e || Math.max(b.sx, b.sz) > LARGEST) continue; this.each(e, (k) => { const l = this.cells.get(k); if (l) l.push(e); else this.cells.set(k, [e]); }); }
  }
  private each(e: Extent, fn: (key: number) => void): void { for (let i = Math.floor(e[0] / CELL); i <= Math.floor(e[1] / CELL); i++) for (let j = Math.floor(e[4] / CELL); j <= Math.floor(e[5] / CELL); j++) fn((i + 512) * 1024 + j + 512); }
  /** `n` is the direction the face looks in, along one axis. */
  has(b: MapBox, n: readonly number[]): boolean {
    const e = extentOf(b); if (!e) return false; const axis = Math.abs(n[0]!) > 0.5 ? 0 : Math.abs(n[1]!) > 0.5 ? 1 : 2, up = n[axis]! > 0, at = e[axis * 2 + (up ? 1 : 0)]! + (up ? SLACK : -SLACK) * 2;
    const near = this.cells.get((Math.floor((e[0] + e[1]) / 2 / CELL) + 512) * 1024 + Math.floor((e[4] + e[5]) / 2 / CELL) + 512); if (!near) return false;
    return near.some((o) => [0, 1, 2].every((k) => (k === axis ? at > o[k * 2]! && at < o[k * 2 + 1]! : o[k * 2]! <= e[k * 2]! + SLACK && o[k * 2 + 1]! >= e[k * 2 + 1]! - SLACK)));
  }
}
