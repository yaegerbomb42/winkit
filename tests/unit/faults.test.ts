import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Online, until } from "./online";

/* What goes wrong is written down, and stays within the match it happened in. */
const on = new Online(2611); let log: string[] = [];
beforeAll(() => on.start(), 60000); afterAll(() => on.stop());
afterEach(async () => { vi.restoreAllMocks(); await on.leaveAll(); });
const listen = () => { log = []; vi.spyOn(console, "error").mockImplementation((...a) => { log.push(a.map((x) => (x instanceof Error ? x.stack : String(x))).join(" ")); }); };
const create = () => on.guest((c) => c.create("match", { private: true }));

describe("faults", () => {
  it("a match that fails is closed and logged, and the others go on", async () => {
    listen(); const a = await create(), b = await create(); let gone = false; a.room.reconnection.enabled = false; a.room.onLeave(() => { gone = true; });
    on.roomOf(a.room.roomId)!.match.tick = () => { throw new Error("broken match"); };
    await until(() => gone); expect(log.filter((l) => l.includes("broken match"))).toHaveLength(1); expect(log.join()).toContain(a.room.roomId);
    const n = on.roomOf(b.room.roomId)!.match.tickNo; await until(() => on.roomOf(b.room.roomId)!.match.tickNo > n + 5); await until(() => !on.roomOf(a.room.roomId));
  });
  it("a message that fails is logged and the match goes on", async () => {
    listen(); const a = await create(), r = on.roomOf(a.room.roomId)!; r.match.requestStart = () => { throw new Error("broken start"); };
    a.room.send("start", {}); await until(() => log.some((l) => l.includes("broken start"))); const n = r.match.tickNo; await until(() => r.match.tickNo > n + 5);
  });
  it("a connection lost while the room is closing is no error", async () => {
    const wrong: unknown[] = [], note = (e: unknown) => { wrong.push(e); }; process.on("unhandledRejection", note);
    const a = await create(), r = on.roomOf(a.room.roomId)!; (r as unknown as { allowReconnection: () => Promise<never> }).allowReconnection = () => Promise.reject(new Error("disposing")); // Not a spy: those handle the rejection themselves
    r.onDrop(r.clients[0]!); await new Promise((f) => setTimeout(f, 50)); process.off("unhandledRejection", note); expect(wrong).toEqual([]);
  });
  it("does not log an ordinary refusal", async () => { listen(); await expect(on.guest((c) => c.joinById("ZZZZZZ", {}))).rejects.toThrow(); expect(log).toEqual([]); });
});
