import * as THREE from "three";

/** One tuft of grass: a few leaning blades, ankle high. */
export function tuft(blades: number, rnd: () => number) {
  const pos: number[] = [], col: number[] = [], nor: number[] = [];
  for (let i = 0; i < blades; i++) {
    const a = rnd() * 6.283, r = rnd() * 0.09, h = 0.07 + rnd() * 0.13, w = 0.005 + rnd() * 0.005, lean = 0.03 + rnd() * 0.08, x = Math.cos(a) * r, z = Math.sin(a) * r, t = a + (rnd() - 0.5) * 2, px = -Math.sin(t) * w, pz = Math.cos(t) * w, dx = Math.cos(t) * lean, dz = Math.sin(t) * lean, dry = rnd();
    const base = [0.1 + dry * 0.05, 0.115, 0.045], tip = [0.33 + dry * 0.32, 0.38 + dry * 0.14, 0.14 + dry * 0.08];
    const mx = x + dx * 0.35, my = h * 0.6, mz = z + dz * 0.35, tri = [[x - px, 0, z - pz, base], [x + px, 0, z + pz, base], [mx + px * 0.7, my, mz + pz * 0.7, tip], [x - px, 0, z - pz, base], [mx + px * 0.7, my, mz + pz * 0.7, tip], [mx - px * 0.7, my, mz - pz * 0.7, tip], [mx - px * 0.7, my, mz - pz * 0.7, tip], [mx + px * 0.7, my, mz + pz * 0.7, tip], [x + dx, h, z + dz, tip]] as [number, number, number, number[]][];
    for (const [X, Y, Z, c] of tri) { pos.push(X, Y, Z); col.push(...c); nor.push(0, 1, 0); }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3)); g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3)); return g;
}
