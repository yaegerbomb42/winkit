import { releaseRoutes } from "./release";
import { fork, type ChildProcess } from "node:child_process";
import { request, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { connect, type Socket } from "node:net";
import express from "express";
import { MAX_PLAYERS, PARTY_ROOM, cleanMode, mayOpen, type Mode, type ServerStatus } from "@winkit/shared";
import { logFault } from "./faults";
import { neighbourFiles, neighbourSockets, type Neighbour } from "./neighbour";
import { reports } from "./reports";
import { profiles } from "./season/routes";
import { shop } from "./shop/routes";
import type { ShopSettings } from "./shop/settings";
import { openStore } from "./season/store";
import { sendStatus, serveStatic, type Metrics, type WorkerInfo } from "./app";

/*
 * One Node process uses one core. With several, each runs whole matches of its own and this one stands in front:
 * it decides which process a player goes to and passes everything on. A connection names its process in its
 * address already (/<process>/<room>), so browsers need not know.
 */
export interface FrontOptions {
  port: number; host?: string; workers: number; /** Public matches allowed at once, and private or practice ones. */ lobbies: number; privateRooms: number; staticDir?: string; metrics?: boolean; ntfyUrl?: string | null; /** Where season progress is kept. Workers write to the same place. */ dataDir?: string | null; shop?: ShopSettings | null;
  /** Where the other game is, if there is one. */
  neighbour?: Neighbour | null;
  /** What to start for each worker. */
  entry: string; execArgv?: string[];
}
export interface Front {
  stop(): Promise<void>;
  /** The number of the worker that runs this match, or null. */
  ownerOf(roomId: string): Promise<number | null>;
  kill(worker: number): void;
}
interface Worker { index: number; port: number; child: ChildProcess; id: string | null }

const LOOPBACK = "127.0.0.1", RESTART_MS = 1000, START_MS = 60000, STOP_MS = 5000, MAX_BODY = 16384;
const MATCHMAKE = /^\/matchmake\/(\w+)\/([^/?]+)/;

export async function startFront(o: FrontOptions): Promise<Front> {
  const workers: Worker[] = [], store = openStore(o.dataDir ?? null); let stopping = false;
  /** Matches allowed at once, shared out as evenly as they go. Private ones start from the other end, away from the big public ones. */
  const part = (all: number, index: number): number => Math.floor(all / o.workers) + (index < all % o.workers ? 1 : 0);
  const share = (index: number, isPrivate: boolean): number => (isPrivate ? part(o.privateRooms, o.workers - 1 - index) : part(o.lobbies, index));
  const start = (index: number): Promise<void> => new Promise((ready, failed) => {
    const port = o.port + 1 + index;
    const child = fork(o.entry, [], { execArgv: o.execArgv ?? [], env: { ...process.env, STRIPE_SECRET_KEY: "", STRIPE_WEBHOOK_SECRET: "", WORKERS: "1", WORKER: "1", PORT: String(port), HOST: LOOPBACK, STATIC_DIR: "", METRICS: o.metrics ? "1" : "0", DATA_DIR: o.dataDir ?? "", LOBBIES: String(share(index, false)), PRIVATE_ROOMS: String(share(index, true)) } });
    const w: Worker = { index, port, child, id: null }; workers[index] = w;
    const late = setTimeout(() => child.kill("SIGKILL"), START_MS);
    child.once("message", (m: { id: string }) => { clearTimeout(late); w.id = m.id; ready(); });
    child.once("error", failed);
    child.once("exit", (code, signal) => {
      clearTimeout(late); const started = w.id !== null; w.id = null; if (stopping) return;
      console.error(`${new Date().toISOString()} [error] Game process ${index} ended (${signal ?? code}). ${started ? "Its matches are lost; starting it again." : "It never became ready."}`);
      if (!started) failed(new Error("A game process did not start"));
      setTimeout(() => { if (!stopping) start(index).catch((e: unknown) => logFault("Restart failed", e)); }, RESTART_MS);
    });
  });
  const up = () => workers.filter((w) => w.id !== null);
  const ask = async <T>(w: Worker, path: string): Promise<T | null> => { try { return (await (await fetch(`http://${LOOPBACK}:${w.port}${path}`)).json()) as T; } catch { return null; } };
  /** What every running process has open right now. */
  const survey = async () => (await Promise.all(up().map(async (w) => ({ w, info: await ask<WorkerInfo>(w, "/worker") })))).flatMap(({ w, info }) => (info ? [{ w, info }] : []));

  /** An open public match comes first, wherever it is; then the process with the fewest matches takes a new one; with every lobby busy, one that is running. */
  const choose = async (method: string, room: string, { isPrivate, mode }: Asked): Promise<Worker | null> => {
    const all = await survey(); if (room === PARTY_ROOM) return all.sort((a, b) => a.info.parties - b.info.parties)[0]?.w ?? null; if (method !== "joinOrCreate" && method !== "create") return (all.find((x) => x.info.rooms.includes(room)) ?? all[0])?.w ?? null;
    const joins = method === "joinOrCreate" && !isPrivate, fits = (m: { mode: Mode; people: number }): boolean => m.mode === mode && m.people < MAX_PLAYERS, open = joins ? all.filter((x) => x.info.matches.some(fits)) : [];
    const waiting = open.find((x) => x.info.matches.some((m) => (m.phase === "waiting" || m.phase === "countdown") && fits(m)));
    const kept = (i: WorkerInfo) => (isPrivate ? i.rooms.length - i.matches.length - i.parties : i.matches.length), allowed = isPrivate || mayOpen(mode, all.flatMap((x) => x.info.matches.map((m) => m.mode)), o.lobbies);
    const free = !allowed ? [] : all.filter((x) => kept(x.info) < share(x.w.index, isPrivate)).sort((a, b) => a.info.rooms.length - b.info.rooms.length || a.info.players - b.info.players);
    return (waiting ?? free[0] ?? open[0])?.w ?? null;
  };
  // One after the other, so that people who come at the same moment do not open a match each.
  let line: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(job: () => Promise<T>): Promise<T> => { const mine = line.then(job); line = mine.catch(() => {}); return mine; };

  const app = express(); app.disable("x-powered-by");
  app.get("/health", (_q, r) => { const ok = up().length === o.workers; r.status(ok ? 200 : 503).json({ ok }); });
  releaseRoutes(app, async () => {
    const all = await survey();
    return all.length === o.workers ? all.flatMap(x => x.info.matches).filter(m => m.phase === "live").length : null;
  });
  app.get("/status", async (_q, r) => { const all = await survey(); sendStatus(r, { players: all.reduce((n, x) => n + x.info.players, 0), matches: all.flatMap((x) => x.info.matches) } satisfies ServerStatus); });
  if (o.metrics) app.get("/metrics", async (_q, r) => { r.json(together((await Promise.all(up().map((w) => ask<Metrics>(w, "/metrics")))).filter((m) => m !== null))); });
  if (o.neighbour) neighbourFiles(app, o.neighbour);
  app.use((q, r, next) => {
    const m = MATCHMAKE.exec(q.path); if (!m) { next(); return; }
    if (q.method !== "POST") { const w = up()[0]; if (w) void pass(q, r, w, null); else busy(r); return; }
    void (async () => {
      const body = await read(q); if (!body) { r.status(413).end(); return; }
      await inTurn(async () => { const w = await choose(m[1]!, m[2]!, askedFor(body)); if (w) await pass(q, r, w, body); else busy(r); });
    })().catch((e: unknown) => { logFault("Matchmaking failed", e); busy(r); });
  });
  app.use(reports({ ntfyUrl: o.ntfyUrl ?? null })); app.use(profiles(store)); app.use(shop(store, o.shop ?? null));
  if (o.staticDir) serveStatic(app, o.staticDir);

  await Promise.all(Array.from({ length: o.workers }, (_, i) => start(i)));
  const http = await new Promise<HttpServer>((done, failed) => { const s = app.listen(o.port, o.host ?? "0.0.0.0", () => done(s)); s.once("error", failed); });
  const far = o.neighbour ? neighbourSockets(o.neighbour) : null;
  http.on("upgrade", (q: IncomingMessage, socket: Socket, head: Buffer) => {
    if (far?.(q, socket, head)) return;
    const id = (q.url ?? "").split("/")[1], w = up().find((x) => x.id === id);
    if (w) bridge(q, socket, head, w.port); else socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
  });

  return {
    ownerOf: async (roomId) => (await survey()).find((x) => x.info.rooms.includes(roomId))?.w.index ?? null,
    kill: (i) => { workers[i]?.child.kill("SIGKILL"); },
    stop: async () => {
      stopping = true; http.close();
      await Promise.all(workers.map((w) => new Promise<void>((gone) => {
        if (w.child.exitCode !== null || w.child.signalCode !== null) { gone(); return; }
        const force = setTimeout(() => w.child.kill("SIGKILL"), STOP_MS); w.child.once("exit", () => { clearTimeout(force); gone(); }); w.child.kill("SIGTERM");
      })));
      http.closeAllConnections(); store.close();
    },
  };
}

function busy(r: ServerResponse): void {
  if (r.headersSent) { r.end(); return; }
  r.writeHead(503, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }); r.end(JSON.stringify({ code: 4110, error: "The server is busy" }));
}
/** The whole request body, or null when it is larger than any honest one. */
async function read(q: IncomingMessage): Promise<Buffer | null> {
  const parts: Buffer[] = []; let n = 0; for await (const c of q as AsyncIterable<Buffer>) { n += c.length; if (n > MAX_BODY) return null; parts.push(c); } return Buffer.concat(parts);
}
interface Asked { isPrivate: boolean; mode: Mode }
/** What kind of match a request is for. Private ones include practice. */
function askedFor(body: Buffer): Asked {
  try { const o = JSON.parse(body.toString()) as { private?: unknown; practice?: unknown; mode?: unknown } | null; return { isPrivate: o?.private === true || o?.practice === true, mode: cleanMode(o?.mode) }; } catch { return { isPrivate: false, mode: "solo" }; } // The worker answers a broken request
}
/** Hands a request to a worker and its answer back. */
function pass(q: IncomingMessage, r: ServerResponse, w: Worker, body: Buffer | null): Promise<void> {
  return new Promise((done) => {
    const { "transfer-encoding": _chunked, ...headers } = q.headers; if (body) headers["content-length"] = String(body.length);
    const up = request({ host: LOOPBACK, port: w.port, method: q.method, path: q.url, headers }, (a) => { r.writeHead(a.statusCode ?? 502, a.headers); a.pipe(r); a.once("close", done); });
    up.once("error", () => { busy(r); done(); }); up.end(body ?? undefined);
  });
}
/** Joins a player's connection to a worker's, byte for byte. */
function bridge(q: IncomingMessage, a: Socket, head: Buffer, port: number): void {
  const b = connect(port, LOOPBACK, () => {
    const lines = [`${q.method} ${q.url} HTTP/1.1`]; for (let i = 0; i < q.rawHeaders.length; i += 2) lines.push(`${q.rawHeaders[i]}: ${q.rawHeaders[i + 1]}`);
    b.write(`${lines.join("\r\n")}\r\n\r\n`); if (head.length) b.write(head); a.pipe(b); b.pipe(a);
  });
  a.setNoDelay(true); b.setNoDelay(true); a.setTimeout(0);
  for (const [x, y] of [[a, b], [b, a]] as const) { x.on("error", () => y.destroy()); x.on("close", () => y.destroy()); }
}
/** Times are those of the slowest process, because that is what its players feel; amounts are added up. */
function together(all: Metrics[]) {
  const most = (f: (m: Metrics) => number) => Math.max(0, ...all.map(f)), sum = (f: (m: Metrics) => number) => +all.reduce((n, m) => n + f(m), 0).toFixed(1), busyOnes = all.filter((m) => m.rooms > 0);
  return {
    ticksPerSecond: busyOnes.length ? Math.min(...busyOnes.map((m) => m.ticksPerSecond)) : 0, skippedTicks: sum((m) => m.skippedTicks), lateTicks: sum((m) => m.lateTicks),
    tickMs: { p50: most((m) => m.tickMs.p50), p95: most((m) => m.tickMs.p95), p99: most((m) => m.tickMs.p99), max: most((m) => m.tickMs.max) },
    rooms: sum((m) => m.rooms), clients: sum((m) => m.clients), cpuPercent: most((m) => m.cpuPercent), rssMb: sum((m) => m.rssMb),
    out: { kbPerSecond: sum((m) => m.out.kbPerSecond), messagesPerSecond: sum((m) => m.out.messagesPerSecond) }, in: { kbPerSecond: sum((m) => m.in.kbPerSecond), messagesPerSecond: sum((m) => m.in.messagesPerSecond) },
    workers: all.map((m) => ({ rooms: m.rooms, clients: m.clients, cpuPercent: m.cpuPercent, p99: m.tickMs.p99 })),
  };
}
