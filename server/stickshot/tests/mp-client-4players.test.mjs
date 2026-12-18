// tests/mp-client-4players.test.mjs — exercise the browser networking class
// (src/net/MultiplayerClient.ts) against the real local relay: one click drops
// a player into a game, more players fill the same room up to four, a fifth
// opens a new room, inputs/snapshots relay, a dropped player reclaims its slot,
// and a leaver's slot opens for the next joiner. Also checks the friendly error
// when no server is reachable. Low-level socket tests live alongside.
import test from 'node:test';
import assert from 'node:assert/strict';

const { startServer } = await import('../server/relay-v1.ts');
const { MultiplayerClient, UNREACHABLE_MESSAGE } = await import('../src/net/MultiplayerClient.ts');

const quiet = () => {};

/** Each browser tab has its own sessionStorage; give each test client one too. */
function fakeStore() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
}

/** Small event recorder so tests wait on real callbacks, not sleeps. */
function harness(url) {
  const seen = { state: [], input: [], snap: [], status: [], closed: [] };
  let waiters = [];
  const record = (kind, data) => {
    seen[kind].push(data);
    const index = seen[kind].length - 1;
    for (const w of [...waiters]) {
      if (w.kind === kind && index >= w.from && w.pred(data)) {
        clearTimeout(w.timer);
        waiters = waiters.filter((x) => x !== w);
        w.resolve(data);
      }
    }
  };
  const client = new MultiplayerClient(url, {
    onState: (s) => record('state', s),
    onInput: (slot, inp) => record('input', { slot, inp }),
    onSnapshot: (s) => record('snap', s),
    onClosed: (r) => record('closed', r),
    onStatus: (s) => record('status', s),
  }, fakeStore());
  return {
    client,
    seen,
    wait(kind, pred = () => true, ms = 5000, from = 0) {
      const hit = seen[kind].slice(from).find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters = waiters.filter((w) => w !== waiter);
          reject(new Error(`timed out waiting for ${kind}`));
        }, ms);
        const waiter = { kind, pred, timer, resolve, from };
        waiters.push(waiter);
      });
    },
  };
}

test('mp client: auto-join fills a room from 1 to 4, fifth opens another, leave/rejoin and reconnect', async (t) => {
  const srv = await startServer({ port: 0, host: '127.0.0.1', log: quiet });
  const url = `http://127.0.0.1:${srv.port}`;
  const all = [];
  t.after(async () => {
    for (const h of all) h.client.leave();
    await srv.close();
  });
  const make = async () => {
    const h = harness(url);
    all.push(h);
    await h.client.connect();
    return h;
  };

  // First player starts immediately: a one-player room is already a match.
  const host = await make();
  const first = await host.client.autoJoin('Host');
  assert.equal(first.ok, true);
  assert.equal(first.slot, 0);
  assert.equal(first.state.players.length, 1);
  assert.equal(first.state.players[0].host, true);
  const code = first.code;

  // Three more players drop into the same room, no code typed.
  const guests = [];
  for (let i = 1; i <= 3; i++) {
    const g = await make();
    const res = await g.client.autoJoin(`G${i}`);
    assert.equal(res.ok, true, `guest ${i} joined`);
    assert.equal(res.code, code, `guest ${i} landed in the first room`);
    assert.equal(res.slot, i);
    assert.equal(g.client.current.code, code);
    guests.push({ ...g, joined: res });
  }
  const room = await host.wait('state', (st) => st.players.length === 4);
  assert.deepEqual(room.players.map((p) => p.slot), [0, 1, 2, 3]);
  assert.deepEqual(room.players.map((p) => p.color), ['#f3f0e8', '#80ceff', '#ffb347', '#b48cff']);

  // A fifth player cannot fit, so the server opens a fresh room for them.
  const fifth = await make();
  const fresh = await fifth.client.autoJoin('Fifth');
  assert.equal(fresh.ok, true);
  assert.notEqual(fresh.code, code, 'fifth player gets a new room');
  assert.equal(fresh.slot, 0);
  assert.equal(fresh.state.players.length, 1);
  assert.equal(fifth.client.current.host, true);

  // A ?room= share link still targets one specific room, with no password.
  const friend = await make();
  const invited = await friend.client.autoJoin('Friend', fresh.code.toLowerCase());
  assert.equal(invited.ok, true);
  assert.equal(invited.code, fresh.code);
  assert.equal(invited.slot, 1);

  // Each guest's controls arrive at the host tagged with that guest's slot.
  for (let i = 0; i < 3; i++) {
    const inp = { left: i === 0, right: i === 1, jump: i === 2, dash: false, fire: false, aimX: 0.25 + i * 0.1, aimY: 0.75 };
    guests[i].client.sendInput(inp);
    const got = await host.wait('input', (m) => m.slot === i + 1);
    assert.deepEqual(got.inp, inp);
  }

  // Host snapshots reach every guest, but the host never echoes its own.
  host.client.sendSnapshot({ seq: 12, mode: 'playing', players: [], platforms: [] });
  for (const g of guests) assert.equal((await g.wait('snap', (s) => s.seq === 12)).mode, 'playing');
  assert.equal(host.seen.snap.length, 0);

  // Force guest 1's transport to drop: the client reconnects and reclaims its
  // slot with the session token, no new slot assigned.
  const beforeDrop = guests[0].seen.state.length;
  for (const s of srv.io.sockets.sockets.values()) {
    // Drop the transport, not a Socket.IO "server disconnect" packet: the
    // latter intentionally disables client auto-reconnect.
    if (s.data.playerId === guests[0].joined.playerId) s.conn.close();
  }
  await host.wait('state', (st) => st.players.find((p) => p.slot === 1)?.connected === false);
  await guests[0].wait('status', (s) => s === 'reconnecting');
  const back = await guests[0].wait('state', (st) =>
    st.players.length === 4 && st.players.find((p) => p.slot === 1)?.connected === true, 5000, beforeDrop);
  assert.equal(back.players.length, 4);
  assert.equal(guests[0].client.current.slot, 1);
  assert.equal(guests[0].client.current.token, guests[0].joined.token);

  // Leaving frees the slot; the next one-click joiner takes that same slot.
  const beforeLeave = host.seen.state.length;
  guests[1].client.leave();
  await host.wait('state', (st) => st.players.length === 3, 5000, beforeLeave);
  assert.equal(host.seen.state.at(-1).players.some((p) => p.slot === 2), false);
  const beforeRejoin = host.seen.state.length;
  const rejoin = await make();
  const tookSlot = await rejoin.client.autoJoin('G2 again');
  assert.equal(tookSlot.ok, true);
  assert.equal(tookSlot.code, code, 'rejoin lands in the first open room');
  assert.equal(tookSlot.slot, 2, 'the freed slot opens back up');
  guests.push({ ...rejoin, joined: tookSlot });
  assert.equal((await host.wait('state', (st) => st.players.length === 4, 5000, beforeRejoin)).players.length, 4);

  // Host closing ends that room for its players; the other room keeps going.
  host.client.leave();
  for (const g of [guests[0], guests[2], rejoin]) {
    assert.equal(await g.wait('closed'), 'host_left');
    assert.equal(g.client.current, null);
  }
  assert.equal(fifth.client.current?.code, fresh.code);
});

test('mp client: an unreachable server reports a friendly error', async (t) => {
  const h = harness('http://127.0.0.1:1');
  t.after(() => h.client.leave());
  await assert.rejects(h.client.connect(400), (e) => e instanceof Error && e.message === UNREACHABLE_MESSAGE);
  assert.ok(h.seen.status.includes('offline'));
});
