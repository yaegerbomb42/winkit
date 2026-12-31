import { CLASS_CALL, NO_POWER, TICK_RATE, aloft, cleanClass, gunOf, packFit, packPerks, type ClassSetup, type KitState, type Phase, type ServerMessages, type SimState } from "@winkit/shared";
import type { Crates } from "./crates";
import type { Gadgets } from "./gadgets";
import type { Player } from "./player";

/** What this needs from the match it belongs to. */
export interface ClassHost {
  readonly tickNo: number; readonly phase: Phase; readonly players: ReadonlyMap<number, Player>; readonly crates: Crates; readonly gadgets: Gadgets;
  readonly sink: { send<K extends keyof ServerMessages>(to: number | null, type: K, msg: ServerMessages[K]): void };
  /** Leaves a gun worth having on the ground below them. */
  leaveGun(p: Player): void;
}

/**
 * Everybody drops with a pistol and lives off the ground. Later in the match each may call in the class they set up,
 * once: it comes down in a crate that everybody sees, and only they can open. Where nothing counts yet it is theirs at once.
 */
export class Classes {
  /** The tick the running match went live. */
  private start = 0;
  constructor(private readonly m: ClassHost) {}

  begin(): void { this.start = this.m.tickNo; for (const p of this.m.players.values()) this.tell(p); }
  /** Whatever the page sent as the class it wants. */
  choose(id: number, sent: unknown): void {
    const p = this.m.players.get(id), setup = cleanClass(sent); if (!p || !setup) return;
    p.setup = setup; if (this.m.phase === "waiting" && p.alive) this.wear(p, setup); else this.tell(p);
  }
  spawned(p: Player): void {
    p.kit = { crate: 0, setup: null, worn: false }; if (this.m.phase === "waiting" && p.setup) this.wear(p, p.setup); else this.tell(p);
  }
  /** Dead or gone: nobody else can open their crate, so it goes too. */
  forget(p: Player): void { if (p.kit.crate) this.m.crates.take(p.kit.crate); p.kit = { crate: 0, setup: null, worn: false }; this.tell(p); }

  state(p: Player): KitState {
    const live = this.m.phase === "live" && p.alive && !!p.setup, { worn } = p.kit, sent = this.falling(p);
    return { worn, sent, ready: !live || worn || sent ? 0 : p.kills >= CLASS_CALL.kills ? this.start : this.start + CLASS_CALL.after * TICK_RATE };
  }
  canCall(p: Player): boolean { const { ready } = this.state(p); return ready > 0 && this.m.tickNo >= ready && !aloft(p.sim); }
  tell(p: Player): void { if (!p.bot) this.m.sink.send(p.id, "kit", this.state(p)); }

  /** Lets the crate go. What is inside is settled now, whatever they choose afterwards. */
  callIn(id: number): boolean {
    const p = this.m.players.get(id); if (!p?.setup) return false;
    const no = this.refusal(p), at = no ? null : this.m.crates.near(p.sim);
    if (!at) { this.m.sink.send(id, "notice", { text: no || "No open ground near you that is clear of the fallout" }); return false; }
    p.kit = { crate: this.m.crates.drop(NO_POWER, at, 0, p.id).id, setup: p.setup, worn: false }; this.tell(p); return true;
  }
  private refusal(p: Player): string {
    if (this.canCall(p)) return ""; const { ready, sent, worn } = this.state(p);
    if (sent) return "Your class is on its way"; if (worn) return "You already have your class"; if (!ready) return "You can call in your class during a match"; if (aloft(p.sim)) return "Land first";
    return `Your class is ready in ${Math.ceil((ready - this.m.tickNo) / TICK_RATE)} seconds, or after ${CLASS_CALL.kills} eliminations`;
  }
  /** They opened their crate. */
  open(p: Player): void { const { setup } = p.kit; if (!setup) return; this.m.leaveGun(p); this.wear(p, setup); }

  /** One swallowed by the fallout does not count: they may call again. */
  private falling(p: Player): boolean { return p.kit.crate > 0 && this.m.crates.list.some((c) => c.id === p.kit.crate); }
  private wear(p: Player, setup: ClassSetup): void { equip(p.sim, setup); this.m.gadgets.give(p, setup.lethal); p.weapon = p.sim.weapon; p.kit = { crate: 0, setup: null, worn: true }; this.tell(p); }
}

/** Both guns, loaded, with their attachments on, and the perks. */
export function equip(s: SimState, c: ClassSetup): void {
  const fit = packFit(c.primary.fit), holsterFit = packFit(c.secondary.fit);
  Object.assign(s, {
    weapon: c.primary.weapon, fit, ammo: gunOf(c.primary.weapon, fit).magazine, holster: c.secondary.weapon, holsterFit, holsterAmmo: gunOf(c.secondary.weapon, holsterFit).magazine,
    perks: packPerks(c.perks), reload: 0, fireCd: 0, holsterCd: 0, spin: 0, ads: 0, burst: 0,
  });
}
