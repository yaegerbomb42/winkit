import * as THREE from "three";
import { MATERIALS, buildMapMeshes, mulberry, type GameMap, type WorldPhysics } from "@winkit/shared";
import type { Quality } from "../settings";
import { Turf, addFoliage } from "./foliage";
import { addScenery, tuft } from "./scenery";
import { Landmarks } from "./landmarks";
import { addSigns } from "./signs";
import { loadSurfaces, noiseTexture } from "./textures";

export const SUN = new THREE.Vector3(-0.52, 0.56, 0.42).normalize();
const HAZE = 0xc3c2b8;

/**
 * Ambient light is multiplied by baked sky visibility and joined by baked lamp light, so interiors
 * read as interiors without a single extra realtime light.
 */
function patch(mat: THREE.MeshStandardMaterial | THREE.MeshLambertMaterial, macro: boolean, name: string, size: number, wear: THREE.Texture, grass: THREE.Texture) {
  mat.customProgramCacheKey = () => `outpost-${name}`; // The hook's source is the same for all, so three would share one program.
  mat.onBeforeCompile = (s) => {
    s.uniforms.wearMap = { value: wear }; s.uniforms.grassMap = { value: grass };
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nattribute vec2 bake; varying vec2 vBake;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvBake = bake;");
    s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec2 vBake; uniform sampler2D wearMap, grassMap;")
      .replace("#include <lights_fragment_maps>", `#include <lights_fragment_maps>
        irradiance = irradiance * (vBake.x * vBake.x * 0.86 + 0.15) + vBake.y * vec3(4.3, 3.8, 3.0);
        #if defined( RE_IndirectSpecular )
          radiance *= vBake.x * vBake.x;
        #endif`);
    // Colour variation, wear and grass come from one noise texture, sampled at unrelated scales so nothing visibly repeats.
    s.fragmentShader = s.fragmentShader.replace("#include <map_fragment>", `#include <map_fragment>
        vec2 wp = vMapUv * ${(size / 4).toFixed(4)}; float n0 = texture2D(wearMap, wp * 0.043 + 0.31).r, n1 = texture2D(wearMap, wp.yx * 0.171 + 0.13).r, n2 = texture2D(wearMap, wp * 0.67 + 0.57).r, n3 = texture2D(wearMap, wp * 5.3).r;
        float wear = n0 * 0.36 + n1 * 0.4 + n2 * 0.24;
        diffuseColor.rgb *= ${macro ? "(0.78 + 0.58 * wear)" : "1."} * (0.92 + 0.2 * n3);
        ${name === "plaster" ? `float w = wear + (n3 - 0.5) * 0.03;
        float chip = smoothstep(0.7, 0.706, w), lip = smoothstep(0.687, 0.7, w) * (1. - chip);
        diffuseColor.rgb = mix(diffuseColor.rgb * (1. - lip * 0.22), vec3(0.24, 0.215, 0.18) * (0.6 + 0.8 * n3), chip);` : ""}
        ${name === "metal" ? `float w = wear + (n3 - 0.5) * 0.09;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.17, 0.075, 0.035) * (0.5 + n3), smoothstep(0.675, 0.72, w) * 0.85 + smoothstep(0.6, 0.69, w) * 0.15);` : ""}
        ${name === "dirt" ? `diffuseColor.rgb *= 0.86 + 0.3 * texture2D(map, vMapUv.yx * 0.31).g; // A second, larger scale breaks up the tiling
        float gr = smoothstep(0.5, 0.62, wear + (n3 - 0.5) * 0.16); if (gr > 0.) diffuseColor.rgb = mix(diffuseColor.rgb, texture2D(grassMap, vMapUv * 0.87).rgb * (0.7 + 0.5 * n2), gr * 0.85);` : ""}
        ${name === "grass" ? `diffuseColor.rgb *= 0.62 + 0.75 * texture2D(map, vMapUv.yx * 0.23).g; // Fields differ from one another, and are worn through in places
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.35, 1.12, 0.62), smoothstep(0.42, 0.66, n0 * 0.7 + n1 * 0.3) * 0.75); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.2, 0.15, 0.09) * (0.6 + 0.8 * n3), smoothstep(0.64, 0.72, wear + (n3 - 0.5) * 0.12) * 0.8);` : ""}
        ${name === "brick" ? `diffuseColor.rgb *= mix(1., 0.5, smoothstep(0.62, 0.76, wear + (n3 - 0.5) * 0.1)); // Soot and damp` : ""}`);
  };
}

/** One map, built and ready to be shown. */
interface Place { map: GameMap; group: THREE.Group; details: { mesh: THREE.Mesh; x: number; z: number; r: number }[]; turf: Turf | null; landmarks: Landmarks | null }

export class World {
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  private sky: THREE.Mesh; private places: (Place | undefined)[] = []; private loading: (Promise<Place> | undefined)[] = []; private mats: THREE.Material[] = []; private grass!: THREE.BufferGeometry; private aniso: number;
  now = 0;

  private constructor(readonly scene: THREE.Scene, private renderer: THREE.WebGLRenderer, private q: Quality) {
    scene.fog = new THREE.FogExp2(HAZE, 0.0042);
    this.hemi = new THREE.HemisphereLight(0xc4d6ea, 0x8d7c62, q.pbr ? 1 : 1.6);
    this.sun = new THREE.DirectionalLight(0xffdfb0, 4.3);
    this.sun.castShadow = true; this.sun.shadow.mapSize.set(q.shadowSize, q.shadowSize); this.sun.shadow.bias = -0.0006; this.sun.shadow.normalBias = 0.05;
    scene.add(this.hemi, this.sun, this.sun.target); this.aniso = Math.min(q.anisotropy, renderer.capabilities.getMaxAnisotropy());
    this.sky = makeSky(); scene.add(this.sky);
  }
  static async create(scene: THREE.Scene, renderer: THREE.WebGLRenderer, q: Quality, progress: (f: number) => void): Promise<World> {
    const w = new World(scene, renderer, q), aniso = w.aniso, wear = noiseTexture(), surfaces = await loadSurfaces(q.texture, q.pbr, aniso, progress); w.grass = tuft(9, mulberry(31));
    w.mats = MATERIALS.map((name) => {
      if (name === "lamp") return new THREE.MeshBasicMaterial({ color: new THREE.Color(1.5, 1.4, 1.2) });
      const s = surfaces[name]!, rep = new THREE.Vector2(1 / s.size, 1 / s.size);
      for (const t of [s.map, s.normal, s.rough]) t?.repeat.copy(rep);
      const m = q.pbr
        ? new THREE.MeshStandardMaterial({ map: s.map, normalMap: s.normal, roughnessMap: s.rough, normalScale: new THREE.Vector2(s.bump, s.bump), roughness: 1, metalness: s.metal, vertexColors: true, envMapIntensity: 0.55 })
        : new THREE.MeshLambertMaterial({ map: s.map, vertexColors: true });
      m.shadowSide = THREE.DoubleSide; // Back faces alone let light through where a wall meets a roof
      patch(m, name !== "sandbag" && name !== "wood", name, s.size, wear, surfaces.grass!.map);
      return m;
    });
    if (q.pbr) { // Reflections of the sky only, captured once.
      const pm = new THREE.PMREMGenerator(renderer), s = new THREE.Scene(); s.add(makeSky()); scene.environment = pm.fromScene(s, 0.02, 1, 500).texture; pm.dispose();
    }
    return w;
  }
  has(i: number) { return !!this.places[i]; }
  /** Builds a map once; later calls get the same one. */
  load(i: number, map: GameMap, phys: WorldPhysics) { return (this.loading[i] ??= this.build(map, phys).then((p) => { p.group.visible = false; this.scene.add(p.group); this.places[i] = p; return p; })); }
  private async build(map: GameMap, phys: WorldPhysics): Promise<Place> {
    const group = new THREE.Group(), details: Place["details"] = [], light = loadBake(map.id), breathe = () => new Promise((r) => setTimeout(r)); await breathe();
    const meshes = buildMapMeshes(map), verts = meshes.reduce((n, m) => n + m.position.length / 3, 0), bake = await light.then((b) => { if (b?.length === verts * 2) return b; console.warn(`Baked lighting for ${map.name} is missing or does not match. Run: npm run bake`); const flat = new Uint8Array(verts * 2); for (let k = 0; k < flat.length; k += 2) flat[k] = 215; return flat; });
    const col = new THREE.Color(); let at = 0, n0 = 0;
    for (const m of meshes) {
      if (++n0 % 60 === 0) await breathe(); // Keeps the page alive while the big one is put together
      const g = new THREE.BufferGeometry(), n = m.position.length / 3;
      for (let i = 0; i < m.color.length; i += 3) { col.setRGB(m.color[i]!, m.color[i + 1]!, m.color[i + 2]!, THREE.SRGBColorSpace); m.color[i] = col.r; m.color[i + 1] = col.g; m.color[i + 2] = col.b; }
      g.setAttribute("position", new THREE.Float32BufferAttribute(m.position, 3)); g.setAttribute("normal", new THREE.Float32BufferAttribute(m.normal, 3));
      g.setAttribute("uv", new THREE.Float32BufferAttribute(m.uv, 2)); g.setAttribute("color", new THREE.Float32BufferAttribute(m.color, 3));
      g.setAttribute("bake", new THREE.BufferAttribute(bake.subarray(at, at + n * 2), 2, true)); at += n * 2;
      g.setIndex(m.index); g.computeBoundingSphere();
      const mesh = new THREE.Mesh(g, this.mats[m.material]), name = MATERIALS[m.material];
      mesh.castShadow = name !== "lamp" && name !== "asphalt" && !m.detail; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false;
      group.add(mesh); if (m.detail) { const s = g.boundingSphere!; details.push({ mesh, x: s.center.x, z: s.center.z, r: s.radius }); }
    }
    let turf: Turf | null = null, landmarks: Landmarks | null = null; const d = this.q.scenery;
    if (map.large) { await breathe(); await addFoliage(group, map, this.q.pbr, this.aniso); if (d) turf = new Turf(group, map, phys, d, this.grass); }
    else { addScenery(group, map, phys, d); landmarks = new Landmarks(); group.add(landmarks.group); }
    addSigns(group, map, phys, this.aniso); group.add(makeHorizon(map.large ? 2 : 1)); return { map, group, details, turf, landmarks };
  }
  /** Shows one map and hides the other. */
  use(i: number, cam: THREE.PerspectiveCamera) {
    this.now = i; this.places.forEach((p, k) => { if (p) p.group.visible = k === i; }); const p = this.places[i]!, big = p.map.large, c = this.sun.shadow.camera;
    // The small map fits one shadow map. On the big one it travels with the camera.
    if (big) { c.left = c.bottom = -SPAN; c.right = c.top = SPAN; c.near = 1; c.far = 320; } else { c.left = -56; c.right = 56; c.top = 44; c.bottom = -44; c.near = 10; c.far = 180; } c.updateProjectionMatrix();
    this.sun.target.position.set(0, 0, 0); this.sun.position.copy(SUN).multiplyScalar(90); this.sun.target.updateMatrixWorld(); this.lit.set(NaN, 0, 0); this.renderer.shadowMap.needsUpdate = true;
    cam.near = big ? 0.09 : 0.05; cam.far = big ? 1100 : 600; cam.updateProjectionMatrix(); (this.scene.fog as THREE.FogExp2).density = big ? 0.0034 : 0.0042; this.sky.scale.setScalar(big ? 2 : 1);
  }
  private lit = new THREE.Vector3(NaN, 0, 0);
  follow(cam: THREE.Vector3) {
    this.sky.position.copy(cam); const p = this.places[this.now]; if (!p) return; p.landmarks?.update(performance.now() / 1000); p.turf?.update(cam);
    for (const d of p.details) d.mesh.visible = Math.hypot(d.x - cam.x, d.z - cam.z) < d.r + 62;
    if (p.map.large && !(Math.hypot(cam.x - this.lit.x, cam.z - this.lit.z) < 9)) { this.lit.set(Math.round(cam.x / 6) * 6, 0, Math.round(cam.z / 6) * 6); this.sun.target.position.copy(this.lit); this.sun.position.copy(SUN).multiplyScalar(150).add(this.lit); this.sun.target.updateMatrixWorld(); this.renderer.shadowMap.needsUpdate = true; }
  }
}
/** Half the width of the travelling shadow, in metres. */
const SPAN = 74;

async function loadBake(id: string): Promise<Uint8Array<ArrayBuffer> | null> {
  try { const r = await fetch(`${import.meta.env.BASE_URL}${id}.light`); return r.ok ? new Uint8Array(await r.arrayBuffer()) : null; } catch { return null; }
}

function makeSky() {
  const m = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { sun: { value: SUN }, haze: { value: new THREE.Color(HAZE) } },
    vertexShader: "varying vec3 d; void main(){ d = position; vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.); gl_Position = p.xyww; }",
    fragmentShader: `varying vec3 d; uniform vec3 sun, haze;
      float h(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
      float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y); }
      float fbm(vec2 p){ float s=0., a=.5; for(int i=0;i<5;i++){ s+=a*n(p); p=p*2.03+7.1; a*=.5; } return s; }
      void main(){
        vec3 v = normalize(d); float y = max(v.y, 0.), g = max(dot(v, sun), 0.);
        vec3 c = mix(haze, vec3(.16,.31,.56), pow(smoothstep(0., .75, y), .62));
        c += vec3(1.,.62,.3) * pow(g, 7.) * .3 * (1. - y * .6) + vec3(1.,.85,.6) * pow(g, 220.) * 1.2 + vec3(12.,10.,7.) * smoothstep(.9994,.9998,g);
        vec2 q = v.xz / (y + .13);
        float k = smoothstep(.46, .82, fbm(q * .8 + 3.) * .75 + fbm(q * 2.7) * .3) * smoothstep(.02, .22, y);
        vec3 cl = mix(vec3(.62,.65,.7), vec3(1.25,1.12,.96), .45 + .55 * g);
        c = mix(c, cl, k * .72);
        gl_FragColor = vec4(c, 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const s = new THREE.Mesh(new THREE.SphereGeometry(400, 32, 16), m); s.frustumCulled = false; s.renderOrder = -10;
  return s;
}
/** Open country beyond the wall: scrubland, a treeline and two ranges of hills, all hazed into the sky. */
function makeHorizon(k: number) {
  const g = new THREE.Group(), noise = `float h(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
    float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y); }
    float fbm(vec2 p){ return n(p)*.5 + n(p*2.1+3.)*.27 + n(p*4.3+7.)*.15 + n(p*9.1)*.08; }`;
  const mat = (body: string, base = 0) => new THREE.ShaderMaterial({ side: THREE.DoubleSide, uniforms: { haze: { value: new THREE.Color(HAZE) }, sun: { value: SUN }, base: { value: new THREE.Color(base) } },
    vertexShader: "varying vec3 w; varying vec2 vU; void main(){ w = (modelMatrix * vec4(position,1.)).xyz; vU = uv; gl_Position = projectionMatrix * viewMatrix * vec4(w,1.); }",
    fragmentShader: `varying vec3 w; varying vec2 vU; uniform vec3 haze, sun, base; ${noise} void main(){ vec3 c; ${body} gl_FragColor = vec4(c, 1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }` });
  const plane = new THREE.Mesh(new THREE.RingGeometry(30 * k, 400 * k, 64, 1), mat(`float d = length(w.xz), a = fbm(w.xz * .09), b = fbm(w.xz * .6);
    c = mix(vec3(.30,.235,.15), vec3(.17,.18,.085), smoothstep(.42,.62,a)) * (.72 + .56 * b); c = mix(c, haze, 1. - exp(-pow(max(d - ${(40 * k).toFixed(1)}, 0.) * ${(0.0062 / k).toFixed(5)}, 1.15)));`));
  plane.rotation.x = -Math.PI / 2; plane.position.y = -0.6; g.add(plane);
  const ring = (r: number, h: number, seed: number, trees: boolean, color: number, fade: number) => {
    const N = trees ? 1400 * Math.round(k) : 360, pos: number[] = [], uv: number[] = [], idx: number[] = [];
    for (let i = 0; i <= N; i++) {
      const a = (i / N) * Math.PI * 2, f = (k: number, o: number) => Math.sin(a * k + seed * o);
      const wave = 0.45 + 0.27 * f(3, 1) + 0.15 * f(7, 2) + 0.07 * f(17, 1) + 0.035 * f(37, 3) + 0.02 * f(71, 5), crown = trees ? 2.1 * Math.abs(f(163 * k, 1)) ** 0.7 * (0.6 + 0.4 * f(47, 2)) + 1.1 * Math.abs(f(389, 2)) + 0.5 * Math.abs(f(701, 3)) : 0, y = h * wave + crown;
      pos.push(Math.cos(a) * r, -4, Math.sin(a) * r, Math.cos(a) * r, y, Math.sin(a) * r); uv.push(a * r, 0, a * r, 1);
      if (i < N) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    }
    const q = new THREE.BufferGeometry(); q.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); q.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); q.setIndex(idx);
    g.add(new THREE.Mesh(q, mat(`vec2 p = vec2(vU.x, w.y); float side = .62 + .38 * dot(normalize(vec3(-w.x, 0., -w.z)), sun);
      ${trees ? "float t = fbm(p * .55), l = fbm(p * 1.9 + 5.); c = base * (.35 + 1.0 * t * l * 2.4) * (.7 + .5 * vU.y) * (.8 + .5 * side);"
        : "float e = fbm(p * vec2(.035, .05)), e2 = fbm((p + vec2(9., 0.)) * vec2(.035, .05)); c = base * (.72 + .5 * side) * (.86 + 3.2 * (e - e2)) * (.85 + .3 * fbm(p * .16));"}
      c = mix(c, haze, ${fade.toFixed(2)} + .22 * (1. - smoothstep(0., ${(h * 0.8 + 3).toFixed(1)}, w.y)));`, color)));
  };
  ring(330 * k, 62 * k ** 0.8, 1.7, false, 0x6d7c80, 0.6); ring(230 * k, 34 * k ** 0.7, 4.1, false, 0x6d7452, 0.36); ring(k > 1 ? 268 : 120, k > 1 ? 9 : 5, 2.6, true, 0x5b6638, k > 1 ? 0.3 : 0.16);
  return g;
}
