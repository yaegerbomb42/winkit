import * as THREE from "three";
import type { Space } from "../../../shared/src/collide.ts";
import { shared } from "./shade.ts";
import { SkyCells, type Box3 } from "./skylight.ts";
export { ALDER_GRID, findBox } from "./skylight.ts";

/** The sky's share as a picture that every material reads. */
export class SkyGrid extends SkyCells {
  readonly tex: THREE.Data3DTexture;
  constructor(box: Box3, space: Space) { super(box, space);
    const t = (this.tex = new THREE.Data3DTexture(this.data, box.nx, box.ny, box.nz)); t.format = THREE.RGBAFormat; t.minFilter = t.magFilter = THREE.LinearFilter; t.wrapS = t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping; t.unpackAlignment = 1; t.needsUpdate = true;
  }
  use(): void { const b = this.box; shared.fwVis.value = this.tex; shared.fwVisMin.value.set(b.x, b.y, b.z); shared.fwVisSize.value.set(b.nx * b.cell, b.ny * b.cell, b.nz * b.cell); }
  protected changed(): void { this.tex.needsUpdate = true; }
}
