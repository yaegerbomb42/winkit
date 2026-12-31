import { request, type IncomingMessage } from "node:http";
import { connect, type Socket } from "node:net";
import type { Application } from "express";

/*
 * Farwake is another game with a server of its own. Everything under /farwake/ is handed to it, and nothing else is.
 * It may be slow, broken or gone: then its page says so, and Battle Royale never waits for it. Without FARWAKE_URL
 * none of this exists.
 */
export interface Neighbour { host: string; port: number; /** Requests and connections at once; more are turned away. */ files?: number; players?: number }
const WAIT_MS = 10_000, OURS = /^\/farwake(?:\/|$|\?)/, SOCKET = /^\/farwake\/ws(?:\?|$)/;
const HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]);
const RESTING = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Farwake is resting</title><style>body{margin:0;min-height:100vh;display:grid;place-content:center;gap:14px;padding:24px;background:#101617;color:#f2f0e9;font:18px/1.5 system-ui,sans-serif}h1{margin:0;font-size:32px}p{margin:0;max-width:30em}a{color:#a4d5dc}</style><h1>Farwake is resting</h1><p>It should be back in a minute or two. Battle Royale is open as always.</p><p><a href="/farwake/">Try again</a> or <a href="/">go to Winkit</a></p></html>`;

/** Reads FARWAKE_URL, such as http://farwake:2568. Anything else means there is no neighbour. */
export function neighbourAt(url: string | undefined): Neighbour | null {
  if (!url) return null; try { const u = new URL(url); return u.protocol === "http:" && u.hostname ? { host: u.hostname, port: Number(u.port || 80) } : null; } catch { return null; }
}
/** Hands over pages and files. */
export function neighbourFiles(app: Application, n: Neighbour): void {
  let busy = 0; app.use((q, r, next) => {
    if (!OURS.test(q.url)) { next(); return; }
    if (q.method !== "GET" && q.method !== "HEAD") { r.status(405).end(); return; }
    let over = false; const done = (): void => { if (!over) { over = true; busy--; } }, rest = (): void => { if (r.headersSent) r.destroy(); else r.status(503).set({ "Cache-Control": "no-store", "Retry-After": "30" }).type("html").send(RESTING); }; busy++; r.once("close", done); if (busy > (n.files ?? 96)) { rest(); return; }
    const up = request({ host: n.host, port: n.port, method: q.method, path: q.url, headers: Object.fromEntries(Object.entries(q.headers).filter(([k]) => !HOP.has(k))), timeout: WAIT_MS }, (a) => {
      r.writeHead(a.statusCode ?? 502, Object.fromEntries(Object.entries(a.headers).filter(([k]) => !HOP.has(k)))); a.pipe(r); a.once("error", () => r.destroy()); a.once("aborted", () => r.destroy());
    });
    up.once("timeout", () => up.destroy(new Error("slow"))); up.once("error", rest); r.once("close", () => up.destroy()); up.end();
  });
}
/** Answers upgrades: true when the connection was for the neighbour, whatever became of it. */
export function neighbourSockets(n: Neighbour): (q: IncomingMessage, a: Socket, head: Buffer) => boolean {
  let open = 0; return (q, a, head) => {
    if (!OURS.test(q.url ?? "")) return false; a.on("error", () => a.destroy());
    if (!SOCKET.test(q.url ?? "") || open >= (n.players ?? 64)) { a.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n"); return true; }
    open++; a.once("close", () => { open--; }); const late = setTimeout(() => a.destroy(), WAIT_MS), b = connect(n.port, n.host, () => {
      clearTimeout(late); const lines = [`GET ${q.url} HTTP/1.1`]; for (let i = 0; i < q.rawHeaders.length; i += 2) lines.push(`${q.rawHeaders[i]}: ${q.rawHeaders[i + 1]}`);
      b.write(`${lines.join("\r\n")}\r\n\r\n`); if (head.length) b.write(head); a.pipe(b); b.pipe(a);
    });
    a.setNoDelay(true); b.setNoDelay(true); a.setTimeout(0); b.on("error", () => a.destroy()); b.on("close", () => { clearTimeout(late); a.destroy(); }); a.on("end", () => a.end()); /* Half a WebSocket is no use to anybody */ a.on("close", () => { clearTimeout(late); b.destroy(); }); return true;
  };
}
