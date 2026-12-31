import { plantsIn, type Plant } from "../../../shared/src/flora.ts";
import type { Terrain } from "../../../shared/src/terrain.ts";
export const CHUNK = 128, ROW = 7;
/** All plants of a square of 128 m as plain numbers: x, y, z in the world, kind, size, turn, a number of their own. */
export function plantChunk(t: Terrain, ci: number, cj: number): Float32Array { const l: Plant[] = []; for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) l.push(...plantsIn(t, ci * 4 + i, cj * 4 + j)); const o = new Float32Array(l.length * ROW); l.forEach((p, i) => o.set([p.x, p.y, p.z, p.kind, p.s, p.yaw, (p.seed % 1000) / 1000], i * ROW)); return o; }
