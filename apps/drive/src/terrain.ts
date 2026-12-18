// Terrain chunk streaming: analytic heightfield chunks around the player.
// Heights come from RoadNetwork.groundHeight so mesh and physics match exactly.
import * as THREE from 'three';
import { World, mulberry32, clamp } from './noise';
import { RoadNetwork, MODE_SKYWAY } from './road';

const CHUNK = 160, RES = 32; // 7x7 chunks at view radius 3

const SURF_COLOR: Record<string, number> = {
  grass: 0x5d8a3c, dirt: 0x8a6a45, gravel: 0x9a938a, rock: 0x7d7a76, snow: 0xeef2f5, asphalt: 0x3a3f45, skyway: 0x3a3f45, tunnel: 0x3a3f45
};

export class TerrainStream {
  world: World; roads: RoadNetwork;
  group = new THREE.Group();
  private chunks = new Map<string, THREE.Mesh>();
  private lastCX = 1e9; private lastCZ = 1e9;
  private treeTrunks!: THREE.InstancedMesh;
  private treeTops!: THREE.InstancedMesh;
  private treeCap = 9000;
  // one shared material for every chunk — identical params, and the streaming
  // loop only disposes geometries (see dispose() for the material)
  private chunkMat!: THREE.MeshStandardMaterial;
  private firstFill = true;
  view = 3;
  private rockMesh!: THREE.InstancedMesh;
  private rockCap = 1400;
  // a chunk-local hash gives a stable, well-spread scatter (no clustering)
  private scatter(i: number, salt: number): number {
    const h = Math.sin(i * 127.1 + salt * 311.7 + this.world.seed * 0.00013) * 43758.5453;
    return h - Math.floor(h);
  }

  constructor(world: World, roads: RoadNetwork) {
    this.world = world; this.roads = roads;
    const trunkGeo = new THREE.CylinderGeometry(0.14, 0.22, 1.6, 5);
    const topGeo = new THREE.ConeGeometry(1.5, 4.2, 6);
    this.treeTrunks = new THREE.InstancedMesh(trunkGeo, new THREE.MeshStandardMaterial({ color: 0x5a4030, roughness: 1 }), this.treeCap);
    this.treeTops = new THREE.InstancedMesh(topGeo, new THREE.MeshStandardMaterial({ color: 0x2e5d33, roughness: 1 }), this.treeCap);
    this.treeTrunks.castShadow = true; this.treeTops.castShadow = true;
    this.treeTrunks.frustumCulled = false; this.treeTops.frustumCulled = false;
    const rockGeo = new THREE.DodecahedronGeometry(1, 0);
    this.rockMesh = new THREE.InstancedMesh(rockGeo, new THREE.MeshStandardMaterial({ color: 0x8b8c90, roughness: 0.95, flatShading: true }), this.rockCap);
    this.rockMesh.castShadow = true; this.rockMesh.frustumCulled = false;
    this.chunkMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
    this.group.add(this.treeTrunks, this.treeTops, this.rockMesh);
  }

  /** Draw distance in chunks (adaptive quality). Re-streams on next update. */
  setView(v: number) {
    const next = Math.max(1, Math.min(5, Math.round(v)));
    if (next === this.view) return;
    this.view = next;
    this.lastCX = 1e9;
  }

  update(px: number, pz: number) {
    const cx = Math.floor(px / CHUNK), cz = Math.floor(pz / CHUNK);
    if (cx === this.lastCX && cz === this.lastCZ) return;
    this.lastCX = cx; this.lastCZ = cz;
    const wanted = new Set<string>();
    const missing: [number, number][] = [];
    for (let ix = cx - this.view; ix <= cx + this.view; ix++) for (let iz = cz - this.view; iz <= cz + this.view; iz++) {
      const key = `${ix},${iz}`;
      wanted.add(key);
      if (!this.chunks.has(key)) missing.push([ix, iz]);
    }
    // sort by distance from the player so nearby ground appears first
    missing.sort((a, b) => Math.hypot(a[0] * CHUNK - px, a[1] * CHUNK - pz) - Math.hypot(b[0] * CHUNK - px, b[1] * CHUNK - pz));
    const budget = this.firstFill ? missing.length : 2;
    for (const [ix, iz] of missing.slice(0, budget)) this.chunks.set(`${ix},${iz}`, this.buildChunk(ix, iz));
    if (missing.length && this.firstFill) this.firstFill = false;
    for (const [key, mesh] of this.chunks) {
      if (!wanted.has(key)) {
        this.group.remove(mesh);
        mesh.geometry.dispose();
        this.chunks.delete(key);
      }
    }
    this.rebuildTrees(px, pz);
  }

  private buildChunk(ix: number, iz: number): THREE.Mesh {
    const verts = RES + 1;
    const pos = new Float32Array(verts * verts * 3);
    const col = new Float32Array(verts * verts * 3);
    const idx: number[] = [];
    const c = new THREE.Color();
    for (let j = 0; j < verts; j++) for (let i = 0; i < verts; i++) {
      const x = ix * CHUNK + (i / RES) * CHUNK;
      const z = iz * CHUNK + (j / RES) * CHUNK;
      const h = this.roads.meshHeight(x, z);
      const hit = this.roads.query(x, z, 30);
      const vi = (j * verts + i) * 3;
      pos[vi] = x; pos[vi + 1] = h; pos[vi + 2] = z;
      let surf: string;
      if (hit && Math.abs(hit.lateral) <= hit.halfW + 0.5) surf = 'asphalt';
      else surf = this.world.terrain(x, z).surface;
      c.setHex(SURF_COLOR[surf] ?? 0x888888);
      // cheap variation + road shoulder tint
      const v = 0.92 + 0.16 * ((Math.sin(x * 12.9898 + z * 78.233) * 43758.5453) % 1 + 1) / 2;
      col[vi] = c.r * v; col[vi + 1] = c.g * v; col[vi + 2] = c.b * v;
    }
    for (let j = 0; j < RES; j++) for (let i = 0; i < RES; i++) {
      const a = j * verts + i, b = a + 1, d = a + verts, e = d + 1;
      idx.push(a, d, b, b, d, e);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setIndex(idx); g.computeVertexNormals();
    const m = new THREE.Mesh(g, this.chunkMat);
    m.receiveShadow = true;
    this.group.add(m);
    return m;
  }

  private rebuildTrees(px: number, pz: number) {
    const m = new THREE.Matrix4(); const q = new THREE.Quaternion();
    let n = 0, rn = 0;
    const R = CHUNK * (this.view + 0.5);
    const tries = 9000;
    for (let i = 0; i < tries && (n < this.treeCap || rn < this.rockCap); i++) {
      const x = px + (this.scatter(i, 1) * 2 - 1) * R;
      const z = pz + (this.scatter(i, 2) * 2 - 1) * R;
      const t = this.world.terrain(x, z);
      const { hit } = this.roads.groundHeight(x, z);
      const nearRoad = !!(hit && Math.abs(hit.lateral) < hit.halfW + 7);
      const s = 0.75 + this.scatter(i, 3) * 1.5;
      if (!nearRoad && (t.surface === 'grass' || t.surface === 'dirt') && n < this.treeCap) {
        // forest belts: density modulated by a low-frequency noise mask
        const density = this.world.terrain(x * 0.37, z * 0.37).surface;
        if (density === 'snow') continue;
        if (this.scatter(i, 4) > 0.45) continue;
        const tilt = (this.scatter(i, 5) - 0.5) * 0.16;
        q.setFromAxisAngle(new THREE.Vector3(this.scatter(i, 6) - 0.5, 0, this.scatter(i, 7) - 0.5).normalize(), tilt);
        m.compose(new THREE.Vector3(x, t.h + 0.8 * s, z), q, new THREE.Vector3(s, s, s));
        this.treeTrunks.setMatrixAt(n, m);
        m.compose(new THREE.Vector3(x, t.h + 3.7 * s, z), q, new THREE.Vector3(s, s, s));
        this.treeTops.setMatrixAt(n, m);
        n++;
      } else if ((t.surface === 'rock' || t.surface === 'gravel' || t.surface === 'snow') && rn < this.rockCap) {
        if (this.scatter(i, 8) > 0.16) continue;
        const rs = 0.5 + this.scatter(i, 9) * 1.7;
        q.setFromEuler(new THREE.Euler(this.scatter(i, 10) * 3, this.scatter(i, 11) * 6, this.scatter(i, 12) * 3));
        m.compose(new THREE.Vector3(x, t.h + rs * 0.12, z), q, new THREE.Vector3(rs, rs * 0.7, rs * 1.15));
        this.rockMesh.setMatrixAt(rn, m);
        rn++;
      }
    }
    this.treeTrunks.count = n; this.treeTops.count = n; this.rockMesh.count = rn;
    this.treeTrunks.instanceMatrix.needsUpdate = true;
    this.treeTops.instanceMatrix.needsUpdate = true;
    this.rockMesh.instanceMatrix.needsUpdate = true;
  }

  /** Synchronously re-stream every chunk around a position (race start). */
  refill(px: number, pz: number) {
    this.lastCX = 1e9;
    this.firstFill = true;
    this.update(px, pz);
  }

  dispose() {
    for (const [, mesh] of this.chunks) { this.group.remove(mesh); mesh.geometry.dispose(); }
    this.chunks.clear();
    this.chunkMat.dispose();
    for (const inst of [this.treeTrunks, this.treeTops, this.rockMesh]) {
      this.group.remove(inst);
      inst.geometry.dispose();
      (inst.material as THREE.Material).dispose();
    }
  }
}
