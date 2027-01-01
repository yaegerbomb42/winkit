import * as THREE from "three";
import type { Gap } from "../../../shared/src/alder.ts";
import type { Solid } from "../../../shared/src/collide.ts";
import { Rng } from "../../../shared/src/rng.ts";
import { dress } from "./shade.ts";

/** Panes: dirty from the frame inwards, streaked by rain, some cracked. `pane` holds where on the pane, its seed, and 1 for a piece left in the frame. */
function material(): THREE.MeshStandardMaterial {
  return dress(new THREE.MeshStandardMaterial({ color: 0x1b2422, roughness: 0.08, metalness: 0, transparent: true, depthWrite: false, side: THREE.DoubleSide }), { name: "glass", vertexPars: "attribute vec4 pane; varying vec4 vPane;", vertex: "vPane = pane;",
    pars: /* glsl */ `varying vec4 vPane; float glDirt, glCrack;
float glStar( vec2 p, float s ) { vec2 c = vec2( .3 + .4 * fract( s * 7.1 ), .3 + .4 * fract( s * 13.7 ) ), d = p - c; float r = length( d ), a = atan( d.y, d.x ) + ( fwNoise( p * 5. + s * 50. ) - .5 ) * .34, n = 5. + floor( fract( s * 29. ) * 5. ), k = abs( fract( a / 6.2831853 * n + s * 9. ) - .5 ) * 6.2831853 / n * r, w = fwidth( r ) * .55 + .0009; float ring = abs( r - .11 - .05 * fwNoise( d * 30. + s * 9. ) ); return max( smoothstep( w * 2., 0., abs( .5 * 6.2831853 / n * r - k ) ), smoothstep( w * 1.6, 0., ring ) * step( .4, fract( a * 1.7 + s ) ) ); }`,
    color: /* glsl */ `{ vec2 p = vPane.xy, e = min( p, 1. - p ); float s = vPane.z; vec3 P = fwWorld(); vec2 u = vec2( P.x + P.z, P.y ); float g = fwFbm( u * 1.3 + s * 7. ), run = fwFbm( u * vec2( 17., .8 ) + s * 3. ), fine = fwNoise( u * 60. ), rim = 1. - smoothstep( 0., .16 + .14 * g, min( e.x, e.y * .8 ) ), sill = 1. - smoothstep( 0., .42, p.y + ( g - .5 ) * .4 );
	glDirt = clamp( .1 + g * .3 + run * .34 * ( .5 + sill ) + rim * .55 + sill * .3 - .16 + ( fine - .5 ) * .14, 0., 1. ); glCrack = vPane.w < .5 && s < .42 ? glStar( p, s / .42 ) : 0.; if ( vPane.w > 1.5 ) glDirt *= .35;
	diffuseColor.rgb = mix( vec3( .018, .03, .027 ), mix( vec3( .17, .155, .125 ), vec3( .11, .125, .09 ), g ), glDirt ); diffuseColor.rgb = mix( diffuseColor.rgb, vec3( .5, .56, .54 ), glCrack * .55 ); diffuseColor.a = clamp( .16 + glDirt * .74 + glCrack * .4, .12, .92 ); }`,
    rough: "roughnessFactor = mix( .05, .78, smoothstep( .12, .6, glDirt ) );" });
}
/** Every pane that holds, what is left of the ones that do not, and the pieces on the floor under them. */
export function drawGlass(panes: readonly Solid[], gaps: readonly Gap[]): THREE.Mesh | null {
  const pos: number[] = [], nor: number[] = [], pane: number[] = [], idx: number[] = [], rng = new Rng(4177);
  const poly = (p: readonly (readonly [number, number, number])[], n: readonly [number, number, number], uv: readonly (readonly [number, number])[], seed: number, kind: number): void => { const k = pos.length / 3; p.forEach((q, i) => { pos.push(...q); nor.push(...n); pane.push(uv[i]![0], uv[i]![1], seed, kind); }); for (let i = 2; i < p.length; i++) idx.push(k, k + i - 1, k + i); };
  const four = [[0, 0], [1, 0], [1, 1], [0, 1]] as const;
  for (const s of panes) { const h = [s.hx, s.hy, s.hz], t = h.indexOf(Math.min(...h)), a = t === 0 ? 2 : 0, b = t === 1 ? 2 : 1, ax = (i: number): number[] => (s.m ? [...s.m.slice(i * 3, i * 3 + 3)] : [0, 1, 2].map((q) => (q === i ? 1 : 0))), A = ax(a), B = ax(b), N = ax(t); poly(four.map(([u, v]) => [0, 1, 2].map((q) => [s.x, s.y, s.z][q]! + A[q]! * (u * 2 - 1) * h[a]! + B[q]! * (v * 2 - 1) * h[b]!) as [number, number, number]), N as [number, number, number], four, rng.next(), 0); }
  for (const g of gaps) {
    const at = (u: number, v: number, off = 0): [number, number, number] => (g.along === "x" ? [g.u + u * g.w, g.y + v * g.h, g.at + off] : [g.at + off, g.y + v * g.h, g.u + u * g.w]), n: [number, number, number] = g.along === "x" ? [0, 0, 1] : [1, 0, 0], left = rng.next(), seed = rng.next();
    if (left < 0.82) { // Teeth along the frame, longest in the corners
      const round = (t: number): [number, number] => { const q = ((t % 4) + 4) % 4, i = Math.floor(q), f = q - i; return i === 0 ? [f, 0] : i === 1 ? [1, f] : i === 2 ? [1 - f, 1] : [0, 1 - f]; }, grip = 0.35 + rng.next() * 0.5;
      for (let t = rng.next() * 0.3; t < 3.9;) { const wide = 0.16 + rng.next() * 0.5, a = round(t), b = round(t + wide), corner = Math.floor(t) !== Math.floor(t + wide); if (rng.next() < grip || corner) { const mid = round(t + wide * (0.25 + rng.next() * 0.5)), deep = (corner ? 0.28 : 0.1) + rng.next() ** 2 * 0.5, tip: [number, number] = [mid[0] + (0.5 - mid[0]) * deep * 1.5 + (rng.next() - 0.5) * 0.12, mid[1] + (0.5 - mid[1]) * deep * 1.5 + (rng.next() - 0.5) * 0.12], ring: [number, number][] = corner ? [a, round(Math.floor(t) + 1), b, tip] : [a, b, tip]; poly(ring.map(([u, v]) => at(u, v)), n, ring, seed, 1); } t += wide + (rng.next() < 0.4 ? 0 : rng.next() * 0.4); }
    }
    const many = 5 + Math.floor(rng.next() * 9); for (let i = 0; i < many; i++) { const out = (0.28 + rng.next() ** 2 * 2.1) * g.inward, [x, , z] = at(rng.next() * 1.3 - 0.15, 0, out), r = 0.02 + rng.next() ** 3 * 0.16, a = rng.next() * 6.283, lean = rng.next() * 0.02, p = [0, 1, 2].map((k) => { const q = a + k * (1.5 + rng.next() * 1.1), l = r * (0.6 + rng.next() * 0.8); return [x + Math.cos(q) * l, g.floor + 0.006 + (k ? 0 : lean), z + Math.sin(q) * l] as [number, number, number]; }); poly(p, [0, 1, 0], [[0.3, 0.9], [0.7, 0.9], [0.5, 0.6]], seed, 2); }
  }
  if (!pos.length) return null; const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3)); geo.setAttribute("pane", new THREE.Float32BufferAttribute(pane, 4)); geo.setIndex(idx); geo.computeBoundingSphere(); const m = new THREE.Mesh(geo, material()); m.renderOrder = 5; m.receiveShadow = true; return m;
}
