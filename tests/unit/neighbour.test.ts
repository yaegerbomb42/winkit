import { createServer, type Server } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { startFront, type Front } from "../../server/src/front";
import { neighbourAt } from "../../server/src/neighbour";

/* Farwake lives behind Battle Royale's address, and Battle Royale must not notice when it is in trouble. */
const PORT = 2641, url = `http://127.0.0.1:${PORT}`; let front: Front, far: Server; const lines = new Set<Socket>(); let mode: "well" | "hang" = "well", farPort = 0;
const begin = (port = 0): Promise<Server> => new Promise((ok) => {
  const s = createServer((q, r) => { if (mode === "hang") return; if (q.url === "/farwake/big") { r.writeHead(200); r.write("x".repeat(1000)); setTimeout(() => r.destroy(), 20); return; } r.writeHead(200, { "Content-Type": "text/plain", ETag: '"a"' }); r.end(`far ${q.url}`); });
  s.on("upgrade", (q, a: Socket) => { lines.add(a); a.on("error", () => {}); a.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash("sha1").update(`${q.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64")}\r\n\r\n`); a.write(Buffer.from([0x81, 2, 0x68, 0x69])); });
  s.listen(port, "127.0.0.1", () => ok(s));
});
const ok = async (): Promise<boolean> => (await fetch(`${url}/health`)).ok;
beforeAll(async () => {
  far = await begin(); farPort = (far.address() as AddressInfo).port;
  front = await startFront({ port: PORT, host: "127.0.0.1", workers: 2, lobbies: 1, privateRooms: 1, neighbour: { host: "127.0.0.1", port: farPort, files: 8, players: 2 }, entry: fileURLToPath(new URL("../../server/src/index.ts", import.meta.url)), execArgv: ["--import", "tsx"] });
}, 60000);
afterAll(async () => { await front.stop(); for (const a of lines) a.destroy(); far.close(); });

describe("the other game behind the same address", () => {
  it("reads its address, and does without when there is none", () => {
    expect(neighbourAt("http://farwake:2568")).toEqual({ host: "farwake", port: 2568 }); for (const u of [undefined, "", "farwake", "https://x"]) expect(neighbourAt(u)).toBeNull();
  });
  it("hands over its pages and nothing else", async () => {
    const r = await fetch(`${url}/farwake/assets/a.js?x=1`); expect(await r.text()).toBe("far /farwake/assets/a.js?x=1"); expect(r.headers.get("etag")).toBe('"a"');
    expect((await fetch(`${url}/farwakes`)).status).toBe(404); expect((await fetch(`${url}/farwake/`, { method: "POST", body: "x" })).status).toBe(405); expect(await (await fetch(`${url}/status`)).json()).toEqual({ players: 0, matches: [] });
  });
  it("joins its players, and turns away more than it has room for", async () => {
    const hello = (path = "/farwake/ws"): Promise<{ w: WebSocket; said: string }> => new Promise((yes) => { const w = new WebSocket(`ws://127.0.0.1:${PORT}${path}`); w.on("message", (d) => yes({ w, said: String(d) })); w.on("error", () => yes({ w, said: "refused" })); });
    const a = await hello(), b = await hello(); expect([a.said, b.said]).toEqual(["hi", "hi"]); expect((await hello()).said).toBe("refused"); expect((await hello("/farwake/other")).said).toBe("refused");
    a.w.terminate(); await new Promise((f) => setTimeout(f, 100)); expect((await hello()).said).toBe("hi"); expect(await ok()).toBe(true);
  });
  it("keeps going when it breaks off, hangs or is gone", async () => {
    await expect(fetch(`${url}/farwake/big`).then((r) => r.text())).rejects.toThrow(); expect(await ok()).toBe(true);
    mode = "hang"; const stop = new AbortController(), many = Array.from({ length: 8 }, () => fetch(`${url}/farwake/`, { signal: stop.signal }).catch(() => null)); await new Promise((f) => setTimeout(f, 150)); const extra = await fetch(`${url}/farwake/`); expect(extra.status).toBe(503); expect(await ok()).toBe(true); stop.abort(); await Promise.all(many); mode = "well";
    for (const a of lines) a.destroy(); far.closeAllConnections(); await new Promise<void>((f) => far.close(() => f())); const gone = await fetch(`${url}/farwake/`); expect(gone.status).toBe(503); expect(await gone.text()).toContain("Farwake is resting"); expect(await ok()).toBe(true);
    far = await begin(farPort); expect((await fetch(`${url}/farwake/`)).status).toBe(200);
  });
});
