import * as THREE from "three";
import { WEAPONS, gunOf, reloadTime, createSim, type SimState } from "@winkit/shared";
import { loadGuns } from "../render/gun";
import { Kit, kitMaterial, setCloth } from "../render/kit";
import { addWorldWeapon } from "../render/weapons";
import { buildSpriteAtlas } from "../render/textures";
import { ViewModel } from "../render/viewmodel";

/*
 * Pictures of every weapon without a server or a match, for `npm run sheet`: in the hands as the game draws them, at any
 * moment of a reload, and the plain copy other people carry. The script asks for cells and gets one picture of them all.
 */
export interface Cell { weapon: number; fit?: number; view: "hip" | "aim" | "far" | "side" | "side2"; /** How far into a reload, 0 to 1, with or without a round left. */ reload?: number; dry?: boolean; /** Seconds since a shot, since it was taken up, or since looking it over began. */ shot?: number; up?: number; look?: number; label: string }
const W = 480, H = 270, STEP = 1 / 60, SUN = new THREE.Vector3(0.45, 0.8, 0.5).normalize();

async function start(): Promise<void> {
  const r = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); r.setSize(W, H); r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 0.9; r.autoClear = false;
  const white = new THREE.DataTexture(new Uint8Array(64 * 4).map(() => 128 + Math.random() * 90), 8, 8); white.wrapS = white.wrapT = THREE.RepeatWrapping; white.needsUpdate = true; setCloth(white); await loadGuns(true, 4);
  const sky = new THREE.Scene(); sky.add(new THREE.Mesh(new THREE.SphereGeometry(50, 24, 16), new THREE.ShaderMaterial({ side: THREE.BackSide, vertexShader: "varying vec3 p; void main(){ p = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }", fragmentShader: "varying vec3 p; void main(){ float h = normalize(p).y; gl_FragColor = vec4(mix(vec3(.42,.38,.31), mix(vec3(.85,.88,.9), vec3(.32,.5,.78), clamp(h * 1.6, 0., 1.)), smoothstep(-.05, .06, h)), 1.); }" })));
  const env = new THREE.PMREMGenerator(r).fromScene(sky, 0.02).texture;
  const vm = new ViewModel(true, buildSpriteAtlas()); vm.scene.environment = env; vm.resize(W / H); const plain = new THREE.Scene(); plain.environment = env; const key = new THREE.DirectionalLight(0xfff0dc, 3); key.position.copy(SUN); plain.add(key, new THREE.HemisphereLight(0xdfe8f0, 0x6a6258, 1.2));

  const first = (c: Cell): void => {
    const g = gunOf(c.weapon, c.fit ?? 0), s: SimState = { ...createSim(c.weapon), grounded: 1, fit: c.fit ?? 0, ammo: g.magazine }, ads = c.view === "aim" ? 1 : 0; vm.spawned(); const up = c.up !== undefined ? c.up : 1.2; for (let t = 0; t < up; t += STEP) vm.update(s, ads, STEP, 1, 1, SUN, 0);
    if (c.shot !== undefined) { vm.fire(); s.ammo -= 1; for (let t = 0; t < c.shot; t += STEP) vm.update(s, ads, STEP, 1, 1, SUN, 0); }
    if (c.look !== undefined) { vm.inspect(); for (let t = 0; t < c.look; t += STEP) vm.update(s, 0, STEP, 1, 1, SUN, 0); }
    if (c.reload !== undefined) { s.ammo = c.dry === false ? 1 : 0; s.reloadDur = reloadTime(g, s.ammo); s.reload = s.reloadDur * (1 - c.reload) + 1e-6; vm.update(s, 0, STEP, 1, 1, SUN, 0); }
    vm.camera.fov = THREE.MathUtils.lerp(52, g.zoom < 0.5 ? 26 : 40, ads); vm.camera.updateProjectionMatrix(); vm.update(s, ads, 1e-5, 1, 1, SUN, 0); r.render(vm.scene, vm.camera);
  };
  const lone = (c: Cell): void => {
    const root = new THREE.Group(); if (c.view === "far") { const k = new Kit(); addWorldWeapon(k, c.weapon, c.fit ?? 0); root.add(new THREE.Mesh(k.build(), kitMaterial(true))); } else { first(c); r.clear(); root.add(vm.model.root.clone()); }
    if (c.view === "side2") root.rotation.y = Math.PI; plain.add(root); const b = new THREE.Box3().setFromObject(root), m = b.getCenter(new THREE.Vector3()), q = b.getSize(new THREE.Vector3()), k = Math.max(q.z / W, q.y / H) * 0.54, cam = new THREE.OrthographicCamera(-W * k, W * k, H * k, -H * k, 0.01, 10); cam.position.set(-3, m.y + 0.5, m.z); cam.lookAt(0, m.y, m.z); r.render(plain, cam); plain.remove(root);
  };
  Object.assign(window, { names: WEAPONS.map((w) => w.id), sheet: (cells: Cell[], across: number): string => {
    const cv = document.createElement("canvas"); cv.width = W * across; cv.height = H * Math.ceil(cells.length / across); const x = cv.getContext("2d")!; x.font = "600 17px sans-serif";
    cells.forEach((c, i) => { r.setClearColor(c.view === "far" || c.view.startsWith("side") ? 0x9aa2a8 : 0x7f8b84); r.clear(); if (c.view === "hip" || c.view === "aim") first(c); else lone(c); const at = [(i % across) * W, Math.floor(i / across) * H] as const; x.drawImage(r.domElement, ...at); x.fillStyle = "#0008"; x.fillRect(at[0], at[1], x.measureText(c.label).width + 14, 25); x.fillStyle = "#fff"; x.fillText(c.label, at[0] + 7, at[1] + 18); });
    return cv.toDataURL("image/jpeg", 0.9);
  } });
}
void start();
