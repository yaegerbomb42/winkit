/**
 * StickShot multiplayer relay server (Socket.IO).
 *
 * Owns rooms/slots/reconnects (server/rooms.ts) and relays traffic:
 *   guest  --mp:input-->  server  --mp:input {slot, inp}-->  host
 *   host   --mp:snap--->  server  --mp:snap (volatile)--->   guests
 * It never runs the game. Env:
 *   PORT              listen port (default 3790)
 *   HOST              bind address (default 0.0.0.0; the container is
 *                     published on 127.0.0.1 only, see deploy/)
 *   ALLOWED_ORIGINS   comma list of browser origins (default github.io +
 *                     localhost dev). Any http://localhost:* / 127.0.0.1:*
 *                     origin is always allowed for local play.
 *   MAX_ROOMS         default 500
 */

import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Server, type Socket } from 'socket.io';
import { RoomManager, type Room } from './rooms.ts';
import {
  ERROR_MESSAGES,
  EV,
  PROTOCOL_VERSION,
  TokenBucket,
  sanitizeInput,
  type ClosedReason,
  type JoinResult,
} from '../shared/protocol.ts';

export const DEFAULT_ALLOWED_ORIGINS = ['https://yaegerbomb42.github.io'];

export type ServerOptions = {
  port?: number;
  host?: string;
  allowedOrigins?: string[];
  maxRooms?: number;
  graceMs?: number;
  sweepMs?: number;
  log?: (msg: string) => void;
};

export type RunningServer = {
  io: Server;
  http: HttpServer;
  rooms: RoomManager;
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

type SocketData = { playerId?: string; input?: TokenBucket; snap?: TokenBucket; joins?: TokenBucket };

export function startServer(opts: ServerOptions = {}): Promise<RunningServer> {
  const allowed = opts.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS;
  const log = opts.log ?? ((m: string) => console.log(`[stickshot-mp] ${m}`));
  const rooms = new RoomManager({
    maxRooms: opts.maxRooms,
    graceMs: opts.graceMs,
    secret: () => randomBytes(18).toString('base64url'),
  });
  const sockets = new Map<string, Socket>(); // playerId -> live socket

  const http = createServer((req, res) => {
    if (req.url === '/healthz' || req.url === '/') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ ok: true, service: 'stickshot-mp', protocol: PROTOCOL_VERSION, rooms: rooms.roomCount, players: rooms.playerCount }));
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
    maxHttpBufferSize: 256 * 1024,
    pingInterval: 10_000,
    pingTimeout: 8_000,
    connectionStateRecovery: undefined,
  });

  const broadcastState = (room: Room) => {
    io.to(room.code).emit(EV.state, rooms.state(room));
  };

  const closeRoom = (room: Room, reason: ClosedReason) => {
    io.to(room.code).emit(EV.closed, { reason });
    for (const p of room.players) {
      const s = sockets.get(p.id);
      if (s) {
        s.leave(room.code);
        (s.data as SocketData).playerId = undefined;
      }
      sockets.delete(p.id);
    }
    log(`room ${room.code} closed (${reason})`);
  };

  const bindPlayer = (socket: Socket, room: Room, playerId: string) => {
    const prev = sockets.get(playerId);
    if (prev && prev.id !== socket.id) {
      // Same player reconnected from a new socket: retire the old one.
      (prev.data as SocketData).playerId = undefined;
      prev.leave(room.code);
      prev.disconnect(true);
    }
    sockets.set(playerId, socket);
    (socket.data as SocketData).playerId = playerId;
    socket.join(room.code);
  };

  const leaveCurrent = (socket: Socket) => {
    const pid = (socket.data as SocketData).playerId;
    if (!pid) return;
    const r = rooms.leave(pid);
    (socket.data as SocketData).playerId = undefined;
    sockets.delete(pid);
    socket.leave(r?.room.code ?? '');
    if (!r) return;
    if (r.closed) closeRoom(r.room, 'host_left');
    else broadcastState(r.room);
  };

  io.on('connection', (socket) => {
    const now = Date.now();
    const data = socket.data as SocketData;
    data.input = new TokenBucket(90, 60, now);
    data.snap = new TokenBucket(60, 40, now);
    data.joins = new TokenBucket(5, 0.5, now);

    const reply = (ack: unknown, res: JoinResult) => {
      if (typeof ack === 'function') ack(res);
    };
    const bad = (ack: unknown, code: 'bad_request' | 'version' | 'rate_limited') =>
      reply(ack, { ok: false, error: code, message: ERROR_MESSAGES[code] });

    socket.on(EV.create, (req: unknown, ack: unknown) => {
      const r = (req ?? {}) as { v?: unknown; name?: unknown };
      if (!data.joins!.take(Date.now())) return bad(ack, 'rate_limited');
      if (r.v !== PROTOCOL_VERSION) return bad(ack, 'version');
      leaveCurrent(socket);
      const res = rooms.create(r.name);
      if (!res.ok) return reply(ack, res);
      bindPlayer(socket, res.room, res.player.id);
      log(`room ${res.room.code} created`);
      reply(ack, { ok: true, code: res.room.code, playerId: res.player.id, token: res.player.token, slot: res.player.slot, rejoined: false, state: rooms.state(res.room) });
      broadcastState(res.room);
    });

    socket.on(EV.autoJoin, (req: unknown, ack: unknown) => {
      const r = (req ?? {}) as { v?: unknown; name?: unknown; code?: unknown };
      if (!data.joins!.take(Date.now())) return bad(ack, 'rate_limited');
      if (r.v !== PROTOCOL_VERSION) return bad(ack, 'version');
      leaveCurrent(socket);
      const res = rooms.autoJoin(r.name, r.code);
      if (!res.ok) return reply(ack, res);
      bindPlayer(socket, res.room, res.player.id);
      log(`room ${res.room.code}: slot ${res.player.slot} auto-joined (${res.room.players.length} players)`);
      reply(ack, { ok: true, code: res.room.code, playerId: res.player.id, token: res.player.token, slot: res.player.slot, rejoined: res.rejoined, state: rooms.state(res.room) });
      broadcastState(res.room);
    });

    socket.on(EV.join, (req: unknown, ack: unknown) => {
      const r = (req ?? {}) as { v?: unknown; code?: unknown; name?: unknown; token?: unknown };
      if (!data.joins!.take(Date.now())) return bad(ack, 'rate_limited');
      if (r.v !== PROTOCOL_VERSION) return bad(ack, 'version');
      const current = data.playerId ? rooms.roomOf(data.playerId) : undefined;
      if (current && current.code !== String(r.code ?? '').toUpperCase()) leaveCurrent(socket);
      const res = rooms.join(r.code, r.name, r.token);
      if (!res.ok) return reply(ack, res);
      bindPlayer(socket, res.room, res.player.id);
      log(`room ${res.room.code}: slot ${res.player.slot} ${res.rejoined ? 'rejoined' : 'joined'} (${res.room.players.length} players)`);
      reply(ack, { ok: true, code: res.room.code, playerId: res.player.id, token: res.player.token, slot: res.player.slot, rejoined: res.rejoined, state: rooms.state(res.room) });
      broadcastState(res.room);
    });

    socket.on(EV.leave, (ack?: unknown) => {
      leaveCurrent(socket);
      // Ack lets the browser close its socket only after the server has
      // actually removed the player, instead of leaving a ghost slot.
      if (typeof ack === 'function') ack();
    });

    socket.on(EV.input, (raw: unknown) => {
      const pid = data.playerId;
      if (!pid || !data.input!.take(Date.now())) return;
      const room = rooms.roomOf(pid);
      const me = rooms.playerById(pid);
      if (!room || !me || room.hostId === pid) return;
      const inp = sanitizeInput(raw);
      if (!inp) return;
      const host = sockets.get(room.hostId);
      host?.emit(EV.input, { slot: me.slot, inp });
    });

    socket.on(EV.snap, (snap: unknown) => {
      const pid = data.playerId;
      if (!pid || !snap || typeof snap !== 'object' || !data.snap!.take(Date.now())) return;
      const room = rooms.roomOf(pid);
      if (!room || room.hostId !== pid) return;
      socket.to(room.code).volatile.emit(EV.snap, snap);
    });

    socket.on(EV.ping, (_t: unknown, ack: unknown) => {
      if (typeof ack === 'function') ack(Date.now());
    });

    socket.on('disconnect', () => {
      const pid = data.playerId;
      if (!pid || sockets.get(pid) !== socket) return;
      sockets.delete(pid);
      const room = rooms.disconnect(pid);
      if (room) broadcastState(room);
    });
  });

  const sweepTimer = setInterval(() => {
    for (const r of rooms.sweep()) {
      if (r.closed) closeRoom(r.room, 'host_left');
      else broadcastState(r.room);
    }
  }, opts.sweepMs ?? 2_000);
  sweepTimer.unref();

  return new Promise((resolve) => {
    http.listen(opts.port ?? 3790, opts.host ?? '0.0.0.0', () => {
      const addr = http.address();
      const port = typeof addr === 'object' && addr ? addr.port : opts.port ?? 3790;
      log(`listening on ${opts.host ?? '0.0.0.0'}:${port}; origins: ${allowed.join(', ')} + localhost`);
      resolve({
        io,
        http,
        rooms,
        port,
        close: () =>
          new Promise<void>((done) => {
            clearInterval(sweepTimer);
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
    maxRooms: Number(process.env.MAX_ROOMS) || 500,
  });
  const stop = () => {
    srv.close().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
