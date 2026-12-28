import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { matchMaker, type Server } from "@colyseus/core";
import { Client, type Room } from "@colyseus/sdk";
import { MOVE, MSG, Writer, buildMapMeshes, mapAt, readSnapshot, voiceGain, writeCommand, type JoinOptions, type ServerMessages, type Snapshot } from "@winkit/shared";
import { startServer } from "../../server/src/app";
import type { MatchRoom } from "../../server/src/room";

/* Real server, real sockets, no browser: matchmaking, codes, isolation and hostile input. */
const PORT = 2590;
let server: Server;
const open: Room[] = [];
interface Bot { room: Room; id: number; snaps: Snapshot[]; got: string[] }
const until = async <T>(fn: () => T, ms = 5000) => { const t = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - t > ms) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 15)); } };
async function bot(how: (c: Client) => Promise<Room>): Promise<Bot> {
  const room = await how(new Client(`http://127.0.0.1:${PORT}`)), b: Bot = { room, id: 0, snaps: [], got: [] }; open.push(room);
  room.onMessage(MSG.snapshot, (m: Uint8Array) => { b.snaps.push(readSnapshot(m)); if (b.snaps.length > 50) b.snaps.shift(); });
  room.onMessage("welcome", (m: ServerMessages["welcome"]) => { b.id = m.id; });
  room.onMessage("*", (type) => { b.got.push(String(type)); });
  room.send("hello", {});
  await until(() => b.id); return b;
}
const quick = (o: JoinOptions) => bot((c) => c.joinOrCreate("match", o));
const matchIn = (id: string) => (matchMaker.getLocalRoomById(id) as MatchRoom).match;
const leaveAll = async () => { await Promise.all(open.splice(0).map((r) => r.leave().catch(() => {}))); };

beforeAll(async () => { server = await startServer({ port: PORT, host: "127.0.0.1" }); });
afterAll(async () => { await leaveAll(); await server.gracefullyShutdown(false); });

describe("matchmaking", () => {
  it("fills a public room to 20 with balanced teams, then opens another", async () => {
    const bots: Bot[] = []; for (let i = 0; i < 21; i++) bots.push(await quick({ mode: "tdm", name: `P${i}` }));
    expect(new Set(bots.slice(0, 20).map((b) => b.room.roomId)).size).toBe(1);
    expect(bots[20]!.room.roomId).not.toBe(bots[0]!.room.roomId);
    const m = matchIn(bots[0]!.room.roomId);
    expect([m.count(1), m.count(2)]).toEqual([10, 10]);
    await leaveAll();
  });
  it("never mixes modes, and never matches the public into a private room", async () => {
    const priv = await bot((c) => c.create("match", { mode: "tdm", private: true }));
    const a = await quick({ mode: "tdm" }), b = await quick({ mode: "ffa" });
    expect(new Set([priv, a, b].map((q) => q.room.roomId)).size).toBe(3);
    expect(matchIn(b.room.roomId).players.get(b.id)!.team).toBe(0);
    await leaveAll();
  });
  it("private codes work, wrong ones fail, duplicate and hostile names are cleaned up", async () => {
    const a = await bot((c) => c.create("match", { mode: "ffa", private: true, name: "Sam" }));
    expect(a.room.roomId).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    const b = await bot((c) => c.joinById(a.room.roomId, { name: "Sam" })), c = await bot((q) => q.joinById(a.room.roomId, { name: "<img onerror=x>" + "y".repeat(99) }));
    expect(matchIn(a.room.roomId).players.get(b.id)!.name).toBe("Sam 2");
    expect(matchIn(a.room.roomId).players.get(c.id)!.name).toMatch(/^[\w .-]{1,16}$/);
    await expect(new Client(`http://127.0.0.1:${PORT}`).joinById("ZZZZZZ", {})).rejects.toThrow();
    await leaveAll();
  });
  it("only the host can start a private match", async () => {
    const a = await bot((c) => c.create("match", { mode: "ffa", private: true })), b = await bot((c) => c.joinById(a.room.roomId, {})), m = matchIn(a.room.roomId);
    b.room.send("start", {}); await new Promise((r) => setTimeout(r, 150)); expect(m.phase).toBe("waiting");
    a.room.send("start", {}); await until(() => m.phase === "countdown");
    await leaveAll();
  });
  it("host can change private lobby settings; guests and bad values cannot", async () => {
    const a = await bot((c) => c.create("match", { mode: "tdm", private: true })), b = await bot((c) => c.joinById(a.room.roomId, {})), m = matchIn(a.room.roomId);
    expect(m.players.get(a.id)!.team).not.toBe(m.players.get(b.id)!.team);
    b.room.send("settings", { mode: "ffa", scoreToWin: 10 }); await new Promise((r) => setTimeout(r, 120)); expect(m.settings.mode).toBe("tdm");
    a.room.send("settings", { scoreToWin: 999, timeLimit: 12, mode: "ctf" }); await new Promise((r) => setTimeout(r, 120)); expect(m.settings).toMatchObject({ mode: "tdm", scoreToWin: 50 });
    a.room.send("settings", { mode: "ffa", scoreToWin: 10, timeLimit: 180 }); await until(() => m.settings.mode === "ffa");
    expect(m.settings).toEqual({ mode: "ffa", scoreToWin: 10, timeLimit: 180 }); expect(m.players.get(a.id)!.team).toBe(0);
    await until(() => (a.room.state as { mode: string; scoreToWin: number }).mode === "ffa" && (b.room.state as { scoreToWin: number }).scoreToWin === 10);
    a.room.send("settings", { mode: "tdm" }); await until(() => m.settings.mode === "tdm");
    expect(m.players.get(a.id)!.team).not.toBe(m.players.get(b.id)!.team);
    await leaveAll();
  });
  it("hands host to the remaining player, and the invite code still works", async () => {
    const a = await bot((c) => c.create("match", { mode: "tdm", private: true, name: "Host" })), code = a.room.roomId;
    const b = await bot((c) => c.joinById(code, { name: "Guest" })), m = matchIn(code);
    expect(m.hostId).toBe(a.id);
    await a.room.leave(); await until(() => m.hostId === b.id);
    const c = await bot((q) => q.joinById(code, { name: "Late" })); expect(c.room.roomId).toBe(code); expect(m.players.size).toBe(2);
    b.room.send("start", {}); await until(() => m.phase === "countdown");
    await leaveAll();
  });
  it("public rooms ignore settings changes and keep default rules", async () => {
    const a = await quick({ mode: "tdm", name: "Pub" }), m = matchIn(a.room.roomId);
    a.room.send("settings", { mode: "ffa", scoreToWin: 10, timeLimit: 180 }); await new Promise((r) => setTimeout(r, 120));
    expect(m.settings).toEqual({ mode: "tdm", scoreToWin: 50, timeLimit: 600 });
    await leaveAll();
  });
  it("a public battle royale waits longer, takes late joiners, and runs on the big map", async () => {
    const a = await quick({ mode: "br" }), b = await quick({ mode: "br" }), m = matchIn(a.room.roomId); expect(b.room.roomId).toBe(a.room.roomId); expect(m.phys.map.id).toBe("meridian");
    await until(() => m.phaseEnd); expect(m.phaseEnd - m.tickNo).toBeGreaterThan(60 * 28); m.phaseEnd = m.tickNo + 60 * 2; const c = await quick({ mode: "br" }); expect(c.room.roomId).toBe(a.room.roomId); expect(m.phaseEnd - m.tickNo).toBeGreaterThan(60 * 10); expect(m.phase).toBe("waiting"); await leaveAll();
  });
  it("voice handshakes reach exactly the person they are meant for, in the lobby", async () => {
    const a = await bot((c) => c.create("match", { mode: "ffa", private: true })), b = await bot((c) => c.joinById(a.room.roomId, {})), c = await bot((q) => q.joinById(a.room.roomId, {})); let got: ServerMessages["rtc"] | null = null; b.room.onMessage("rtc", (m: ServerMessages["rtc"]) => { got = m; }); for (const q of [a, b, c]) q.room.send("voice", { on: true });
    await new Promise((r) => setTimeout(r, 120)); a.room.send("rtc", { to: b.id, data: { sdp: { type: "offer", sdp: "v=0" } } }); await until(() => got); expect(got).toEqual({ from: a.id, data: { sdp: { type: "offer", sdp: "v=0" } } }); expect(c.got).not.toContain("rtc"); await leaveAll();
  });
  it("spectators see the match without taking a seat", async () => {
    const a = await bot((c) => c.create("match", { mode: "ffa", private: true })), snaps: Snapshot[] = [];
    const s = await new Client(`http://127.0.0.1:${PORT}`).joinById(a.room.roomId, { spectate: true }); open.push(s); s.onMessage(MSG.snapshot, (m: Uint8Array) => { snaps.push(readSnapshot(m)); }); s.onMessage("*", () => {});
    await until(() => snaps.at(-1)?.entities.length); expect(snaps.at(-1)!.self).toBeNull(); expect(matchIn(a.room.roomId).players.size).toBe(1);
    await leaveAll();
  });
});

describe("isolation and hostile input", () => {
  it("events and snapshots never cross rooms", async () => {
    const mk = async () => { const a = await bot((c) => c.create("match", { mode: "ffa", private: true })); return [a, await bot((c) => c.joinById(a.room.roomId, {}))] as const; };
    const [a, b] = await mk(), [c, d] = await mk(), m = matchIn(a.room.roomId); c.got.length = d.got.length = 0;
    m.sink.send(null, "notice", { text: "room one only" }); m.players.get(b.id)!.sim.x = 5; await until(() => a.got.includes("notice") && b.got.includes("notice"));
    await new Promise((r) => setTimeout(r, 150)); expect([...c.got, ...d.got]).not.toContain("notice");
    for (const q of [c, d]) for (const s of q.snaps) expect(s.entities.length).toBeLessThanOrEqual(1);
    await leaveAll();
  });
  it("malformed commands and messages change nothing and hurt nobody", async () => {
    const a = await bot((c) => c.create("match", { mode: "ffa", private: true })), b = await bot((c) => c.joinById(a.room.roomId, {})), m = matchIn(a.room.roomId), p = m.players.get(a.id)!, before = { x: p.sim.x, z: p.sim.z };
    for (const n of [0, 1, 23, 25, 400]) a.room.sendBytes(MSG.command, new Uint8Array(n).fill(255));
    const w = new Writer(); writeCommand(w, { seq: 1, buttons: 65535, mx: 1, my: 1, yaw: NaN, pitch: Infinity, view: NaN }); a.room.sendBytes(MSG.command, w.bytes());
    for (const v of [{ weapon: 999 }, { weapon: "x" }, null, [], { weapon: { a: 1 } }]) a.room.send("weapon", v); a.room.send("voice", { on: "yes" }); a.room.send("rtc", { to: b.id }); a.room.send("rtc", { to: "all", data: "x".repeat(99999) }); a.room.send("team", { team: -5 }); a.room.send("rematch", 7); a.room.send("settings", { mode: "nope", scoreToWin: 1e9 });
    await new Promise((r) => setTimeout(r, 300)); expect({ x: p.sim.x, z: p.sim.z }).toEqual(before); expect(p.weapon).toBeGreaterThanOrEqual(0); expect(p.weapon).toBeLessThan(5); expect(Number.isFinite(p.sim.yaw)).toBe(true); expect(m.players.has(b.id)).toBe(true);
    await leaveAll();
  });
  it("flooding commands does not make anyone faster", async () => {
    const a = await bot((c) => c.create("match", { mode: "ffa", private: true })), m = matchIn(a.room.roomId), p = m.players.get(a.id)!; Object.assign(p.sim, { x: -31, y: 0, z: -29.5 });
    const w = new Writer(); let seq = 0; const t = Date.now(), x0 = p.sim.x;
    while (Date.now() - t < 900) { for (let i = 0; i < 4; i++) { w.reset(); writeCommand(w, { seq: ++seq, buttons: 0, mx: 0, my: 1, yaw: -Math.PI / 2, pitch: 0, view: 0 }); a.room.sendBytes(MSG.command, w.bytes()); } await new Promise((r) => setTimeout(r, 16)); }
    expect((p.sim.x - x0) / ((Date.now() - t) / 1000)).toBeLessThan(MOVE.walk * 1.09);
    await leaveAll();
  });
});

describe("shipped data and policies", () => {
  it.each([0, 1])("the baked light file matches map %i", (i) => {
    const map = mapAt(i), verts = buildMapMeshes(map).reduce((n, m) => n + m.position.length / 3, 0);
    expect(readFileSync(new URL(`../../client/public/${map.id}.light`, import.meta.url)).length).toBe(verts * 2);
  });
  it("voice policy: nearby yes, far no, dead to living no, enemy radio no, blocked no", () => {
    const p = (o: object) => ({ id: 1, alive: true, team: 1, x: 0, y: 0, z: 0, ...o }), me = p({ id: 2 });
    expect(voiceGain(p({ x: 2 }), me, "proximity", false)).toBe(1); expect(voiceGain(p({ x: 20 }), me, "proximity", false)).toBeGreaterThan(0); expect(voiceGain(p({ x: 25.1 }), me, "proximity", false)).toBe(0);
    expect(voiceGain(p({ x: 8 }), me, "proximity", true)).toBeLessThan(voiceGain(p({ x: 8 }), me, "proximity", false));
    expect(voiceGain(p({ alive: false }), me, "proximity", false)).toBe(0); expect(voiceGain(p({ team: 2 }), me, "radio", false)).toBe(0); expect(voiceGain(p({ x: 60 }), me, "radio", false)).toBe(1);
    expect(voiceGain(p({}), p({ id: 2, blocked: new Set([1]) }), "proximity", false)).toBe(0);
  });
});
