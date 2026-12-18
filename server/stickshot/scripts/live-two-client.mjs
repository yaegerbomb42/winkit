#!/usr/bin/env node
/**
 * Live two-client verification for the protocol-v2 StickShot arena.
 *
 * Not the same thing as live-smoke.mjs: that one drives the protocol-v1
 * relay (create/join room, relay one input/snapshot). This one is the
 * production proof for the v2 arena server:
 *
 *   join {v:2, name, room?} -> ack {ok, playerId, arena, room?, world, ...}
 *   input {seq, ...} ~30 Hz
 *   snap {tick, players, projectiles, bombs, items, events} 20 Hz
 *
 * It checks that two clients join the same arena/room, each sees the
 * other in snapshots, snapshots actually stream (>20 each), a player
 * moves when driven, projectiles appear when firing, and bots fill the
 * arena when only two humans are present. Read-only in spirit: it joins
 * a throwaway room and disconnects; it never changes server config.
 *
 *   node scripts/live-two-client.mjs                 # random isolated room
 *   node scripts/live-two-client.mjs --global        # the open arena
 *   node scripts/live-two-client.mjs --room ABCD     # explicit room code
 *   node scripts/live-two-client.mjs --url http://localhost:3790 --path /socket.io
 *
 * Proxy: if https_proxy/HTTPS_PROXY is set, tries to load https-proxy-agent
 * (optional, never a dependency) and pass it to both the health request and
 * the Socket.IO clients. If the module is absent it says so and connects
 * directly instead of crashing.
 *
 * Exit code: 0 on TWO-CLIENT PASS, 1 on TWO-CLIENT FAIL. Hard 20 s cap.
 */
import http from 'node:http';
import https from 'node:https';
import { randomBytes } from 'node:crypto';

const DEFAULT_URL = 'https://147-224-158-118.sslip.io';
const DEFAULT_PATH = '/stickshot/socket.io';
const HARD_TIMEOUT_MS = 20_000;
const CONNECT_TIMEOUT_MS = 6_000;
const JOIN_TIMEOUT_MS = 6_000;
const DRIVE_MS = 2_600;
const INPUT_HZ = 30;
const PROTOCOL_VERSION = 2;

const USAGE = `Usage: node scripts/live-two-client.mjs [options]

Live two-client check against a running StickShot v2 arena.

Options:
  --room CODE   join this room (default: generate a random one, isolated pair)
  --global      join the open arena instead of a room (no room field)
  --url ORIGIN  server origin (default ${DEFAULT_URL})
  --path PATH   Socket.IO path (default ${DEFAULT_PATH})
  -h, --help    show this help

Env: https_proxy/HTTPS_PROXY is honoured when https-proxy-agent is
installed; otherwise the connection is direct. Exit 0 = pass, 1 = fail.`;

function parseArgs(argv) {
  const out = { room: null, global: false, url: DEFAULT_URL, path: DEFAULT_PATH, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const [flag, inline] = arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, null];
    const value = () => {
      if (inline !== null) return inline;
      const v = argv[++i];
      if (v === undefined) throw new Error(`${flag} needs a value`);
      return v;
    };
    switch (flag) {
      case '--room': out.room = value(); break;
      case '--global': out.global = true; break;
      case '--url': out.url = value(); break;
      case '--path': out.path = value(); break;
      case '-h':
      case '--help': out.help = true; break;
      default: throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (out.room && out.global) throw new Error('--room and --global are mutually exclusive');
  out.url = out.url.replace(/\/+$/, '');
  out.path = out.path.replace(/\/+$/, '') || '/socket.io';
  return out;
}

function getJson(url, agent, timeoutMs = 5_000) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'http:' ? http : https;
    const req = mod.get(u, { agent, headers: { accept: 'application/json' } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        if (res.statusCode !== 200) {
          reject(new Error(`HTTP ${res.statusCode} from ${url}: ${body.slice(0, 200)}`));
          return;
        }
        try { resolve(JSON.parse(body)); } catch { reject(new Error(`non-JSON from ${url}: ${body.slice(0, 200)}`)); }
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`timeout after ${timeoutMs}ms`)));
    req.on('error', reject);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Does no_proxy cover this target? (comma list, exact host or domain suffix) */
function proxyBypassed(target, noProxy) {
  const strip = (h) => h.replace(/^\[|\]$/g, '');
  const host = strip(new URL(target).hostname);
  return noProxy.some((raw) => {
    const entry = strip(raw.trim());
    if (!entry) return false;
    if (entry === '*') return true;
    const e = entry.startsWith('.') ? entry.slice(1) : entry;
    return host === e || host.endsWith(`.${e}`);
  });
}

function waitConnected(sock, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}: connect timeout`)), CONNECT_TIMEOUT_MS);
    const done = (err) => {
      clearTimeout(timer);
      sock.off('connect', onConnect);
      sock.off('connect_error', onError);
      if (err) reject(err); else resolve();
    };
    const onConnect = () => done(null);
    const onError = (err) => done(new Error(`${label}: connect_error: ${err?.message ?? err}`));
    sock.once('connect', onConnect);
    sock.once('connect_error', onError);
  });
}

function emitAck(sock, event, payload, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}: ${event} ack timeout`)), timeoutMs);
    sock.emit(event, payload, (res) => {
      clearTimeout(timer);
      resolve(res);
    });
  });
}

function newStats(label, name) {
  return {
    label, name, selfId: null, otherId: null,
    snaps: 0, otherSeen: false, botsMax: 0, projectilesMax: 0,
    minX: Infinity, maxX: -Infinity, last: null,
  };
}

function attachSnapHandler(sock, stats) {
  sock.on('snap', (snap) => {
    if (!snap || typeof snap !== 'object') return;
    stats.snaps += 1;
    const players = Array.isArray(snap.players) ? snap.players : [];
    const bots = players.filter((p) => p?.bot).length;
    if (bots > stats.botsMax) stats.botsMax = bots;
    const projectiles = Array.isArray(snap.projectiles) ? snap.projectiles.length : 0;
    if (projectiles > stats.projectilesMax) stats.projectilesMax = projectiles;
    if (stats.otherId && players.some((p) => p?.id === stats.otherId)) stats.otherSeen = true;
    const me = players.find((p) => p?.id === stats.selfId);
    if (me && Number.isFinite(me.x)) {
      if (me.x < stats.minX) stats.minX = me.x;
      if (me.x > stats.maxX) stats.maxX = me.x;
      stats.last = { x: me.x, y: me.y, hp: me.hp, dead: !!me.dead };
    }
  });
}

/** Hold an input at ~30 Hz for `ms`, then stop. */
async function drive(sock, base, ms) {
  let seq = 0;
  const send = () => sock.emit('input', { seq: seq++, ...base });
  send();
  const timer = setInterval(send, Math.round(1000 / INPUT_HZ));
  await sleep(ms);
  clearInterval(timer);
  // One neutral frame so the server doesn't keep the last held keys.
  sock.emit('input', {
    seq: seq++, left: false, right: false, jump: false, dodge: false,
    shield: false, attack: false, fire: false, bomb: false, aimAngle: base.aimAngle,
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return 0;
  }

  let io;
  try {
    ({ io } = await import('socket.io-client'));
  } catch {
    throw new Error('socket.io-client is not installed; run npm install in server/stickshot');
  }

  const suffix = randomBytes(3).toString('hex');
  const room = args.global ? null : (args.room || `verify-${suffix}`);
  const nameA = `VA-${suffix}`;
  const nameB = `VB-${suffix}`;
  const healthUrl = `${args.url}/stickshot-healthz`;

  // Optional proxy agent, only if the environment asks for one.
  const proxyUrl = process.env.https_proxy || process.env.HTTPS_PROXY || '';
  const noProxy = (process.env.no_proxy || process.env.NO_PROXY || '').split(',');
  let agent;
  if (proxyUrl && proxyBypassed(args.url, noProxy)) {
    console.log('proxy: https_proxy set but no_proxy covers this host; connecting directly');
  } else if (proxyUrl) {
    try {
      const mod = await import('https-proxy-agent');
      const HttpsProxyAgent = mod.HttpsProxyAgent ?? mod.default;
      if (!HttpsProxyAgent) throw new Error('no HttpsProxyAgent export');
      agent = new HttpsProxyAgent(proxyUrl);
      console.log('proxy: https_proxy set, using https-proxy-agent');
    } catch {
      console.log('note: https_proxy is set but https-proxy-agent is not installed; connecting directly');
    }
  }

  console.log(`url: ${args.url}`);
  console.log(`path: ${args.path}`);
  console.log(room ? `mode: room ${room}` : 'mode: global (open arena)');

  const health = await getJson(healthUrl, agent);
  console.log(`health: ${JSON.stringify(health)}`);
  if (!health || health.ok !== true) throw new Error(`health check not ok: ${JSON.stringify(health)}`);

  const sockets = [];
  const failures = [];
  try {
    const connectAndJoin = async (name) => {
      const t0 = Date.now();
      const sock = io(args.url, {
        path: args.path,
        agent,
        reconnection: false,
        timeout: CONNECT_TIMEOUT_MS,
        forceNew: true,
      });
      sockets.push(sock);
      await waitConnected(sock, name);
      const payload = { v: PROTOCOL_VERSION, name, ...(room ? { room } : {}) };
      const ack = await emitAck(sock, 'join', payload, JOIN_TIMEOUT_MS, name);
      const joinMs = Date.now() - t0;
      if (!ack || ack.ok !== true) {
        throw new Error(`${name}: join rejected: ${ack?.message ?? ack?.error ?? 'no ack'}`);
      }
      return { sock, ack, joinMs };
    };

    const a = await connectAndJoin(nameA);
    const b = await connectAndJoin(nameB);

    const statsA = newStats('A', nameA);
    const statsB = newStats('B', nameB);
    statsA.selfId = a.ack.playerId;
    statsB.selfId = b.ack.playerId;
    statsA.otherId = b.ack.playerId;
    statsB.otherId = a.ack.playerId;
    attachSnapHandler(a.sock, statsA);
    attachSnapHandler(b.sock, statsB);

    const roomA = a.ack.room ?? a.ack.arena;
    const roomB = b.ack.room ?? b.ack.arena;
    if (a.ack.arena !== b.ack.arena) failures.push(`different arenas: A=${a.ack.arena} B=${b.ack.arena}`);
    if (String(roomA) !== String(roomB)) failures.push(`different rooms: A=${roomA} B=${roomB}`);

    // Drive both clients in parallel: A right + fire, B left + jump + fire.
    await Promise.all([
      drive(a.sock, { left: false, right: true, jump: false, dodge: false, shield: false, attack: false, fire: true, bomb: false, aimAngle: 0 }, DRIVE_MS),
      drive(b.sock, { left: true, right: false, jump: true, dodge: false, shield: false, attack: false, fire: true, bomb: false, aimAngle: Math.PI }, DRIVE_MS),
    ]);
    await sleep(150); // let the last snapshots land before judging

    const spanA = () => (statsA.maxX > statsA.minX ? statsA.maxX - statsA.minX : 0);
    let dxA = spanA();
    if (dxA === 0) {
      // A can spawn pinned against a wall; one short reverse drive still
      // proves movement is applied instead of failing on spawn luck.
      await drive(a.sock, { left: true, right: false, jump: false, dodge: false, shield: false, attack: false, fire: true, bomb: false, aimAngle: Math.PI }, 900);
      await sleep(100);
      dxA = spanA();
    }
    for (const s of [statsA, statsB]) {
      if (s.snaps <= 20) failures.push(`${s.label}: only ${s.snaps} snapshots (want >20)`);
      if (!s.otherSeen) failures.push(`${s.label}: never saw the other player in snapshots`);
      if (s.botsMax < 1) failures.push(`${s.label}: no bots in snapshots with only 2 humans`);
    }
    if (dxA === 0) failures.push('A: did not move (dx=0)');
    if (Math.max(statsA.projectilesMax, statsB.projectilesMax) <= 0) failures.push('no projectiles observed');

    console.log('\n--- evidence ---');
    console.log(`health: ok (players=${health.players ?? '?'}, bots=${health.bots ?? '?'})`);
    for (const [label, r, s] of [['A', a, statsA], ['B', b, statsB]]) {
      const pos = s.last ? `x=${s.last.x.toFixed(1)} y=${s.last.y.toFixed(1)} hp=${s.last.hp}${s.last.dead ? ' dead' : ''}` : 'x=? y=? hp=?';
      console.log(`${label}: name=${s.name} id=${s.selfId} join=${r.joinMs}ms arena=${r.ack.arena} room=${r.ack.room ?? `${r.ack.arena} (no room field)`}`);
      console.log(`   snaps=${s.snaps} seesOther=${s.otherSeen ? 'yes' : 'no'} botsMax=${s.botsMax} projectilesMax=${s.projectilesMax} pos=${pos}`);
    }
    console.log(`A: xRange=${statsA.minX === Infinity ? 'n/a' : `${statsA.minX.toFixed(1)}..${statsA.maxX.toFixed(1)}`} dx=${dxA.toFixed(1)}`);
    console.log(`B: xRange=${statsB.minX === Infinity ? 'n/a' : `${statsB.minX.toFixed(1)}..${statsB.maxX.toFixed(1)}`}`);

    if (failures.length) {
      console.log(`\nTWO-CLIENT FAIL: ${failures.join('; ')}`);
      return 1;
    }
    console.log('\nTWO-CLIENT PASS');
    return 0;
  } finally {
    for (const s of sockets) {
      try { s.disconnect(); } catch { /* already gone */ }
    }
    await sleep(150);
  }
}

// Hard cap so a hung socket or proxy can never wedge the check.
const watchdog = setTimeout(() => {
  console.error(`TWO-CLIENT FAIL: hard timeout after ${HARD_TIMEOUT_MS}ms`);
  process.exit(1);
}, HARD_TIMEOUT_MS);

let code = 1;
try {
  code = await main();
} catch (err) {
  console.error(`TWO-CLIENT FAIL: ${err?.message ?? err}`);
} finally {
  clearTimeout(watchdog);
  process.exit(code);
}
