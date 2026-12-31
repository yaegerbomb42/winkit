import * as THREE from "three";
import { FW_PARS, shared } from "./shade.ts";

/** One kind of light. Numbers are linear light in the scale the sky is drawn in; `ev` is what the eye settles on outdoors. */
export interface Weather { name: string; hour: number; /** Sun height and heading in degrees. */ up: number; turn: number; sun: [number, number, number]; power: number; zenith: [number, number, number]; horizon: [number, number, number]; glow: [number, number, number]; cloud: number; dark: number; fog: number; fogTop: number; wet: number; rain: number; wind: number; ev: number; snow?: number }
export const WEATHERS: Record<string, Weather> = {
  overcast: { name: "Overcast", hour: 14, up: 38, turn: 215, sun: [1, 0.95, 0.88], power: 0.75, zenith: [0.62, 0.7, 0.8], horizon: [0.76, 0.81, 0.86], glow: [0.22, 0.19, 0.15], cloud: 1, dark: 0.42, fog: 0.0005, fogTop: 34, wet: 0.55, rain: 0, wind: 0.5, ev: 1.0 },
  rain: { name: "Rain", hour: 11, up: 42, turn: 160, sun: [1, 0.97, 0.94], power: 0.12, zenith: [0.33, 0.38, 0.44], horizon: [0.46, 0.51, 0.55], glow: [0.03, 0.03, 0.03], cloud: 1, dark: 0.45, fog: 0.0034, fogTop: 60, wet: 1, rain: 1, wind: 1, ev: 1.65 },
  noon: { name: "Clearing", hour: 12.5, up: 47, turn: 190, sun: [1, 0.93, 0.82], power: 4.4, zenith: [0.2, 0.36, 0.66], horizon: [0.7, 0.82, 0.95], glow: [0.5, 0.42, 0.3], cloud: 0.55, dark: 0.12, fog: 0.0007, fogTop: 38, wet: 0.35, rain: 0, wind: 0.6, ev: 0.62 },
  evening: { name: "Late light", hour: 18.4, up: 13, turn: 262, sun: [1, 0.66, 0.38], power: 3, zenith: [0.2, 0.28, 0.44], horizon: [0.72, 0.62, 0.52], glow: [1.1, 0.55, 0.22], cloud: 0.6, dark: 0.2, fog: 0.0016, fogTop: 40, wet: 0.35, rain: 0, wind: 0.4, ev: 0.95 },
  blue: { name: "Blue hour", hour: 20.3, up: 24, turn: 250, sun: [0.55, 0.68, 1], power: 0.05, zenith: [0.035, 0.06, 0.13], horizon: [0.13, 0.17, 0.25], glow: [0.05, 0.04, 0.05], cloud: 0.7, dark: 0.3, fog: 0.002, fogTop: 44, wet: 0.6, rain: 0, wind: 0.3, ev: 4.6 },
  night: { name: "Night", hour: 0.5, up: 40, turn: 140, sun: [0.6, 0.74, 1], power: 0.07, zenith: [0.006, 0.009, 0.018], horizon: [0.016, 0.022, 0.034], glow: [0.012, 0.014, 0.02], cloud: 0.5, dark: 0.3, fog: 0.0015, fogTop: 44, wet: 0.5, rain: 0, wind: 0.4, ev: 9 },
};

export const skyUniforms = { cloud: { value: 1 }, dark: { value: 0.3 }, plain: { value: 0 } };
export function skyMesh(): THREE.Mesh {
  const m = new THREE.ShaderMaterial({
    name: "sky", side: THREE.BackSide, depthWrite: false, depthTest: true, fog: false, toneMapped: false, uniforms: { ...shared, ...skyUniforms },
    vertexShader: `varying vec3 vDir; void main() { vDir = position; vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.); gl_Position = p.xyww; gl_Position.z = p.w * .999999; }`,
    fragmentShader: `${FW_PARS().replace("varying vec3 vFwPos;", "const vec3 vFwPos = vec3(0.);")} varying vec3 vDir; uniform float cloud, dark, plain;
float fbm6(vec2 p) { float s = 0., a = .5; for (int i = 0; i < 6; i++) { s += a * fwNoise(p); p = mat2(1.62, 1.18, -1.18, 1.62) * p; a *= .52; } return s; }
void main() {
  vec3 d = normalize(vDir); vec3 c = fwAir(d); float up = max(d.y, 0.);
  if (d.y < 0.) c = mix(c, fwHorizon * vec3(.24, .235, .22), smoothstep(0., -.12, d.y));
  if (up > 0.) {
    vec2 q = d.xz / (up + .13) * 1.15 + vec2(fwTime * .004, fwTime * .0022); vec2 w = vec2(fbm6(q * .6 + 3.1), fbm6(q * .6 + 8.7));
    float n = fbm6(q + w * 1.5), big = fbm6(q * .32 + w * .4 + 20.); float cover = smoothstep(.86 - cloud * .74, 1.06 - cloud * .42, n * .7 + big * .55);
    float lit = fbm6(q + w * 1.5 + fwSun.xz * .22); float thick = clamp((n - lit) * 2.2 + .5, 0., 1.); float under = mix(1. - dark * 1.25, 1.12, thick) * mix(.86, 1.1, smoothstep(.2, .75, big));
    vec3 grey = mix(dot(fwZenith, vec3(.33)) * vec3(1.02, 1.03, 1.06), fwHorizon, .62) * under * 1.12; float s = max(dot(d, fwSun), 0.); grey += fwGlow * pow(s, 7.) * (1. - cover * .55) * 1.4 + fwSunColor * .05 * thick * (1. - cloud * .8);
    c = mix(c, grey, cover * smoothstep(0., .16, up)); if (cloud < .9) c += fwSunColor * smoothstep(.99985, .99994, dot(d, fwSun)) * 30. * (1. - cover);
  }
  gl_FragColor = vec4(max(c, 0.), 1.);
}`,
  });
  const k = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), m); k.frustumCulled = false; k.renderOrder = 100; k.name = "sky"; return k;
}
export function applyWeather(w: Weather, sun: { position: THREE.Vector3; color: THREE.Color; intensity: number }): void {
  const a = (w.up * Math.PI) / 180, b = (w.turn * Math.PI) / 180, d = shared.fwSun.value.set(Math.cos(a) * Math.sin(b), Math.sin(a), -Math.cos(a) * Math.cos(b)); sun.position.copy(d).multiplyScalar(100); sun.color.setRGB(...w.sun); sun.intensity = w.power * Math.PI;
  shared.fwSunColor.value.setRGB(...w.sun).multiplyScalar(w.power); shared.fwZenith.value.setRGB(...w.zenith); shared.fwHorizon.value.setRGB(...w.horizon); shared.fwGlow.value.setRGB(...w.glow); shared.fwFog.value.set(w.fog, w.fogTop, 108, 5200 * (w.rain ? 0.45 : 1)); shared.fwWet.value = w.wet; shared.fwWind.value.set(0.8, w.wind, 0.5); skyUniforms.cloud.value = w.cloud; skyUniforms.dark.value = w.dark;
}
/** Between two kinds of weather. */
export function mixWeather(a: Weather, b: Weather, t: number): Weather { const m = (x: number, y: number): number => x + (y - x) * t, v = (x: [number, number, number], y: [number, number, number]): [number, number, number] => [m(x[0], y[0]), m(x[1], y[1]), m(x[2], y[2])]; return { name: t < 0.5 ? a.name : b.name, hour: m(a.hour, b.hour), up: m(a.up, b.up), turn: m(a.turn, b.turn), sun: v(a.sun, b.sun), power: m(a.power, b.power), zenith: v(a.zenith, b.zenith), horizon: v(a.horizon, b.horizon), glow: v(a.glow, b.glow), cloud: m(a.cloud, b.cloud), dark: m(a.dark, b.dark), fog: m(a.fog, b.fog), fogTop: m(a.fogTop, b.fogTop), wet: m(a.wet, b.wet), rain: m(a.rain, b.rain), wind: m(a.wind, b.wind), ev: m(a.ev, b.ev) }; }
