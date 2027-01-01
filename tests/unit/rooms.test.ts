import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, type Room } from "@colyseus/sdk";
import { KIND, MAX_PLAYERS, MOVE, MSG, TIME_CHOICES, WEAPONS, Writer, buildMapMeshes, defaultSettings, MAP_IDS, mapById, readSnapshot, voiceGain, writeCommand, type JoinOptions, type PieceRow, type ServerMessages, type Snapshot } from "@winkit/shared";
import { WARMUP } from "../../server/src/game/warmup";
import { Online, until, type Guest } from "./online";

/* Real server, real sockets, no browser: matchmaking, codes, isolation and hostile input. */
const OTHER = TIME_CHOICES.find((t) => t !== defaultSettings().timeLimit)!;
const net = new Online(2590), quick = (o: JoinOptions) => net.quick(o), bot = (how: (c: Client) => Promise<Room>) => net.guest(how);
const matchIn = (id: string) => net.roomOf(id)!.match, leaveAll = () => net.leaveAll();

beforeAll(() => net.start());
afterAll(() => net.stop());

describe("building over the wire", () => {
  it("reaches everybody, and whoever comes later hears of it in the welcome", async () => {
    const a = await bot((c) => c.create("match", { private: true })), m = matchIn(a.room.roomId), p = m.players.get(a.id)!, heard: PieceRow[] = []; a.room.onMessage("piece", (r: PieceRow) => { heard.push(r); });
    const s = p.sim, at = { kind: KIND.wall, h: Math.round(s.y * 100) }, i = Math.floor(s.x / 3), j = Math.floor(s.z / 3);
    a.room.send("build", { kind: "wall" }); a.room.send("build", null); for (let k = 0; k < 9; k++) a.room.send("build", { ...at, i: i + (k % 3) - 1, j: j + Math.floor(k / 3) - 1, turn: k % 4 });
    await until(() => heard.length > 0); let late: ServerMessages["welcome"] | null = null;
    const b = net.track(await new Client(net.url).joinById(a.room.roomId, {})); b.onMessage("*", () => {}); b.onMessage("welcome", (w: ServerMessages["welcome"]) => { late = w; }); b.send("hello", {}); await until(() => late);
    expect(late!.pieces).toEqual(m.building.rows()); expect(late!.pieces).toContainEqual(heard[0]); expect(late!.rules).toEqual(m.building.rules); await leaveAll();
  });
});

describe("matchmaking", () => {
  it("fills a public room to 50 then opens another", async () => {
    const bots: Guest[] = []; for (let i = 0; i <= MAX_PLAYERS; i++) bots.push(await quick({ name: `P${i}` }));
    expect(new Set(bots.slice(0, MAX_PLAYERS).map((b) => b.room.roomId)).size).toBe(1);
    expect(bots[MAX_PLAYERS]!.room.roomId).not.toBe(bots[0]!.room.roomId);
    await leaveAll();
  });
  it("never matches the public into a private room", async () => {
    const priv = await bot((c) => c.create("match", { private: true })), a = await quick({}); expect(a.room.roomId).not.toBe(priv.room.roomId);
    await leaveAll();
  });
  it("private codes work, wrong ones fail, duplicate and hostile names are cleaned up", async () => {
    const a = await bot((c) => c.create("match", { private: true, name: "Sam" }));
    expect(a.room.roomId).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    const b = await bot((c) => c.joinById(a.room.roomId, { name: "Sam" })), c = await bot((q) => q.joinById(a.room.roomId, { name: "<img onerror=x>" + "y".repeat(99) }));
    expect(matchIn(a.room.roomId).players.get(b.id)!.name).toBe("Sam 2");
    expect(matchIn(a.room.roomId).players.get(c.id)!.name).toMatch(/^[\w .-]{1,20}$/);
    await expect(new Client(net.url).joinById("ZZZZZZ", {})).rejects.toThrow();
    await leaveAll();
  });
  it("only the host can start a private match", async () => {
    const a = await bot((c) => c.create("match", { private: true })), b = await bot((c) => c.joinById(a.room.roomId, {})), m = matchIn(a.room.roomId);
    b.room.send("start", {}); await new Promise((r) => setTimeout(r, 150)); expect(m.phase).toBe("waiting");
    a.room.send("start", {}); await until(() => m.phase === "countdown");
    await leaveAll();
  });
  it("host can change private lobby settings; guests and bad values cannot", async () => {
    const a = await bot((c) => c.create("match", { private: true })), b = await bot((c) => c.joinById(a.room.roomId, {})), m = matchIn(a.room.roomId);
    b.room.send("settings", { timeLimit: OTHER }); a.room.send("settings", { timeLimit: 12 }); await new Promise((r) => setTimeout(r, 120)); expect(m.settings).toEqual(defaultSettings());
    a.room.send("settings", { timeLimit: OTHER }); await until(() => m.settings.timeLimit === OTHER && (b.room.state as { timeLimit: number }).timeLimit === OTHER);
    await leaveAll();
  });
  it("hands host to the remaining player, and the invite code still works", async () => {
    const a = await bot((c) => c.create("match", { private: true, name: "Host" })), code = a.room.roomId;
    const b = await bot((c) => c.joinById(code, { name: "Guest" })), m = matchIn(code);
    expect(m.hostId).toBe(a.id);
    await a.room.leave(); await until(() => m.hostId === b.id);
    const c = await bot((q) => q.joinById(code, { name: "Late" })); expect(c.room.roomId).toBe(code); expect(m.people.length).toBe(2);
    b.room.send("start", {}); await until(() => m.phase === "countdown");
    await leaveAll();
  });
  it("public rooms ignore settings changes and keep default rules", async () => {
    const a = await quick({ name: "Pub" }), m = matchIn(a.room.roomId);
    a.room.send("settings", { timeLimit: OTHER }); await new Promise((r) => setTimeout(r, 120));
    expect(m.settings).toEqual(defaultSettings());
    await leaveAll();
  });
  it("a public room waits longer, takes late joiners", async () => {
    const a = await quick({}), b = await quick({}), m = matchIn(a.room.roomId); expect(b.room.roomId).toBe(a.room.roomId); expect(m.phys.map.id).toBe("meridian");
    await until(() => m.phaseEnd); expect(m.phaseEnd - m.tickNo).toBeGreaterThan(60 * 28); m.phaseEnd = m.tickNo + 60 * 2; const c = await quick({}); expect(c.room.roomId).toBe(a.room.roomId); expect(m.phaseEnd - m.tickNo).toBeGreaterThan(60 * 10); expect(m.phase).toBe("waiting"); await leaveAll();
  });
  it("voice handshakes reach exactly the person they are meant for, in the lobby", async () => {
    const a = await bot((c) => c.create("match", { private: true })), b = await bot((c) => c.joinById(a.room.roomId, {})), c = await bot((q) => q.joinById(a.room.roomId, {})); let got: ServerMessages["rtc"] | null = null; b.room.onMessage("rtc", (m: ServerMessages["rtc"]) => { got = m; }); for (const q of [a, b, c]) q.room.send("voice", { on: true });
    await new Promise((r) => setTimeout(r, 120)); a.room.send("rtc", { to: b.id, data: { sdp: { type: "offer", sdp: "v=0" } } }); await until(() => got); expect(got).toEqual({ from: a.id, data: { sdp: { type: "offer", sdp: "v=0" } } }); expect(c.got).not.toContain("rtc"); await leaveAll();
  });
  it("spectators see the match without taking a seat", async () => {
    const a = await bot((c) => c.create("match", { private: true })), snaps: Snapshot[] = [];
    const s = await new Client(net.url).joinById(a.room.roomId, { spectate: true }); net.track(s); s.onMessage(MSG.snapshot, (m: Uint8Array) => { snaps.push(readSnapshot(m)); }); s.onMessage("*", () => {});
    await until(() => snaps.at(-1)?.entities.length); expect(snaps.at(-1)!.self).toBeNull(); expect(matchIn(a.room.roomId).people.length).toBe(1);
    await leaveAll();
  });
});

describe("isolation and hostile input", () => {
  it("events and snapshots never cross rooms", async () => {
    const mk = async () => { const a = await bot((c) => c.create("match", { private: true })); return [a, await bot((c) => c.joinById(a.room.roomId, {}))] as const; };
    const [a, b] = await mk(), [c, d] = await mk(), m = matchIn(a.room.roomId); c.got.length = d.got.length = 0;
    m.sink.send(null, "notice", { text: "room one only" }); m.players.get(b.id)!.sim.x = 5; await until(() => a.got.includes("notice") && b.got.includes("notice"));
    await new Promise((r) => setTimeout(r, 150)); expect([...c.got, ...d.got]).not.toContain("notice");
    for (const q of [c, d]) for (const s of q.snaps) expect(s.entities.length).toBeLessThanOrEqual(1 + WARMUP.privateBots);
    await leaveAll();
  });
  it("malformed commands and messages change nothing and hurt nobody", async () => {
    const a = await bot((c) => c.create("match", { private: true })), b = await bot((c) => c.joinById(a.room.roomId, {})), m = matchIn(a.room.roomId), p = m.players.get(a.id)!, before = { x: p.sim.x, z: p.sim.z };
    for (const n of [0, 1, 23, 25, 400]) a.room.sendBytes(MSG.command, new Uint8Array(n).fill(255));
    const w = new Writer(); writeCommand(w, { seq: 1, buttons: 65535, mx: 1, my: 1, yaw: NaN, pitch: Infinity, view: NaN }); a.room.sendBytes(MSG.command, w.bytes());
    for (const v of [{ weapon: 999 }, { weapon: "x" }, null, [], { weapon: { a: 1 } }]) a.room.send("weapon", v); a.room.send("voice", { on: "yes" }); a.room.send("rtc", { to: b.id }); a.room.send("rtc", { to: "all", data: "x".repeat(99999) }); a.room.send("team", { team: -5 }); a.room.send("rematch", 7); a.room.send("settings", { mode: "nope", timeLimit: 1e9 });
    await new Promise((r) => setTimeout(r, 300)); expect({ x: p.sim.x, z: p.sim.z }).toEqual(before); expect(p.weapon).toBeGreaterThanOrEqual(0); expect(p.weapon).toBeLessThan(WEAPONS.length); expect(Number.isFinite(p.sim.yaw)).toBe(true); expect(m.players.has(b.id)).toBe(true);
    await leaveAll();
  });
  it("flooding commands does not make anyone faster", async () => {
    const a = await bot((c) => c.create("match", { private: true })), m = matchIn(a.room.roomId), p = m.players.get(a.id)!; Object.assign(p.sim, { x: 60, y: 0, z: -86 });
    const w = new Writer(); let seq = 0; const t = Date.now(), x0 = p.sim.x;
    while (Date.now() - t < 900) { for (let i = 0; i < 4; i++) { w.reset(); writeCommand(w, { seq: ++seq, buttons: 0, mx: 0, my: 1, yaw: -Math.PI / 2, pitch: 0, view: 0 }); a.room.sendBytes(MSG.command, w.bytes()); } await new Promise((r) => setTimeout(r, 16)); }
    expect((p.sim.x - x0) / ((Date.now() - t) / 1000)).toBeLessThan(MOVE.walk * WEAPONS[p.sim.weapon]!.speed * 1.09);
    await leaveAll();
  });
});

describe("shipped data and policies", () => {
  it.each(MAP_IDS)("the baked light file matches the map %s", (id) => {
    const map = mapById(id), verts = buildMapMeshes(map).reduce((n, m) => n + m.position.length / 3, 0);
    expect(readFileSync(new URL(`../../client/public/${map.id}.light`, import.meta.url)).length).toBe(verts * 2);
  });
  it("voice policy: nearby yes, far no, dead to living no, blocked no", () => {
    const p = (o: object) => ({ id: 1, alive: true, x: 0, y: 0, z: 0, ...o }), me = p({ id: 2 });
    expect(voiceGain(p({ x: 2 }), me, false)).toBe(1); expect(voiceGain(p({ x: 20 }), me, false)).toBeGreaterThan(0); expect(voiceGain(p({ x: 25.1 }), me, false)).toBe(0);
    expect(voiceGain(p({ x: 8 }), me, true)).toBeLessThan(voiceGain(p({ x: 8 }), me, false));
    expect(voiceGain(p({ alive: false }), me, false)).toBe(0);
    expect(voiceGain(p({}), p({ id: 2, blocked: new Set([1]) }), false)).toBe(0);
  });
});
