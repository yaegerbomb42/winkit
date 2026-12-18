// tests/mp-endpoints.test.mjs — which realtime relay the browser uses.
//
// Production serves the game from GitHub Pages and reaches the relay through
// the shared https://147-224-158-118.sslip.io proxy host. The dedicated
// stickshot-mp relay is expected at /stickshot/socket.io/ (proxy location in
// DEPLOY-MP.md); yaeger-api serves a compatible relay at /socket.io/. These
// tests pin the candidate order, the handshake probe that picks between them,
// and run real clients through a local proxy that mimics the VPS host
// (unknown paths -> a default upstream that 404s HTTP and swallows WebSocket
// upgrades, exactly like the live default upstream does).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';

const P = await import('../shared/protocol-v1.ts');
const { probeEndpoint, pickEndpoint } = await import('../src/net/endpoint.ts');
const { startServer } = await import('../server/relay-v1.ts');
const { MultiplayerClient } = await import('../src/net/MultiplayerClient.ts');

const quiet = () => {};

test('endpoints: production tries the dedicated relay, then the yaeger-api compatible relay', () => {
  const eps = P.resolveServerEndpoints({ hostname: 'yaegerbomb42.github.io' });
  assert.deepEqual(eps.map((e) => [e.url, e.path, e.label]), [
    ['https://147-224-158-118.sslip.io', '/stickshot/socket.io/', 'stickshot-mp'],
    ['https://147-224-158-118.sslip.io', '/socket.io/', 'yaeger-api'],
  ]);
  for (const e of eps) assert.ok(e.url.startsWith('https://'), 'GitHub Pages is https, so the relay must be TLS');
  assert.equal(P.resolveServerUrl({ hostname: 'yaegerbomb42.github.io' }), P.DEFAULT_MP_SERVER_URL);
});

test('endpoints: overrides, build URL and local dev each pin one relay', () => {
  assert.deepEqual(P.resolveServerEndpoints({ hostname: 'localhost' }), [{ url: 'http://localhost:3790', path: '/socket.io/', label: 'dev' }]);
  assert.deepEqual(P.resolveServerEndpoints({ hostname: 'x', envUrl: 'https://mp.example/' }), [{ url: 'https://mp.example', path: '/socket.io/', label: 'build' }]);
  assert.deepEqual(
    P.resolveServerEndpoints({ hostname: 'x', search: '?room=ABCD&mp=https://h.example/stickshot/socket.io' }),
    [{ url: 'https://h.example', path: '/stickshot/socket.io/', label: 'override' }],
  );
  // Non-http overrides are ignored, never used as a URL.
  assert.equal(P.resolveServerEndpoints({ hostname: 'x', search: '?mp=javascript:alert(1)' }).length, 2);
  assert.equal(P.parseEndpoint('ws://h', 'x'), null);
  assert.equal(P.parseEndpoint(42, 'x'), null);
});

test('endpoints: path normalisation and handshake parsing', () => {
  assert.equal(P.normalizeMpPath(''), '/socket.io/');
  assert.equal(P.normalizeMpPath('/'), '/socket.io/');
  assert.equal(P.normalizeMpPath('stickshot/socket.io'), '/stickshot/socket.io/');
  assert.equal(P.normalizeMpPath('//a//b//'), '/a/b/');
  assert.equal(P.handshakeUrl({ url: 'https://h/', path: '/stickshot/socket.io/', label: 'x' }), 'https://h/stickshot/socket.io/?EIO=4&transport=polling');
  assert.equal(P.isEngineIoOpen('0{"sid":"abc","upgrades":["websocket"]}'), true);
  assert.equal(P.isEngineIoOpen('{"ok":true}'), false, 'API bridge offline replies are JSON, not Engine.IO');
  assert.equal(P.isEngineIoOpen('0{"sid":""}'), false);
  assert.equal(P.isEngineIoOpen('dweebs'), false);
  assert.equal(P.isEngineIoOpen(undefined), false);
});

const reply = (ok, body) => async () => ({ ok, text: async () => body });

test('pickEndpoint: skips a 404, a fake 200 and a hang; single candidates are not probed', async () => {
  const a = { url: 'https://h', path: '/stickshot/socket.io/', label: 'a' };
  const b = { url: 'https://h', path: '/socket.io/', label: 'b' };
  const calls = [];
  const fetchBy = (map) => async (url, init) => { calls.push(url); return map[url](url, init); };

  // Dedicated relay answers: use it.
  let pick = await pickEndpoint([a, b], fetchBy({ [P.handshakeUrl(a)]: reply(true, '0{"sid":"s1"}') }));
  assert.equal(pick.label, 'a');

  // Default upstream 404s the unknown path: fall back.
  pick = await pickEndpoint([a, b], fetchBy({ [P.handshakeUrl(a)]: reply(false, 'dweebs'), [P.handshakeUrl(b)]: reply(true, '0{"sid":"s2"}') }));
  assert.equal(pick.label, 'b');

  // The page bridge turned a CORS/network failure into a JSON 200: fall back.
  pick = await pickEndpoint([a, b], fetchBy({ [P.handshakeUrl(a)]: reply(true, '{}'), [P.handshakeUrl(b)]: reply(true, '0{"sid":"s3"}') }));
  assert.equal(pick.label, 'b');

  // A probe that never answers is cut off by the timeout.
  const t0 = Date.now();
  pick = await pickEndpoint([a, b], fetchBy({ [P.handshakeUrl(a)]: () => new Promise(() => {}), [P.handshakeUrl(b)]: reply(true, '0{"sid":"s4"}') }), 200);
  assert.equal(pick.label, 'b');
  assert.ok(Date.now() - t0 < 1500);

  // Nothing answers: hand back the last candidate so connect() shows the offline message.
  pick = await pickEndpoint([a, b], async () => { throw new TypeError('Failed to fetch'); });
  assert.equal(pick.label, 'b');

  calls.length = 0;
  pick = await pickEndpoint([b], fetchBy({}));
  assert.equal(pick, b);
  assert.equal(calls.length, 0, 'explicit relay is used as-is');
  await assert.rejects(() => pickEndpoint([]), /no realtime relay/);
  assert.equal(await probeEndpoint(a, async () => ({ ok: true, text: async () => 'x' })), false);
});

/**
 * Local stand-in for the VPS proxy host: optional /stickshot/socket.io/ ->
 * dedicated relay, /socket.io/ -> compatible relay, anything else -> a
 * default upstream that 404s HTTP and accepts WebSocket upgrades without
 * ever answering (the live behaviour that makes blind socket attempts hang).
 */
function startProxy({ dedicatedPort, compatPort }) {
  const open = new Set();
  const route = (url = '') => {
    if (dedicatedPort && url.startsWith('/stickshot/socket.io/')) return { port: dedicatedPort, path: url.replace('/stickshot/socket.io/', '/socket.io/') };
    if (url.startsWith('/socket.io/')) return { port: compatPort, path: url };
    return null;
  };
  const server = http.createServer((req, res) => {
    const r = route(req.url);
    if (!r) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('dweebs');
      return;
    }
    const up = http.request({ host: '127.0.0.1', port: r.port, path: r.path, method: req.method, headers: req.headers }, (ur) => {
      res.writeHead(ur.statusCode ?? 502, ur.headers);
      ur.pipe(res);
    });
    up.on('error', () => { res.writeHead(502); res.end(); });
    req.pipe(up);
  });
  server.on('connection', (s) => { open.add(s); s.on('close', () => open.delete(s)); });
  server.on('upgrade', (req, sock, head) => {
    const r = route(req.url);
    if (!r) return; // swallow: never complete the handshake
    const up = net.connect(r.port, '127.0.0.1', () => {
      let raw = req.method + ' ' + r.path + ' HTTP/1.1\r\n';
      for (let i = 0; i < req.rawHeaders.length; i += 2) raw += req.rawHeaders[i] + ': ' + req.rawHeaders[i + 1] + '\r\n';
      up.write(raw + '\r\n');
      if (head?.length) up.write(head);
      up.pipe(sock);
      sock.pipe(up);
    });
    open.add(up);
    up.on('close', () => open.delete(up));
    up.on('error', () => sock.destroy());
    sock.on('error', () => up.destroy());
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    url: 'http://127.0.0.1:' + server.address().port,
    close: () => new Promise((done) => { for (const s of open) s.destroy(); server.close(() => done()); }),
  })));
}

function client(endpoint) {
  const seen = { state: [], input: [] };
  const store = new Map();
  const c = new MultiplayerClient(endpoint, {
    onState: (s) => seen.state.push(s),
    onInput: (slot, inp) => seen.input.push({ slot, inp }),
    onSnapshot: () => {},
    onClosed: () => {},
    onStatus: () => {},
  }, { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) });
  return { c, seen };
}

async function until(pred, ms = 4000) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function playThrough(endpoint, srv) {
  const host = client(endpoint);
  const guest = client(endpoint);
  try {
    await host.c.connect(3000);
    await guest.c.connect(3000);
    const made = await host.c.autoJoin('Host');
    assert.equal(made.ok, true);
    const joined = await guest.c.autoJoin('Guest', made.code);
    assert.equal(joined.ok, true);
    assert.equal(joined.code, made.code);
    assert.equal(joined.slot, 1);
    assert.equal(srv.rooms.playerCount, 2, 'both players are on the expected relay');
    const inp = { left: true, right: false, jump: true, dash: false, fire: false, aimX: 0.5, aimY: 0.25 };
    guest.c.sendInput(inp);
    await until(() => host.seen.input.some((m) => m.slot === 1));
    assert.deepEqual(host.seen.input.find((m) => m.slot === 1).inp, inp);
  } finally {
    host.c.leave();
    guest.c.leave();
  }
}

test('through a VPS-like proxy: dedicated route present -> clients use stickshot-mp', async (t) => {
  const dedicated = await startServer({ port: 0, host: '127.0.0.1', log: quiet });
  const compat = await startServer({ port: 0, host: '127.0.0.1', log: quiet });
  const proxy = await startProxy({ dedicatedPort: dedicated.port, compatPort: compat.port });
  t.after(async () => { await proxy.close(); await dedicated.close(); await compat.close(); });

  const eps = [
    { url: proxy.url, path: P.DEDICATED_MP_PATH, label: 'stickshot-mp' },
    { url: proxy.url, path: P.DEFAULT_MP_PATH, label: 'yaeger-api' },
  ];
  const ep = await pickEndpoint(eps);
  assert.equal(ep.label, 'stickshot-mp');
  await playThrough(ep, dedicated);
  assert.equal(compat.rooms.playerCount, 0, 'compatible relay untouched');
});

test('through a VPS-like proxy: no dedicated route yet -> fast fallback to the compatible relay', async (t) => {
  const compat = await startServer({ port: 0, host: '127.0.0.1', log: quiet });
  const proxy = await startProxy({ dedicatedPort: 0, compatPort: compat.port });
  t.after(async () => { await proxy.close(); await compat.close(); });

  const eps = [
    { url: proxy.url, path: P.DEDICATED_MP_PATH, label: 'stickshot-mp' },
    { url: proxy.url, path: P.DEFAULT_MP_PATH, label: 'yaeger-api' },
  ];
  const t0 = Date.now();
  const ep = await pickEndpoint(eps);
  assert.equal(ep.label, 'yaeger-api');
  assert.ok(Date.now() - t0 < 1500, 'a missing route is detected without waiting on a socket timeout');
  await playThrough(ep, compat);
});
