import { MAX_PLAYERS, STARTING_CLASSES, mulberry } from "@winkit/shared";
import { Bot } from "./bot";
import type { Match } from "./match";
import { Nav } from "./nav";

/*
 * The computer opponents of one match. Works for any host of a Match: call `drive` right before every tick.
 * A public room calls `staff` between matches and `dismiss` whenever a person needs a place.
 */
const NAMES = [
  "Ash", "Birch", "Cinder", "Dune", "Ember", "Flint", "Gale", "Heath", "Iris", "Juniper", "Kestrel", "Lark", "Moss", "Nettle", "Onyx", "Pike", "Quill", "Rook", "Sorrel", "Thorn",
  "Alder", "Badger", "Clover", "Drift", "Elm", "Fern", "Garnet", "Hazel", "Indigo", "Jasper", "Kelp", "Lichen", "Marten", "Newt", "Osprey", "Pebble", "Quartz", "Reed", "Sable", "Tansy",
  "Umber", "Vetch", "Willow", "Yarrow", "Aspen", "Bramble", "Cobalt", "Dapple", "Finch", "Grouse", "Heron", "Ivy", "Jackdaw", "Larch", "Magpie", "Oriole", "Plover", "Rowan", "Slate", "Teal",
];
/** From somebody's first match to a good player. Nobody is perfect. */
/** Rays spent each tick on finding ways for this match. */
const WAY_RAYS = 150;
/** One bot in so many brings a class and calls it in. */
const CLASS_EVERY = 4;
const EASIEST = 0.05, HARDEST = 0.7;

export class Crew {
  private bots: Bot[] = [];
  private rnd: () => number;
  constructor(private m: Match, seed: number, private nav = new Nav(m.phys)) { this.rnd = mulberry(seed); }

  get size() { return this.bots.length; }
  has(id: number) { return this.bots.some((b) => b.id === id); }

  /** Adds one opponent for each id, from gentle to good. */
  fill(ids: readonly number[], company = false) {
    const taken = new Set([...this.m.players.values()].map((p) => p.name)), free = NAMES.map((n) => [this.rnd(), n] as const).sort((a, b) => a[0] - b[0]).map(([, n]) => n).filter((n) => !taken.has(n));
    const added = ids.map((id, i) => {
      const p = this.m.join(id, free[i] ?? `Recruit ${id}`, true, undefined, company); if (id % CLASS_EVERY === 0) p.setup = STARTING_CLASSES[(id / CLASS_EVERY) % STARTING_CLASSES.length]!;
      return new Bot(id, EASIEST + (HARDEST - EASIEST) * ((i + this.rnd()) / ids.length), Math.floor(this.rnd() * 2 ** 32), this.nav, (target) => this.after(target));
    });
    this.bots = [...this.bots, ...added];
  }
  /** Brings people and bots together to `total`. For between matches: nobody leaves or arrives halfway through one. */
  staff(total: number) {
    const { squads } = this.m; if (squads) for (let id = squads.surplus(total); id && this.dismiss(id); id = squads.surplus(total));
    else while (this.m.players.size > total && this.dismiss());
    const free = Array.from({ length: total }, (_, i) => i + 1).filter((id) => !this.m.players.has(id));
    this.fill(free.slice(0, Math.max(0, total - this.m.players.size)));
  }
  /** Company for a warm-up: this many bots, no more and no fewer. */
  warm(bots: number): void {
    while (this.bots.length > bots) this.dismiss();
    const missing = bots - this.bots.length; if (!missing) return;
    const free = Array.from({ length: MAX_PLAYERS }, (_, i) => MAX_PLAYERS - i).filter((id) => !this.m.players.has(id)); this.fill(free.slice(0, missing), true); // From the top: people take the low numbers
  }
  /** Takes one out: this one, or preferring somebody already out of the match. Gives back its id, or 0. */
  dismiss(id = 0): number {
    const b = id ? this.bots.find((x) => x.id === id) : this.bots.find((x) => !this.m.players.get(x.id)?.alive) ?? this.bots[0]; if (!b) return 0;
    this.bots = this.bots.filter((x) => x !== b); this.m.leave(b.id); return b.id;
  }
  /** How many are after this person right now. */
  after(id: number) { return this.bots.filter((b) => b.targeting === id).length; }
  drive() { this.nav.work(WAY_RAYS); for (const b of this.bots) { const c = b.think(this.m); if (c) this.m.command(b.id, c); } }
}
