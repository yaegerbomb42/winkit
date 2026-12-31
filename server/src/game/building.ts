import {
  BODY, MODE, Structure, VEHICLES, RIG, SENTRY, boxesOf, middleOf, nearestOn, placeOf, siteOf, solidOf, spendCharges, eyePosition, farFrom, aloft,
  type BuildRules, type Phase, type PieceRow, type Place, type Refusal, type ServerMessages, type WorldPhysics,
} from "@winkit/shared";
import type { Player } from "./player";

/** What building needs from the match it happens in. */
export interface BuildHost {
  readonly tickNo: number; readonly phase: Phase; readonly phys: WorldPhysics; readonly players: ReadonlyMap<number, Player>;
  readonly sink: { send<K extends keyof ServerMessages>(to: number | null, type: K, msg: ServerMessages[K]): void };
  /** Vehicles nobody drives, and crates on their way down or waiting. */
  readonly streaks: { readonly parked: readonly { kind: number; x: number; y: number; z: number }[]; readonly rigs: { readonly list: readonly { kind: number; x: number; y: number; z: number }[] } }; readonly crates: { readonly list: readonly { x: number; y: number; z: number }[] };
  /** Pieces went: whatever lay on them, stuck in them or stood on them has nothing to hold on to near these places. */
  loosened(places: readonly { x: number; y: number; z: number }[]): void;
}
interface Built { by: number; health: number; place: Place }

/** Further from the middle of a piece than this, in metres, nothing can touch it. */
const NEAR = 4;
/** How much room something small on the ground takes: its height and radius. */
const THING = { height: 0.6, radius: 0.3 };
/** Below these shares of its health a piece looks cracked, and nearly gone. */
const CRACKED = 2 / 3, FAILING = 1 / 3;
/** Metres by which the line to a piece may miss it through rounding. */
const SLACK = 0.05;

/** What people put up in one match: who may build what where, what it can take, and what comes down with it. */
export class Building {
  private readonly structure = new Structure();
  /** In the order they were put up. */
  private readonly built = new Map<number, Built>();
  private nextId = 1;
  constructor(private readonly m: BuildHost, readonly rules: BuildRules) {}

  /** Everything that stands, for somebody who just arrived. */
  rows(): PieceRow[] { return [...this.built].map(([id, b]) => this.row(id, b)); }
  count(by: number): number { return this.of(by).length; }
  /** Somebody left. What they built stays, but whoever gets their number next did not build it. */
  disown(by: number): void { for (const id of this.of(by)) this.built.set(id, { ...this.built.get(id)!, by: 0 }); }
  clear(): void {
    const ids = [...this.built.keys()]; this.built.clear(); this.structure.clear(); this.m.phys.clearPieces(); if (ids.length) this.m.sink.send(null, "gone", ids);
  }

  /** Somebody asks for a piece. They hear why when they do not get it; what makes no sense gets no answer. */
  ask(id: number, msg: unknown): void {
    const p = this.m.players.get(id), asked = placeOf(msg); if (!p || !asked) return;
    const why = this.build(p, asked); if (why) this.m.sink.send(id, "refused", { why });
  }
  private build(p: Player, asked: Place): Refusal | null {
    if (!this.free(p)) return "now"; if (!this.reaches(p, asked)) return "reach";
    const full = spendCharges(p.builtFull, this.m.tickNo, 1, this.rules), own = this.of(p.id); if (full === null) return "charges";
    if (this.built.size >= this.rules.perMatch && !own.length) return "full";
    const site = siteOf(this.m.phys, this.structure, asked); if (typeof site === "string") return site;
    const { place, grounded } = site, boxes = boxesOf(place); if (!this.reaches(p, place)) return "reach";
    const blocked = this.blocked(place, boxes); if (blocked) return blocked;
    const id = this.nextId++, b = { by: p.id, health: this.rules.health, place };
    this.built.set(id, b); this.structure.put(id, place, grounded); this.m.phys.putPiece(id, boxes); this.m.sink.send(null, "piece", this.row(id, b));
    p.builtFull = full; this.m.sink.send(p.id, "charges", { full });
    if (own.length >= this.rules.perPlayer || this.built.size > this.rules.perMatch) this.take([own[0]!]);
    return null;
  }
  private free(p: Player): boolean { return p.alive && !p.sim.ride && p.sim.droneT <= 0 && !aloft(p.sim) && p.sim.mode !== MODE.seat && (this.m.phase === "live" || this.m.phase === "waiting"); }
  private reaches(p: Player, place: Place): boolean { return farFrom(eyePosition(p.sim), place) <= this.rules.reach; }
  /** Somebody, a vehicle, a place where people start or something to pick up is in the way. */
  private blocked(place: Place, boxes: ReturnType<typeof boxesOf>): Refusal | null {
    const at = middleOf(place), phys = this.m.phys, hits = (q: { x: number; y: number; z: number }, height: number, radius: number): boolean => Math.hypot(q.x - at.x, q.z - at.z) < NEAR && phys.inBody(boxes, q.x, q.y, q.z, height, radius);
    for (const { alive, sim: s } of this.m.players.values()) { const v = VEHICLES[s.ride]; if (alive && hits(s, v?.height ?? BODY.standHeight * s.size, v?.radius ?? BODY.radius * s.size)) return "person"; }
    for (const q of this.m.streaks.parked) if (hits(q, VEHICLES[q.kind]!.height, VEHICLES[q.kind]!.radius)) return "person";
    for (const q of this.m.streaks.rigs.list) if (q.kind === RIG.sentry && hits(q, SENTRY.height, SENTRY.radius)) return "person";
    if (phys.map.spawns.some((q) => hits(q, BODY.standHeight, BODY.radius))) return "map";
    /** Even a floor would hide what lies here. */
    const buries = (q: { x: number; y: number; z: number }): boolean => Math.hypot(q.x - at.x, q.z - at.z) < NEAR && boxes.some((b) => phys.inBody([b], q.x, q.y - THING.height / 2, q.z, THING.height, THING.radius));
    return phys.map.items.some(buries) || this.m.crates.list.some(buries) ? "item" : null;
  }

  /** Harm to pieces, by their numbers. All of it lands at once, and what comes down goes in one message. */
  hurt(blows: readonly (readonly [id: number, amount: number])[]): void {
    const broken: number[] = [];
    for (const [id, amount] of blows) {
      const was = this.built.get(id); if (!was) continue; const now = { ...was, health: was.health - amount }; this.built.set(id, now);
      if (now.health <= 0) broken.push(id); else if (this.crack(now) !== this.crack(was)) this.m.sink.send(null, "crack", [id, this.crack(now)]);
    }
    if (broken.length) this.take(broken);
  }
  /** An explosion: less the farther a piece is, and nothing for what stands behind something else. */
  blast(x: number, y: number, z: number, radius: number, damage: number): void {
    const blows: [number, number][] = [];
    for (const [id, { place }] of this.built) {
      const at = middleOf(place); if (Math.hypot(at.x - x, at.z - z) > radius + NEAR || Math.abs(place.h / 100 - y) > radius + NEAR) continue;
      const near = boxesOf(place).map((b) => nearestOn(solidOf(b), x, y, z)).map((q) => ({ ...q, d: Math.hypot(q.x - x, q.y - y, q.z - z) })).sort((a, b) => a.d - b.d)[0]!;
      if (near.d < radius && this.open(id, x, y, z, near)) blows.push([id, damage * (1 - near.d / radius)]);
    }
    if (blows.length) this.hurt(blows);
  }
  private open(id: number, x: number, y: number, z: number, to: { x: number; y: number; z: number; d: number }): boolean {
    if (to.d < SLACK) return true; const h = this.m.phys.castShot(x, y, z, (to.x - x) / to.d, (to.y - y) / to.d, (to.z - z) / to.d, to.d + SLACK); return !h || h.piece === id || h.distance >= to.d - SLACK;
  }

  private take(ids: readonly number[]): void {
    const gone = this.structure.remove(ids), places = gone.map((id) => { const { place } = this.built.get(id)!; return { ...middleOf(place), y: place.h / 100 }; });
    for (const id of gone) { this.built.delete(id); this.m.phys.removePiece(id); }
    this.m.sink.send(null, "gone", gone); this.m.loosened(places);
  }
  private of(by: number): number[] { return [...this.built].flatMap(([id, b]) => (b.by === by ? [id] : [])); }
  private crack(b: Built): number { const left = b.health / this.rules.health; return left < FAILING ? 2 : left < CRACKED ? 1 : 0; }
  private row(id: number, b: Built): PieceRow { const { kind, i, j, turn, h } = b.place; return [id, kind, i, j, turn, h, this.crack(b)]; }
}
