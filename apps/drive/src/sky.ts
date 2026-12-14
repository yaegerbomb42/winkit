// Procedural sky dome + atmospheric fog + sun/moon + time-of-day palette.
import * as THREE from 'three';
import { clamp, lerp } from './noise';

export interface TimeOfDay { name: string; sun: number; sunElev: number; sunAz: number; fog: number; fogDensity: number; ambient: number; hemi: number; }

export const TIMES: TimeOfDay[] = [
  { name: 'GOLDEN SUNSET', sun: 0xffa94d, sunElev: 8, sunAz: 250, fog: 0xe9a06a, fogDensity: 0.00058, ambient: 0x5a3a2c, hemi: 0x9a6a4a },
  { name: 'ALPINE NOON', sun: 0xfff6e2, sunElev: 68, sunAz: 130, fog: 0xbcd6ea, fogDensity: 0.00034, ambient: 0x6d8699, hemi: 0x9fc0d8 },
  { name: 'BLUE HOUR', sun: 0xff9b6a, sunElev: 2, sunAz: 275, fog: 0x3c4a6e, fogDensity: 0.00062, ambient: 0x2c3550, hemi: 0x44557a },
  { name: 'STARLIT NIGHT', sun: 0xbfd4ff, sunElev: 42, sunAz: 40, fog: 0x0a1020, fogDensity: 0.00075, ambient: 0x0e1424, hemi: 0x1a2338 },
];

const vertexShader = /* glsl */`
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const fragmentShader = /* glsl */`
varying vec3 vDir;
uniform vec3 uTop, uHorizon, uSunDir, uSunColor, uGround;
uniform float uStars, uNight;
float hash(vec3 p){ return fract(sin(dot(p, vec3(12.9898,78.233,37.719))) * 43758.5453); }
void main() {
  float h = clamp(vDir.y, -1.0, 1.0);
  vec3 col;
  if (h >= 0.0) {
    float t = pow(1.0 - h, 2.2);
    col = mix(uTop, uHorizon, t);
  } else {
    col = uGround;
  }
  // sun disc + bloom
  float d = max(dot(normalize(vDir), normalize(uSunDir)), 0.0);
  col += uSunColor * (pow(d, 900.0) * 3.2 + pow(d, 14.0) * 0.22);
  // stars at night
  if (uStars > 0.01 && vDir.y > 0.02) {
    vec3 s = floor(vDir * 240.0);
    float star = step(0.9965, hash(s));
    col += vec3(star) * uStars * (0.4 + 0.6 * hash(s + 3.0));
  }
  // low haze band
  col = mix(col, uHorizon, smoothstep(0.14, -0.02, h) * 0.55);
  gl_FragColor = vec4(col, 1.0);
}`;

export class SkyRig {
  dome: THREE.Mesh;
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  ambient: THREE.AmbientLight;
  fog: THREE.FogExp2;
  todIndex = 1;
  private blend: { top: THREE.Color; horizon: THREE.Color; ground: THREE.Color; sun: THREE.Color; sunDir: THREE.Vector3; stars: number; night: number };
  private target = { ...({} as any) };
  sunDir = new THREE.Vector3(0.4, 0.6, 0.3);

  constructor(scene: THREE.Scene) {
    const geo = new THREE.SphereGeometry(9000, 32, 20);
    const mat = new THREE.ShaderMaterial({
      vertexShader, fragmentShader, side: THREE.BackSide, depthWrite: false,
      uniforms: {
        uTop: { value: new THREE.Color(0x1b6ec2) }, uHorizon: { value: new THREE.Color(0xbcd6ea) },
        uGround: { value: new THREE.Color(0x2a2f36) }, uSunDir: { value: new THREE.Vector3(0.3, 0.7, 0.2) },
        uSunColor: { value: new THREE.Color(0xfff2d0) }, uStars: { value: 0 }, uNight: { value: 0 },
      },
      fog: false,
    });
    this.dome = new THREE.Mesh(geo, mat);
    this.dome.frustumCulled = false;
    scene.add(this.dome);
    this.sun = new THREE.DirectionalLight(0xffffff, 2.0);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const cam = this.sun.shadow.camera as THREE.OrthographicCamera;
    cam.left = -90; cam.right = 90; cam.top = 90; cam.bottom = -90; cam.near = 1; cam.far = 700;
    this.sun.shadow.bias = -0.0006;
    scene.add(this.sun, this.sun.target);
    this.hemi = new THREE.HemisphereLight(0x9fc0d8, 0x3a3f36, 0.9);
    scene.add(this.hemi);
    this.ambient = new THREE.AmbientLight(0x334455, 0.45);
    scene.add(this.ambient);
    scene.fog = this.fog = new THREE.FogExp2(0xbcd6ea, 0.00034);
    this.blend = { top: new THREE.Color(), horizon: new THREE.Color(), ground: new THREE.Color(0x22252a), sun: new THREE.Color(), sunDir: new THREE.Vector3(), stars: 0, night: 0 };
    this.apply(this.todIndex, true);
  }

  cycle() { this.todIndex = (this.todIndex + 1) % TIMES.length; return TIMES[this.todIndex].name; }

  apply(i: number, instant = false) {
    const t = TIMES[i];
    const isNight = t.name.includes('NIGHT');
    const isBlue = t.name.includes('BLUE');
    const top = new THREE.Color(isNight ? 0x05080f : isBlue ? 0x1a2440 : t.name.includes('SUNSET') ? 0x2e4a7a : 0x1b6ec2);
    const horizon = new THREE.Color(t.fog);
    const sunDir = new THREE.Vector3(
      Math.cos((t.sunAz * Math.PI) / 180) * Math.cos((t.sunElev * Math.PI) / 180),
      Math.sin((t.sunElev * Math.PI) / 180),
      Math.sin((t.sunAz * Math.PI) / 180) * Math.cos((t.sunElev * Math.PI) / 180)
    ).normalize();
    const sunCol = new THREE.Color(t.sun);
    const u: any = (this.dome.material as THREE.ShaderMaterial).uniforms;
    u.uTop.value.copy(top);
    u.uHorizon.value.copy(horizon);
    u.uGround.value.set(isNight ? 0x05070b : 0x2a2f36);
    u.uSunDir.value.copy(sunDir);
    u.uSunColor.value.copy(sunCol);
    u.uStars.value = isNight ? 1 : isBlue ? 0.35 : 0;
    u.uNight.value = isNight ? 1 : 0;
    this.fog.color.copy(horizon);
    this.fog.density = t.fogDensity;
    this.sun.color.copy(sunCol);
    this.sun.intensity = isNight ? 0.35 : t.name.includes('SUNSET') ? 1.7 : 2.4;
    this.sun.position.copy(sunDir).multiplyScalar(300);
    this.hemi.color.copy(new THREE.Color(t.hemi));
    this.hemi.groundColor.set(isNight ? 0x0a0d14 : 0x3a3f36);
    this.hemi.intensity = isNight ? 0.45 : 0.95;
    this.ambient.color.set(t.ambient);
    this.ambient.intensity = isNight ? 0.7 : 0.5;
    this.sunDir.copy(sunDir);
    this.blend.top.copy(top); this.blend.horizon.copy(horizon); this.blend.sun.copy(sunCol);
    void instant;
  }

  get isNight() { return TIMES[this.todIndex].name.includes('NIGHT') || TIMES[this.todIndex].name.includes('BLUE'); }
  get nightFactor() { const n = TIMES[this.todIndex].name; return n.includes('NIGHT') ? 1 : n.includes('BLUE') ? 0.6 : 0; }

  update(px: number, py: number, pz: number) {
    this.dome.position.set(px, py, pz);
    this.sun.position.set(px + this.sunDir.x * 260, py + this.sunDir.y * 260, pz + this.sunDir.z * 260);
    this.sun.target.position.set(px, py, pz);
    this.sun.target.updateMatrixWorld();
    const c = this.sun.shadow.camera as THREE.OrthographicCamera;
    void c;
  }
}
