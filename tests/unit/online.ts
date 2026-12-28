import { matchMaker, type Server } from "@colyseus/core";
import { Client, type Room } from "@colyseus/sdk";
import { MSG, readSnapshot, type JoinOptions, type ServerMessages, type Snapshot } from "@winkit/shared";
import { startServer } from "../../server/src/app";
import type { MatchRoom } from "../../server/src/room";

/** Somebody connected to a real server over a real socket, without a browser. */
export interface Guest { room: Room; id: number; snaps: Snapshot[]; got: string[] }

export const until = async <T>(fn: () => T | Promise<T>, ms = 5000): Promise<T> => {
  const t = Date.now();
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 15)); }
};

/** One server and everybody who joined it. Each test file needs a port of its own. */
export class Online {
  private server!: Server;
  private open: Room[] = [];
  readonly url: string;
  constructor(private readonly port: number) { this.url = `http://127.0.0.1:${port}`; }

  async start(): Promise<void> { this.server = await startServer({ port: this.port, host: "127.0.0.1" }); }
  async stop(): Promise<void> { await this.leaveAll(); await this.server.gracefullyShutdown(false); }
  async guest(how: (c: Client) => Promise<Room>): Promise<Guest> {
    const room = await how(new Client(this.url)), g: Guest = { room, id: 0, snaps: [], got: [] }; this.open.push(room);
    room.onMessage(MSG.snapshot, (m: Uint8Array) => { g.snaps.push(readSnapshot(m)); if (g.snaps.length > 50) g.snaps.shift(); });
    room.onMessage("welcome", (m: ServerMessages["welcome"]) => { g.id = m.id; });
    room.onMessage("*", (type) => { g.got.push(String(type)); });
    room.send("hello", {});
    await until(() => g.id); return g;
  }
  quick(o: JoinOptions = {}): Promise<Guest> { return this.guest((c) => c.joinOrCreate("match", o)); }
  /** Closes with everything else at the end of a test. */
  track(room: Room): Room { this.open.push(room); return room; }
  roomOf(id: string): MatchRoom | undefined { return matchMaker.getLocalRoomById(id) as MatchRoom | undefined; }
  async leaveAll(): Promise<void> { await Promise.all(this.open.splice(0).map((r) => r.leave().catch(() => {}))); }
}
