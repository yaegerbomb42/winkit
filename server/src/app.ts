import { existsSync } from "node:fs";
import { resolve } from "node:path";
import express from "express";
import { Server, matchMaker } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { initPhysics, type ServerStatus } from "@winkit/shared";
import { MatchRoom, prepareWorld, publicMatches } from "./room";
import { ticker, traffic } from "./ticker";

export interface AppOptions { port: number; host?: string; staticDir?: string; metrics?: boolean }

export async function startServer(o: AppOptions) {
  await initPhysics(); prepareWorld();
  let last = { cpu: process.cpuUsage(), at: performance.now(), t: { ...traffic } };
  const server = new Server({
    greet: false,
    gracefullyShutdown: false,
    transport: new WebSocketTransport({ perMessageDeflate: false, maxPayload: 16384, pingInterval: 4000, pingMaxRetries: 3 }),
    express: (app) => {
      app.disable("x-powered-by");
      app.get("/health", (_q, r) => { r.json({ ok: true }); });
      app.get("/status", async (_q, r) => {
        r.set("Access-Control-Allow-Origin", "*");
        r.set("Cache-Control", "no-store");
        r.json({ players: await matchMaker.stats.getGlobalCCU(), matches: publicMatches() } satisfies ServerStatus);
      });
      if (o.metrics) app.get("/metrics", (_q, r) => {
        const cpu = process.cpuUsage(last.cpu), secs = (performance.now() - last.at) / 1000, t = { ...traffic };
        r.json({
          ...ticker.read(), rooms: matchMaker.stats.local.roomCount, clients: matchMaker.stats.local.ccu,
          cpuPercent: +(((cpu.user + cpu.system) / 1e4) / secs).toFixed(1), rssMb: +(process.memoryUsage().rss / 1048576).toFixed(1),
          out: { kbPerSecond: +((t.bytesOut - last.t.bytesOut) / 1024 / secs).toFixed(1), messagesPerSecond: Math.round((t.messagesOut - last.t.messagesOut) / secs) },
          in: { kbPerSecond: +((t.bytesIn - last.t.bytesIn) / 1024 / secs).toFixed(1), messagesPerSecond: Math.round((t.messagesIn - last.t.messagesIn) / secs) },
        });
        last = { cpu: process.cpuUsage(), at: performance.now(), t };
      });
      if (o.staticDir && existsSync(o.staticDir)) app.use(express.static(resolve(o.staticDir), {
        // Hashed files never change; everything else is revalidated so an update reaches players at once.
        setHeaders: (r, file) => { r.set("Cache-Control", /[\\/]assets[\\/]/.test(file) ? "public, max-age=31536000, immutable" : "no-cache"); },
      }));
    },
  });
  server.define("match", MatchRoom);
  await server.listen(o.port, o.host);
  return server;
}
