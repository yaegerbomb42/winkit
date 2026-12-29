import * as THREE from "three";
import { SKY_UNIFORMS } from "./skies";

/** Seconds, shared by everything that flows. */
export const FLOW = { value: 0 };
const NOISE = `float h(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
  float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y); }`;
const uniforms = (own: Record<string, THREE.IUniform> = {}): Record<string, THREE.IUniform> => ({ ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), t: FLOW, sun: SKY_UNIFORMS.sun, haze: SKY_UNIFORMS.haze, high: SKY_UNIFORMS.high, land: SKY_UNIFORMS.land, ...own });
const VERTEX = `varying vec3 w; varying vec2 vU;
  #include <fog_pars_vertex>
  void main(){ vec4 p = modelMatrix * vec4(position, 1.); w = p.xyz; vU = uv; vec4 mvPosition = viewMatrix * p; gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }`;
const fragment = (body: string): string => `varying vec3 w; varying vec2 vU; uniform float t, land; uniform vec3 sun, haze, high; ${NOISE}
  #include <fog_pars_fragment>
  void main(){ vec4 c; ${body} gl_FragColor = c;
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }`;

/** Water seen from above. `v` runs downstream in metres, `u` from bank to bank. `speed` 0 is a sea that only heaves. */
export function waterMaterial(speed: number, deep: number, shallow: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({ fog: true, transparent: true, uniforms: uniforms({ deep: { value: new THREE.Color(deep) }, shallow: { value: new THREE.Color(shallow) }, speed: { value: speed } }), vertexShader: VERTEX,
    fragmentShader: `uniform vec3 deep, shallow; uniform float speed; ${fragment(`
      vec2 q = speed > 0. ? vec2(vU.x * 5., vU.y - t * speed) : w.xz * .35 + t * vec2(.35, .22); vec2 r = speed > 0. ? vec2(vU.x * 11., vU.y * 1.9 - t * speed * 2.2) : w.xz * 1.1 - t * vec2(.4, .5);
      float a = n(q), b = n(r), ax = n(q + vec2(.35, 0.)), bz = n(r + vec2(0., .35)); vec3 N = normalize(vec3((a - ax) * .55, 1., (b - bz) * .55));
      vec3 V = normalize(cameraPosition - w), R = reflect(-V, N); float f = .03 + .97 * pow(1. - max(dot(N, V), 0.), 5.);
      float bank = speed > 0. ? smoothstep(.62, 1., abs(vU.x * 2. - 1.) + (a - .5) * .3) : 0.;
      vec3 col = mix(deep, shallow, bank * .8 + .3 * a) * (.4 + .6 * land); col = mix(col, mix(haze, high * 1.6, clamp(R.y, 0., 1.)), f * .85);
      col += vec3(1., .9, .7) * pow(max(dot(R, sun), 0.), 240.) * 2.2 * land;
      float foam = speed > 0. ? smoothstep(.66, .86, n(r * vec2(.8, .55)) * .7 + bank * .42) : smoothstep(.86, .95, b * a * 1.5); col = mix(col, vec3(.85, .88, .86) * land, foam * .6);
      c = vec4(col, speed > 0. ? mix(.93, .0, smoothstep(.9, 1., abs(vU.x * 2. - 1.) + (b - .5) * .12)) : 1.);`)}` });
}
/** Falling water (`mist` false: `v` counts metres down) and the cloud it raises at its foot. */
export function fallMaterial(mist: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({ fog: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: uniforms(), vertexShader: VERTEX, fragmentShader: fragment(mist
    ? "float r = length(vU - .5) * 2., k = n(w.xy * .35 + vec2(0., -t * .5)) * .6 + n(w.xy * .9 + t * .4) * .4; c = vec4(vec3(.9, .93, .94) * (.45 + .55 * land), smoothstep(1., .1, r + (k - .5) * .7) * .4);"
    : "float s = n(vec2(vU.x * 26., vU.y * .16 - t * 1.5)), q = n(vec2(vU.x * 70., vU.y * .5 - t * 3.2)), e = smoothstep(0., .14, vU.x) * smoothstep(1., .86, vU.x), k = s * .6 + q * .4; c = vec4(mix(vec3(.3, .42, .45), vec3(.93, .96, .97), smoothstep(.3, .75, k)) * (.4 + .6 * land), e * smoothstep(.12, .45, k + .15) * .92);") });
}
