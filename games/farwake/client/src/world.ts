import { FIND, type Find } from "../../shared/src/terrain.ts";
import { BENCHES, BREAKER, GATE, HOIST, WORKSHOP, type Cache0, type Site } from "../../shared/src/alder.ts";
import { box, MAT, newHit, type Solid } from "../../shared/src/collide.ts";
import type { Drop, EventState, Signal, ToPage } from "../../shared/src/protocol.ts";
import { Build, type Part } from "../../shared/src/stitch.ts";
import type { World } from "../../shared/src/world.ts";

export interface Near { kind: "cache" | "drop" | "door" | "hoist" | "breaker" | "pattern" | "bench" | "box" | "cot" | "part" | "help" | "feed" | "signal"; id: number; text: string; part?: Part }
/** This page's copy of what stands and lies in the world. The server's word changes it; nothing else does. */
export class Copy {
  readonly build: Build; readonly drops = new Map<number, Drop>(); readonly spent = new Set<number>(); signal: Signal | null = null; event: EventState = { phase: "quiet", hoist: 0, breaker: 0, until: 0, held: 0, need: 60, pattern: false, power: false, shut: true }; private gate: Solid; private gateIn = true; readonly wear = new Map<string, number>(); private known = new Map<string, Set<number>>(); wearStale = true;
  onPart: (p: Part, fresh: boolean) => void = () => {}; onGone: (id: number, why: "shot" | "fell" | "salvage", at: { x: number; y: number; z: number }) => void = () => {}; onChange: (x: number, y: number, z: number) => void = () => {}; onGate: (shut: boolean) => void = () => {};
  constructor(readonly world: World) { this.build = new Build(world.space); this.gate = world.space.add(box(GATE.x, GATE.y, GATE.z, GATE.w, GATE.h, 0.16, MAT.steel)); }
  private shut(on: boolean): void { if (on === this.gateIn) return; this.gateIn = on; if (on) this.world.space.add(this.gate); else this.world.space.remove(this.gate); this.onGate(on); this.onChange(GATE.x, GATE.y, GATE.z); }
  private add(p: Part, fresh: boolean): void { if (this.build.parts.has(p.id)) this.drop(p.id); this.build.add(p); this.onPart(p, fresh); if (fresh) this.onChange(p.x, p.y, p.z); }
  private drop(id: number): Part | null { return this.build.remove(id); }
  take(m: ToPage): void {
    switch (m.t) {
      case "cell": { const k = `${m.i},${m.j}`, ids = new Set(m.parts.map((p) => p.id)); for (const id of this.known.get(k) ?? []) if (!ids.has(id) && this.build.parts.has(id)) { const p = this.drop(id)!; this.onGone(id, "salvage", p); } this.known.set(k, ids); for (const p of m.parts) this.add(p, false); for (const p of m.parts) this.onChange(p.x, p.y, p.z); for (const d of m.drops) this.drops.set(d.id, d); for (const c of this.world.site.caches) if (Math.floor(c.x / 64) === m.i && Math.floor(c.z / 64) === m.j) this.spent.delete(c.id); for (const s of m.spent) this.spent.add(s); for (const [n, w] of m.wear) this.wear.set(`${m.i * 32 + (n % 32)},${m.j * 32 + Math.floor(n / 32)}`, w); this.wearStale = true; break; }
      case "part": this.known.get(`${Math.floor(m.p.x / 64)},${Math.floor(m.p.z / 64)}`)?.add(m.p.id); this.add(m.p, true); break;
      case "gone": for (const id of m.ids) { const p = this.drop(id); if (p) { this.onGone(id, m.why, m); this.onChange(p.x, p.y, p.z); } } break;
      case "crack": { const p = this.build.parts.get(m.id); if (p) p.hp = m.hp; break; }
      case "door": this.build.swing(m.id, m.open); { const p = this.build.parts.get(m.id); if (p) { this.onGone(m.id, "salvage", p); this.onPart(p, false); this.onChange(p.x, p.y, p.z); } } break;
      case "drop": this.drops.set(m.d.id, m.d); break; case "ungone": this.drops.delete(m.id); break; case "cache": if (m.full) this.spent.delete(m.id); else this.spent.add(m.id); break; case "event": this.event = m.e; this.shut(m.e.shut); break; case "signal": this.signal = m.s; break; case "welcome": this.event = m.event; this.signal = m.signal; this.shut(m.event.shut); this.known.clear(); for (const [id, p] of [...this.build.parts]) { this.drop(id); this.onGone(id, "salvage", p); } this.drops.clear(); this.spent.clear(); break;
    }
  }
  /** What the hand would reach for. Looks at what is close and in front. */
  private hit = newHit();
  /** The place that these feet stand in, away from Alder Reach. */
  around(x: number, z: number, more = 8): { f: Find; site: Site } | null { const e = this.world.finds.live.get(`${Math.floor(x / FIND)},${Math.floor(z / FIND)}`); return e && Math.hypot(e.f.x - x, e.f.z - z) < e.f.r + more ? e : null; }
  reach(x: number, y: number, z: number, dx: number, dy: number, dz: number, down: { id: number; name: string; x: number; y: number; z: number }[]): Near | null {
    let best: Near | null = null, score = 0.55; const eye = y + 1.5, see = (px: number, py: number, pz: number, r: number, n: Near): void => { const ex = px - x, ey = py - eye, ez = pz - z, d = Math.sqrt(ex * ex + ey * ey + ez * ez); if (d > r + 0.4 || Math.abs(py - y - 0.8) > 2.3) return; const s = (ex * dx + ey * dy + ez * dz) / d + (1 - d / r) * 0.35; if (s > score) { score = s; best = n; } };
    for (const q of down) see(q.x, q.y + 0.3, q.z, 2.2, { kind: "help", id: q.id, text: `Help ${q.name} up` });
    const here = this.around(x, z); if (here) for (const q of here.site.props) if (q.model === "workbench") see(q.x, q.y + 0.6, q.z, 2.8, { kind: "bench", id: 0, text: "Work on the gun" }); for (const c of here ? here.site.caches : this.world.site.caches) if (!this.spent.has(c.id) && Math.abs(c.x - x) < 4 && Math.abs(c.z - z) < 4) see(c.x, c.y + 0.3, c.z, 2.9, this.signal?.id === c.id ? { kind: "signal", id: c.id, text: this.signal.phase === "working" ? "The seal is letting go" : "Break the seal on the crate" } : { kind: "cache", id: c.id, text: CACHE_NAMES[c.kind] }); for (const d of this.drops.values()) if (Math.abs(d.x - x) < 4) see(d.x, d.y + 0.2, d.z, 2.9, { kind: "drop", id: d.id, text: d.what === "pattern" ? "Take the pattern" : `Take what ${d.from} dropped` });
    see(HOIST.x, HOIST.y + 1, HOIST.z, 2.8, { kind: "hoist", id: 0, text: this.event.hoist ? "Sluice is open" : "Open the sluice" }); see(BREAKER.x, BREAKER.y + 1.2, BREAKER.z, 2.8, { kind: "breaker", id: 0, text: this.event.breaker ? "Breaker is closed" : "Close the breaker" }); if (this.event.pattern && !this.gateIn) see(WORKSHOP.x + 2, WORKSHOP.y + 1, WORKSHOP.z - 1.5, 4.5, { kind: "pattern", id: 0, text: "Take the pattern" }); BENCHES.forEach((b, i) => { if (i === 0 || !this.gateIn) see(b.x, b.y + 0.9, b.z, 2.9, { kind: "bench", id: i, text: "Work on the gun" }); });
    if (this.world.space.ray(x, eye, z, dx, dy, dz, 3.4, this.hit) && this.hit.solid?.part) { const p = this.build.parts.get(this.hit.solid.part); if (p) { const n: Near = { kind: p.kind === "door" ? "door" : p.kind === "bench" ? "bench" : p.kind === "box" ? "box" : p.kind === "cot" ? "cot" : p.kind === "fire" ? "feed" : "part", id: p.id, part: p, text: p.kind === "door" ? (p.open ? "Shut the door" : "Open the door") : p.kind === "bench" ? "Work on the gun" : p.kind === "box" ? "Open the store" : p.kind === "cot" ? "Rest here" : p.kind === "fire" ? (p.open ? "Put wood on the fire" : "Light it again") : "" }; if (n.kind !== "part" || !best) best = n; } }
    return best;
  }
}
export const CACHE_NAMES: Record<Cache0["kind"], string> = { metal: "Salvage metal", timber: "Take timber", aggregate: "Fill up on aggregate", field: "Take field supplies", parts: "Take fittings" };
