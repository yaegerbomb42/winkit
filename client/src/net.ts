import { Client, type Room } from "@colyseus/sdk";
import { MSG, type ClientMessages, type JoinOptions, type Phase, type ServerMessages } from "@winkit/shared";

export interface PlayerRow { id: number; name: string; weapon: number; kills: number; deaths: number; alive: boolean; connected: boolean; vote: boolean; place: number; voice: boolean; bot: boolean; /** What they wear, packed, and how often they have won. */ look: number; wins: number; /** Whose side they are on; 0 without teams. */ team: number }
export interface MatchState { phase: Phase; phaseEnd: number; host: number; code: string; isPrivate: boolean; practice: boolean; teams: boolean; /** Which map it is on; a server from before there were two does not say. */ map?: string; timeLimit: number; /** The weather, and who won the match before; 0 is nobody. */ sky: number; champion: number; players: Map<string, PlayerRow> }

const TOKEN = "winkit.session";
/** Where the match server lives. Pages builds set VITE_SERVER_URL; a self-hosted build uses its own origin. */
export const SERVER_URL: string = import.meta.env.VITE_SERVER_URL || (import.meta.env.DEV ? `${location.protocol}//${location.hostname}:2567` : location.origin);

export type Handlers = { [K in keyof ServerMessages]: (m: ServerMessages[K]) => void } & {
  snapshot: (b: Uint8Array) => void; state: (s: MatchState) => void; dropped: () => void; restored: () => void; left: (reason: string) => void;
  /** Gets the map of a match ready. Nothing of the match is heard before that is done. */ arrive: (map: string) => Promise<void>;
};

/** Every message the server sends. Written as a record so that leaving one out does not compile. */
const HEARD: Record<keyof ServerMessages, true> = { things: true, ping: true, purse: true, back: true, welcome: true, spawn: true, hit: true, hurt: true, kill: true, replay: true, power: true, fly: true, land: true, axe: true, item: true, drop: true, take: true, crate: true, crateOpen: true, fuel: true, bell: true, zone: true, rtc: true, end: true, notice: true, earned: true, streak: true, dogs: true, bolt: true, roll: true, crash: true, park: true, board: true, flight: true, crater: true, progress: true, piece: true, crack: true, gone: true, door: true, charges: true, refused: true, rigs: true, wreck: true, danger: true, shell: true, kit: true, chat: true, lethal: true, cam: true, camGone: true, smoke: true, poison: true, squad: true };

export class Net {
  private client = new Client(SERVER_URL);
  private room: Room<unknown, MatchState> | null = null;
  constructor(private h: Handlers) {}
  get connected() { return this.room !== null; }
  /** What friends need to follow here. */
  get code(): string { return this.room?.roomId ?? ""; }

  quick(o: JoinOptions) { return this.enter(() => this.client.joinOrCreate("match", { ...o })); }
  create(o: JoinOptions) { return this.enter(() => this.client.create("match", { ...o, private: true })); }
  practice(o: JoinOptions) { return this.enter(() => this.client.create("match", { ...o, private: true, practice: true })); }
  join(code: string, o: JoinOptions) { return this.enter(() => this.client.joinById(code, o)); }
  /** After a page reload: take the seat back if the server still holds it. */
  async resume(): Promise<boolean> {
    const t = sessionStorage.getItem(TOKEN); if (!t) return false;
    try { await this.enter(() => this.client.reconnect(t)); return true; } catch { sessionStorage.removeItem(TOKEN); return false; }
  }
  private async enter(open: () => Promise<Room<unknown, unknown>>) {
    let room: Room<unknown, MatchState>;
    try { room = (await open()) as Room<unknown, MatchState>; } catch (e) { throw new Error(explain(e)); }
    this.room = room;
    // Stale inputs are worthless after an outage; never replay a backlog.
    room.reconnection.maxEnqueuedMessages = 0; room.reconnection.maxRetries = 12; room.reconnection.minUptime = 0;
    sessionStorage.setItem(TOKEN, room.reconnectionToken);
    let here = false; const missed: (() => void)[] = [], hear = (fn: () => void): void => { if (this.room !== room) return; if (here) fn(); else missed.push(fn); };
    const first = new Promise<MatchState | null>((known) => { if (room.state?.code) known(room.state); room.onStateChange((s) => known(s)); room.onLeave(() => known(null)); });
    room.onMessage(MSG.snapshot, (b: Uint8Array) => { if (here && this.room === room) this.h.snapshot(b); });
    for (const k of Object.keys(HEARD) as (keyof ServerMessages)[])
      room.onMessage(k, (m: never) => hear(() => (this.h[k] as (m: never) => void)(m)));
    room.onStateChange((s) => { if (here && this.room === room) this.h.state(s); });
    room.onDrop(() => { if (this.room === room) this.h.dropped(); });
    // Colyseus installs the rotated token and acknowledges the join after
    // onReconnect returns. Read it only then, and only for this session.
    room.onReconnect(() => queueMicrotask(() => {
      if (this.room !== room) return;
      sessionStorage.setItem(TOKEN, room.reconnectionToken);
      if (here) this.send("hello", {});
      this.h.restored();
    }));
    room.onLeave((code: number) => { if (this.room !== room) return; this.room = null; sessionStorage.removeItem(TOKEN); this.h.left(code === 1000 || code === 4000 ? "" : "Connection to the match was lost"); });
    const state = await first; if (!state || this.room !== room) return;
    try { await this.h.arrive(state.map ?? ""); } catch { if (this.room === room) this.leave(); throw new Error("The map could not be loaded. Try again in a moment."); }
    if (this.room !== room) return; here = true; this.h.state(room.state); for (const fn of missed.splice(0)) fn(); this.send("hello", {});
  }
  send<K extends keyof ClientMessages>(type: K, msg: ClientMessages[K]) { if (this.room?.connection.isOpen) this.room.send(type as string, msg); }
  command(b: Uint8Array) { if (this.room?.connection.isOpen) this.room.sendBytes(MSG.command, b); }
  leave() { const r = this.room; this.room = null; sessionStorage.removeItem(TOKEN); void r?.leave(true); }
}
function explain(e: unknown): string {
  const m = e instanceof Error ? e.message : typeof (e as { message?: unknown })?.message === "string" ? (e as { message: string }).message : "";
  if (/not found|no rooms|invalid/i.test(m)) return "No match with that code";
  if (/server is busy/i.test(m)) return "Every match slot is taken right now. Try again in a minute.";
  if (/locked|full/i.test(m)) return "That match is full";
  if (!import.meta.env.VITE_SERVER_URL && location.hostname.endsWith(".github.io")) return "This site has no match server connected yet.";
  return "Cannot reach the match server. Try again in a moment.";
}
