// DRIVE multiplayer — WonderMP ghost racing.
// Shared /mp room core on the VPS (assets/wonder-mp.js at repo root).
// Host shares world seed; everyone drives the same procedural world and
// sees translucent ghost cars. Offline/VPS-down: WonderMP resolves local
// and single-player is untouched.
import * as THREE from 'three';

export interface GhostState {
  x: number; y: number; z: number;
  yaw: number; pitch: number; roll: number;
  speed: number; seed: string;
}

interface MpClient {
  online: boolean; code: string | null;
  send(event: string, data: unknown): boolean;
  inviteUrl(): string; leave(): void;
}

declare global {
  interface Window { WonderMP?: { join(opts: Record<string, unknown>): Promise<MpClient> } }
}

const COLORS = [0x4db2ff, 0xff4dd2, 0x7dff4d, 0xffd24d, 0xb24dff, 0x4dffd2];

interface Ghost {
  group: THREE.Group;
  target: GhostState;
  name: string;
  seen: number;
}

export class DriveMp {
  client: MpClient | null = null;
  ghosts = new Map<string, Ghost>();
  private group = new THREE.Group();
  private lastSend = 0;
  onSeed: ((seed: string) => void) | null = null;
  onStatus: ((text: string) => void) | null = null;
  private seed = '';

  constructor(private sceneRoot: THREE.Group) {
    this.sceneRoot.add(this.group);
  }

  get online() { return !!this.client?.online; }
  get code() { return this.client?.code ?? null; }

  async join(seed: string, code?: string): Promise<boolean> {
    this.seed = seed;
    if (!window.WonderMP) { this.onStatus?.('MP unavailable (offline)'); return false; }
    try {
      this.client = await window.WonderMP.join({
        game: 'drive',
        name: localStorage.getItem('wondermp_name') || 'Driver',
        maxPlayers: 8,
        ...(code ? { code } : {}),
        onRoom: (room: { code?: string; players?: { id: string; name: string }[] }) => {
          const n = room.players?.length ?? 1;
          this.onStatus?.(this.online
            ? `ROOM ${room.code} · ${n} driver${n === 1 ? '' : 's'} — share the link`
            : 'Solo (offline)');
          // prune ghosts who left
          const ids = new Set((room.players ?? []).map(p => p.id));
          for (const [id, g] of this.ghosts) if (!ids.has(id)) { this.group.remove(g.group); this.ghosts.delete(id); }
        },
        onMsg: ({ event, data, from, fromName }: { event: string; data: GhostState; from: string; fromName?: string }) => {
          if (event !== 'ghost' || !data) return;
          if (data.seed && data.seed !== this.seed) this.onSeed?.(data.seed);
          this.upsertGhost(from, fromName || 'Driver', data);
        },
        onStatus: () => {},
      });
    } catch {
      this.onStatus?.('MP unavailable (offline)');
      return false;
    }
    if (this.online) {
      const url = new URL(location.href);
      if (this.code) { url.searchParams.set('room', this.code); history.replaceState(null, '', url); }
    }
    return this.online;
  }

  inviteUrl(): string {
    return this.client?.inviteUrl() ?? location.href;
  }

  setSeed(seed: string) { this.seed = seed; }

  /** Call each frame while driving; throttled to ~12 Hz. */
  tick(now: number, s: GhostState) {
    this.seed = s.seed;
    if (this.online && now - this.lastSend > 80) {
      this.lastSend = now;
      this.client!.send('ghost', s);
    }
    // interpolate ghosts toward last reported state, fade stale ones
    for (const [id, g] of this.ghosts) {
      if (now - g.seen > 6000) { this.group.remove(g.group); this.ghosts.delete(id); continue; }
      const p = g.group.position, t = g.target;
      p.x += (t.x - p.x) * 0.25; p.y += (t.y - p.y) * 0.25; p.z += (t.z - p.z) * 0.25;
      g.group.rotation.set(t.pitch, t.yaw, t.roll, 'YXZ');
    }
  }

  private upsertGhost(id: string, name: string, s: GhostState) {
    let g = this.ghosts.get(id);
    if (!g) {
      const color = COLORS[this.ghosts.size % COLORS.length];
      const group = new THREE.Group();
      const mat = new THREE.MeshStandardMaterial({
        color, transparent: true, opacity: 0.45, roughness: 0.4, metalness: 0.2, depthWrite: false,
      });
      const body = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.55, 4.4), mat);
      body.position.y = 0.55;
      const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.5, 2.0), mat);
      cabin.position.set(0, 1.05, -0.2);
      group.add(body, cabin);
      group.position.set(s.x, s.y, s.z);
      this.group.add(group);
      g = { group, target: s, name, seen: performance.now() };
      this.ghosts.set(id, g);
    }
    g.target = s;
    g.seen = performance.now();
  }
}
