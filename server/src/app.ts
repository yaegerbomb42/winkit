import { releaseRoutes } from "./release";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import express, { type Application, type Response } from "express";
import { Server, matchMaker } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { PARTY_ROOM, initPhysics, type LobbyInfo, type ServerStatus } from "@winkit/shared";
import { MatchRoom, prepareWorld, publicMatches, useStore } from "./room";
import { PartyRoom, partyGoers } from "./party";
import { reports } from "./reports";
import { profiles } from "./season/routes";
import { shop } from "./shop/routes";
import type { ShopSettings } from "./shop/settings";
import { openStore } from "./season/store";
import type { Server as Server_ } from "node:http";
import type { Socket } from "node:net";
import { neighbourFiles, neighbourSockets, type Neighbour } from "./neighbour";
import { ticker, traffic } from "./ticker";

export interface AppOptions { port: number; host?: string; staticDir?: string; metrics?: boolean;
  /** Where bug reports are sent besides the log. */
  ntfyUrl?: string | null;
  /** One of several processes behind a front, which asks it what it has open. */
  worker?: boolean;
  /** Where season progress and play counts are kept, or null for memory only. */
  dataDir?: string | null;
  /** Where the other game is, if there is one. */
  neighbour?: Neighbour | null;
  /** What selling skin crates needs, or null to sell nothing. */
  shop?: ShopSettings | null;
}
/** What a front needs to know about a process to send people to it. `rooms` holds the codes of all matches, private ones too, and of parties. */
export interface WorkerInfo { players: number; rooms: string[]; /** How many of those are parties, and no matches. */ parties: number; matches: LobbyInfo[] }
interface Flow { kbPerSecond: number; messagesPerSecond: number }
export interface Metrics extends ReturnType<typeof ticker.read> { rooms: number; clients: number; cpuPercent: number; rssMb: number; out: Flow; in: Flow }

export function sendStatus(r: Response, status: ServerStatus): void { r.set("Access-Control-Allow-Origin", "*"); r.set("Cache-Control", "no-store"); r.json(status); }
export function serveStatic(app: Application, dir: string): void {
  if (existsSync(dir)) app.use(express.static(resolve(dir), {
    // Hashed files never change; everything else is revalidated so an update reaches players at once.
    setHeaders: (r, file) => { r.set("Cache-Control", /[\\/]assets[\\/]/.test(file) ? "public, max-age=31536000, immutable" : "no-cache"); },
  }));
}

export async function startServer(o: AppOptions) {
  await initPhysics(); prepareWorld(); const store = openStore(o.dataDir ?? null); useStore(store);
  let last = { cpu: process.cpuUsage(), at: performance.now(), t: { ...traffic } };
  const server = new Server({
    greet: false,
    gracefullyShutdown: false,
    transport: new WebSocketTransport({ perMessageDeflate: false, maxPayload: 16384, pingInterval: 4000, pingMaxRetries: 3 }),
    express: (app) => {
      app.disable("x-powered-by");
      app.get("/health", (_q, r) => { r.json({ ok: true }); });
      releaseRoutes(app, async () => publicMatches().filter(m => m.phase === "live").length);
      app.get("/status", async (_q, r) => {
        sendStatus(r, { players: Math.max(0, (await matchMaker.stats.getGlobalCCU()) - partyGoers().people), matches: publicMatches() });
      });
      if (o.worker) app.get("/worker", async (_q, r) => { r.json({ players: Math.max(0, matchMaker.stats.local.ccu - partyGoers().people), parties: partyGoers().rooms, rooms: (await matchMaker.query({})).map((x) => x.roomId), matches: publicMatches() } satisfies WorkerInfo); });
      if (o.metrics) app.get("/metrics", (_q, r) => {
        const cpu = process.cpuUsage(last.cpu), secs = (performance.now() - last.at) / 1000, t = { ...traffic };
        r.json({
          ...ticker.read(), rooms: matchMaker.stats.local.roomCount, clients: matchMaker.stats.local.ccu,
          cpuPercent: +(((cpu.user + cpu.system) / 1e4) / secs).toFixed(1), rssMb: +(process.memoryUsage().rss / 1048576).toFixed(1),
          out: { kbPerSecond: +((t.bytesOut - last.t.bytesOut) / 1024 / secs).toFixed(1), messagesPerSecond: Math.round((t.messagesOut - last.t.messagesOut) / secs) },
          in: { kbPerSecond: +((t.bytesIn - last.t.bytesIn) / 1024 / secs).toFixed(1), messagesPerSecond: Math.round((t.messagesIn - last.t.messagesIn) / secs) },
        } satisfies Metrics);
        last = { cpu: process.cpuUsage(), at: performance.now(), t };
      });
      if (!o.worker) { app.use(reports({ ntfyUrl: o.ntfyUrl ?? null })); app.use(profiles(store)); app.use(shop(store, o.shop ?? null)); }
      if (o.neighbour) neighbourFiles(app, o.neighbour); if (o.staticDir) serveStatic(app, o.staticDir);
    },
  });
  server.define("match", MatchRoom).filterBy(["mode"]); server.define(PARTY_ROOM, PartyRoom);
  await server.listen(o.port, o.host);
  if (o.neighbour) { // The matches' own listeners stay as they are, behind ours
    const http = (server.transport as unknown as { server: Server_ }).server, theirs = http.listeners("upgrade") as ((...a: unknown[]) => void)[], far = neighbourSockets(o.neighbour); http.removeAllListeners("upgrade"); http.on("upgrade", (q, socket, head) => { if (!far(q, socket as Socket, head)) for (const f of theirs) f.call(http, q, socket, head); });
  }
  return server;
}
