import * as THREE from "three";

/*
 * Every material in the world is lit by the same few lines. They are put into three.js' own shader pieces once, so a
 * wall, a leaf and a sleeve agree about the sky they stand under, how much of it they can see, the mist between them
 * and the eye, and how wet the day is.
 */
export const shared = {
  fwOrigin: { value: new THREE.Vector3() }, fwCam: { value: new THREE.Matrix4() }, fwTime: { value: 0 }, fwWet: { value: 0.6 }, fwWind: { value: new THREE.Vector3(0.8, 0.35, 0.5) },
  fwSun: { value: new THREE.Vector3(0.4, 0.6, 0.3) }, fwSunColor: { value: new THREE.Color(1, 1, 1) }, fwZenith: { value: new THREE.Color(0.4, 0.5, 0.6) }, fwHorizon: { value: new THREE.Color(0.7, 0.75, 0.8) }, fwGlow: { value: new THREE.Color(0, 0, 0) },
  /** Thickness at the valley floor, height at which it is a third of that, floor height, and distance at which nothing is left. */
  /** Metres of air before the mist begins: rooms hold less of it. */ fwIn: { value: 0 },
  fwFog: { value: new THREE.Vector4(0.0016, 46, 108, 5200) },
  fwVis: { value: null as THREE.Data3DTexture | null }, fwVisMin: { value: new THREE.Vector3(1e6, 0, 0) }, fwVisSize: { value: new THREE.Vector3(1, 1, 1) }, fwBounce: { value: new THREE.Color(0.2, 0.19, 0.17) }, fwSnow: { value: 262 },
};
export type Shared = typeof shared;

const PARS = /* glsl */ `
varying vec3 vFwPos;
uniform vec3 fwOrigin, fwSun, fwSunColor, fwZenith, fwHorizon, fwGlow, fwVisMin, fwVisSize, fwBounce, fwWind; uniform vec4 fwFog; uniform float fwTime, fwWet, fwSnow, fwIn; uniform highp sampler3D fwVis;
float fwHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float fwNoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(fwHash(i), fwHash(i + vec2(1, 0)), f.x), mix(fwHash(i + vec2(0, 1)), fwHash(i + vec2(1, 1)), f.x), f.y); }
float fwFbm(vec2 p) { float s = 0., a = .5; for (int i = 0; i < 4; i++) { s += a * fwNoise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p; a *= .5; } return s; }
vec3 fwWorld() { return vFwPos + fwOrigin; }
/** Share of the sky that reaches this point (a) and the side it comes from (xyz). */
vec4 fwSee(vec3 p) { vec3 u = (p + fwOrigin - fwVisMin) / fwVisSize; vec3 e = min(u, 1. - u); float in_ = smoothstep(0., .02, min(e.x, min(e.y, e.z))); if (in_ <= 0.) return vec4(0., 0., 0., 1.); vec4 t = texture(fwVis, u); return mix(vec4(0., 0., 0., 1.), vec4(t.xyz * 2. - 1., t.a * t.a), in_); }
vec3 fwAir(vec3 dir) { float h = clamp(dir.y, 0., 1.); vec3 c = mix(fwHorizon, fwZenith, 1. - pow(1. - h, 3.2)); float s = max(dot(dir, fwSun), 0.); return c + fwGlow * (pow(s, 5.) * .35 + pow(s, 48.)); }
float fwMist(vec3 a, vec3 b) { float d = max(0., distance(a, b) - fwIn), h0 = a.y - fwFog.z, dy = b.y - a.y, k = 1. / fwFog.y; float t = abs(dy) > .5 ? (1. - exp(-clamp(dy * k, -30., 30.))) / (dy * k) : 1.; float o = fwFog.x * exp(-clamp(h0 * k, -4., 30.)) * t * d + d / fwFog.w * .55; return 1. - exp(-o); }
`;
const VERT_PARS = /* glsl */ `varying vec3 vFwPos; uniform mat4 fwCam; uniform float fwTime; uniform vec3 fwWind, fwOrigin;`;

let done = false;
export function installShade(): void {
  if (done) return; done = true; const C = THREE.ShaderChunk as unknown as Record<string, string>;
  C.fog_pars_vertex = VERT_PARS; C.fog_vertex = `vFwPos = (fwCam * mvPosition).xyz;`; C.fog_pars_fragment = PARS;
  C.fog_fragment = /* glsl */ `
#ifndef FW_NO_FOG
  { vec3 fwEye = cameraPosition, fwP = vFwPos; float m = fwMist(fwEye + fwOrigin, fwP + fwOrigin); vec3 d = normalize(fwP - fwEye); vec3 air = fwAir(vec3(d.x, max(d.y, 0.) * .6 + .015, d.z)); gl_FragColor.rgb = mix(gl_FragColor.rgb, air, m); }
#endif`;
  // Rough ground and leaves shade their own glancing shine: without this, grass against the sun turns white
  C.lights_physical_fragment = `${C.lights_physical_fragment!}\nmaterial.specularF90 *= mix( 1., .1, smoothstep( .3, .8, material.roughness ) );`;
  // The sky lights what can see it. What cannot gets a little back from the surfaces around it.
  C.lights_fragment_maps = C.lights_fragment_maps!
    .replace("irradiance += getIBLIrradiance( geometryNormal );", /* glsl */ `
			vec3 fwN = inverseTransformDirection( geometryNormal, viewMatrix ); vec4 fwS = fwSee( vFwPos + fwN * .55 ); float fwOpen = fwS.a;
			vec3 fwB = fwS.xyz; float fwLean = length( fwB ); vec3 fwDir = normalize( mix( geometryNormal, normalize( ( viewMatrix * vec4( fwB, 0. ) ).xyz + geometryNormal * .001 ), clamp( ( 1. - fwOpen ) * fwLean * 1.4, 0., .85 ) ) );
			float fwFace = mix( 1., clamp( .5 + .75 * dot( fwN, fwB / max( fwLean, .05 ) ), .12, 1.25 ), clamp( fwLean * 1.5 * ( 1. - fwOpen ), 0., 1. ) );
			vec3 fwSkyLight = getIBLIrradiance( fwDir ); irradiance += fwSkyLight * fwOpen * fwFace * FW_SKY + fwSkyLight * fwBounce * ( 1. - fwOpen ) * sqrt( fwOpen ) + fwSkyLight * .0025;`)
    .replace("radiance += iblRadiance;", "float fwGlint = fwSee( vFwPos + inverseTransformDirection( reflect( -geometryViewDir, geometryNormal ), viewMatrix ) * 1.6 ).a; radiance += iblRadiance * mix( .03, 1., fwGlint ) * FW_SKY;");
}
/** Gives a built-in material the shared light, and room for lines of its own. */
export function dress<T extends THREE.Material>(m: T, o: { name: string; uniforms?: Record<string, THREE.IUniform>; defines?: Record<string, string | number>; vertexPars?: string; vertex?: string; pars?: string; /** After the colour is known. */ color?: string; rough?: string; normal?: string; end?: string; sky?: string } = { name: "plain" }): T {
  installShade(); m.customProgramCacheKey = () => `fw:${o.name}`; (m as unknown as { fog: boolean }).fog = true;
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, shared, o.uniforms); s.defines = { ...s.defines, ...o.defines, FW_SKY: o.sky ?? "1." };
    s.vertexShader = s.vertexShader.replace("#include <fog_pars_vertex>", `${VERT_PARS}\n${o.vertexPars ?? ""}`); if (o.vertex) s.vertexShader = s.vertexShader.replace("#include <begin_vertex>", `#include <begin_vertex>\n${o.vertex}`); s.vertexShader = s.vertexShader.replace("#include <fog_vertex>", C("fog_vertex"));
    s.fragmentShader = s.fragmentShader.replace("#include <fog_pars_fragment>", `${PARS}\n${o.pars ?? ""}`).replace("#include <fog_fragment>", C("fog_fragment"));
    if (o.color) s.fragmentShader = s.fragmentShader.replace("#include <map_fragment>", `#include <map_fragment>\n${o.color}`);
    if (o.rough) s.fragmentShader = s.fragmentShader.replace("#include <metalnessmap_fragment>", `#include <metalnessmap_fragment>\n${o.rough}`);
    if (o.normal) s.fragmentShader = s.fragmentShader.replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>\n${o.normal}`);
    if (o.end) s.fragmentShader = s.fragmentShader.replace("#include <opaque_fragment>", `${o.end}\n#include <opaque_fragment>`);
  };
  return m;
}
const C = (k: string): string => (THREE.ShaderChunk as unknown as Record<string, string>)[k]!;
export const FW_PARS = (): string => PARS;
