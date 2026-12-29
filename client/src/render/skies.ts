import * as THREE from "three";

/** Weather for a whole match. It only changes colours, fog and where the sun stands, so no sky costs more to draw than another. */
export interface Sky { name: string; sun: readonly [number, number, number]; haze: number; high: number; /** Cloud cover, about 0 to 1. */ cloud: number; fog: number; light: number; bright: number; fill: number; amb: number; /** How strongly the far hills are lit. */ land: number; exposure: number }
/** In the order the server counts them. The first is also what the menu shows. Everyone in a match has the same, so nobody sees farther than others. */
export const SKY_LOOKS: readonly Sky[] = [
  { name: "Clear afternoon", sun: [-0.52, 0.56, 0.42], haze: 0xc3c2b8, high: 0x4a7ba5, cloud: 0.5, fog: 0.0034, light: 0xffdfb0, bright: 4.3, fill: 0xc4d6ea, amb: 1, land: 1, exposure: 0.94 },
  { name: "Golden evening", sun: [-0.76, 0.36, 0.3], haze: 0xdcb088, high: 0x5a75a0, cloud: 0.62, fog: 0.0038, light: 0xffb064, bright: 4.6, fill: 0xc9c4dc, amb: 0.95, land: 0.95, exposure: 0.95 },
  { name: "Overcast", sun: [0.3, 0.8, 0.35], haze: 0xb4b9bd, high: 0x8c979f, cloud: 0.95, fog: 0.0046, light: 0xe6ebf0, bright: 1.7, fill: 0xd3dbe2, amb: 1.65, land: 0.8, exposure: 0.98 },
  { name: "Morning mist", sun: [0.7, 0.4, -0.4], haze: 0xd3d2ca, high: 0x7f9fb8, cloud: 0.35, fog: 0.0078, light: 0xffe6c4, bright: 3.1, fill: 0xd2dde4, amb: 1.2, land: 0.95, exposure: 0.93 },
  { name: "High noon", sun: [0.18, 0.92, 0.22], haze: 0xc9d3d8, high: 0x2f69ae, cloud: 0.25, fog: 0.0026, light: 0xfff4e0, bright: 4.6, fill: 0xbfd6f2, amb: 1.05, land: 1.1, exposure: 0.88 },
  { name: "Blue hour", sun: [0.6, 0.42, 0.55], haze: 0x7d8aa6, high: 0x33466f, cloud: 0.55, fog: 0.0042, light: 0xa9c0f0, bright: 2.2, fill: 0x93a9d6, amb: 1.05, land: 0.5, exposure: 1.06 },
];

/** Where the sun stands. Shared by everything that needs it and changed in place. */
export const SUN = new THREE.Vector3(...SKY_LOOKS[0]!.sun).normalize();
/** Shared by the sky and the hills, so that one change recolours them all. */
export const SKY_UNIFORMS = { sun: { value: SUN }, haze: { value: new THREE.Color(SKY_LOOKS[0]!.haze) }, high: { value: new THREE.Color(SKY_LOOKS[0]!.high) }, warm: { value: new THREE.Color(SKY_LOOKS[0]!.light) }, cloud: { value: SKY_LOOKS[0]!.cloud }, land: { value: SKY_LOOKS[0]!.land } };

export const skyLook = (n: number): Sky => SKY_LOOKS[n] ?? SKY_LOOKS[0]!;
export function shareSky(s: Sky): void {
  SUN.set(...s.sun).normalize(); const u = SKY_UNIFORMS; u.haze.value.setHex(s.haze); u.high.value.setHex(s.high); u.warm.value.setHex(s.light); u.cloud.value = s.cloud; u.land.value = s.land;
}
