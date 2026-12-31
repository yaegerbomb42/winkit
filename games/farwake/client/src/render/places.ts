import * as THREE from "three";
import type { Site } from "../../../shared/src/alder.ts";
import type { Finds } from "../../../shared/src/finds.ts";
import type { Find } from "../../../shared/src/terrain.ts";
import type { Space } from "../../../shared/src/collide.ts";
import { drawItems } from "./arch.ts";
import type { Props } from "./props.ts";
import { shared } from "./shade.ts";
import type { Surfaces } from "./surface.ts";
import { findBox, SkyGrid } from "./visibility.ts";

/** Draws the places away from Alder Reach, and hands the light indoors over to the one that somebody is in. */
export class Places {
  far = 620; private up = new Map<string, { f: Find; site: Site; g: THREE.Group; grid: SkyGrid | null }>(); private t = 0; private wait: string[] = []; now: Find | null = null;
  constructor(private finds: Finds, private space: Space, private scene: THREE.Scene, private surfaces: Surfaces, private props: Props, private alder: SkyGrid, private light?: (i: number, j: number) => Promise<Uint8Array>) {
    finds.onRaise = (k, f, site) => { this.wait.push(k); this.up.set(k, { f, site, g: new THREE.Group(), grid: null }); };
    finds.onFell = (k) => { const e = this.up.get(k); this.up.delete(k); if (!e) return; this.props.strike(e.site, e.g); e.g.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.userData.wall) m.geometry.dispose(); }); e.grid?.tex.dispose(); if (this.now === e.f) { this.now = null; this.alder.use(); } };
  }
  /** `all` finishes everything at once, for pictures. */
  update(dt: number, x: number, z: number, all = false): void {
    this.t -= dt; if (this.t <= 0 || all) { this.t = 0.7; this.finds.wake(x, z, this.far); this.finds.sweep(); }
    while (this.wait.length) { const e = this.up.get(this.wait.shift()!); if (!e) continue; const g = e.g, o = shared.fwOrigin.value; g.userData.world = true; g.position.set(-o.x, 0, -o.z); const w = drawItems(e.site.items, this.surfaces); w.traverse((m) => { m.userData.wall = true; }); g.add(w); this.props.stand(e.site, g); this.scene.add(g); if (!all) break; }
    let best = null as { f: Find; grid: SkyGrid | null } | null; for (const e of this.up.values()) { const d = Math.hypot(e.f.x - x, e.f.z - z); if (d < e.f.r + 90 && (!best || d < Math.hypot(best.f.x - x, best.f.z - z))) best = e; }
    if (best && !best.grid) { const b = best, g = (b.grid = new SkyGrid(findBox(b.f), this.space)); if (this.light && !all) void this.light(b.f.i, b.f.j).then((d) => { g.load(d); }).catch(() => g.begin(2)); else { g.begin(2); while (all && g.work(1e6)); } }
    if ((best?.f ?? null) !== this.now) { this.now = best?.f ?? null; (best?.grid ?? this.alder).use(); }
  }
  /** The grid in use, which building and shooting may change. */
  get grid(): SkyGrid { return (this.now && this.up.get(`${this.now.i},${this.now.j}`)?.grid) || this.alder; }
}
