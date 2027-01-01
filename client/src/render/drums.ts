import * as THREE from "three";
import { FUEL, type Vec3 } from "@winkit/shared";
import { Kit, kitMaterial } from "./kit";

/** What is left of fuel drums that went off: a black, burst shell over the whole one. One draw, and none while all are whole. */
export class Drums {
  private gone = new Set<number>(); private mesh: THREE.InstancedMesh;
  constructor(private scene: THREE.Scene, private places: readonly Vec3[]) {
    const mat = kitMaterial(false); mat.side = THREE.DoubleSide; this.mesh = new THREE.InstancedMesh(shell(), mat, Math.max(1, places.length)); this.mesh.count = 0; this.mesh.visible = false; this.mesh.frustumCulled = false; scene.add(this.mesh);
  }
  remove(): void { this.scene.remove(this.mesh); this.mesh.geometry.dispose(); (this.mesh.material as THREE.Material).dispose(); this.mesh.dispose(); }
  /** Returns where it stands, or null when nothing changed. */
  set(i: number, whole: boolean): Vec3 | null {
    const p = this.places[i]; if (!p || this.gone.has(i) !== whole) return null; if (whole) this.gone.delete(i); else this.gone.add(i); this.draw(); return p;
  }
  reset(gone: readonly number[] = []): void { this.gone = new Set(gone); this.draw(); }
  private draw(): void {
    const m = new THREE.Matrix4(); let n = 0; for (const i of this.gone) { const p = this.places[i]; if (p) this.mesh.setMatrixAt(n++, m.makeRotationY(i * 2.4).setPosition(p.x, p.y, p.z)); }
    this.mesh.count = n; this.mesh.visible = n > 0; this.mesh.instanceMatrix.needsUpdate = true;
  }
}
/** Wider than the drum it hides, torn open at the top. */
function shell(): THREE.BufferGeometry {
  const k = new Kit(), R = FUEL.r + 0.02; k.paint(0x15120f, 0.95).turned([[FUEL.h + 0.02, 0.02], [FUEL.h + 0.02, R], [0.6, R + 0.03], [0.42, R + 0.015], [0.2, R + 0.03], [0, R]], [0, 0, 0], 14);
  for (let i = 0; i < 6; i++) { const a = i * 1.05; k.paint(i % 2 ? 0x2b1c13 : 0x1a1613, 0.95).box(0.15, 0.2 + (i % 3) * 0.07, 0.012, [Math.sin(a) * (R + 0.05), FUEL.h + 0.06, Math.cos(a) * (R + 0.05)], [0.55, a, 0]); }
  return k.build();
}
