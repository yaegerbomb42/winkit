import { randomInt } from "node:crypto";
import { Room, ServerError, type Client } from "@colyseus/core";
import { MapSchema, schema, t, type SchemaType } from "@colyseus/schema";
import { NET, TEAM, cleanName, isMatchCode, type JoinOptions, type PartyClientMessages, type PartyServerMessages } from "@winkit/shared";

/*
 * Friends who want to be one team meet here before a match, and come back to it after one. It knows nothing of matches:
 * the leader's page finds one, says its code, and the others' pages follow with the party's code, which the match goes by.
 */
export const PartyMemberState = schema({ id: t.uint8(), name: t.string(), ready: t.boolean(), connected: t.boolean() }, "PartyMember");
export type PartyMemberState = SchemaType<typeof PartyMemberState>;
export const PartyState = schema({ code: t.string(), leader: t.uint8(), fill: t.boolean(), members: t.map(PartyMemberState) }, "PartyState");
export type PartyState = SchemaType<typeof PartyState>;

/** Parties are cheap, but not free. */
const MOST_PARTIES = 200, LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // No 0/O or 1/I.
const open = new Set<PartyRoom>();
/** How many there are here, and how many sit in them: they are not playing. */
export const partyGoers = (): { rooms: number; people: number } => ({ rooms: open.size, people: [...open].reduce((n, r) => n + r.clients.length, 0) });
const newCode = (): string => Array.from({ length: TEAM.code }, () => LETTERS[randomInt(LETTERS.length)]).join("");

export class PartyRoom extends Room<{ state: PartyState }> {
  private ids = new Map<string, number>();

  async onCreate(): Promise<void> {
    if (open.size >= MOST_PARTIES) throw new ServerError(4110, "The server is busy");
    this.maxClients = TEAM.most; this.maxMessagesPerSecond = 20; this.roomId = newCode();
    const s = new PartyState(); s.code = this.roomId; s.leader = 0; s.fill = true; s.members = new MapSchema<PartyMemberState>(); this.state = s; open.add(this);
    await this.setPrivate(true);
    const on = <K extends keyof PartyClientMessages>(type: K, fn: (me: PartyMemberState, m: Partial<PartyClientMessages[K]>) => void): void => {
      this.onMessage(type, (c: Client, m: unknown) => { const me = this.of(c); if (me) fn(me, (m && typeof m === "object" ? m : {}) as Partial<PartyClientMessages[K]>); });
    };
    on("ready", (me, m) => { me.ready = m.on === true; });
    on("name", (me, m) => { me.name = cleanName(m.name); });
    on("fill", (me, m) => { if (me.id === s.leader) s.fill = m.on === true; });
    on("go", (me, m) => { if (me.id === s.leader && isMatchCode(m.match)) this.leave(me, m.match); });
    this.onMessage("hello", (c: Client) => { const me = this.of(c); if (me) c.send("you", { id: me.id } satisfies PartyServerMessages["you"]); });
  }
  private of(c: Client): PartyMemberState | undefined { return this.state.members.get(String(this.ids.get(c.sessionId) ?? 0)); }
  /** Everybody who is ready follows the leader. Next time they have to say so again. */
  private leave(leader: PartyMemberState, match: string): void {
    const all = [...this.state.members.values()], going = all.filter((p) => p === leader || (p.ready && p.connected)); const m: PartyServerMessages["go"] = { match, size: going.length, fill: this.state.fill };
    for (const c of this.clients) { const p = this.of(c); if (p && p !== leader && going.includes(p)) c.send("go", m); } for (const p of all) p.ready = false;
  }

  onJoin(c: Client, o?: JoinOptions): void {
    let id = 1; while (this.state.members.has(String(id))) id++;
    const p = new PartyMemberState(); p.id = id; p.name = cleanName(o?.name); p.ready = false; p.connected = true;
    this.ids.set(c.sessionId, id); this.state.members.set(String(id), p); if (!this.state.leader) this.state.leader = id;
  }
  onDrop(c: Client): void { const p = this.of(c); if (p) { p.connected = false; p.ready = false; } this.allowReconnection(c, NET.reconnectSeconds).catch(() => {}); }
  onReconnect(c: Client): void { const p = this.of(c); if (p) p.connected = true; }
  onLeave(c: Client): void {
    const id = this.ids.get(c.sessionId) ?? 0; this.ids.delete(c.sessionId); this.state.members.delete(String(id));
    if (this.state.leader === id) this.state.leader = Math.min(...[...this.state.members.values()].map((p) => p.id), 255) % 255;
  }
  onDispose(): void { open.delete(this); }
}
