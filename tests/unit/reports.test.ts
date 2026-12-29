import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeAll, afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { limiter, reports, ntfyAddress } from "../../server/src/reports";
import { until } from "./online";

/* Bug reports and browser errors on their way to the log and to a phone. The notification service here is a stand-in. */
let ntfy: Server, game: Server, got: { path: string; body: string }[] = [], answer = 200, url = "", log: string[] = [];
const listen = (s: Server) => new Promise<string>((r) => s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));
beforeAll(async () => {
  ntfy = createServer((q, r) => { let b = ""; q.on("data", (c) => { b += c; }); q.on("end", () => { got.push({ path: q.url ?? "", body: b }); r.writeHead(answer).end(); }); });
});
const start = async (forward = true) => { const to = ntfy.listening ? `http://127.0.0.1:${(ntfy.address() as AddressInfo).port}` : await listen(ntfy); const app = express(); app.use(reports({ ntfyUrl: forward ? `${to}/topic` : null })); game = createServer(app); url = await listen(game); };
beforeEach(() => { got = []; log = []; answer = 200; vi.spyOn(console, "error").mockImplementation((...a) => { log.push(a.map(String).join(" ")); }); });
afterEach(() => { vi.restoreAllMocks(); game.close(); });
afterAll(() => { ntfy.close(); });
const post = (path: string, body: unknown, ip = "203.0.113.5") => fetch(url + path, { method: "POST", headers: { "Content-Type": "text/plain", "X-Forwarded-For": ip }, body: typeof body === "string" ? body : JSON.stringify(body) });
const report = (text: unknown, ip?: string) => post("/report", { text, name: "Ada", about: "live, medium" }, ip);

describe("bug reports", () => {
  it("reach the log and the phone", async () => {
    await start(); const r = await report("The bow is stuck"); expect(r.status).toBe(200); expect(await r.json()).toEqual({ success: true });
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    await until(() => got.length); expect(got[0]!.path).toBe("/topic"); expect(got[0]!.body).toContain("The bow is stuck"); expect(got[0]!.body).toContain("Ada"); expect(log.join()).toContain("The bow is stuck");
  });
  it("never carry anybody's address", async () => { await start(); await report("hello there"); await until(() => got.length); expect(got[0]!.body + log.join()).not.toContain("203.0.113.5"); });
  it("refuses what is empty, too long or not a report at all", async () => {
    await start(); for (const t of ["", "   ", 5, null, "x".repeat(501)]) expect((await report(t)).status).toBe(400);
    expect((await post("/report", "{nope")).status).toBe(400); expect((await post("/report", "null")).status).toBe(400); expect((await post("/report", "x".repeat(20000))).status).toBe(413); expect(got).toHaveLength(0);
  });
  it("lets one person send three, and others still get through", async () => {
    await start(); for (let i = 0; i < 3; i++) expect((await report(`no ${i}`)).status).toBe(200);
    const r = await report("again"); expect(r.status).toBe(429); expect(await r.json()).toMatchObject({ success: false, error: expect.stringMatching(/later/) }); expect((await report("mine", "203.0.113.9")).status).toBe(200);
  });
  it("does not believe an address that the sender made up in front of the real one", async () => {
    await start(); const codes = []; for (let i = 0; i < 4; i++) codes.push((await report("hi hi", `198.51.100.${i}, 203.0.113.5`)).status); expect(codes).toEqual([200, 200, 200, 429]);
  });
  it("cannot fake lines in the log", async () => { await start(); await report("one\n2026 [error] fake\u001b[31m"); expect(log).toHaveLength(1); expect(log[0]).not.toContain("\n"); expect(log[0]).not.toContain("\u001b"); });
  it("are kept in the log when the phone cannot be reached", async () => { await start(); answer = 500; expect((await report("still here")).status).toBe(200); await until(() => log.some((l) => /not forwarded/i.test(l))); expect(log.join()).toContain("still here"); });
  it("only go to the log when no phone is set up", async () => { await start(false); expect((await report("quiet")).status).toBe(200); expect(log.join()).toContain("quiet"); await new Promise((f) => setTimeout(f, 100)); expect(got.filter((g) => g.body.includes("quiet"))).toHaveLength(0); });
});
describe("errors in browsers", () => {
  it("are written to the log, never to the phone, and only so many of them", async () => {
    await start(); const codes = []; for (let i = 0; i < 12; i++) codes.push((await post("/client-error", { message: "x is undefined", stack: "at a.js:1", about: "menu" })).status);
    expect(codes.filter((c) => c === 200)).toHaveLength(10); expect(codes.at(-1)).toBe(429); expect(log[0]).toContain("x is undefined"); expect(log[0]).toContain("a.js:1"); expect(got).toHaveLength(0);
    expect((await post("/client-error", { message: "" }, "203.0.113.77")).status).toBe(400);
  });
});
describe("limits and addresses", () => {
  it("counts per person and in total, and starts afresh when the time is up", () => {
    let t = 0; const ok = limiter(2, 3, 1000, () => t); expect([ok("a"), ok("a"), ok("a"), ok("b"), ok("c")]).toEqual([true, true, false, true, false]); t = 1000; expect(ok("a")).toBe(true);
  });
  it("takes only web addresses", () => { expect(ntfyAddress("https://ntfy.sh/x")).toBe("https://ntfy.sh/x"); vi.spyOn(console, "error").mockImplementation(() => {}); for (const a of [undefined, "", "winkit", "file:///etc"]) expect(ntfyAddress(a)).toBeNull(); });
});
