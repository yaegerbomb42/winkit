import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Client, type Room } from "@colyseus/sdk";
import type { ServerStatus } from "@winkit/shared";
import { startFront, type Front } from "../../server/src/front";
import { until } from "./online";

/* Several game processes behind one address. Browsers are not aware of any of it. */
const PORT = 2601, WORKERS = 2, LOBBIES = 2, PRIVATE = 5, url = `http://127.0.0.1:${PORT}`;
let front: Front; const open: Room[] = [];
beforeAll(async () => {
  front = await startFront({ port: PORT, host: "127.0.0.1", workers: WORKERS, lobbies: LOBBIES, privateRooms: PRIVATE, metrics: true, entry: fileURLToPath(new URL("../../server/src/index.ts", import.meta.url)), execArgv: ["--import", "tsx"] });
}, 60000);
afterAll(() => front.stop());
const status = async () => (await (await fetch(`${url}/status`)).json()) as ServerStatus;
afterEach(async () => { await Promise.all(open.splice(0).map((r) => r.leave().catch(() => {}))); await until(async () => (await status()).players === 0); });
const enter = async (how: (c: Client) => Promise<Room>): Promise<Room> => { const r = await how(new Client(url)); r.onMessage("*", () => {}); open.push(r); return r; };
const quick = () => enter((c) => c.joinOrCreate("match", { name: "Ada" })), create = () => enter((c) => c.create("match", { name: "Host", private: true }));
const home = (r: Room) => front.ownerOf(r.roomId);

describe("several game processes behind one address", () => {
  it("brings people looking for a public match together, also when they come at once", async () => {
    const all = await Promise.all([quick(), quick(), quick(), quick()]);
    expect(new Set(all.map((r) => r.roomId)).size).toBe(1);
    await until(async () => (await status()).matches[0]?.people === 4); expect(await status()).toMatchObject({ players: 4, matches: [{ people: 4 }] });
  });
  it("spreads new matches evenly and finds each again by its code", async () => {
    const rooms = []; for (let i = 0; i < 4; i++) rooms.push(await create());
    const homes = await Promise.all(rooms.map(home)); expect(homes.filter((h) => h === homes[0]).length).toBe(2);
    for (const r of rooms) { const b = await enter((c) => c.joinById(r.roomId, { name: "Bo" })); expect(b.roomId).toBe(r.roomId); }
  });
  it("refuses politely when every process is full, and for a code that does not exist", async () => {
    for (let i = 0; i < PRIVATE; i++) await create();
    await expect(create()).rejects.toThrow(/busy/i); expect((await quick()).roomId).toBeTruthy(); // Private matches never take the place of a public one
    await expect(new Client(url).joinById("ZZZZZZ", {})).rejects.toThrow(/not found/i);
  });
  it("gives a lost seat back", async () => {
    const a = await create(), before = a.sessionId, token = a.reconnectionToken; a.reconnection.enabled = false; a.connection.close(4010);
    const again = await until(async () => { try { return await new Client(url).reconnect(token); } catch { return null; } }) as Room; again.onMessage("*", () => {}); open.push(again);
    expect(again.sessionId).toBe(before);
  });
  it("adds the figures of all processes together and keeps the inner addresses to itself", async () => {
    await create(); await create(); const m = (await (await fetch(`${url}/metrics`)).json()) as { rooms: number; clients: number; workers: unknown[] };
    expect(m).toMatchObject({ rooms: 2, clients: 2 }); expect(m.workers).toHaveLength(WORKERS);
    expect((await fetch(`${url}/worker`)).status).toBe(404); expect((await (await fetch(`${url}/health`)).json())).toEqual({ ok: true });
  });
  it("takes bug reports itself", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {}); const r = await fetch(`${url}/report`, { method: "POST", body: JSON.stringify({ text: "Stuck in a wall" }) });
    expect(r.status).toBe(200); expect(log.mock.calls.join()).toContain("Stuck in a wall"); log.mockRestore();
  });
  it("replaces a process that dies and leaves the matches of the others alone", async () => {
    const a = await create(), b = await create(); let dropped = false; a.reconnection.enabled = false; a.onLeave(() => { dropped = true; }); let alive = true; b.onLeave(() => { alive = false; });
    front.kill((await home(a))!); await until(() => dropped); open.splice(open.indexOf(a), 1);
    await until(async () => (await fetch(`${url}/health`)).ok, 30000); expect(alive).toBe(true); expect(await home(await create())).not.toBe(await home(b));
  }, 40000);
});
