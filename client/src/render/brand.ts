import * as THREE from "three";

const FONT = "Barlow, 'Arial Narrow', sans-serif", W = 512, H = 128, GAP = 0.055;
export const PALE = "#e4dfcf";
let sheet: THREE.CanvasTexture | null = null;

/** WINKIT in stencil letters on nothing, 4 to 1. One small picture for planes, runways and guns alike. */
export function lettering(): THREE.CanvasTexture {
  if (sheet) return sheet;
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H; const c = cv.getContext("2d")!;
  c.font = `800 118px ${FONT}`; c.textAlign = "center"; c.textBaseline = "middle"; c.fillStyle = "#ffffff"; c.fillText("WINKIT", W / 2, H / 2 + 5, W * 0.97);
  c.globalCompositeOperation = "destination-out"; c.fillRect(0, H * 0.5, W, H * GAP); // The bridges of a stencil, as one cut
  sheet = new THREE.CanvasTexture(cv); sheet.colorSpace = THREE.SRGBColorSpace; sheet.anisotropy = 8; return sheet;
}

/** Where the name goes on a gun: middle of the print, half the gun's width there, and how long the word is. Metres. */
export interface Mark { y: number; z: number; half: number; long: number; /** Tilt of the barrel line, where there is one. */ tilt?: number }
const etched = new Map<boolean, THREE.Material>();
/** The name on both sides of a gun, lying on its surface. */
export function engraving(m: Mark, pbr: boolean): THREE.Mesh {
  const pos: number[] = [], uv: number[] = [], nor: number[] = [], w = m.long / 2, h = m.long / 8;
  for (const s of [-1, 1]) for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]] as const) { pos.push(s * (m.half + 0.0004), m.y + v * h, m.z - s * u * w); uv.push((u + 1) / 2, (v + 1) / 2); nor.push(s, 0, 0); }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  let mat = etched.get(pbr); if (!mat) { const o = { map: lettering(), color: 0xd8d2bf, transparent: true, opacity: 0.82, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }; etched.set(pbr, (mat = pbr ? new THREE.MeshStandardMaterial({ ...o, roughness: 0.55, metalness: 0.2 }) : new THREE.MeshLambertMaterial(o))); }
  const mesh = new THREE.Mesh(g, mat); mesh.renderOrder = 1; if (m.tilt) mesh.rotation.x = m.tilt; return mesh;
}
