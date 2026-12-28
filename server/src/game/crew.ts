import { mulberry } from "@winkit/shared";
import { Bot } from "./bot";
import type { Match } from "./match";
import { Nav } from "./nav";

/*
 * The computer opponents of one match. Works for any host of a Match: call `drive` right before every tick.
 * An online room can `fill` the empty places and `dismiss` one whenever a person needs its place.
 */
const NAMES = ["Ash", "Birch", "Cinder", "Dune", "Ember", "Flint", "Gale", "Heath", "Iris", "Juniper", "Kestrel", "Lark", "Moss", "Nettle", "Onyx", "Pike", "Quill", "Rook", "Sorrel", "Thorn"];
/** From somebody's first match to a good player. Nobody is perfect. */
const EASIEST = 0.05, HARDEST = 0.7;

export class Crew {
  private bots: Bot[] = [];
  private rnd: () => number;
  constructor(private m: Match, seed: number, private nav = new Nav(m.phys)) { this.rnd = mulberry(seed); }

  get size() { return this.bots.length; }
  has(id: number) { return this.bots.some((b) => b.id === id); }

  /** Adds one opponent for each id, from gentle to good. */
  fill(ids: readonly number[]) {
    const taken = new Set([...this.m.players.values()].map((p) => p.name)), free = NAMES.map((n) => [this.rnd(), n] as const).sort((a, b) => a[0] - b[0]).map(([, n]) => n).filter((n) => !taken.has(n));
    const added = ids.map((id, i) => {
      this.m.join(id, free[i] ?? `Recruit ${id}`);
      return new Bot(id, EASIEST + (HARDEST - EASIEST) * ((i + 1) / ids.length), Math.floor(this.rnd() * 2 ** 32), this.nav, (target) => this.after(target));
    });
    this.bots = [...this.bots, ...added];
  }
  /** Takes one out, preferring somebody already out of the match. Gives back its id, or 0. */
  dismiss(): number {
    const b = this.bots.find((x) => !this.m.players.get(x.id)?.alive) ?? this.bots[0]; if (!b) return 0;
    this.bots = this.bots.filter((x) => x !== b); this.m.leave(b.id); return b.id;
  }
  /** How many are after this person right now. */
  after(id: number) { return this.bots.filter((b) => b.targeting === id).length; }
  drive() { for (const b of this.bots) { const c = b.think(this.m); if (c) this.m.command(b.id, c); } }
  agree() { for (const b of this.bots) this.m.vote(b.id, true); }
}
