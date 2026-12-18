/**
 * StickShot arena server (Socket.IO) — server-authoritative.
 *
 * One persistent open world (server/sim.ts); an overflow shard opens only
 * when the main arena passes MAX_HUMANS_PER_ARENA humans. Join is instant:
 *   join {v, name} -> ack {ok, playerId, arena, world, tickHz, snapshotHz}
 *   input {seq, ...} ~30 Hz (latest wins, rate-limited, sanitised)
 *   snap (volatile, 20 Hz) -> everyone in the arena
 * Bots fill each arena to TARGET_COMBATANTS and leave as humans arrive.
 *
 * Env:
 *   PORT              listen port (default 3790)
 *   HOST              bind address (default 0.0.0.0; container published
 *                     on 172.17.0.1 only, see deploy/)
 *   ALLOWED_ORIGINS   comma list of browser origins (default github.io;
 *                     any http://localhost:* / 127.0.0.1:* always allowed)
 *   MAX_ARENAS        overflow shard cap (default 8; MAX_ROOMS honoured
 *                     as a legacy alias from the relay era)
 */

import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Server, type Socket } from 'socket.io';
import { Arena } from './sim.ts';
import {
  EV,
  MAX_HUMANS_PER_ARENA,
  PROTOCOL_VERSION,
  SNAPSHOT_HZ,
  TICK_HZ,
  TokenBucket,
  WORLD,
  sanitizeArenaInput,
  sanitizeName,
  type JoinResult,
} from '../shared/protocol.ts';

export const DEFAULT_ALLOWED_ORIGINS = ['https://yaegerbomb42.github.io'];

export type ServerOptions = {
  port?: number;
  host?: string;
  allowedOrigins?: string[];
  maxArenas?: number;
  maxHumansPerArena?: number;
  log?: (msg: string) => void;
};

export type RunningServer = {
  io: Server;
  http: HttpServer;
  arenas: Arena[];
  port: number;
  close: () => Promise<void>;
};

const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export function originAllowed(origin: string | undefined, allowed: string[]): boolean {
  // Browsers always send Origin on WebSocket/CORS requests; a missing
  // Origin is a non-browser client (tests, curl), which CORS can't police.
  if (!origin) return true;
  return allowed.includes(origin) || LOCAL_ORIGIN.test(origin);
}

type SocketData = {
  playerId?: string;
  arenaIdx?: number;
  input?: TokenBucket;
  joins?: TokenBucket;
};

export function startServer(opts: ServerOptions = {}): Promise<RunningServer> {
  const allowed = opts.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS;
  const log = opts.log ?? ((m: string) => console.log(`[stickshot-arena] ${m}`));
  const maxArenas = Math.max(1, opts.maxArenas ?? 8);
  const maxHumans = Math.max(1, opts.maxHumansPerArena ?? MAX_HUMANS_PER_ARENA);
  const arenas: Arena[] = [new Arena()];
  const sockets = new Map<string, Socket>(); // playerId -> live socket

  const totalHumans = () => arenas.reduce((n, a) => n + a.humans, 0);
  const totalBots = () => arenas.reduce((n, a) => n + a.bots, 0);

  const http = createServer((req, res) => {
    if (req.url === '/healthz' || req.url === '/') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({
        ok: true,
        service: 'stickshot-mp',
        protocol: PROTOCOL_VERSION,
        arenas: arenas.length,
        players: totalHumans(),
        bots: totalBots(),
      }));
      return;
    }
    // Socket.IO handles /socket.io/*; anything else is a 404.
    if (!req.url?.startsWith('/socket.io')) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
    }
  });

  const io = new Server(http, {
    cors: {
      origin: (origin, cb) => cb(null, originAllowed(origin, allowed)),
      methods: ['GET', 'POST'],
    },
    allowRequest: (req: IncomingMessage, cb) => cb(null, originAllowed(req.headers.origin, allowed)),
    maxHttpBufferSize: 64 * 1024,
    pingInterval: 10_000,
    pingTimeout: 8_000,
    connectionStateRecovery: undefined,
  });

  /**
   * Join the busiest arena that still has a seat so a new player lands in
   * the match already running, not an empty shard. Opens a shard only when
   * every live arena is full.
   */
  const pickArena = (): number => {
    let best = -1;
    let bestHumans = -1;
    for (let i = 0; i < arenas.length; i++) {
      const n = arenas[i].humans;
      if (n < maxHumans && n > bestHumans) {
        best = i;
        bestHumans = n;
      }
    }
    if (best >= 0) return best;
    if (arenas.length < maxArenas) {
      arenas.push(new Arena());
      log(`overflow arena ${arenas.length - 1} opened`);
      return arenas.length - 1;
    }
    return -1;
  };

  const leaveCurrent = (socket: Socket) => {
    const data = socket.data as SocketData;
    if (!data.playerId || data.arenaIdx === undefined) return;
    arenas[data.arenaIdx]?.removePlayer(data.playerId);
    sockets.delete(data.playerId);
    socket.leave(`arena:${data.arenaIdx}`);
    data.playerId = undefined;
    data.arenaIdx = undefined;
  };

  io.on('connection', (socket) => {
    const now = Date.now();
    const data = socket.data as SocketData;
    data.input = new TokenBucket(90, 60, now); // ~30 Hz legit, burst headroom
    data.joins = new TokenBucket(5, 0.5, now);

    socket.on(EV.join, (req: unknown, ack: unknown) => {
      const reply = (res: JoinResult) => {
        if (typeof ack === 'function') ack(res);
      };
      if (!data.joins!.take(Date.now())) {
        return reply({ ok: false, error: 'rate_limited', message: 'Too many attempts. Wait a few seconds.' });
      }
      const r = (req ?? {}) as { v?: unknown; name?: unknown };
      if (r.v !== PROTOCOL_VERSION) {
        return reply({ ok: false, error: 'version', message: 'Your game is out of date. Refresh the page.' });
      }
      leaveCurrent(socket);
      const arenaIdx = pickArena();
      if (arenaIdx < 0) {
        return reply({ ok: false, error: 'server_full', message: 'The arena is full. Try again in a minute.' });
      }
      const name = sanitizeName(r.name, 'Player');
      const player = arenas[arenaIdx].addHuman(name);
      data.playerId = player.id;
      data.arenaIdx = arenaIdx;
      sockets.set(player.id, socket);
      socket.join(`arena:${arenaIdx}`);
      log(`${name} (${player.id}) joined arena ${arenaIdx} — ${arenas[arenaIdx].humans} humans, ${arenas[arenaIdx].bots} bots`);
      reply({
        ok: true,
        playerId: player.id,
        arena: arenaIdx,
        world: WORLD,
        tickHz: TICK_HZ,
        snapshotHz: SNAPSHOT_HZ,
      });
      // Immediate snapshot so the client renders the world without waiting.
      socket.emit(EV.snap, arenas[arenaIdx].snapshot(arenaIdx, Date.now(), false));
    });

    socket.on(EV.input, (raw: unknown) => {
      if (!data.playerId || data.arenaIdx === undefined) return;
      if (!data.input!.take(Date.now())) return;
      const inp = sanitizeArenaInput(raw);
      if (!inp) return;
      arenas[data.arenaIdx]?.setInput(data.playerId, inp);
    });

    socket.on(EV.leave, (ack?: unknown) => {
      leaveCurrent(socket);
      if (typeof ack === 'function') ack();
    });

    socket.on(EV.ping, (_t: unknown, ack: unknown) => {
      if (typeof ack === 'function') ack(Date.now());
    });

    socket.on('disconnect', () => leaveCurrent(socket));
  });

  // Fixed-timestep sim + snapshot broadcast. Accumulator keeps the tick
  // rate honest under timer jitter; capped so a stall can't spiral.
  const tickMs = 1000 / TICK_HZ;
  let snapCredit = 0; // fractional accumulator: exact SNAPSHOT_HZ over time
  let last = Date.now();
  let acc = 0;
  const loop = setInterval(() => {
    const now = Date.now();
    acc = Math.min(acc + (now - last), tickMs * 5);
    last = now;
    while (acc >= tickMs) {
      acc -= tickMs;
      snapCredit += SNAPSHOT_HZ / TICK_HZ;
      const sendSnap = snapCredit >= 1;
      if (sendSnap) snapCredit -= 1;
      for (let i = 0; i < arenas.length; i++) {
        const arena = arenas[i];
        arena.step(1 / TICK_HZ);
        if (sendSnap && arena.humans > 0) {
          io.to(`arena:${i}`).volatile.emit(EV.snap, arena.snapshot(i, now));
        }
      }
    }
    // Reap empty overflow shards (arena 0 is the persistent world).
    // Splicing shifts later indexes — retarget sockets or their inputs and
    // snapshots land in the wrong match (or none) while a game is running.
    for (let i = arenas.length - 1; i >= 1; i--) {
      if (arenas[i].humans !== 0) continue;
      arenas.splice(i, 1);
      for (const sock of io.sockets.sockets.values()) {
        const d = sock.data as SocketData;
        if (d.arenaIdx === undefined) continue;
        if (d.arenaIdx < i) continue;
        sock.leave(`arena:${d.arenaIdx}`);
        if (d.arenaIdx === i) {
          d.arenaIdx = undefined;
          d.playerId = undefined;
          continue;
        }
        d.arenaIdx -= 1;
        sock.join(`arena:${d.arenaIdx}`);
      }
      log(`overflow arena ${i} closed (empty)`);
    }
  }, Math.max(4, Math.floor(tickMs / 2)));
  loop.unref();

  return new Promise((resolve) => {
    http.listen(opts.port ?? 3790, opts.host ?? '0.0.0.0', () => {
      const addr = http.address();
      const port = typeof addr === 'object' && addr ? addr.port : opts.port ?? 3790;
      log(`listening on ${opts.host ?? '0.0.0.0'}:${port}; origins: ${allowed.join(', ')} + localhost`);
      resolve({
        io,
        http,
        arenas,
        port,
        close: () =>
          new Promise<void>((done) => {
            clearInterval(loop);
            io.close(() => done());
          }),
      });
    });
  });
}

const isMain = (() => {
  try {
    if (!process.argv[1]) return false;
    // Symlink-safe: compare real paths (macOS /var -> /private/var, /tmp -> /private/tmp).
    try {
      return realpathSync(process.argv[1]) === realpathSync(new URL(import.meta.url));
    } catch {
      return import.meta.url === pathToFileURL(process.argv[1]).href;
    }
  } catch {
    return false;
  }
})();

if (isMain) {
  const origins = (process.env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const srv = await startServer({
    port: Number(process.env.PORT) || 3790,
    host: process.env.HOST || '0.0.0.0',
    allowedOrigins: origins.length ? origins : DEFAULT_ALLOWED_ORIGINS,
    maxArenas: Number(process.env.MAX_ARENAS) || Number(process.env.MAX_ROOMS) || 8,
  });
  const stop = () => {
    srv.close().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
