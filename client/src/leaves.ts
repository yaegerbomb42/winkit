import * as THREE from "three";
import type { Prop } from "@winkit/shared";

/* Boughs stop neither bullets nor cameras, so the world does not know them: a film asks here whether it would show nothing but leaves. */

type Crown = (up: number, out: number, size: number) => boolean;
/** A round crown: how high its middle is, and how far it reaches up and out, for a tree of size 1. */
const round = (mid: number, tall: number, wide: number): Crown => (up, out, size) => ((up - mid * size) / (tall * size)) ** 2 + (out / (wide * size)) ** 2 < 1;
/** Rough shapes of what `render/foliage.ts` draws, in metres. */
const CROWN: Readonly<Record<Prop["kind"], Crown | null>> = {
  tree: (up, out, size) => { const h = up / (9.6 * size); return h > 0.15 && h < 1 && out < 2.6 * size * (1 - (h - 0.15) / 0.85); },
  oak: round(5.2, 2.5, 3.1), birch: round(5.8, 2.9, 2.1), bush: round(0.45, 0.6, 0.7), rock: null,
};
const STEP = 0.25, WIDEST = 5;

/** Metres of leaves between two points. */
export function inTheWay(props: readonly Prop[], from: THREE.Vector3, to: THREE.Vector3): number {
  const d = from.distanceTo(to), n = Math.max(1, Math.ceil(d / STEP)), mx = (from.x + to.x) / 2, mz = (from.z + to.z) / 2, p = new THREE.Vector3();
  const near = props.filter((o) => Math.hypot(o.x - mx, o.z - mz) < d / 2 + WIDEST); let hidden = 0;
  for (let i = 0; i <= n; i++) { p.lerpVectors(from, to, i / n); if (near.some((o) => CROWN[o.kind]?.(p.y - o.y, Math.hypot(p.x - o.x, p.z - o.z), o.size))) hidden++; }
  return hidden * STEP;
}
/** The view with the least in its way: `first` when it is as good as any, else the next best after it. */
export function choose<T>(all: readonly T[], first: T, cost: (v: T) => number): T {
  const i = all.indexOf(first), order = [...all.slice(i), ...all.slice(0, i)], costs = order.map(cost); return order[costs.indexOf(Math.min(...costs))]!;
}
