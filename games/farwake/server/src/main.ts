import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { extname, join, normalize, resolve } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { PROTOCOL, TICK, WS_PATH } from "../../shared/src/protocol.ts";
import type { Person } from "./person.ts";
import { Region } from "./region.ts";
import { Store } from "./store.ts";

export interface ServeOptions { port: number; host?: string; data: string | null; site?: string | null; origins?: string[]; most?: number; quiet?: number; calls?: number; now?: () => number; log?: boolean }
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".wasm": "application/wasm", ".glb": "model/gltf-binary", ".webp": "image/webp", ".jpg": "image/jpeg", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".ktx2": "image/ktx2", ".bin": "application/octet-stream", ".ogg": "audio/ogg", ".mp3": "audio/mpeg" };

/** Starts one region on its own port. It shares nothing with the Battle Royale server: not a process, not a file, not a socket. */
export async function serve(o: ServeOptions) {
  const store = new Store(o.data), region = new Region(store, { ...(o.most ? { most: o.most } : {}), ...(o.quiet !== undefined ? { quiet: o.quiet } : {}), ...(o.calls !== undefined ? { calls: o.calls } : {}), ...(o.now ? { now: o.now } : {}) }), say = (s: string): void => { if (o.log) console.log(`${new Date().toISOString()} ${s}`); }; let closing = false; const keep = (): void => { if (!o.data) return; try { const f = store.copies(o.data, Date.now()); if (f) say(`kept a copy of the world: ${f}`); } catch (e) { console.error(`${new Date().toISOString()} [error] copy`, e); } }; keep(); let kept = performance.now();
  const http = createServer((q, r) => answer(q, r)), wss = new WebSocketServer({ noServer: true, maxPayload: 8192, perMessageDeflate: false });
  const zipped = new Map<string, Buffer>();
  function answer(q: IncomingMessage, r: ServerResponse): void {
    const url = new URL(q.url ?? "/", "http://x"), json = (code: number, body: unknown): void => { r.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" }); r.end(JSON.stringify(body)); };
    if (url.pathname === "/farwake/health") { json(closing ? 503 : 200, { ok: !closing, protocol: PROTOCOL, boot: region.boot }); return; }
    if (url.pathname === "/farwake/status") { json(200, { people: [...region.people.values()].filter((p) => p.ws).length, most: region.most, protocol: PROTOCOL }); return; }
    if (url.pathname === "/farwake/metrics" && process.env.METRICS === "1") { json(200, { ...region.metrics(), rssMb: +(process.memoryUsage().rss / 1048576).toFixed(1) }); return; }
    if (!o.site || (q.method !== "GET" && q.method !== "HEAD")) { json(404, { error: "Not found" }); return; }
    // Development and one-container play only; in production a web server or the Winkit server hands out the files
    let path = decodeURIComponent(url.pathname); if (path === "/farwake") { r.writeHead(301, { Location: "/farwake/" }); r.end(); return; } if (path.endsWith("/")) path += "index.html"; const root = resolve(o.site), file = join(root, normalize(path)); if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) { json(404, { error: "Not found" }); return; }
    const st = statSync(file), tag = `"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`, zip = /\.(js|css|html|json|svg)$/.test(file) && /\bgzip\b/.test(String(q.headers["accept-encoding"] ?? "")); if (q.headers["if-none-match"] === tag) { r.writeHead(304, { ETag: tag, "Cache-Control": "no-cache" }); r.end(); return; }
    if (zip) { let b = zipped.get(tag + file); if (!b) zipped.set(tag + file, (b = gzipSync(readFileSync(file), { level: 9 }))); r.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "Content-Length": b.length, "Content-Encoding": "gzip", Vary: "Accept-Encoding", ETag: tag, "Cache-Control": /[\\/]assets[\\/]/.test(file) ? "public, max-age=31536000, immutable" : "no-cache" }); r.end(q.method === "HEAD" ? undefined : b); return; }
    r.writeHead(200, { ETag: tag, "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "Content-Length": st.size, "Cache-Control": /[\\/]assets[\\/]/.test(file) ? "public, max-age=31536000, immutable" : "no-cache" }); if (q.method === "HEAD") r.end(); else createReadStream(file).pipe(r);
  }
  http.on("upgrade", (q, socket, head) => {
    const path = (q.url ?? "").split("?")[0], from = q.headers.origin; if (path !== WS_PATH || closing) { socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n"); return; }
    if (o.origins?.length && from && !o.origins.includes(from)) { socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); return; } wss.handleUpgrade(q, socket, head, (ws) => open(ws));
  });
  function open(ws: WebSocket): void {
    let who: Person | null = null; const late = setTimeout(() => ws.close(4000), 8000); ws.on("error", () => ws.terminate()); let alive = true; ws.on("pong", () => { alive = true; }); const beat = setInterval(() => { if (!alive) { ws.terminate(); return; } alive = false; ws.ping(); }, 10_000);
    ws.on("message", (data, binary) => {
      try {
        if (who) { if (who.ws !== ws) return; if (binary) region.bytesIn(who, data as Buffer); else region.message(who, String(data)); return; }
        if (binary) return; const m = JSON.parse(String(data)) as { t?: string }; if (m?.t !== "hello") return; clearTimeout(late); who = region.join(ws, m as never); if (!who) ws.close(4002);
      } catch (e) { console.error(`${new Date().toISOString()} [error] message`, e); }
    });
    ws.on("close", () => { clearTimeout(late); clearInterval(beat); if (who) region.leave(who, ws); });
  }
  await new Promise<void>((ok, bad) => { http.once("error", bad); http.listen(o.port, o.host ?? "0.0.0.0", ok); });
  // A steady clock that catches up after a stumble, but never tries to win back more than a quarter of a second
  const every = 1000 / TICK; let next = performance.now(), saved = performance.now(); const loop = (): void => { const t = performance.now(); if (t - next > 250) next = t - every; while (next <= t) { try { region.step(); } catch (e) { console.error(`${new Date().toISOString()} [error] tick`, e); } next += every; } if (t - saved > 3000) { saved = t; try { region.flush(); } catch (e) { console.error(`${new Date().toISOString()} [error] save`, e); } } if (t - kept > 3_600_000) { kept = t; keep(); } timer = setTimeout(loop, Math.max(0, next - performance.now())); }; let timer = setTimeout(loop, 0);
  say(`Farwake region on :${(http.address() as { port: number }).port}, protocol ${PROTOCOL}, ${region.build.parts.size} parts standing, save ${o.data ?? "in memory"}`);
  return { region, store, port: (http.address() as { port: number }).port, stop: async (why = "The world is restarting. You will be back in a moment.") => { closing = true; clearTimeout(timer); for (const p of region.people.values()) region.send(p, { t: "bye", why }); region.flush(); store.compact(); for (const c of wss.clients) c.close(1012); setTimeout(() => { for (const c of wss.clients) c.terminate(); }, 300).unref(); await new Promise<void>((ok) => { http.close(() => ok()); setTimeout(() => { http.closeAllConnections(); ok(); }, 500); }); store.close(); } };
}
