// Software rasterizer used ONLY for automated visual spot-checks: it walks the
// real three.js scene graph (terrain chunks, road ribbons, car/cockpit meshes,
// sky dome) through the game's own cameras and writes PNGs. This lets CI-style
// verification catch ugly framing, black frames, or geometry holes without a GPU.
import * as THREE from 'three';

export interface Shot { name: string; width: number; height: number; data: Uint8Array; }

interface Surf { depth: Float32Array; color: Float32Array; }

export class SoftRaster {
  W: number; H: number;
  surf: Surf;
  private clear: THREE.Color;

  constructor(W: number, H: number, clear: number) {
    this.W = W; this.H = H;
    this.clear = new THREE.Color(clear);
    this.surf = { depth: new Float32Array(W * H).fill(Infinity), color: new Float32Array(W * H * 3) };
  }

  private reset() {
    this.surf.depth.fill(Infinity);
    const { color, depth } = this.surf;
    for (let i = 0; i < depth.length; i++) {
      color[i * 3] = this.clear.r; color[i * 3 + 1] = this.clear.g; color[i * 3 + 2] = this.clear.b;
    }
  }

  // Render a scene from a camera. Lights are simplified (hemi + sun) which is
  // plenty for framing / hole detection.
  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, sunDir: THREE.Vector3, sunColor: THREE.Color, ambient: number, headlight?: { pos: THREE.Vector3, dir: THREE.Vector3 }) {
    this.reset();
    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    camera.updateProjectionMatrix();
    const view = camera.matrixWorldInverse;
    const proj = camera.projectionMatrix;
    const vp = new THREE.Matrix4().multiplyMatrices(proj, view);
    const tris: { a: THREE.Vector3; b: THREE.Vector3; c: THREE.Vector3; col: THREE.Color; n: THREE.Vector3; unlit: boolean }[] = [];
    const cameraPos = camera.position;
    const tmpM = new THREE.Matrix4();
    scene.traverse(obj => {
      const m = obj as THREE.Mesh;
      if (!m.isMesh || !m.visible) return;
      const geo = m.geometry as THREE.BufferGeometry;
      if (!geo || !geo.getAttribute('position')) return;
      const mat = (Array.isArray(m.material) ? m.material[0] : m.material) as any;
      if (!mat) return;
      // transparency isn't modelled: skip glass so we can see the road through it
      if (mat.transparent && (mat.opacity ?? 1) < 0.5) return;
      const skyDome = mat.type === 'ShaderMaterial';
      const base = new THREE.Color(mat.color ? mat.color.getHex() : skyDome ? 0x8fb4d8 : 0x888888);
      // CanvasTextures don't exist headlessly: show a neutral asphalt tone
      if (mat.map && !skyDome) base.setHex(0x3f444b);
      if (mat.emissive && mat.emissiveIntensity > 0.05) base.lerp(new THREE.Color(mat.emissive.getHex()), Math.min(1, mat.emissiveIntensity * 0.4));
      const pos = geo.getAttribute('position');
      const colAttr = geo.getAttribute('color');
      const idx = geo.getIndex();
      const mw = m.matrixWorld;
      const instCount = (m as any).isInstancedMesh ? (m as any).count : 1;
      const count = idx ? idx.count : pos.count;
      const cull = !mat.side || mat.side === THREE.FrontSide;
      const triCap = 220000;
      for (let i = 0; i + 2 < count && tris.length < triCap; i += 3) {
        const ia = idx ? idx.getX(i) : i, ib = idx ? idx.getX(i + 1) : i + 1, ic = idx ? idx.getX(i + 2) : i + 2;
        const nInst = (m as any).isInstancedMesh ? instCount : 1;
        for (let inst = 0; inst < nInst; inst++) {
          if ((m as any).isInstancedMesh) (m as any).getMatrixAt(inst, tmpM); else tmpM.identity();
          const world = new THREE.Matrix4().multiplyMatrices(mw, tmpM);
          const a = new THREE.Vector3().fromBufferAttribute(pos as any, ia).applyMatrix4(world);
          const b = new THREE.Vector3().fromBufferAttribute(pos as any, ib).applyMatrix4(world);
          const c = new THREE.Vector3().fromBufferAttribute(pos as any, ic).applyMatrix4(world);
          const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
          if (n.lengthSq() < 1e-12) continue;
          n.normalize();
          // WebGL culls back faces: match it so we spot inverted geometry
          const centroid = a.clone().add(b).add(c).multiplyScalar(1 / 3);
          if (cull && n.dot(centroid.clone().sub(cameraPos)) > 0) continue;
          const col = base.clone();
          if (colAttr) {
            const t = (ia + ib + ic) / 3;
            const k = Math.floor(t);
            col.setRGB(colAttr.getX(k), colAttr.getY(k), colAttr.getZ(k));
          }
          if (skyDome) { col.setRGB(0.55, 0.72, 0.9); }
          tris.push({ a, b, c, col, n, unlit: skyDome });
        }
      }
    });
    const p = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    for (const t of tris) {
      // simple shading
      const up = new THREE.Vector3(0, 1, 0);
      const diff = Math.max(0, t.n.dot(sunDir)) * 0.85 + Math.max(0, t.n.dot(up)) * ambient;
      let shade = t.unlit ? 1 : 0.22 + diff;
      if (headlight) {
        const c = t.a.clone().add(t.b).add(t.c).multiplyScalar(1 / 3);
        const d = c.clone().sub(headlight.pos);
        const dist = d.length();
        if (dist < 90 && d.normalize().dot(headlight.dir) > 0.75) shade += 1.1 * (1 - dist / 90);
      }
      // screen projection
      let offscreen = 0;
      for (let k = 0; k < 3; k++) {
        const v = [t.a, t.b, t.c][k];
        p[k].copy(v).applyMatrix4(vp);
        void offscreen;
      }
      const zs = [p[0].z, p[1].z, p[2].z];
      if (zs[0] < -1 && zs[1] < -1 && zs[2] < -1) continue;
      if (zs[0] > 1 || zs[1] > 1 || zs[2] > 1) continue;
      const sx = p.map(v => (v.x * 0.5 + 0.5) * this.W);
      const sy = p.map(v => (0.5 - v.y * 0.5) * this.H);
      const sz = p.map(v => v.z);
      this.rasterTri(sx, sy, sz, t.col, shade, sunColor);
    }
  }

  private rasterTri(x: number[], y: number[], z: number[], col: THREE.Color, shade: number, light: THREE.Color) {
    const minX = Math.max(0, Math.floor(Math.min(x[0], x[1], x[2])));
    const maxX = Math.min(this.W - 1, Math.ceil(Math.max(x[0], x[1], x[2])));
    const minY = Math.max(0, Math.floor(Math.min(y[0], y[1], y[2])));
    const maxY = Math.min(this.H - 1, Math.ceil(Math.max(y[0], y[1], y[2])));
    if (minX > maxX || minY > maxY) return;
    const area = (x[1] - x[0]) * (y[2] - y[0]) - (x[2] - x[0]) * (y[1] - y[0]);
    if (Math.abs(area) < 1e-9) return;
    const r = col.r * shade * (0.5 + 0.5 * light.r);
    const g = col.g * shade * (0.5 + 0.5 * light.g);
    const b = col.b * shade * (0.5 + 0.5 * light.b);
    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const cx = px + 0.5, cy = py + 0.5;
        const w0 = ((x[1] - cx) * (y[2] - cy) - (x[2] - cx) * (y[1] - cy)) / area;
        const w1 = ((x[2] - cx) * (y[0] - cy) - (x[0] - cx) * (y[2] - cy)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const depth = w0 * z[0] + w1 * z[1] + w2 * z[2];
        const i = py * this.W + px;
        if (depth < this.surf.depth[i]) {
          this.surf.depth[i] = depth;
          this.surf.color[i * 3] = Math.min(1, r);
          this.surf.color[i * 3 + 1] = Math.min(1, g);
          this.surf.color[i * 3 + 2] = Math.min(1, b);
        }
      }
    }
  }

  toRGBA(): Uint8Array {
    const out = new Uint8Array(this.W * this.H * 4);
    for (let i = 0; i < this.W * this.H; i++) {
      out[i * 4] = Math.round(Math.pow(this.surf.color[i * 3], 1 / 2.2) * 255);
      out[i * 4 + 1] = Math.round(Math.pow(this.surf.color[i * 3 + 1], 1 / 2.2) * 255);
      out[i * 4 + 2] = Math.round(Math.pow(this.surf.color[i * 3 + 2], 1 / 2.2) * 255);
      out[i * 4 + 3] = 255;
    }
    return out;
  }
}
