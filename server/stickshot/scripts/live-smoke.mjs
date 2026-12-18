#!/usr/bin/env node
/**
 * Live multiplayer smoke test against the production relay(s), from a
 * non-browser client. Read-mostly: it opens one throwaway room, joins a
 * second player, relays one input and one snapshot, then leaves (the room
 * disappears with its players). Never deploys or changes server config.
 *
 *   npm run smoke:live                  # production candidates, auto-picked
 *   npm run smoke:live -- https://h/p/  # one explicit relay (origin + Socket.IO path)
 */
import { resolveServerEndpoints, parseEndpoint, handshakeUrl, DEFAULT_MP_SERVER_URL } from '../shared/protocol-v1.ts';
import { probeEndpoint, pickEndpoint } from '../src/net/endpoint.ts';
import { MultiplayerClient } from '../src/net/MultiplayerClient.ts';

const explicit = process.argv[2] ? parseEndpoint(process.argv[2], 'explicit') : null;
const candidates = explicit ? [explicit] : resolveServerEndpoints({ hostname: 'yaegerbomb42.github.io' });

const health = await fetch(DEFAULT_MP_SERVER_URL + '/stickshot-healthz').then((r) => r.text()).catch((e) => 'ERR ' + e.message);
console.log('stickshot-mp health:', health);
for (const ep of candidates) console.log('probe', ep.label.padEnd(13), handshakeUrl(ep), (await probeEndpoint(ep)) ? 'OK' : 'no');

const ep = await pickEndpoint(candidates);
console.log('using', ep.label, ep.url + ep.path);

const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };
const mk = () => {
  const seen = { input: [], snap: [] };
  const c = new MultiplayerClient(ep, { onState() {}, onInput: (slot, inp) => seen.input.push({ slot, inp }), onSnapshot: (s) => seen.snap.push(s), onClosed() {}, onStatus() {} }, mem());
  return { c, seen };
};
const until = async (pred, ms = 5000) => { const t0 = Date.now(); while (!pred()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 25)); } };

const host = mk();
const guest = mk();
let ok = false;
try {
  await host.c.connect(6000);
  await guest.c.connect(6000);
  const made = await host.c.create('smoke-host');
  if (!made.ok) throw new Error('create failed: ' + made.message);
  const joined = await guest.c.join(made.code, 'smoke-guest');
  if (!joined.ok) throw new Error('join failed: ' + joined.message);
  console.log('room', made.code, 'host slot', made.slot, 'guest slot', joined.slot, 'players', joined.state.players.length);
  guest.c.sendInput({ left: true, right: false, jump: false, dash: false, fire: true, aimX: 0.5, aimY: 0.5 });
  await until(() => host.seen.input.length > 0);
  console.log('input relayed to host from slot', host.seen.input[0].slot);
  host.c.sendSnapshot({ seq: 1, mode: 'playing', players: [], platforms: [] });
  await until(() => guest.seen.snap.length > 0);
  console.log('snapshot relayed to guest');
  ok = true;
} catch (e) {
  console.error('LIVE SMOKE FAILED:', e instanceof Error ? e.message : e);
} finally {
  guest.c.leave();
  host.c.leave();
  setTimeout(() => process.exit(ok ? 0 : 1), 700);
}
