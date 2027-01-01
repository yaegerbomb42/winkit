import { Client, type Room } from "@colyseus/sdk";
import { PARTY_ROOM, type PartyClientMessages, type PartyMember, type PartyServerMessages } from "@winkit/shared";
import { SERVER_URL } from "./net";

/*
 * Friends who want to play as one team. They stay together over any number of matches, on a connection of their own:
 * the leader's page looks for a match and the others are told where to follow.
 */
export interface PartyView { code: string; leader: number; fill: boolean; members: PartyMember[] }
interface State { code: string; leader: number; fill: boolean; members: Map<string, PartyMember> }
const TOKEN = "winkit.party";
/** Milliseconds to wait for the first word of a party. */
const PATIENCE = 3000;
const FULL = "That team is full", GONE = "No team with that code", FAR = "Cannot reach the server. Try again in a moment.";

/** What stands between a party and a match, seen by one of them. */
export type Hurdle = { kind: "none" } | { kind: "follow"; ready: boolean } | { kind: "wait"; names: string[] };
export function hurdle(v: PartyView | null, me: number): Hurdle {
  if (!v || !me) return { kind: "none" }; const mine = v.members.find((p) => p.id === me); if (v.leader !== me) return { kind: "follow", ready: !!mine?.ready };
  const names = v.members.filter((p) => p.id !== me && !p.ready).map((p) => p.name); return names.length ? { kind: "wait", names } : { kind: "none" };
}

export class Party {
  private room: Room<unknown, State> | null = null; private client: Client | null = null; me = 0; view: PartyView | null = null;
  /** Resolves the wait for the first word of who is here. */ private known: (() => void) | null = null;
  /** Something about it changed; the leader is in a match; and it is over, for this reason. */
  onChange: () => void = () => {}; onGo: (m: PartyServerMessages["go"]) => void = () => {}; onLost: (why: string) => void = () => {};

  get leads(): boolean { return !!this.view && this.view.leader === this.me; }
  get size(): number { return this.view?.members.length ?? 1; }
  get hurdle(): Hurdle { return hurdle(this.view, this.me); }
  open(name: string): Promise<void> { return this.enter((c) => c.create(PARTY_ROOM, { name })); }
  join(code: string, name: string): Promise<void> { return this.enter((c) => c.joinById(code, { name })); }
  /** After a page reload: back into the place that is still being held. */
  async resume(): Promise<void> { const t = sessionStorage.getItem(TOKEN); if (t) try { await this.enter((c) => c.reconnect(t)); } catch { sessionStorage.removeItem(TOKEN); } }

  private async enter(how: (c: Client) => Promise<Room<unknown, unknown>>): Promise<void> {
    this.leave(); let room: Room<unknown, State>;
    try { room = (await how((this.client ??= new Client(SERVER_URL)))) as Room<unknown, State>; } catch (e) { throw new Error(why(e)); }
    this.room = room; room.reconnection.minUptime = 0; sessionStorage.setItem(TOKEN, room.reconnectionToken); const mine = (): boolean => this.room === room;
    room.onStateChange((s) => { if (!mine()) return; this.view = { code: s.code, leader: s.leader, fill: s.fill, members: [...s.members.values()].map(({ id, name, ready, connected }) => ({ id, name, ready, connected })) }; this.changed(); });
    room.onMessage("you", (m: PartyServerMessages["you"]) => { if (mine()) { this.me = m.id; this.changed(); } }); room.onMessage("go", (m: PartyServerMessages["go"]) => { if (mine()) this.onGo(m); });
    room.onReconnect(() => { if (mine()) { sessionStorage.setItem(TOKEN, room.reconnectionToken); this.send("hello", {}); } });
    room.onLeave(() => { if (!mine()) return; this.forget(); this.onLost("The connection to your team was lost"); this.onChange(); });
    this.send("hello", {}); await new Promise<void>((done) => { const t = setTimeout(done, PATIENCE); this.known = () => { clearTimeout(t); this.known = null; done(); }; });
  }
  private changed(): void { this.onChange(); if (this.view && this.me) this.known?.(); }
  private forget(): void { this.room = null; this.view = null; this.me = 0; sessionStorage.removeItem(TOKEN); }
  leave(): void { const r = this.room; if (!r) return; this.forget(); void r.leave(true); this.onChange(); }
  private send<K extends keyof PartyClientMessages | "hello">(type: K, m: K extends keyof PartyClientMessages ? PartyClientMessages[K] : object): void { if (this.room?.connection.isOpen) this.room.send(type as string, m); }
  ready(on: boolean): void { this.send("ready", { on }); }
  /** Called something else now. */
  rename(name: string): void { this.send("name", { name }); }
  fill(on: boolean): void { this.send("fill", { on }); }
  /** Everybody who is ready comes along into this match. */
  go(match: string): void { if (this.leads && this.size > 1) this.send("go", { match }); }
}
function why(e: unknown): string { const m = e instanceof Error ? e.message : String((e as { message?: unknown } | null)?.message ?? ""); return /locked|full/i.test(m) ? FULL : /not found|no rooms|invalid/i.test(m) ? GONE : FAR; }
