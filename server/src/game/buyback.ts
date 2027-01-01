import { BUYBACK, NO_POWER, TICK_RATE, aloft, buyState, kitPrice, kitsEnd, type Crate, type Phase, type Purse, type ServerMessages, type Zone } from "@winkit/shared";
import type { Crates } from "./crates";
import type { Player } from "./player";
import type { Squads } from "./squads";

/** What this needs from the match it belongs to. */
export interface BuyHost {
  readonly tickNo: number; readonly phase: Phase; readonly zone: Zone | null; readonly players: ReadonlyMap<number, Player>; readonly crates: Crates; readonly squads: Squads | null;
  readonly sink: { send<K extends keyof ServerMessages>(to: number | null, type: K, msg: ServerMessages[K]): void };
  /** Puts somebody who is out back into the match, in the air over this place. */
  bringBack(p: Player, at: { x: number; y: number; z: number }, seat: number): void;
}
interface Account { cash: number; bought: number; /** Their kit under way, or 0, and what it cost. */ kit: number; paid: number; told: string }
/** Ticks between two looks at what bots should do and at kits that are gone. */
const LOOK = TICK_RATE, NEVER = 2 ** 31 - 1;

/** The money of each team, and the respawn kits it buys. The server decides everything here. */
export class Buyback {
  private accounts = new Map<number, Account>();
  constructor(private readonly m: BuyHost) {}

  /** A match begins: every purse is empty. */
  begin(): void { this.reset(); if (this.m.squads) for (const p of this.m.players.values()) this.tell(p.team); }
  reset(): void { this.accounts = new Map(); }
  private of(team: number): Account { let a = this.accounts.get(team); if (!a) this.accounts.set(team, (a = { cash: 0, bought: 0, kit: 0, paid: 0, told: "" })); return a; }
  private get on(): boolean { return !!this.m.squads && this.m.phase === "live"; }

  earn(p: Player, amount: number): void { if (!this.on || !p.team) return; const a = this.of(p.team); a.cash = Math.min(BUYBACK.most, a.cash + amount); this.tell(p.team); }
  purse(team: number): Purse { const a = this.of(team), z = this.m.zone; return { cash: a.cash, price: kitPrice(a.bought), sent: a.kit > 0, until: z ? z.start + kitsEnd(z) * TICK_RATE : NEVER }; }
  /** Those of a team who are out of a match they were in. */
  private down(team: number): Player[] { return this.m.squads!.members(team).filter((p) => !p.alive && !p.late && p.connected); }

  /** Somebody asks for a kit near them. The money goes now, and comes back if the fallout takes the kit first. */
  callIn(id: number): boolean {
    const p = this.m.players.get(id); if (!p || !this.on) return false;
    const no = this.refusal(p), at = no ? null : this.m.crates.near(p.sim);
    if (!at) { this.m.sink.send(id, "notice", { text: no || "No open ground near you that is clear of the fallout" }); return false; }
    const a = this.of(p.team); a.paid = kitPrice(a.bought); a.cash -= a.paid; a.bought++; a.kit = this.m.crates.drop(NO_POWER, at, 0, 0, p.team).id; this.tell(p.team); return true;
  }
  private refusal(p: Player): string {
    if (!p.alive) return "Somebody of your team who still stands has to do that"; const q = this.purse(p.team), s = buyState(q, this.down(p.team).length, this.m.tickNo);
    if (s === "none") return "Everybody in your team is still in"; if (s === "sent") return "Your respawn kit is on its way"; if (s === "shut") return "Too late to bring anybody back";
    if (s === "short") return `A respawn kit costs $${q.price}. Your team has $${q.cash}`; return aloft(p.sim) ? "Land first" : "";
  }
  /** Somebody of the team opened it. Whoever is out by now comes along, also if they fell after it was called. */
  open(p: Player, c: Crate): void {
    const a = this.of(p.team), back = this.down(p.team); if (a.kit === c.id) a.kit = a.paid = 0;
    back.forEach((q, i) => this.m.bringBack(q, c, i)); if (back.length) this.m.sink.send(null, "back", { team: p.team, by: p.id, ids: back.map((q) => q.id) }); this.tell(p.team);
  }

  /** Now and then: gives the money back for a kit that is gone, and lets bots see to their people. */
  step(): void {
    if (!this.on || this.m.tickNo % LOOK) return;
    for (const [team, a] of this.accounts) {
      const kit = this.m.crates.list.find((c) => c.id === a.kit), lost = a.kit > 0 && (!kit || this.m.crates.swallowed(kit)); if (lost && kit) this.m.crates.take(kit.id);
      if (lost) { a.cash = Math.min(BUYBACK.most, a.cash + a.paid); a.bought--; a.kit = a.paid = 0; }
      if (!a.kit) this.byBots(team); this.tell(team);
    }
  }
  /** With only bots left of a team, one of them calls a kit for the people in it, as soon as there is money. */
  private byBots(team: number): void {
    const up = this.m.squads!.members(team).filter((p) => p.alive); if (!up.length || up.some((p) => !p.bot) || !this.down(team).some((p) => !p.bot)) return;
    if (buyState(this.purse(team), 1, this.m.tickNo) === "ready") for (const p of up) if (!aloft(p.sim) && !p.sim.ride && this.callIn(p.id)) return;
  }
  /** Nobody of the team is left to open it. */
  fell(team: number): void { const a = this.accounts.get(team); if (!a?.kit) return; const id = a.kit; a.kit = 0; this.m.crates.take(id); }

  private tell(team: number): void { const a = this.of(team), purse = this.purse(team), said = JSON.stringify(purse); if (said === a.told) return; a.told = said; for (const p of this.m.squads!.members(team)) if (!p.bot) this.m.sink.send(p.id, "purse", purse); }
  /** For somebody whose page has just come back. */
  remind(id: number): void { const p = this.m.players.get(id); if (p && this.on && p.team) this.m.sink.send(id, "purse", this.purse(p.team)); }
}
