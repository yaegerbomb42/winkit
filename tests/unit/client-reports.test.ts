import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

/* The browser's side of bug reports, without a browser. */
let sent: { url: string; body: Record<string, string> }[] = [], reply: () => Promise<Response>; let on: Record<string, (e: unknown) => void> = {}; let m: typeof import("../../client/src/reports");
beforeEach(async () => {
  sent = []; on = {}; reply = async () => new Response("{}"); vi.resetModules(); vi.stubGlobal("location", { origin: "http://game.test", protocol: "http:", hostname: "game.test" });
  vi.stubGlobal("addEventListener", (t: string, f: (e: unknown) => void) => { on[t] = f; }); vi.stubGlobal("fetch", (url: string, o: { body: string }) => { sent.push({ url, body: JSON.parse(o.body) as Record<string, string> }); return reply(); });
  m = await import("../../client/src/reports");
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("reports from the browser", () => {
  it("says nothing when a report arrived, and otherwise why not", async () => {
    expect(await m.sendReport("a", "b", "c")).toBeNull(); expect(sent[0]!.url).toMatch(/\/report$/);
    reply = async () => new Response(JSON.stringify({ error: "Too many" }), { status: 429 }); expect(await m.sendReport("a", "b", "c")).toBe("Too many");
    reply = async () => new Response("<html>", { status: 502 }); expect(await m.sendReport("a", "b", "c")).toMatch(/could not be sent/);
    reply = () => Promise.reject(new Error("offline")); expect(await m.sendReport("a", "b", "c")).toMatch(/could not be sent/);
  });
  it("tells each error once, the first five, and survives a dead server", async () => {
    m.watchErrors(() => { throw new Error("too early"); }); reply = () => Promise.reject(new Error("offline"));
    for (let k = 0; k < 9; k++) { on.error!({ error: new Error(`e${k}`) }); on.error!({ error: new Error(`e${k}`) }); }
    expect(sent.map((s) => s.body.message)).toEqual(["Error: e0", "Error: e1", "Error: e2", "Error: e3", "Error: e4"]);
  });
  it("also hears of promises nobody handled, and cuts long texts", () => { m.watchErrors(() => "x".repeat(900)); on.unhandledrejection!({ reason: "y".repeat(900) }); expect(sent[0]!.body.message).toHaveLength(300); expect(sent[0]!.body.about).toHaveLength(300); });
});
