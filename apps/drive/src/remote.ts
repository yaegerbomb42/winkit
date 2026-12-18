// Remote player cars: lightweight car meshes + floating name tags, driven by
// interpolated WonderMP snapshots (see mp.ts for the wire format).
import * as THREE from 'three';
import { CarMesh } from './car';
import { CarState, InterpSample, interpolateSamples } from './mp';

const PALETTE = [0x2ea8ff, 0x37d67a, 0xffb02e, 0xd36bff, 0xff5a2e, 0x4db2ff, 0xff7ab0, 0x9fe870];

/** Remote cars vanish after this long without a snapshot (~75 missed at 15 Hz). */
export const REMOTE_STALE_MS = 5000;

export function carColor(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
  return PALETTE[(h >>> 0) % PALETTE.length];
}

function tagTexture(name: string, color: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 128;
  const g = c.getContext('2d')!;
  const col = '#' + color.toString(16).padStart(6, '0');
  g.clearRect(0, 0, 512, 128);
  const w = Math.min(480, 120 + name.length * 26);
  const x = (512 - w) / 2;
  g.fillStyle = 'rgba(8,12,20,.78)';
  g.beginPath();
  const r = 34, y = 18, h = 92;
  g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r);
  g.lineTo(x + w, y + h - r); g.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  g.lineTo(x + r, y + h); g.quadraticCurveTo(x, y + h, x, y + h - r);
  g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y); g.closePath(); g.fill();
  g.strokeStyle = col; g.lineWidth = 5; g.stroke();
  g.fillStyle = col;
  g.beginPath(); g.arc(x + 40, y + h / 2, 13, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#f2f6fb';
  g.font = '600 46px system-ui,-apple-system,Segoe UI,Roboto,sans-serif';
  g.textAlign = 'left'; g.textBaseline = 'middle';
  g.fillText(name, x + 64, y + h / 2 + 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class RemoteCar {
  id: string;
  name: string;
  car: CarMesh;
  tag: THREE.Sprite;
  samples: InterpSample[] = [];
  latest: CarState | null = null;
  lastSeen = 0;
  private lastNow = 0;

  constructor(id: string, name: string) {
    this.id = id;
    this.name = name;
    const color = carColor(id);
    this.car = new CarMesh({ simple: true, color });
    this.tag = new THREE.Sprite(new THREE.SpriteMaterial({ map: tagTexture(name, color), transparent: true, depthWrite: false }));
    this.tag.scale.set(5.2, 1.3, 1);
    this.tag.position.set(0, 2.45, 0);
    this.car.group.add(this.tag);
  }

  ingest(state: CarState, now: number) {
    this.samples.push({ at: now, s: state });
    if (this.samples.length > 48) this.samples.shift();
    this.latest = state;
    this.lastSeen = now;
  }

  update(now: number) {
    const dt = Math.min(0.1, Math.max(0, (now - this.lastNow) / 1000));
    this.lastNow = now;
    const s = interpolateSamples(this.samples, now);
    if (!s) { this.car.group.visible = false; return; }
    this.car.group.visible = true;
    this.car.group.position.set(s.x, s.y - 0.34, s.z);
    this.car.group.rotation.set(s.p, s.yaw, s.r, 'YXZ');
    const spin = ((s.v / 3.6) / 0.34) * dt;
    for (const w of this.car.wheelSpin) w.rotation.x += spin;
    // brake lights follow deceleration proxy (speed below 5 km/h)
    this.car.brakeMat.emissiveIntensity = s.v < 5 ? 2.2 : 0.5;
  }

  dispose() {
    this.car.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (mat) for (const x of Array.isArray(mat) ? mat : [mat]) x.dispose();
    });
    this.tag.material.map?.dispose();
    this.tag.material.dispose();
  }
}

export class RemoteFleet {
  group = new THREE.Group();
  private cars = new Map<string, RemoteCar>();

  ingest(id: string, name: string, state: CarState, now: number) {
    let c = this.cars.get(id);
    if (!c) {
      c = new RemoteCar(id, name);
      this.cars.set(id, c);
      this.group.add(c.car.group);
    }
    c.ingest(state, now);
  }

  update(now: number) {
    for (const [id, c] of this.cars) {
      // A player who disconnected keeps a room slot for reconnect, but their
      // car would otherwise freeze on the track forever: drop stale senders.
      if (now - c.lastSeen > REMOTE_STALE_MS) { this.remove(id); continue; }
      c.update(now);
    }
  }

  remove(id: string) {
    const c = this.cars.get(id);
    if (!c) return;
    this.group.remove(c.car.group);
    c.dispose();
    this.cars.delete(id);
  }

  clear() {
    for (const id of [...this.cars.keys()]) this.remove(id);
  }

  latest(): { id: string; name: string; state: CarState }[] {
    const out: { id: string; name: string; state: CarState }[] = [];
    for (const c of this.cars.values()) if (c.latest) out.push({ id: c.id, name: c.name, state: c.latest });
    return out;
  }
}
