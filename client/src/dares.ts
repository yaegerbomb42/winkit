import { WEAPONS, WP, type ServerMessages } from "@winkit/shared";

type Kill = ServerMessages["kill"];
type Fact = { kind: "hit"; region: number } | { kind: "kill"; kill: Kill; gap: number } | { kind: "crate" | "pickup" | "blast" };
interface Dare { id: string; text: string; goal: number; counts: (f: Fact) => boolean }

export const DARE_XP = 75;
const LONG = 30, CLOSE = 6, QUICK = 10000;
/** With a weapon in hand, not a dog or a bolt from the sky. */
const byHand = (k: Kill): boolean => k.weapon < WEAPONS.length;
const DARES: readonly Dare[] = [
  { id: "head", text: "Get a headshot kill", goal: 1, counts: (f) => f.kind === "kill" && byHand(f.kill) && f.kill.region === 0 },
  { id: "hits", text: "Land 12 hits", goal: 12, counts: (f) => f.kind === "hit" },
  { id: "far", text: `Kill from ${LONG} m or more`, goal: 1, counts: (f) => f.kind === "kill" && byHand(f.kill) && f.kill.distance >= LONG },
  { id: "loot", text: "Pick up 3 things", goal: 3, counts: (f) => f.kind === "pickup" },
  { id: "close", text: `Kill within ${CLOSE} m`, goal: 1, counts: (f) => f.kind === "kill" && byHand(f.kill) && f.kill.distance <= CLOSE },
  { id: "two", text: "Get 2 kills", goal: 2, counts: (f) => f.kind === "kill" },
  { id: "crate", text: "Open a power crate", goal: 1, counts: (f) => f.kind === "crate" },
  { id: "heads", text: "Hit 3 heads", goal: 3, counts: (f) => f.kind === "hit" && f.region === 0 },
  { id: "quick", text: "Kill again within 10 seconds", goal: 1, counts: (f) => f.kind === "kill" && f.gap <= QUICK },
  { id: "blade", text: "Kill with a knife, tomahawk or ninja star", goal: 1, counts: (f) => f.kind === "kill" && (f.kill.weapon === WP.knife || f.kill.weapon === WP.tomahawk || f.kill.weapon === WP.stars) },
  { id: "blast", text: "Live through the next warhead", goal: 1, counts: (f) => f.kind === "blast" },
];

/** One small goal at a time, always within reach. Meeting it pays at once and brings up the next. */
export class Dares {
  static readonly ids: readonly string[] = DARES.map((d) => d.id);
  now: Dare = DARES[0]!; have = 0; done = 0; private lastKill = -Infinity;
  constructor(private random: () => number = Math.random) { this.next(); }
  reset(): void { this.done = 0; this.lastKill = -Infinity; this.next(); }
  set(id: string): void { this.now = DARES.find((d) => d.id === id) ?? this.now; this.have = 0; }
  hit(region: number): number { return this.tell({ kind: "hit", region }); }
  kill(kill: Kill, now: number): number { const gap = now - this.lastKill; this.lastKill = now; return this.tell({ kind: "kill", kill, gap }); }
  crate(): number { return this.tell({ kind: "crate" }); }
  pickup(): number { return this.tell({ kind: "pickup" }); }
  survivedBlast(): number { return this.tell({ kind: "blast" }); }
  private next(): void { const rest = DARES.filter((d) => d !== this.now); this.now = rest[Math.floor(this.random() * rest.length)] ?? DARES[0]!; this.have = 0; }
  /** The XP earned, if that was the last thing missing. */
  private tell(f: Fact): number { if (!this.now.counts(f) || ++this.have < this.now.goal) return 0; this.done++; this.next(); return DARE_XP; }
}
