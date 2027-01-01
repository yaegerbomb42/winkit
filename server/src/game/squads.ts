import { TEAM, TICK_RATE, type Wish } from "@winkit/shared";
import type { Player } from "./player";

/** Friends who said how many they are, and until when their places are kept. */
interface Party { team: number; size: number; until: number }
/** A private match begins with two teams to choose from. */
const FIRST_TWO = [1, 2] as const;

/** Who is on whose side in a teams match. Works on the match's own list of players; the number each one carries is all there is to know. */
export class Squads {
  private parties = new Map<string, Party>();
  constructor(private readonly players: ReadonlyMap<number, Player>, private readonly isPrivate: boolean) {}

  members(team: number): Player[] { return [...this.players.values()].filter((p) => p.team === team); }
  private people(team: number): Player[] { return this.members(team).filter((p) => !p.bot); }
  private get teams(): number[] { return [...new Set([...this.players.values()].map((p) => p.team))].filter((t) => t > 0).sort((a, b) => a - b); }
  private unused(): number { const used = new Set([...this.teams, ...[...this.parties.values()].map((q) => q.team)]); let n = 1; while (used.has(n)) n++; return n; }

  /** Finds a side for somebody who just came. A bot fills up; a person goes to their friends, then to whoever has room for them. */
  place(p: Player, wish: Wish, t: number): void {
    this.forgetLate(t);
    p.party = wish.party; p.fill = wish.fill; p.team = p.bot ? this.opening() : this.isPrivate && !wish.party ? this.smaller() : this.home(p, wish, t);
    if (!p.bot && wish.size > 1 && !this.parties.has(wish.party)) this.parties.set(wish.party, { team: p.team, size: wish.size, until: t + TEAM.hold * TICK_RATE });
  }
  private home(p: Player, wish: Wish, t: number): number {
    const kept = wish.party ? this.parties.get(wish.party)?.team ?? [...this.players.values()].find((q) => q !== p && q.party === wish.party)?.team ?? 0 : 0;
    if (kept && this.people(kept).length < TEAM.most) return kept;
    if (!wish.fill) return this.unused();
    const open = this.teams.map((n) => ({ n, all: this.people(n) })).filter(({ n, all }) => all.length > 0 && all.every((q) => q.fill) && all.length + this.onTheWay(n, t) + wish.size <= TEAM.most);
    return open.sort((a, b) => b.all.length - a.all.length || a.n - b.n)[0]?.n ?? this.unused(); // The fullest first, so that few are left with a gap
  }
  /** Places in a team that friends have asked for and not taken yet. */
  private onTheWay(team: number, t: number): number { let n = 0; for (const [code, q] of this.parties) if (q.team === team && t < q.until) n += Math.max(0, q.size - this.here(code)); return n; }
  private here(code: string): number { return [...this.players.values()].filter((p) => p.party === code).length; }
  private forgetLate(t: number): void { for (const [code, q] of this.parties) if (t >= q.until || this.here(code) >= q.size) this.parties.delete(code); }
  /** Whether friends of somebody here are still expected. */
  awaiting(t: number): boolean { this.forgetLate(t); return this.parties.size > 0; }

  private smaller(): number { const [a, b] = FIRST_TWO, n = (t: number): number => this.members(t).length; const pick = n(b) < n(a) ? b : a; return n(pick) < TEAM.most ? pick : this.unused(); }
  /** Over to another team, as far as it has room. A number nobody has yet starts a new one. */
  move(p: Player, team: unknown): boolean {
    if (!Number.isInteger(team) || (team as number) < 1 || (team as number) > Math.max(FIRST_TWO.length, this.teams.length + 1) || team === p.team || this.members(team as number).length >= TEAM.most) return false;
    p.team = team as number; return true;
  }

  // ---- Bots

  /** Where the next bot is wanted: beside people who asked for company, then in a team of bots that is not full. */
  private opening(): number {
    const short = this.teams.filter((n) => this.members(n).length < TEAM.most), wanted = short.find((n) => { const all = this.people(n); return all.length > 0 && all.every((q) => q.fill); });
    return wanted ?? short.find((n) => !this.people(n).length) ?? this.unused();
  }
  /** A bot that has to go for there to be at most `total` in the match and four in each team, or 0. */
  surplus(total: number): number {
    const bots = (n: number): Player[] => this.members(n).filter((p) => p.bot), full = this.teams.find((n) => this.members(n).length > TEAM.most && bots(n).length); if (full) return bots(full)[0]!.id;
    if (this.players.size <= total) return 0;
    const sizes = this.teams.map((n) => ({ bots: bots(n), people: this.people(n).length })).filter((q) => q.bots.length).sort((a, b) => a.people - b.people || a.bots.length - b.bots.length); return sizes[0]?.bots[0]?.id ?? 0;
  }
  /** Between two public matches: small teams that would take company join up. */
  merge(): void {
    if (this.isPrivate) return;
    for (const n of [...this.teams].sort((a, b) => this.people(a).length - this.people(b).length)) {
      const mine = this.people(n); if (!mine.length || !mine.every((p) => p.fill)) continue;
      const other = this.teams.filter((o) => o !== n).map((o) => ({ o, all: this.people(o) })).filter(({ all }) => all.length > 0 && all.every((p) => p.fill) && all.length + mine.length <= TEAM.most).sort((a, b) => b.all.length - a.all.length)[0];
      if (other) for (const p of mine) p.team = other.o;
    }
  }
}
