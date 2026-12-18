/**
 * StickShot arena server (Socket.IO) — server-authoritative.
 *
 * One persistent open world (server/sim.ts); an overflow shard opens only
 * when the main arena passes MAX_HUMANS_PER_ARENA humans. A join carrying a
 * valid invite code lands in that private room instead (created on demand,
 * same caps, separate from the global shard index space). Join is instant:
 *   join {v, name, room?} -> ack {ok, playerId, arena, room, world, tickHz, snapshotHz}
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
import { randomBytes } from 'node:crypto';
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
  sanitizeRoomCode,
  type JoinResult,
} from '../shared/protocol.ts';

export const DEFAULT_ALLOWED_ORIGINS = ['https://yaegerbomb42.github.io'];

export type ServerOptions = {
  port?: number;
  host?: string;
  allowedOrigins?: string[];
  maxArenas?: number;
  maxHumansPerArena?: number;
  /** Cap on concurrent private room codes (default 64). */
  maxNamedRooms?: number;
  /** Reap a private room this long after its last human leaves (default 60 s). */
  roomIdleMs?: number;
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
  /** Global shard index (undefined while in a private room). */
  arenaIdx?: number;
  /** Private room code (undefined while in the global arena space). */
  roomCode?: string;
  /** Reconnect token issued at join (see SessionRecord). */
  session?: string;
  input?: TokenBucket;
  joins?: TokenBucket;
  pings?: TokenBucket;
  ipKey?: string | null;
  joinTimer?: ReturnType<typeof setTimeout>;
};

/** A private invite-code arena. `lastHumanAt` drives idle reaping. */
type NamedRoom = { arena: Arena; lastHumanAt: number };

/**
 * Saved between disconnect and reconnect: the room and score survive a
 * brief drop (default 60 s grace) so a returning socket resumes seamlessly.
 */
type SessionRecord = {
  /** '' for the global open arena, else the private room code. */
  room: string;
  name: string;
  kills: number;
  deaths: number;
  expires: ReturnType<typeof setTimeout> | null;
};

function makeSessionToken(): string {
  return randomBytes(16).toString('hex');
}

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
  const maxNamedRooms = Math.max(1, opts.maxNamedRooms ?? 64);
  const roomIdleMs = Math.max(0, opts.roomIdleMs ?? 60_000);
  const maxConnections = Math.max(1, opts.maxConnections ?? 512);
  const maxPerIp = Math.max(1, opts.maxConnectionsPerIp ?? 12);
  const trustProxy = opts.trustProxy ?? false;
  const joinTimeoutMs = opts.joinTimeoutMs ?? 30_000;
  // Monotonic arena sequence feeds id prefixes so combatant ids stay unique
  // across the open world, overflow shards and private rooms alike.
  let arenaSeq = 0;
  const makeArena = (): Arena => new Arena({ idPrefix: arenaSeq++ === 0 ? '' : `a${arenaSeq}-` });
  const arenas: Arena[] = [makeArena()];
  // Private invite rooms live outside the arenas[] index space so overflow
  // shard reaping/splicing never has to retarget them.
  const namedRooms = new Map<string, NamedRoom>();
  const sessions = new Map<string, SessionRecord>(); // token -> reconnect record
  const sockets = new Map<string, Socket>(); // playerId -> live socket
  const perIp = new Map<string, number>(); // clientIpKey -> live sockets

  const totalHumans = () =>
    arenas.reduce((n, a) => n + a.humans, 0) +
    [...namedRooms.values()].reduce((n, r) => n + r.arena.humans, 0);
  const totalBots = () =>
    arenas.reduce((n, a) => n + a.bots, 0) +
    [...namedRooms.values()].reduce((n, r) => n + r.arena.bots, 0);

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
        rooms: namedRooms.size,
        players: totalHumans(),
        bots: totalBots(),
        /** Live counts for the open world (client player-count HUD source). */
        open: { humans: arenas[0].humans, bots: arenas[0].bots },
        /** Per-room live counts (humans + bots) for named invite rooms. */
        roomCounts: [...namedRooms.entries()].map(([code, r]) => ({
          room: code, humans: r.arena.humans, bots: r.arena.bots,
        })),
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
      arenas.push(makeArena());
      log(`overflow arena ${arenas.length - 1} opened`);
      return arenas.length - 1;
    }
    return -1;
  };

  const leaveCurrent = (socket: Socket) => {
    const data = socket.data as SocketData;
    const playerId = data.playerId;
    if (!playerId) return;
    const roomCode = data.roomCode;
    const current = roomCode !== undefined
      ? namedRooms.get(roomCode)?.arena
      : data.arenaIdx !== undefined ? arenas[data.arenaIdx] : undefined;
    const player = current?.players.get(playerId);
    if (player && !player.bot && data.session) {
      // Remember room + score so a reconnect (new socket, same token)
      // lands back in the same arena seamlessly.
      const prev = sessions.get(data.session);
      if (prev?.expires) clearTimeout(prev.expires);
      const rec: SessionRecord = {
        room: roomCode ?? '',
        name: player.name,
        kills: player.kills,
        deaths: player.deaths,
        expires: null,
      };
      rec.expires = setTimeout(() => sessions.delete(data.session!), roomIdleMs);
      rec.expires.unref();
      sessions.set(data.session, rec);
    }
    if (roomCode !== undefined) {
      const room = namedRooms.get(roomCode);
      room?.arena.removePlayer(playerId);
      // Idle grace for reconnects starts when the last human leaves.
      if (room && room.arena.humans === 0) room.lastHumanAt = Date.now();
      socket.leave(`room:${roomCode}`);
      data.roomCode = undefined;
    } else if (data.arenaIdx !== undefined) {
      arenas[data.arenaIdx]?.removePlayer(playerId);
      socket.leave(`arena:${data.arenaIdx}`);
      data.arenaIdx = undefined;
    }
    sockets.delete(playerId);
    data.playerId = undefined;
    data.session = undefined;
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
      const r = (req ?? {}) as { v?: unknown; name?: unknown; room?: unknown; session?: unknown };
      if (r.v !== PROTOCOL_VERSION) {
        return reply({ ok: false, error: 'version', message: 'Your game is out of date. Refresh the page.' });
      }
      leaveCurrent(socket);
      // Reconnect: a known session token pins the room even when the client
      // omitted ?room=, and its saved score is restored below.
      const incomingSession = typeof r.session === 'string' ? r.session.slice(0, 64) : '';
      const saved = incomingSession ? sessions.get(incomingSession) : undefined;
      const requestedRoom = sanitizeRoomCode(r.room) ?? (saved?.room ? sanitizeRoomCode(saved.room) : null);
      // A valid invite code joins/creates its own arena; anything else
      // falls back to the global open world (pickArena).
      const roomCode = requestedRoom;
      let arenaIdx = -1;
      let arena: Arena;
      if (roomCode) {
        let room = namedRooms.get(roomCode);
        if (!room) {
          if (namedRooms.size >= maxNamedRooms) {
            return reply({ ok: false, error: 'server_full', message: 'No room slots left. Try again in a minute.' });
          }
          room = { arena: makeArena(), lastHumanAt: Date.now() };
          namedRooms.set(roomCode, room);
          log(`private room ${roomCode} opened`);
        }
        if (room.arena.humans >= maxHumans) {
          return reply({ ok: false, error: 'server_full', message: 'That room is full. Try again in a minute.' });
        }
        arena = room.arena;
        room.lastHumanAt = Date.now();
      } else {
        arenaIdx = pickArena();
        if (arenaIdx < 0) {
          return reply({ ok: false, error: 'server_full', message: 'The arena is full. Try again in a minute.' });
        }
        arena = arenas[arenaIdx];
      }
      // Restore the score only when the saved session belongs to this room.
      const resume = saved && saved.room === (roomCode ?? '') ? saved : undefined;
      const name = sanitizeName(r.name, resume?.name ?? saved?.name ?? 'Player');
      const player = arena.addHuman(name);
      if (resume) {
        player.kills = resume.kills;
        player.deaths = resume.deaths;
        if (resume.expires) clearTimeout(resume.expires);
        sessions.delete(incomingSession);
      } else if (saved?.expires) {
        clearTimeout(saved.expires);
        sessions.delete(incomingSession);
      }
      const session = resume ? incomingSession : makeSessionToken();
      clearTimeout(data.joinTimer);
      data.playerId = player.id;
      data.arenaIdx = roomCode ? undefined : arenaIdx;
      data.roomCode = roomCode ?? undefined;
      data.session = session;
      sockets.set(player.id, socket);
      socket.join(roomCode ? `room:${roomCode}` : `arena:${arenaIdx}`);
      log(roomCode
        ? `${name} (${player.id}) joined room ${roomCode}${resume ? ' (reconnected)' : ''} — ${arena.humans} humans, ${arena.bots} bots`
        : `${name} (${player.id}) joined arena ${arenaIdx}${resume ? ' (reconnected)' : ''} — ${arena.humans} humans, ${arena.bots} bots`);
      reply({
        ok: true,
        playerId: player.id,
        arena: arenaIdx,
        room: roomCode,
        world: WORLD,
        tickHz: TICK_HZ,
        snapshotHz: SNAPSHOT_HZ,
        session,
        name: player.name,
      });
      // Immediate snapshot so the client renders the world without waiting.
      socket.emit(EV.snap, arena.snapshot(arenaIdx, Date.now(), false));
    });

    socket.on(EV.rename, (req: unknown, ack: unknown) => {
      // Mid-session rename: the client auto-generates a name on join and
      // lets the player edit it later without disconnecting.
      if (!data.playerId) {
        if (typeof ack === 'function') ack({ ok: false });
        return;
      }
      const arena = data.roomCode !== undefined
        ? namedRooms.get(data.roomCode)?.arena
        : data.arenaIdx !== undefined ? arenas[data.arenaIdx] : undefined;
      const r = (req ?? {}) as { name?: unknown };
      const name = sanitizeName(r.name, '');
      if (!arena || !name) {
        if (typeof ack === 'function') ack({ ok: false, error: 'bad_name' });
        return;
      }
      arena.renamePlayer(data.playerId, name);
      if (typeof ack === 'function') ack({ ok: true, name });
    });

    socket.on(EV.input, (raw: unknown) => {
      if (!data.playerId) return;
      const arena = data.roomCode !== undefined
        ? namedRooms.get(data.roomCode)?.arena
        : data.arenaIdx !== undefined ? arenas[data.arenaIdx] : undefined;
      if (!arena) return;
      if (!data.input!.take(Date.now())) return;
      const inp = sanitizeArenaInput(raw);
      if (!inp) return;
      arena.setInput(data.playerId, inp);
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
      for (const [code, room] of namedRooms) {
        room.arena.step(1 / TICK_HZ);
        if (room.arena.humans === 0) {
          room.arena.drainEvents();
        } else {
          room.lastHumanAt = now;
        }
        if (sendSnap && room.arena.humans > 0) {
          io.to(`room:${code}`).volatile.emit(EV.snap, room.arena.snapshot(-1, now));
        }
      }
    }
    // Reap idle private rooms. The grace window after the last human
    // leaves keeps a briefly-dropped player's invite link alive.
    const reapNow = Date.now();
    for (const [code, room] of namedRooms) {
      if (room.arena.humans !== 0 || reapNow - room.lastHumanAt < roomIdleMs) continue;
      namedRooms.delete(code);
      for (const sock of io.sockets.sockets.values()) {
        const d = sock.data as SocketData;
        if (d.roomCode !== code) continue;
        sock.leave(`room:${code}`);
        d.roomCode = undefined;
        d.playerId = undefined;
      }
      log(`private room ${code} closed (idle)`);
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
