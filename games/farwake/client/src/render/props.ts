import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { GATE, type Site } from "../../../shared/src/alder.ts";
import type { Drop } from "../../../shared/src/protocol.ts";
import { made } from "./models.ts";
import { workMaterial } from "./made.ts";

/** Machines and furniture. What never moves is joined in squares of 24 m; stores, packs and the blast door are things of their own. */
export class Props {
  readonly group = new THREE.Group(); private models = new Map<string, THREE.BufferGeometry>(); private mat!: THREE.MeshStandardMaterial; readonly lamp = { value: 0 }; private caches = new Map<number, THREE.Mesh>(); private drops = new Map<number, THREE.Mesh>(); private gate: THREE.Mesh | null = null; private gateY = 0; private gateWant = 0;
  constructor(private site: Site) { this.group.name = "props"; this.group.userData.world = true; }
  async load(): Promise<void> {
    let all: Map<string, THREE.Object3D>; try { all = await made("models/props.glb", 0.16); } catch (e) { console.warn("Farwake: no machines", e); return; } this.mat = workMaterial(0.16, { lamp: this.lamp }); for (const [k, r] of all) r.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.models.has(k)) this.models.set(k, m.geometry); });
    this.stand(this.site, this.group);
    const g = this.models.get("gate"); if (g) { this.gate = this.mesh(g); this.gate.position.set(GATE.x, GATE.y - GATE.h / 2, GATE.z); this.group.add(this.gate); }
  }
  /** Puts one place's machines and stores into `home`. */
  stand(site: Site, home: THREE.Object3D): void {
    if (!this.mat) return; const cells = new Map<string, THREE.BufferGeometry[]>(), m = new THREE.Matrix4(), q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1), put = (name: string, x: number, y: number, z: number, yaw: number, s = one): void => { const g = this.models.get(name); if (!g) return; const c = g.clone().applyMatrix4(m.compose(new THREE.Vector3(x, y, z), q.setFromAxisAngle(Y, yaw), s)), k = `${Math.floor(x / 24)},${Math.floor(z / 24)}`; (cells.get(k) ?? cells.set(k, []).get(k)!).push(c); };
    for (const p of site.props) { if (p.model === "railRun") { const n = Math.max(1, Math.round((p.s ?? 1) / 1.4)), l = (p.s ?? 1) / n; for (let i = 0; i < n; i++) put("railUnit", p.x + Math.cos(p.yaw) * l * i, p.y, p.z - Math.sin(p.yaw) * l * i, p.yaw, new THREE.Vector3(l, 1, 1)); } else put(p.model, p.x, p.y, p.z, p.yaw); }
    for (const l of cells.values()) { const g = mergeGeometries(l); if (!g) continue; g.computeBoundingSphere(); const o = this.mesh(g); o.userData.own = true; home.add(o); } for (const c of site.caches) { const g = this.models.get(`cache_${c.kind}`); if (!g) continue; const o = this.mesh(g); o.position.set(c.x, c.y, c.z); o.rotation.y = c.yaw; home.add(o); this.caches.set(c.id, o); }
  }
  /** Lets go of a place that is far behind. */
  strike(site: Site, home: THREE.Object3D): void { for (const c of site.caches) this.caches.delete(c.id); home.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.userData.own) m.geometry.dispose(); }); home.removeFromParent(); }
  private mesh(g: THREE.BufferGeometry): THREE.Mesh { const m = new THREE.Mesh(g, this.mat); m.castShadow = m.receiveShadow = true; return m; }
  update(dt: number, spent: ReadonlySet<number>, drops: ReadonlyMap<number, Drop>, shut: boolean, power: boolean): void {
    if (!this.mat) return; this.lamp.value += ((power ? 5 : 0) - this.lamp.value) * Math.min(1, dt * 1.6); for (const [id, m] of this.caches) m.visible = !spent.has(id); for (const [id, m] of this.drops) if (!drops.has(id)) { this.group.remove(m); this.drops.delete(id); } for (const [id, d] of drops) if (!this.drops.has(id)) { const g = this.models.get(d.what === "pattern" ? "drop_pattern" : "drop_pack"); if (!g) continue; const m = this.mesh(g); m.position.set(d.x, d.y, d.z); m.rotation.y = id * 2.4; this.group.add(m); this.drops.set(id, m); }
    this.gateWant = shut ? 0 : GATE.h - 0.15; if (this.gate && Math.abs(this.gateY - this.gateWant) > 0.001) { this.gateY += Math.sign(this.gateWant - this.gateY) * Math.min(Math.abs(this.gateWant - this.gateY), dt * 0.7); this.gate.position.y = GATE.y - GATE.h / 2 + this.gateY; }
  }
}
