import type { WebSocket } from "ws";
import { SLOTS, STARTER_FIT, statsOf, validFit, type Fit, type Stats, PART, PARTS } from "../../shared/src/gun.ts";
import { DEEDS, newPack, START_GOODS, type Deed, type Pack, type Piece } from "../../shared/src/items.ts";
import type { GunLife, Me } from "../../shared/src/protocol.ts";
import { newBody, type Body, type Command } from "../../shared/src/sim.ts";

/** What is kept about somebody for good. Nothing here is lost on death except `life`. */
export interface Doc {
  known: string[]; saves: { name: string; fit: Fit }[]; gun: GunLife; cells: string[]; fought: string[]; helped: string[]; works: string[]; longest: number; patterns: number;
  /** The life that is going on, if there is one. */
  life: Life | null;
}
export interface Life { body: number[]; hp: number; pack: Pack; fit: Fit; pieces: Partial<Record<string, Piece>>; since: number; built: number; last: string; away: number; shelter: boolean; warm?: number; wet?: number }
export const newDoc = (serial: string, now: number): Doc => ({ known: SLOTS.map((s) => STARTER_FIT[s]), saves: [], gun: { serial, name: "", made: now, lives: 0, shots: 0, downs: 0, built: 0, cells: 0, fits: 0, notes: [{ at: now, text: "Receiver stamped at Alder Works" }] }, cells: [], fought: [], helped: [], works: [], longest: 0, patterns: 0, life: null });

export interface Past { tick: number; x: number; y: number; z: number; crouch: number; lean: number; yaw: number }
export class Person {
  ws: WebSocket | null = null; body: Body = newBody(0, 0, 0); hp = 100; alive = false; downed = 0; queue: Command[] = []; bank = 0; lastSeq = 0; seen = 0; stats: Stats = statsOf(STARTER_FIT); fit: Fit = { ...STARTER_FIT };
  pack: Pack = newPack(START_GOODS); pieces: Partial<Record<string, Piece>> = {}; since = 0; built = 0; last = ""; away = 0; shelter = false;
  squad = ""; known = new Set<number>(); cells = new Set<string>(); past: Past[] = []; combat = 0; hurtBy = ""; hurtHow = ""; hurtFrom = { x: 0, z: 0 }; left = 0; talk = 40; helping = 0; helpT = 0; fired = 0; dirty = true; wearKey = ""; stepAt = 0; bytes = 0; gone = false; hint = 0; mendT = 0; warm = 100; wet = 0; fire = 0; warmSaid = "";
  constructor(readonly id: number, readonly key: string, public name: string, readonly doc: Doc) {}
  setFit(f: Fit): void { this.fit = { ...f }; this.stats = statsOf(f); const m = Math.round(this.stats.mag), s = this.body; if (s.ammo > m) { s.reserve += s.ammo - m; s.ammo = m; } s.load = 0; s.ads = 0; this.dirty = true; }
  /** Rounds are carried in the hand of the simulation while alive. This puts them in the pack for the length of a change. */
  withPack<T>(fn: () => T): T { this.pack.goods.rounds = this.body.reserve; const r = fn(); this.body.reserve = this.pack.goods.rounds; this.dirty = true; return r; }
  deed(d: Deed): number { const x = this.doc; return d === "scout" ? x.cells.length : d === "fight" ? x.fought.length : d === "build" ? x.works.length : d === "survive" ? Math.floor(x.longest) : d === "squad" ? x.helped.length : x.patterns; }
  /** Parts that what was done so far has taught, new ones only. */
  learnt(): string[] {
    const fresh: string[] = []; for (const d of Object.keys(DEEDS) as Deed[]) { const n = this.deed(d), list = PARTS.filter((p) => p.from === d); DEEDS[d].steps.forEach((at, i) => { const p = list[i]; if (p && n >= at && !this.doc.known.includes(p.id)) { this.doc.known.push(p.id); fresh.push(p.id); } }); }
    for (const id of fresh) this.note(`Learned the ${PART.get(id)!.name}`); if (fresh.length) this.dirty = true; return fresh;
  }
  note(text: string): void { const n = this.doc.gun.notes; n.push({ at: Date.now(), text }); if (n.length > 60) n.splice(4, 1); }
  me(): Me { const x = this.doc; this.pack.goods.rounds = this.body.reserve; return { known: x.known, deeds: Object.fromEntries((Object.keys(DEEDS) as Deed[]).map((d) => [d, this.deed(d)])), saves: x.saves, gun: { ...x.gun, cells: x.cells.length }, fit: this.fit, pack: this.pack, cells: x.cells }; }
  keepLife(body: number[]): void { this.doc.life = this.alive ? { body, hp: this.hp, pack: this.pack, fit: this.fit, pieces: this.pieces, since: this.since, built: this.built, last: this.last, away: this.away, shelter: this.shelter, warm: this.warm, wet: this.wet } : null; }
  takeLife(l: Life): void { this.hp = l.hp; this.pack = l.pack; this.fit = validFit(l.fit) ? l.fit : { ...STARTER_FIT }; this.pieces = l.pieces; this.since = l.since; this.built = l.built; this.last = l.last; this.away = l.away; this.shelter = l.shelter; this.warm = l.warm ?? 100; this.wet = l.wet ?? 0; this.stats = statsOf(this.fit); }
}
