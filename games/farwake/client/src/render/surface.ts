import * as THREE from "three";
import type { Look } from "../../../shared/src/alder.ts";
import { layers } from "./files.ts";
import { dress } from "./shade.ts";

/** Order of the scanned materials in the arrays. */
export const TEX = ["concrete", "plaster", "brick", "metal", "rock", "dirt", "grass", "asphalt", "wood", "sandbag"] as const;
export const LOOKS: Look[] = ["concrete", "concreteWet", "plaster", "brick", "steel", "steelGreen", "rust", "corrugated", "grating", "wood", "glass", "asphalt"];
export interface Surfaces { color: THREE.DataArrayTexture; nr: THREE.DataArrayTexture }
export async function loadSurfaces(aniso: number, size: number, onOne?: () => void): Promise<Surfaces> {
  const [color, nr] = await Promise.all([layers(TEX.map((t) => `tex/${t}.webp`), size, true, aniso, [120, 118, 112], onOne), layers(TEX.map((t) => `tex/${t}_nr.webp`), size, false, aniso, [128, 128, 200], onOne)]); return { color, nr };
}
export const TEX_GLSL = /* glsl */ `
uniform highp sampler2DArray fwTex, fwNr;
vec3 fwAlb(vec2 u, float l) { return texture(fwTex, vec3(u, l)).rgb; }
/** Two copies of the same picture, turned against each other and mixed by a slow noise, hide where it repeats. */
vec3 fwAlb2(vec2 u, float l, float m) { return mix(fwAlb(u, l), fwAlb(mat2(.86, .5, -.5, .86) * u * .73 + .37, l), m); }
vec3 fwNrm2(vec2 u, float l, float m) { vec3 a = texture(fwNr, vec3(u, l)).xyz, b = texture(fwNr, vec3(mat2(.86, .5, -.5, .86) * u * .73 + .37, l)).xyz; b.xy = (mat2(.86, -.5, .5, .86) * (b.xy - .5)) + .5; return mix(a, b, m); }
`;
/**
 * Made things: walls, decks, beams. One material for all of them, so a whole building is one draw. Each corner carries
 * what it is made of (\`look\`), how close it is to an edge, and the direction of its long side.
 */
export function builtMaterial(s: Surfaces, o: { name?: string; ghost?: boolean } = {}): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 1, alphaToCoverage: !o.ghost });
  return dress(m, {
    name: `built${o.name ?? ""}`, uniforms: { fwTex: { value: s.color }, fwNr: { value: s.nr } },
    vertexPars: `attribute vec4 look; attribute vec3 along; varying vec4 vLook; varying vec3 vAlong, vObjN;`, vertex: `vLook = look; vAlong = along; vObjN = normal;`,
    pars: `varying vec4 vLook; varying vec3 vAlong, vObjN; ${TEX_GLSL} vec3 gNorm; float gRough, gMetal; float gAo;`,
    color: /* glsl */ `
{ vec3 P = fwWorld(), N = normalize(vObjN), A = normalize(vAlong); int L = int(vLook.x + .5); float edge = vLook.y, seed = vLook.z;
  vec3 up = vec3(0., 1., 0.); bool flatF = abs(N.y) > .6; vec3 T = flatF ? normalize(A - N * dot(A, N) + 1e-5) : normalize(cross(up, N)); vec3 B = normalize(cross(N, T)); vec2 u = vec2(dot(P, T), dot(P, B)); float slow = smoothstep(.35, .65, fwNoise(u * .31 + seed)); float big = fwFbm(u * .22 + seed * 7.), mid = fwFbm(u * 1.7 + 3.);
  float tex = 0., size = 2.4, ns = 1.; vec3 c; float r = .8, me = 0.; gAo = 1.;
  if (L == 2) { tex = 1.; size = 2.2; } else if (L == 3) { tex = 2.; size = 1.6; } else if (L >= 4 && L <= 8) { tex = 3.; size = 2.; } else if (L == 9) { tex = 8.; size = 1.7; } else if (L == 11) { tex = 7.; size = 3.; }
  if (L == 9 && !flatF && abs(A.y) > .7) u = u.yx; if (L == 3 || L == 9) slow = 0.; /* Courses and boards run one way */ vec2 q = u / size + seed * .37; c = fwAlb2(q, tex, slow); vec3 nr = fwNrm2(q, tex, slow); r = nr.z; vec2 nt = (nr.xy * 2. - 1.);
  float drip = 0., damp = fwWet; float open = clamp(fwSee(vFwPos + N * .7).a * 1.6, 0., 1.);
  if (!flatF) { float s = fwNoise(vec2(u.x * 2.6 + seed * 3., u.y * .16)), s2 = fwNoise(vec2(u.x * 9., u.y * .35 + 5.)); drip = smoothstep(.55, .95, s * .75 + s2 * .35) * smoothstep(.2, .7, big + .12); }
  if (L <= 1) { // Concrete poured in boards, stained by eighty years of rain
    c = mix(c, vec3(dot(c, vec3(.33))), .35) * mix(.72, 1.16, big); c *= mix(vec3(1.), vec3(.93, .9, .82), mid * .6);
    if (!flatF) { vec2 g = vec2(u.x / 2.44, u.y / 1.22); vec2 f = abs(fract(g) - .5); float seam = smoothstep(.496, .4995, f.x) + smoothstep(.493, .499, f.y); c *= 1. - .3 * min(seam, 1.); vec2 h = fract(g * 2.) - .5; h *= vec2(1.22, .61); float hole = 1. - smoothstep(.013, .02, length(h)); c *= 1. - .6 * hole; gAo *= 1. - .5 * hole; }
    if (flatF && N.y > 0.) { vec2 g = abs(fract(P.xz / vec2(4., 4.4) + .13) - .5) * vec2(4., 4.4); float cut = 1. - smoothstep(.006, .02, 2. - g.x) * smoothstep(.006, .02, 2.2 - g.y); // A cast floor: saw cuts, cracks, oil, and what the wind brought in
      float w1 = fwFbm(P.xz * .16 + 11.) + (fwNoise(P.xz * 1.7) - .5) * .05 + (fwNoise(P.xz * 6.3) - .5) * .016, crack = (1. - smoothstep(.0, .0022, abs(w1 - .5))) * smoothstep(.45, .7, fwNoise(P.xz * .21 + 3.)); float oil = smoothstep(.66, .8, fwFbm(P.xz * .34 + 21.) + .1 * fwNoise(P.xz * 2.3)); float grit = smoothstep(.5, .85, mid * .6 + fwNoise(P.xz * 7.) * .3 + (1. - open) * .1); c = mix(vec3(dot(c, vec3(.33))), c, .6) * mix(vec3(.62, .6, .57), vec3(.92, .9, .86), fwFbm(P.xz * .9)); c = mix(c, c * vec3(.86, .76, .6) + vec3(.012, .009, .005), grit * .5); c *= 1. - .72 * oil; r = mix(r, .38, oil * .8); c *= 1. - .6 * max(cut, crack); gAo *= 1. - .5 * max(cut, crack);
      if (abs(P.y - 120.) < .06 && P.x > 17.5 && P.x < 40.5 && P.z > -8. && P.z < 27.5) { vec2 q2 = abs(P.xz - vec2(29., P.z < 9. ? 2. : 16.)); float sq = max(q2.x, q2.y), ln = 1. - smoothstep(.05, .06, abs(sq - 4.7)); ln = max(ln, (1. - smoothstep(.05, .06, abs(P.x - 20.9))) * step(-7., P.z)); c = mix(c, vec3(.42, .29, .05) * (.6 + .5 * mid), ln * smoothstep(.62, .4, fwFbm(P.xz * 1.9) * .7 + fwNoise(P.xz * 14.) * .3) * .9); } }
    c *= 1. - .5 * drip; c = mix(c, c * vec3(1.02, .84, .6), smoothstep(.62, .85, fwNoise(vec2(u.x * 1.3 + 9., u.y * .12))) * (flatF ? 0. : .5)); ns = 1.4;
    float moss = smoothstep(.55, .8, big * .8 + mid * .35 + (L == 1 ? .22 : -.03) + (flatF ? .06 : 0.)) * smoothstep(.35, .8, open); vec3 mc = fwAlb(u / 1.1, 6.) * vec3(.62, .72, .42); c = mix(c, mc, moss * (L == 1 ? .8 : .5)); r = mix(r, .95, moss); if (L == 1) { damp = min(1., damp + .35); c *= .74; }
  } else if (L == 2) { // Render that has let go in places, and the poured wall behind it
    c *= mix(.42, .9, big) * mix(vec3(1.), vec3(.94, .9, .8), mid) * (1. - .55 * drip); float h = big * .62 + mid * .4 + fwNoise(u * 5.) * .1 + drip * .1, off = smoothstep(.615, .63, h), rim = smoothstep(.585, .615, h) * (1. - off); vec3 under = fwAlb(u / 1.7, 0.) * vec3(.62, .6, .56) * (.7 + .5 * mid); c = mix(c, under, off); c *= 1. - .35 * rim; gAo *= 1. - .35 * smoothstep(.65, .63, h) * off; r = mix(r, .88, .6); nt = mix(nt, (fwNrm2(u / 1.7, 0., 0.).xy * 2. - 1.) * 1.6, off);
    float run = smoothstep(.72, .9, fwNoise(vec2(u.x * .9 + seed * 5., u.y * .05)) + drip * .2) * (flatF ? 0. : 1.); c = mix(c, c * vec3(.95, .68, .42), run * .55); }
  else if (L == 3) { c *= mix(.5, .86, big) * vec3(.9, .88, .9) * (1. - .35 * drip); c = mix(c, vec3(.5, .48, .45) * (.6 + .5 * nr.z), smoothstep(.7, .9, big * .6 + mid * .5) * .5); }
  else if (L == 4 || L == 7 || L == 8) { me = .9; c = c * vec3(.52, .54, .55); r = clamp(r * .6 + .28 + mid * .2, .2, .9); float ru = smoothstep(.5, .72, mid * .6 + big * .55 + edge * .18 + drip * .25); vec3 rc = mix(vec3(.23, .1, .045), vec3(.33, .17, .08), fwNoise(u * 13.)) * (.55 + .8 * nr.z); c = mix(c, rc, ru); me = mix(me, .05, ru); r = mix(r, .9, ru);
    if (L == 7) { float w = u.x * 6.2832 / .076; if (flatF) w = dot(P, T) * 6.2832 / .076; float fade = 1. - smoothstep(.12, .6, fwidth(w) * .16); nt.x += cos(w) * .75 * fade; gAo *= 1. - (.28 - .28 * sin(w)) * .5 * fade; } }
  else if (L == 5) { vec3 paint = mix(vec3(.105, .17, .135), vec3(.15, .215, .17), big) * (.8 + .4 * mid); float wear = smoothstep(.56, .66, mid * .55 + fwNoise(u * 21.) * .3 + edge * .33); float ru = smoothstep(.66, .78, mid * .6 + big * .35 + edge * .28 + drip * .2); vec3 rc = mix(vec3(.2, .09, .04), vec3(.3, .15, .07), fwNoise(u * 15.)); c = mix(paint, vec3(.36, .35, .33), wear * .7); c = mix(c, rc, max(ru, wear * .5)); me = wear * (1. - ru) * .6; r = mix(.42 + .25 * mid, .88, ru); nt *= .5; }
  else if (L == 6) { float g = fwNoise(u * 9.) * .6 + fwNoise(u * 31.) * .4; c = mix(vec3(.13, .055, .028), vec3(.36, .175, .075), g * .75 + big * .3) * (.62 + .55 * nr.z); r = .86 + .1 * g; me = .08; nt += (vec2(fwNoise(u * 60.), fwNoise(u * 60. + 9.)) - .5) * .5; }
  else if (L == 9) { c = mix(vec3(dot(c, vec3(.33))), c, .45) * mix(.42, .74, big) * vec3(1., .97, .92); }
  else if (L == 11) { c *= mix(.65, 1.15, big); c = mix(c, fwAlb(u / 2., 5.) * .55, smoothstep(.56, .8, big * .7 + mid * .42)); }
  if (L == 8 && flatF) { vec2 g = abs(fract(u / vec2(.034, .1)) - .5); float fw = fwidth(u.x / .034); float hole = step(g.x, .36) * step(g.y, .44); float far = smoothstep(.25, .9, fw); diffuseColor.a = mix(1. - hole, .62, far); if (diffuseColor.a < .5 && far < .5) discard; c *= .7; }
  // Rain: darker, and smoother where it stands
  damp *= mix(.12, 1., open); float pool = flatF && N.y > 0. && L != 8 && L != 7 ? smoothstep(.5, .62, fwFbm(P.xz * .55 + 4.) + .12 * damp - .06) * damp : 0.; float por = me > .5 ? .06 : .42; c *= 1. - por * damp * (.75 + .25 * mid); r = mix(r, r * .62, damp * .75); r = mix(r, .06, pool); nt *= 1. - pool * .95;
  gNorm = normalize(N + (T * nt.x - B * nt.y * -1.) * ns * .9); gRough = clamp(r, .05, 1.); gMetal = me; diffuseColor.rgb = c * (.55 + .45 * gAo); }`,
    rough: `roughnessFactor = gRough; metalnessFactor = gMetal;`, normal: `normal = normalize((viewMatrix * vec4(gNorm, 0.)).xyz) * faceDirection;`,
  });
}
export function glassMaterial(): THREE.MeshStandardMaterial { return dress(new THREE.MeshStandardMaterial({ color: 0x1b2422, roughness: 0.08, metalness: 0, transparent: true, opacity: 0.42, depthWrite: false, side: THREE.DoubleSide }), { name: "glass", color: `{ vec3 P = fwWorld(); vec2 u = vec2(P.x + P.z, P.y); float g = fwFbm(u * 1.3), d = fwFbm(u * vec2(6., .7)); diffuseColor.a = clamp(.2 + g * .5 + d * .28, .15, .85); diffuseColor.rgb = mix(vec3(.02, .028, .026), vec3(.16, .15, .125), g * d * 2.); }`, rough: `roughnessFactor = mix(.06, .6, fwFbm(vec2(fwWorld().x + fwWorld().z, fwWorld().y) * 1.3));` }); }
