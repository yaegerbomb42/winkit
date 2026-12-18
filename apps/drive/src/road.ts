// Procedural highway network: two deterministic parametric splines (main + branch)
// sampled into segments, spatially hashed for fast queries. Modes are derived
// from deltaH = roadElev - terrainElev: surface / skyway / tunnel.
import * as THREE from 'three';
import { World, fbm, smoothstep, clamp, lerp } from './noise';

export const MODE_SURFACE = 0, MODE_SKYWAY = 1, MODE_TUNNEL = 2;
const STEP = 6; // meters between samples

interface Seg { x: number; z: number; y: number; tx: number; tz: number; nx: number; nz: number; bank: number; mode: number; road: number; s: number; halfW: number; }

export interface RoadHit {
  y: number; lateral: number; along: number; mode: number; bank: number;
  tx: number; tz: number; nx: number; nz: number; road: number; s: number; halfW: number;
  px: number; pz: number; d2: number;
}

export class RoadNetwork {
  segs: Seg[] = [];
  private grid = new Map<string, number[]>();
  private cell = 24;
  world: World;
  mainHalfW = 7.5; branchHalfW = 5.5;
  private genMainMin = -3200;
  private genMainMax = 3200;
  private genBranchMin = -3200;
  private genBranchMax = 3200;

  constructor(world: World) { this.world = world; this.rebuild(); }

  // Sweeping splines: low-frequency lateral wander only, so curvature stays
  // above the minimum highway radius (no self-overlap, no hairpin kinks).
  private centerMain(s: number): { x: number; z: number } {
    const o = this.world.ox(), oz = this.world.oz();
    const x = 175 * fbm(s * 0.00085 + o, 3.7 + oz, 3) + 34 * fbm(s * 0.0021 + o + 9, 8.1 + oz, 2);
    return { x, z: s };
  }
  private centerBranch(t: number): { x: number; z: number } {
    const o = this.world.ox(), oz = this.world.oz();
    const z = 160 * fbm(t * 0.0009 + o + 31, 5.2 + oz, 3) + 26 * fbm(t * 0.0023 + o + 3, 2.9 + oz, 2);
    return { x: t, z };
  }

  private rebuild() {
    this.segs = [];
    this.grid.clear();
    this.buildRoad(0, this.genMainMin, this.genMainMax);
    this.buildRoad(1, this.genBranchMin, this.genBranchMax);
  }

  // Free GPU resources owned by this network (cached textures + materials).
  // Geometry lives in groups returned by buildMeshes — release those with
  // disposeRoadGroup() when the group is dropped.
  dispose() {
    this.deckTex?.dispose(); this.deckTex = null;
    for (const t of this.signTexCache.values()) t.dispose();
    this.signTexCache.clear();
    for (const m of this.signMats.values()) m.dispose();
    this.signMats.clear();
    for (const m of [this.deckMat, this.underMat, this.railMat, this.concMat, this.tunnelMat, this.lightMat]) m?.dispose();
    this.deckMat = this.underMat = this.railMat = this.concMat = this.tunnelMat = this.lightMat = null;
  }

  private buildRoad(road: number, sMin: number, sMax: number) {
    const halfW = road === 0 ? this.mainHalfW : this.branchHalfW;
    const center = road === 0 ? this.centerMain.bind(this) : this.centerBranch.bind(this);
    const MARGIN = 160; // samples of margin so blur/grade-cap are deterministic
    const fullMin = Math.min(sMin, 0) - MARGIN * STEP;
    const fullMax = Math.max(sMax, 0) + MARGIN * STEP;
    const pts: { x: number; z: number; y: number; s: number }[] = [];
    for (let s = fullMin; s <= fullMax; s += STEP) {
      const c = center(s);
      pts.push({ x: c.x, z: c.z, y: this.world.rawHeight(c.x, c.z), s });
    }
    const n = pts.length;
    if (n < 2) return;
    const terrArr = pts.map(p => p.y);
    const at = (arr: number[], j: number) => arr[Math.max(0, Math.min(arr.length - 1, j))];
    const blur = (src: number[], radius: number) => {
      const outArr = new Array<number>(src.length);
      for (let i = 0; i < src.length; i++) {
        let sum = 0;
        for (let k = -radius; k <= radius; k++) sum += at(src, i + k);
        outArr[i] = sum / (radius * 2 + 1);
      }
      return outArr;
    };

    // terrain "trend": wide blur removes ridges/valleys so the road can
    // either bore through the hill (tunnel) or fly over the valley (skyway)
    const trend = blur(blur(blur(terrArr, 60), 45), 30);
    const elev = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const y0 = trend[i];
      const gap = y0 - terrArr[i];   // road above ground -> viaduct
      const tol = 14 + 12 * Math.sin(pts[i].s * 0.0028 + road * 2.1);
      const lift = gap > tol ? Math.min(112, (gap - tol) * 2.2) : 0;
      elev[i] = y0 + lift;
    }

    // cap grade at ~14% (keeps every structure physically drivable)
    // Anchor at s=0 so the result is deterministic regardless of generated window.
    const idx0 = clamp(Math.round((0 - fullMin) / STEP), 0, n - 1);
    for (let i = idx0 + 1; i < n; i++) {
      const maxD = STEP * 0.14;
      const d = elev[i] - elev[i - 1];
      if (d > maxD) elev[i] = elev[i - 1] + maxD;
      else if (d < -maxD) elev[i] = elev[i - 1] - maxD;
    }
    for (let i = idx0 - 1; i >= 0; i--) {
      const maxD = STEP * 0.14;
      const d = elev[i] - elev[i + 1];
      if (d > maxD) elev[i] = elev[i + 1] + maxD;
      else if (d < -maxD) elev[i] = elev[i + 1] - maxD;
    }

    const sm = blur(elev, 2);
    const sm2 = blur(sm, 1);

    // ---- modes from final elevation vs terrain ----
    const modes: number[] = new Array(n).fill(MODE_SURFACE);
    for (let i = 0; i < n; i++) {
      const dH = sm2[i] - terrArr[i];
      modes[i] = dH > 7 ? MODE_SKYWAY : (-dH > 9 ? MODE_TUNNEL : MODE_SURFACE);
    }
    // drop 1-2 sample stubs so structures are never tiny or abrupt
    const clean = (arr: number[], minLen: number) => {
      for (let i = 0; i < arr.length;) {
        let j = i; while (j < arr.length && arr[j] === arr[i]) j++;
        if (arr[i] !== MODE_SURFACE && j - i < minLen) for (let k = i; k < j; k++) arr[k] = MODE_SURFACE;
        i = j;
      }
    };
    clean(modes, 4);
    // extend bores by a portal collar so the rock shell overlaps the road
    // ends cleanly (never an open-walled hole in the mountain)
    const ext = modes.slice();
    for (let i = 0; i < n; i++) if (modes[i] === MODE_TUNNEL) {
      for (let k = -2; k <= 2; k++) { const j = i + k; if (j >= 0 && j < n && modes[j] !== MODE_SKYWAY) ext[j] = MODE_TUNNEL; }
    }
    for (let i = 0; i < n; i++) modes[i] = ext[i];

    // emit only the requested range
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      if (p.s < sMin - STEP * 0.5 || p.s > sMax + STEP * 0.5) continue;
      const q = pts[Math.min(n - 1, i + 1)];
      const r = pts[Math.max(0, i - 1)];
      let tx = q.x - r.x, tz = q.z - r.z;
      const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
      const nx = -tz, nz = tx;
      // banking from curvature
      const q2 = pts[Math.min(n - 1, i + 2)];
      const r2 = pts[Math.max(0, i - 2)];
      let tx2 = q2.x - r2.x, tz2 = q2.z - r2.z;
      const tl2 = Math.hypot(tx2, tz2) || 1; tx2 /= tl2; tz2 /= tl2;
      const cross = tx * tz2 - tz * tx2;
      const bank = clamp(cross * 14, -0.22, 0.22);
      const seg: Seg = { x: p.x, z: p.z, y: sm2[i], tx, tz, nx, nz, bank, mode: modes[i], road, s: p.s, halfW };
      const idx = this.segs.length;
      this.segs.push(seg);
      const key = `${Math.floor(p.x / this.cell)},${Math.floor(p.z / this.cell)}`;
      let arr = this.grid.get(key);
      if (!arr) { arr = []; this.grid.set(key, arr); }
      arr.push(idx);
    }
  }

  ensureRange(cx: number, cz: number): boolean {
    let changed = false;
    const margin = 1200;
    const step = 800;
    // Main road is parameterized by Z (s ~ z). Extend along player's Z.
    if (cz > this.genMainMax - margin) { this.genMainMax = Math.ceil((cz + margin + 600) / step) * step; changed = true; }
    if (cz < this.genMainMin + margin) { this.genMainMin = Math.floor((cz - margin - 600) / step) * step; changed = true; }
    // Branch road is parameterized by X (s ~ x). Extend along player's X.
    if (cx > this.genBranchMax - margin) { this.genBranchMax = Math.ceil((cx + margin + 600) / step) * step; changed = true; }
    if (cx < this.genBranchMin + margin) { this.genBranchMin = Math.floor((cx - margin - 600) / step) * step; changed = true; }
    if (changed) this.rebuild();
    return changed;
  }

  resetRange() {
    this.genMainMin = -3200; this.genMainMax = 3200;
    this.genBranchMin = -3200; this.genBranchMax = 3200;
    this.rebuild();
  }

  query(x: number, z: number, maxDist = 14): RoadHit | null {
    const out = this.collect(x, z, maxDist, this.scratch);
    let best: RoadHit | null = null;
    for (const h of out) if (!best || h.d2 < best.d2) best = h;
    out.length = 0;
    return best;
  }

  // All nearby road hits (used where tunnels and surface roads overlap so the
  // tunnel bore always wins inside its corridor).
  queryAll(x: number, z: number, maxDist = 26): RoadHit[] {
    return this.collect(x, z, maxDist, []);
  }

  // Shared neighbour-cell scan for query/queryAll: appends every hit within
  // maxDist (laterally inside the road corridor) to out.
  private scratch: RoadHit[] = [];
  private collect(x: number, z: number, maxDist: number, out: RoadHit[]): RoadHit[] {
    const cix = Math.floor(x / this.cell), ciz = Math.floor(z / this.cell);
    const maxD2 = maxDist * maxDist;
    for (let ix = cix - 2; ix <= cix + 2; ix++) for (let iz = ciz - 2; iz <= ciz + 2; iz++) {
      const arr = this.grid.get(`${ix},${iz}`);
      if (!arr) continue;
      for (const i of arr) {
        const s = this.segs[i];
        const dx = x - s.x, dz = z - s.z;
        const along = dx * s.tx + dz * s.tz;
        const lat = dx * s.nx + dz * s.nz;
        const a = Math.abs(along);
        const d2 = lat * lat + (a > STEP ? (a - STEP) * (a - STEP) : 0);
        if (d2 < maxD2 && Math.abs(lat) < s.halfW + 7) {
          out.push({ y: s.y + lat * Math.tan(s.bank), lateral: lat, along, mode: s.mode, bank: s.bank, tx: s.tx, tz: s.tz, nx: s.nx, nz: s.nz, road: s.road, s: s.s, halfW: s.halfW, px: s.x, pz: s.z, d2 });
        }
      }
    }
    return out;
  }

  // Ground height including road carving. Rule: the nearest road deck wins
  // (that is the road the car is actually on), with:
  // - tunnel bore: deck level inside the corridor, so rock can never intrude
  // - skyway deck: deck on the deck, untouched terrain underneath
  // - surface road: terrain blended into the roadbed
  groundHeight(x: number, z: number): { h: number; hit: RoadHit | null } {
    const terr = this.world.rawHeight(x, z);
    const all = this.queryAll(x, z, 32);
    if (!all.length) return { h: terr, hit: null };
    const tun = all.find(h => h.mode === MODE_TUNNEL && Math.abs(h.lateral) <= h.halfW + 3.0 && Math.abs(h.along) <= STEP);
    const hit = tun ?? all.reduce((a, b) => (a.d2 <= b.d2 ? a : b));
    const lat = Math.abs(hit.lateral);
    if (hit.mode === MODE_TUNNEL) {
      if (lat <= hit.halfW + 3.0) return { h: hit.y, hit };
      const blend = smoothstep(hit.halfW + 9, hit.halfW, lat);
      return { h: lerp(terr, hit.y, blend), hit };
    }
    if (hit.mode === MODE_SKYWAY) {
      if (lat <= hit.halfW + 0.6) return { h: hit.y, hit };
      return { h: terr, hit: null };
    }
    const blend = smoothstep(hit.halfW + 9, hit.halfW, lat);
    return { h: lerp(terr, hit.y, blend), hit };
  }

  // Height for the RENDERED terrain mesh (physics uses groundHeight above):
  // - skyway: terrain untouched (the deck is a separate mesh -> real viaduct)
  // - tunnel: rock shell sits above the bore (deck + 8m) so the mountain stays
  //   solid and the tube interior is never intersected
  // - surface road: terrain blended into the roadbed
  meshHeight(x: number, z: number): number {
    const terr = this.world.rawHeight(x, z);
    const all = this.queryAll(x, z, 30);
    if (!all.length) return terr;
    const tun = all.find(h => h.mode === MODE_TUNNEL && Math.abs(h.lateral) <= h.halfW + 3.0 && Math.abs(h.along) <= STEP * 1.5);
    const hit = tun ?? all.reduce((a, b) => (a.d2 <= b.d2 ? a : b));
    const lat = Math.abs(hit.lateral);
    if (hit.mode === MODE_SKYWAY) return terr;
    if (hit.mode === MODE_TUNNEL) {
      // solid rock over the bore + a berm collar beside the portals so a
      // tunnel is never a hole in the mountain
      const shell = hit.y + 8.0;
      if (lat <= hit.halfW + 3.0) return Math.max(terr, shell);
      const t = smoothstep(hit.halfW + 22, hit.halfW + 3.0, lat);
      return Math.max(terr, lerp(terr, shell, t));
    }
    const blend = smoothstep(hit.halfW + 9, hit.halfW, lat);
    return lerp(terr, hit.y, blend);
  }

  surfaceName(hit: RoadHit | null): string {
    if (!hit) return 'OFF-ROAD';
    if (hit.mode === MODE_SKYWAY) return 'SKYWAY';
    if (hit.mode === MODE_TUNNEL) return 'TUNNEL';
    return 'HIGHWAY';
  }

  // ---- Meshes ----
  private deckTex: THREE.Texture | null = null;
  private signTexCache = new Map<string, THREE.Texture>();
  // Materials are cached for the network's lifetime: buildMeshes() runs every
  // ~900ms while driving, so re-creating them each time would churn GPU state.
  private deckMat: THREE.MeshStandardMaterial | null = null;
  private underMat: THREE.MeshStandardMaterial | null = null;
  private railMat: THREE.MeshStandardMaterial | null = null;
  private concMat: THREE.MeshStandardMaterial | null = null;
  private tunnelMat: THREE.MeshStandardMaterial | null = null;
  private lightMat: THREE.MeshStandardMaterial | null = null;
  private signMats = new Map<string, THREE.MeshStandardMaterial>();

  private getDeckMat(): THREE.MeshStandardMaterial {
    return this.deckMat ?? (this.deckMat = new THREE.MeshStandardMaterial({ map: this.getDeckTex(), roughness: 0.92, metalness: 0.02 }));
  }
  private getUnderMat(): THREE.MeshStandardMaterial {
    return this.underMat ?? (this.underMat = new THREE.MeshStandardMaterial({ color: 0x4a4f55, roughness: 0.85 }));
  }
  private getRailMat(): THREE.MeshStandardMaterial {
    return this.railMat ?? (this.railMat = new THREE.MeshStandardMaterial({ color: 0xb9c0c8, roughness: 0.35, metalness: 0.75 }));
  }
  private getConcMat(): THREE.MeshStandardMaterial {
    return this.concMat ?? (this.concMat = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.9 }));
  }
  private getTunnelMat(): THREE.MeshStandardMaterial {
    return this.tunnelMat ?? (this.tunnelMat = new THREE.MeshStandardMaterial({ color: 0x8d9299, roughness: 0.95, side: THREE.DoubleSide }));
  }
  private getLightMat(): THREE.MeshStandardMaterial {
    return this.lightMat ?? (this.lightMat = new THREE.MeshStandardMaterial({ color: 0x221a10, emissive: 0xffd9a0, emissiveIntensity: 3.0, side: THREE.DoubleSide }));
  }
  private getSignMat(text: string, sub: string): THREE.MeshStandardMaterial {
    const key = text + sub;
    let m = this.signMats.get(key);
    if (!m) {
      m = new THREE.MeshStandardMaterial({ map: this.getSignTex(text, sub), side: THREE.DoubleSide });
      this.signMats.set(key, m);
    }
    return m;
  }

  private getDeckTex(): THREE.Texture {
    if (this.deckTex) return this.deckTex;
    const c = document.createElement('canvas'); c.width = 256; c.height = 256;
    const g = c.getContext('2d')!;
    g.fillStyle = '#3a3f46'; g.fillRect(0, 0, 256, 256);
    g.fillStyle = '#33383f'; for (let i = 0; i < 256; i += 64) g.fillRect(0, i, 256, 30);
    // subtle noise speckle
    for (let i = 0; i < 2600; i++) { g.fillStyle = `rgba(${Math.random() > 0.5 ? '255,255,255' : '0,0,0'},0.05)`; g.fillRect(Math.random() * 256, Math.random() * 256, 2, 2); }
    // edge lines
    g.fillStyle = '#e8e8e8'; g.fillRect(10, 0, 5, 256); g.fillRect(241, 0, 5, 256);
    // center dashes (two lanes each side)
    g.fillStyle = '#f5c542';
    g.fillRect(124, 8, 8, 70); g.fillRect(124, 138, 8, 70);
    g.fillStyle = 'rgba(240,240,240,.85)';
    g.fillRect(62, 8, 4, 70); g.fillRect(62, 138, 4, 70); g.fillRect(190, 8, 4, 70); g.fillRect(190, 138, 4, 70);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    tex.colorSpace = THREE.SRGBColorSpace;
    this.deckTex = tex;
    return tex;
  }
  private getSignTex(text: string, sub: string): THREE.Texture {
    const key = text + sub;
    let t = this.signTexCache.get(key);
    if (t) return t;
    const c = document.createElement('canvas'); c.width = 512; c.height = 160;
    const g = c.getContext('2d')!;
    g.fillStyle = '#0b3d91'; g.fillRect(0, 0, 512, 160);
    g.strokeStyle = '#fff'; g.lineWidth = 6; g.strokeRect(6, 6, 500, 148);
    g.fillStyle = '#fff'; g.font = 'bold 64px sans-serif'; g.textAlign = 'center';
    g.fillText(text, 256, 78);
    g.font = 'bold 40px sans-serif'; g.fillText(sub, 256, 130);
    t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    this.signTexCache.set(key, t);
    return t;
  }

  buildMeshes(playerX: number, playerZ: number): THREE.Group {
    const group = new THREE.Group();
    const byRoad = new Map<number, Seg[]>();
    for (const s of this.segs) {
      const dx = s.x - playerX, dz = s.z - playerZ;
      if (dx * dx + dz * dz < 900 * 900) {
        let arr = byRoad.get(s.road);
        if (!arr) { arr = []; byRoad.set(s.road, arr); }
        arr.push(s);
      }
    }

    const deckMat = this.getDeckMat();
    const underMat = this.getUnderMat();
    const railMat = this.getRailMat();
    const concMat = this.getConcMat();
    const tunnelMat = this.getTunnelMat();
    const lightMat = this.getLightMat();

    // Shared buffers per visual type (all roads combined)
    const deckPos: number[] = [], deckUV: number[] = [], deckIdx: number[] = [];
    const underPos: number[] = [], underIdx: number[] = [];
    const railPos: number[] = [], railIdx: number[] = [];
    const tubePos: number[] = [], tubeUV: number[] = [], tubeIdx: number[] = [];
    const lightMats: THREE.Matrix4[] = [];
    let vi = 0, ui = 0, ri = 0, ti = 0;
    const pierMats: THREE.Matrix4[] = [];

    for (const [, near] of byRoad) {
      near.sort((a, b) => a.s - b.s);
      if (near.length < 2) continue;

      for (let i = 0; i < near.length; i++) {
        const s = near[i];
        const prevSeg = i > 0 ? near[i - 1] : null;
        const link = !!prevSeg && prevSeg.road === s.road && Math.abs(prevSeg.s - s.s) < STEP * 1.6;
        // each ribbon buffer only has vertices for its own mode, so a ribbon
        // may only stitch when the previous segment fed the same buffer
        const same = (m: number) => link && !!prevSeg && prevSeg.mode === m;
        const linkUnder = same(MODE_SKYWAY), linkTube = same(MODE_TUNNEL), linkRail = same(MODE_SKYWAY);
        const bankTilt = Math.tan(s.bank);
        const up = new THREE.Vector3(s.nx * bankTilt, 1, s.nz * bankTilt).normalize();
        const lat = new THREE.Vector3(s.nx, 0, s.nz);
        const c = new THREE.Vector3(s.x, s.y, s.z);
        const hw = s.halfW;
        const L = c.clone().addScaledVector(lat, -hw).addScaledVector(up, 0);
        const R = c.clone().addScaledVector(lat, hw).addScaledVector(up, 0);
        deckPos.push(L.x, L.y, L.z, R.x, R.y, R.z);
        deckUV.push(0, s.s / 14, 1, s.s / 14);
        if (link) { deckIdx.push(vi - 2, vi - 1, vi, vi - 1, vi + 1, vi); }
        vi += 2;
        // underside for skyway
        if (s.mode === MODE_SKYWAY) {
          const L2 = L.clone(); L2.y -= 0.7; const R2 = R.clone(); R2.y -= 0.7;
          underPos.push(L2.x, L2.y, L2.z, R2.x, R2.y, R2.z);
          if (linkUnder) { underIdx.push(ui - 2, ui, ui - 1, ui - 1, ui, ui + 1); }
          ui += 2;
          // piers every ~24m
          if (i % 4 === 0) {
            const terr = this.world.rawHeight(s.x, s.z);
            const hgt = Math.max(1, s.y - 0.7 - terr);
            const m = new THREE.Matrix4();
            const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), up);
            m.compose(new THREE.Vector3(s.x, terr + hgt / 2, s.z), q, new THREE.Vector3(2.2, hgt, 3.2));
            pierMats.push(m);
          }
          // guardrails with occasional stunt gaps
          const gap = (Math.floor(s.s / 60) % 9 === 4);
          if (!gap) {
            for (const side of [-1, 1]) {
              const base = c.clone().addScaledVector(lat, side * (hw - 0.15));
              const b0 = base.clone(); const b1 = base.clone(); b1.y += 0.85;
              railPos.push(b0.x, b0.y, b0.z, b1.x, b1.y, b1.z);
              if (linkRail) { railIdx.push(ri - 2, ri - 1, ri, ri - 1, ri + 1, ri); }
              ri += 2;
            }
          }
        }
        // tunnel shell + light strip
        if (s.mode === MODE_TUNNEL) {
          const Rr = 7.2;
          const arc = 7;
          for (let a = 0; a <= arc; a++) {
            const th = (a / arc) * Math.PI; // 0..PI over the top
            const off = new THREE.Vector3(Math.cos(th) * Rr, Math.sin(th) * Rr, 0);
            const p = c.clone().addScaledVector(lat, off.x).addScaledVector(up, off.y);
            tubePos.push(p.x, p.y, p.z);
            tubeUV.push(a / arc, s.s / 10);
          }
          if (linkTube) {
            const prev = ti - (arc + 1);
            for (let a = 0; a < arc; a++) {
              tubeIdx.push(prev + a, prev + a + 1, ti + a, prev + a + 1, ti + a + 1, ti + a);
            }
          }
          ti += arc + 1;
          // ceiling light panels every ~12 m down the bore
          if (i % 2 === 0) {
            for (const side of [-1, 1]) {
              const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(s.tx, 0, s.tz).normalize());
              const pos = c.clone().addScaledVector(lat, side * 1.4).addScaledVector(up, Rr - 0.35);
              lightMats.push(new THREE.Matrix4().compose(pos, q, new THREE.Vector3(1, 1, 1)));
            }
          }
        }
      }
    }

    const mk = (pos: number[], idx: number[], uv: number[] | null, mat: THREE.Material) => {
      if (idx.length === 0) return null;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      if (uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(idx); g.computeVertexNormals();
      const m = new THREE.Mesh(g, mat);
      m.receiveShadow = true; m.castShadow = true;
      return m;
    };
    const deck = mk(deckPos, deckIdx, deckUV, deckMat); if (deck) group.add(deck);
    const under = mk(underPos, underIdx, null, underMat); if (under) group.add(under);
    const rails = mk(railPos, railIdx, null, railMat); if (rails) group.add(rails);
    const tube = mk(tubePos, tubeIdx, tubeUV, tunnelMat); if (tube) group.add(tube);
    if (lightMats.length) {
      const panelGeo = new THREE.PlaneGeometry(0.9, 2.6);
      panelGeo.rotateX(Math.PI / 2); // face down into the bore
      const panels = new THREE.InstancedMesh(panelGeo, lightMat, lightMats.length);
      lightMats.forEach((m, i) => panels.setMatrixAt(i, m));
      panels.frustumCulled = false;
      group.add(panels);
    }

    if (pierMats.length) {
      const pierGeo = new THREE.BoxGeometry(1, 1, 1);
      const piers = new THREE.InstancedMesh(pierGeo, concMat, pierMats.length);
      pierMats.forEach((m, i) => piers.setMatrixAt(i, m));
      piers.castShadow = true; piers.receiveShadow = true;
      group.add(piers);
    }

    // Gantry signs near fork + periodically (dedupe by road+s bucket)
    const seenSigns = new Set<string>();
    for (const s of this.segs) {
      const dx = s.x - playerX, dz = s.z - playerZ;
      if (dx * dx + dz * dz > 900 * 900) continue;
      if (Math.abs(s.s % 480) < STEP * 0.6 && s.mode !== MODE_TUNNEL) {
        const key = `${s.road}:${Math.round(s.s / 480)}`;
        if (seenSigns.has(key)) continue;
        seenSigns.add(key);
        const lat = new THREE.Vector3(s.nx, 0, s.nz);
        const c = new THREE.Vector3(s.x, s.y, s.z);
        const postGeo = new THREE.BoxGeometry(0.4, 6.5, 0.4);
        for (const side of [-1, 1]) {
          const post = new THREE.Mesh(postGeo, railMat);
          post.position.copy(c).addScaledVector(lat, side * (s.halfW + 0.8));
          post.position.y += 3.25;
          group.add(post);
        }
        const beam = new THREE.Mesh(new THREE.BoxGeometry((s.halfW + 0.8) * 2, 0.4, 0.4), railMat);
        beam.position.copy(c); beam.position.y += 6.4;
        beam.lookAt(c.clone().add(new THREE.Vector3(s.tx, 0, s.tz)));
        group.add(beam);
        const label = s.mode === MODE_SKYWAY ? ['SKYWAY', '▲ 85m'] : s.road === 0 ? ['DRIVE HWY', '→ CANYON'] : ['CANYON RD', '↺ SWITCHBACKS'];
        const sign = new THREE.Mesh(new THREE.PlaneGeometry(7, 2.2), this.getSignMat(label[0], label[1]));
        sign.position.copy(c); sign.position.y += 5.1;
        sign.lookAt(c.clone().add(new THREE.Vector3(s.tx, 0, s.tz)));
        group.add(sign);
      }
    }
    return group;
  }
}

// Release the GPU buffers of a group returned by buildMeshes(). Materials and
// textures belong to the RoadNetwork cache (see RoadNetwork.dispose()), so
// only geometries are freed here — safe to call on every rebuild.
export function disposeRoadGroup(group: THREE.Object3D) {
  group.traverse(o => {
    const m = o as THREE.Mesh;
    if (m.isMesh && m.geometry) m.geometry.dispose();
  });
}
