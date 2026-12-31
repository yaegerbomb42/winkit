import { BODY, KINDS, solidsOf, chargesLeft, defaultBuildRules, eyePosition, farFrom, placeOf, siteOf, type BuildRules, type PieceRow, type Place, type Refusal, type SimState, type WorldPhysics } from "@winkit/shared";
import { aimAt } from "./aim";
import { nextCharge } from "./build-bar";
import { placeIn, type Built } from "./built";

/** The least time between two pieces while the button is held, and how long an answer may take, in milliseconds. */
const PACE = 110, PATIENCE = 1500;

export interface BuildTalk { ask(p: Place): void; /** Tells the builder why nothing was built. */ refused(why: Refusal): void }
export interface BuildFrame { now: number; tick: number; sim: SimState; yaw: number; pitch: number; /** The trigger is down. */ press: boolean }
/** Where the piece in hand would go, and why it would not. `asked`: the server has yet to answer. */
export interface Ghost { place: Place; why: Refusal | null; asked: boolean }

const keyOf = (p: Place): string => `${p.kind},${p.i},${p.j},${p.turn},${p.h}`;

/** The piece in hand: where it would go, what it costs, and asking for it. The server has the last word on all of it. */
export class BuildMode {
  kind = 0; ghost: Ghost | null = null; rules: BuildRules = defaultBuildRules();
  private extra = 0; private full = 0; private asked = new Map<string, number>(); private last = 0; private pressed = false;
  constructor(private readonly phys: WorldPhysics, private readonly built: Built, private readonly talk: BuildTalk) {}

  welcome(rules: BuildRules, full: number): void { this.rules = rules; this.reset(); this.full = full; }
  /** A new body has all its charges. */
  reset(): void { this.full = 0; this.asked.clear(); this.stop(); }
  /** Nothing in hand. */
  stop(): void { this.ghost = null; this.pressed = false; }

  pick(kind: number): void { if (!Number.isInteger(kind) || kind < 0 || kind >= KINDS) return; this.kind = kind; this.extra = 0; }
  step(by: 1 | -1): void { this.pick((this.kind + by + KINDS) % KINDS); }
  turn(): void { this.extra = (this.extra + 1) % 4; }

  charges(full: number): void { this.full = full; }
  /** Charges to spend, less those asked for just now. */
  left(tick: number): number { return Math.max(0, chargesLeft(this.full, tick, this.rules) - this.asked.size); }
  /** How far the next one is, 0 to 1. */ nextCharge(tick: number): number { return nextCharge(this.full, tick, this.rules); }
  arrived(row: PieceRow): void { const p = placeIn(row); if (p) this.asked.delete(keyOf(p)); }
  /** Answers come in the order of the questions. */
  refused(why: Refusal): void { const first = this.asked.keys().next().value; if (first !== undefined) this.asked.delete(first); this.talk.refused(why); }

  update(f: BuildFrame): void {
    for (const [k, at] of this.asked) if (f.now - at > PATIENCE) this.asked.delete(k);
    const fresh = f.press && !this.pressed; this.pressed = f.press; this.ghost = this.look(f); const g = this.ghost;
    if (!f.press || !g || g.asked) return;
    if (g.why) { if (fresh) this.talk.refused(g.why); return; }
    if (!fresh && f.now - this.last < PACE) return;
    this.last = f.now; this.asked.set(keyOf(g.place), f.now); this.ghost = { ...g, asked: true }; this.talk.ask(g.place);
  }
  /** The first place that will do, or else what is wrong with the one that was meant. */
  private look(f: BuildFrame): Ghost | null {
    const eye = eyePosition(f.sim); let meant: Ghost | null = null;
    for (const a of aimAt(this.kind, eye, f.sim.y, f.yaw, f.pitch, this.extra)) { const p = placeOf(a); if (!p) continue; const g = this.judge(p, f, eye); if (!g.why) return g; meant ??= g; }
    return meant;
  }
  private judge(p: Place, f: BuildFrame, eye: { x: number; y: number; z: number }): Ghost {
    const site = siteOf(this.phys, this.built.structure, p); if (typeof site === "string") return { place: p, why: site, asked: false };
    const { place } = site, s = f.sim; if (this.asked.has(keyOf(place))) return { place, why: null, asked: true };
    const why: Refusal | null = farFrom(eye, place) > this.rules.reach ? "reach" : this.phys.inBody(solidsOf(place), s.x, s.y, s.z, BODY.standHeight * s.size, BODY.radius * s.size) ? "person" : this.left(f.tick) < 1 ? "charges" : null;
    return { place, why, asked: false };
  }
}
