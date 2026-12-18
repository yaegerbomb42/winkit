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
 *   MAX_CONNECTIONS   global socket cap (default 512)
 *   MAX_CONNECTIONS_PER_IP  per-client-IP socket cap (default 12)
 *   TRUST_PROXY       "1" when only a reverse proxy can reach this port:
 *                     per-IP caps then key on the last X-Forwarded-For
 *                     entry (the one the proxy appended, unspoofable by
 *                     the client). Without it the socket address is used
 *                     and private/loopback addresses are exempt, so a
 *                     proxy that forgets XFF can't lock everyone out.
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
  /** Global live-socket cap (default 512). */
  maxConnections?: number;
  /** Live sockets per client IP (default 12); see clientIpKey. */
  maxConnectionsPerIp?: number;
  /** Key per-IP caps on X-Forwarded-For (only behind a trusted proxy). */
  trustProxy?: boolean;
  /** Disconnect sockets that never join within this long (default 30 s; 0 = off). */
  joinTimeoutMs?: number;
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
  pings?: TokenBucket;
  ipKey?: string | null;
  joinTimer?: ReturnType<typeof setTimeout>;
};

const IP_CHARS = /^[0-9a-fA-F:.]{3,45}$/;

function normalizeIp(raw: string): string {
  const ip = raw.trim().toLowerCase();
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

function isPrivateIp(ip: string): boolean {
  if (ip === '::1' || ip.startsWith('fe8') || ip.startsWith('fe9') ||
      ip.startsWith('fea') || ip.startsWith('feb')) return true; // loopback/link-local v6
  if (/^f[cd][0-9a-f]{2}:/.test(ip)) return true; // unique-local v6
  const m = /^(\d{1,3})\.(\d{1,3})\./.exec(ip);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return a === 127 || a === 10 || (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254) || a === 0;
}

/**
 * Rate-limit identity for a socket, or null when exempt. Behind a trusted
 * proxy the LAST X-Forwarded-For entry is the client the proxy saw — any
 * earlier entries are client-supplied and spoofable. Direct private/
 * loopback peers are exempt: in production that address is the proxy
 * itself (every player would share one bucket), and locally it's dev.
 * The global connection cap still bounds those cases.
 */
export function clientIpKey(
  remote: string | undefined,
  forwardedFor: string | string[] | undefined,
  trustProxy: boolean,
): string | null {
  if (trustProxy && forwardedFor) {
    const last = (Array.isArray(forwardedFor) ? forwardedFor.join(',') : forwardedFor)
      .split(',').pop() ?? '';
    const ip = normalizeIp(last);
    if (IP_CHARS.test(ip) && (ip.includes('.') || ip.includes(':'))) {
      return isPrivateIp(ip) ? null : ip;
    }
    // Malformed XFF: fall through to the socket address.
  }
  if (!remote) return null;
  const ip = normalizeIp(remote);
  if (!IP_CHARS.test(ip) || isPrivateIp(ip)) return null;
  return ip;
}

export function startServer(opts: ServerOptions = {}): Promise<RunningServer> {
  const allowed = opts.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS;
  const log = opts.log ?? ((m: string) => console.log(`[stickshot-arena] ${m}`));
  const maxArenas = Math.max(1, opts.maxArenas ?? 8);
  const maxHumans = Math.max(1, opts.maxHumansPerArena ?? MAX_HUMANS_PER_ARENA);
  const maxConnections = Math.max(1, opts.maxConnections ?? 512);
  const maxPerIp = Math.max(1, opts.maxConnectionsPerIp ?? 12);
  const trustProxy = opts.trustProxy ?? false;
  const joinTimeoutMs = opts.joinTimeoutMs ?? 30_000;
  const arenas: Arena[] = [new Arena()];
  const sockets = new Map<string, Socket>(); // playerId -> live socket
  const perIp = new Map<string, number>(); // clientIpKey -> live sockets

  const totalHumans = () => arenas.reduce((n, a) => n + a.humans, 0);
  const totalBots = () => arenas.reduce((n, a) => n + a.bots, 0);

  const http = createServer((req, res) => {
    let pathname = req.url ?? '';
    try { pathname = new URL(pathname, 'http://localhost').pathname; } catch { /* keep raw */ }
    if (pathname === '/healthz' || pathname === '/') {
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
    // Connection caps: per-socket buckets can't stop one host opening
    // enough sockets to fill every arena seat (or exhaust file handles).
    if (io.sockets.sockets.size > maxConnections) {
      log(`connection refused: global cap ${maxConnections}`);
      socket.disconnect(true);
      return;
    }
    data.ipKey = clientIpKey(
      socket.handshake.address,
      socket.handshake.headers['x-forwarded-for'],
      trustProxy,
    );
    if (data.ipKey) {
      const n = (perIp.get(data.ipKey) ?? 0) + 1;
      if (n > maxPerIp) {
        log(`connection refused: per-IP cap ${maxPerIp} for ${data.ipKey}`);
        socket.disconnect(true);
        return;
      }
      perIp.set(data.ipKey, n);
    }
    data.input = new TokenBucket(90, 60, now); // ~30 Hz legit, burst headroom
    data.joins = new TokenBucket(5, 0.5, now);
    data.pings = new TokenBucket(10, 5, now);

    // Sockets that never join (port scans, stuck tabs, seat squatters
    // pre-join) don't get to hold a connection forever.
    const armJoinTimer = () => {
      if (joinTimeoutMs <= 0) return;
      clearTimeout(data.joinTimer);
      data.joinTimer = setTimeout(() => {
        if (!data.playerId) socket.disconnect(true);
      }, joinTimeoutMs);
      data.joinTimer.unref();
    };
    armJoinTimer();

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
      clearTimeout(data.joinTimer);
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
      armJoinTimer(); // back to lobby: same never-join deadline applies
      if (typeof ack === 'function') ack();
    });

    socket.on(EV.ping, (_t: unknown, ack: unknown) => {
      if (!data.pings!.take(Date.now())) return;
      if (typeof ack === 'function') ack(Date.now());
    });

    socket.on('disconnect', () => {
      clearTimeout(data.joinTimer);
      if (data.ipKey) {
        const n = (perIp.get(data.ipKey) ?? 1) - 1;
        if (n <= 0) perIp.delete(data.ipKey);
        else perIp.set(data.ipKey, n);
        data.ipKey = null;
      }
      leaveCurrent(socket);
    });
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
        // No humans => no snapshot drain; drop bot-vs-bot events instead
        // of handing the next joiner a backlog of stale kill-feed entries.
        if (arena.humans === 0) arena.drainEvents();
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
    maxConnections: Number(process.env.MAX_CONNECTIONS) || 512,
    maxConnectionsPerIp: Number(process.env.MAX_CONNECTIONS_PER_IP) || 12,
    trustProxy: process.env.TRUST_PROXY === '1',
  });
  const stop = () => {
    srv.close().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
