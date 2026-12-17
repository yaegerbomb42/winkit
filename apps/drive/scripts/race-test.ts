// Unit tests for the race core (course determinism, checkpoint order, timing,
// best-time storage, ghost sampling) and the multiplayer message layer.
// Run: npx tsx scripts/race-test.ts
import { World } from '../src/noise';
import { RoadNetwork } from '../src/road';
import { Course, RaceLogic, BestStore, GhostRecorder, sampleGhost, formatTime, StorageLike, GhostFrame } from '../src/race';
import { MultiplayerSession, WonderMPClientLike, normalizeRaceStart, normalizeCarState, packCarState, interpolateSamples, aggregateResults, MPRoom } from '../src/mp';

let checks = 0, failures = 0;
function ok(name: string, cond: boolean, detail = '') {
  checks++;
  if (!cond) { failures++; console.log(`  ✗ ${name} ${detail}`); }
}

console.log('== format ==');
ok('formatTime 0', formatTime(0) === '0:00.00', formatTime(0));
ok('formatTime 61234', formatTime(61234) === '1:01.23', formatTime(61234));
ok('formatTime 3599999', formatTime(3599999) === '59:59.99', formatTime(3599999));
ok('formatTime negative', formatTime(-5) === '0:00.00');

console.log('== course determinism ==');
{
  const w = new World('alpine-7');
  const r1 = new RoadNetwork(w);
  const r2 = new RoadNetwork(w);
  const c1 = new Course(r1, 'alpine-7');
  const c2 = new Course(r2, 'alpine-7');
  let same = c1.gates.length === c2.gates.length;
  for (let i = 0; i < Math.min(c1.gates.length, c2.gates.length); i++) {
    const a = c1.gates[i], b = c2.gates[i];
    if (a.x !== b.x || a.y !== b.y || a.z !== b.z || a.s !== b.s) same = false;
  }
  ok('same seed → identical gates', same);
  const other = new Course(new RoadNetwork(new World('canyon-42')), 'canyon-42');
  ok('different seed → different gates', c1.gates.some((g, i) => g.x !== other.gates[i]?.x));
  ok('gate count', c1.gates.length === 6, `(${c1.gates.length})`);
  let ascending = true;
  for (let i = 1; i < c1.gates.length; i++) if (c1.gates[i].s <= c1.gates[i - 1].s) ascending = false;
  ok('gates ordered along road', ascending);
  ok('progress increases toward gate', c1.progressAt({ x: c1.gates[0].x, y: 0, z: c1.gates[0].z }, 0) > c1.progressAt({ x: c1.start.x, y: 0, z: c1.start.z }, 0));
}

console.log('== checkpoint logic ==');
{
  const roads = new RoadNetwork(new World('alpine-7'));
  const course = new Course(roads, 'alpine-7');
  const race = new RaceLogic(course);
  ok('idle ignores updates', race.update(0, { x: 0, y: 0, z: 0 }) === null);
  race.start(0);
  const at = (g: typeof course.start, back: number) => ({ x: g.x - g.tx * back, y: g.y, z: g.z - g.tz * back });
  // out-of-order gate must not count
  race.update(1000, course.gates[1] as any);
  ok('no credit for skipping ahead', race.nextGate === 0, `(next ${race.nextGate})`);
  let ev = null, t = 0;
  for (let i = 0; i < course.gates.length; i++) {
    const g = course.gates[i];
    race.update(t, at(g, 30));      // before the plane
    t += 10000;
    ev = race.update(t, { x: g.x, y: g.y, z: g.z }); // cross it
    if (!ev) break;
  }
  ok('all gates passed in order', race.nextGate === course.gates.length, `(next ${race.nextGate})`);
  ok('finish event', !!ev && ev.type === 'finish', ev ? ev.type : 'none');
  ok('finish time', !!ev && ev.type === 'finish' && ev.totalMs === 60000, ev && ev.type === 'finish' ? String(ev.totalMs) : '');
  ok('splits recorded', race.splits.length === course.gates.length, `(${race.splits.length})`);
  ok('progress at finish = full', race.progress({ x: 0, y: 0, z: 0 }) === course.gates.length);
  ok('update after finish is inert', race.update(t + 1000, course.gates[course.gates.length - 1]) === null);
}

console.log('== best store ==');
class FakeStorage implements StorageLike {
  map = new Map<string, string>();
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
}
{
  const store = new BestStore(new FakeStorage());
  ok('empty best', store.get('alpine-7', 6) === null);
  const a = store.submit('alpine-7', 6, 100000, [10000], []);
  ok('first run is best', a.isBest && a.best.timeMs === 100000);
  const b = store.submit('alpine-7', 6, 120000, [12000], []);
  ok('slower run not stored', !b.isBest && b.best.timeMs === 100000);
  const c = store.submit('alpine-7', 6, 90000, [9000], [{ t: 0, x: 1, y: 2, z: 3, yaw: 0 }]);
  ok('faster run replaces', c.isBest && c.best.timeMs === 90000);
  ok('ghost persisted', store.get('alpine-7', 6)?.ghost.length === 1);
  ok('different gate count separate', store.get('alpine-7', 8) === null);
  store.clear('alpine-7', 6);
  ok('clear removes', store.get('alpine-7', 6) === null);
  const nullStore = new BestStore(null);
  const nr = nullStore.submit('x', 6, 1, [], []);
  ok('null storage safe', nullStore.get('x', 6) === null && nr.isBest);
}

console.log('== ghost ==');
{
  const frames: GhostFrame[] = [
    { t: 0, x: 0, y: 0, z: 0, yaw: 0 },
    { t: 1, x: 10, y: 0, z: 0, yaw: Math.PI - 0.1 },
    { t: 2, x: 20, y: 0, z: 0, yaw: -Math.PI + 0.1 },
  ];
  const mid = sampleGhost(frames, 0.5)!;
  ok('ghost lerps position', Math.abs(mid.x - 5) < 1e-6, String(mid.x));
  ok('ghost clamps before start', sampleGhost(frames, -2)!.x === 0);
  ok('ghost clamps after end', sampleGhost(frames, 9)!.x === 20);
  const wrap = sampleGhost(frames, 1.5)!;
  ok('ghost yaw takes shortest path', Math.abs(Math.sin(wrap.yaw)) < 0.15 && Math.cos(wrap.yaw) < -0.9, String(wrap.yaw));
  ok('empty ghost', sampleGhost([], 1) === null);
  const rec = new GhostRecorder();
  rec.record(0, 1, 2, 3, 0.1);
  rec.record(0.05, 9, 9, 9, 9);   // too soon → dropped
  rec.record(0.1, 4, 5, 6, 0.2);
  ok('recorder throttles to 10 Hz', rec.frames.length === 2, `(${rec.frames.length})`);
  ok('recorder keeps latest', rec.frames[1].x === 4);
}

console.log('== mp wire format ==');
{
  ok('race start normalized', normalizeRaceStart({ seed: 'alpine-7', gates: 6, spacing: 420, startInMs: 3200 })?.seed === 'alpine-7');
  ok('race start clamps', normalizeRaceStart({ seed: 'x', gates: 99, spacing: 5, startInMs: 99999 })?.gates === 12);
  ok('race start rejects empty', normalizeRaceStart({}) === null);
  ok('race start rejects garbage', normalizeRaceStart('nope') === null);
  const car = { pos: { x: 1.234, y: 5, z: -2.345 }, yaw: 0.12345, pitchAngle: 0.1, rollAngle: -0.2, speed: 91.7 };
  const packed = packCarState(car, 2.3456, false);
  ok('pack rounds', packed.x === 1.23 && packed.z === -2.35 && packed.prog === 2.35, JSON.stringify(packed));
  ok('pack parses back', normalizeCarState(packed)?.yaw === 0.123);
  ok('pack rejects NaN', normalizeCarState({ x: NaN, y: 0, z: 0, yaw: 0 }) === null);
  const samples = [
    { at: 0, s: { x: 0, y: 0, z: 0, yaw: 0, p: 0, r: 0, v: 0, prog: 0, fin: false } },
    { at: 100, s: { x: 10, y: 0, z: 0, yaw: 0, p: 0, r: 0, v: 10, prog: 1, fin: false } },
  ];
  ok('interp midpoint', interpolateSamples(samples, 150, 100)?.x === 5);
  ok('interp clamps old', interpolateSamples(samples, 50, 100)?.x === 0);
  ok('interp clamps new', interpolateSamples(samples, 500, 100)?.x === 10);
  ok('interp empty', interpolateSamples([], 1) === null);
  const players = [{ id: 'a', name: 'Ann' }, { id: 'b', name: 'Bob' }, { id: 'c', name: 'Cid' }];
  const done = new Map([['b', 90000], ['c', 120000]]);
  const results = aggregateResults(players, done);
  ok('results sorted by time', results[0].id === 'b' && results[1].id === 'c' && results[2].id === 'a');
  ok('unfinished marked', results[2].finished === false && results[2].timeMs === null);
}

console.log('== mp session ==');
{
  const room: MPRoom = { code: 'ABCD', game: 'drive', hostId: 'p1', players: [{ id: 'p1', name: 'Host', host: true, ready: true }, { id: 'p2', name: 'Guest', ready: false }] };
  const sent: { event: string; data: unknown }[] = [];
  const client: WonderMPClientLike = {
    online: true, mode: 'online', code: 'ABCD', playerId: 'p1', isHost: true, room,
    send(event, data) { sent.push({ event, data }); return true; },
    setState() { return true; }, setReady() {}, leave() {}, inviteUrl() { return 'https://x/?room=ABCD'; },
  };
  const seen: string[] = [];
  const session = new MultiplayerSession({
    onRaceStart: (info) => seen.push('start:' + info.seed),
    onCar: (id) => seen.push('car:' + id),
    onFinish: (id) => seen.push('fin:' + id),
  });
  session.attach(client);
  session.handleMsg({ event: 'race:start', data: { seed: 'granite-13', gates: 6, spacing: 420, startInMs: 3200, nonce: 'n1' }, from: 'p1' });
  session.handleMsg({ event: 'race:start', data: { seed: 'granite-13', gates: 6, spacing: 420, startInMs: 3200, nonce: 'n1' }, from: 'p1' });
  ok('race start deduped by nonce', seen.filter((s) => s.startsWith('start')).length === 1, seen.join(','));
  session.handleMsg({ event: 'car', data: { x: 1, y: 2, z: 3, yaw: 0.4 }, from: 'p2', fromName: 'Guest' });
  ok('remote car routed', seen.includes('car:p2'));
  session.handleMsg({ event: 'finish', data: { timeMs: 88000 }, from: 'p2', fromName: 'Guest' });
  ok('finish recorded', session.finishes.get('p2') === 88000 && seen.includes('fin:p2'));
  const standings = session.standings(95000);
  ok('standings include self time', standings.find((r) => r.id === 'p1')?.timeMs === 95000);
  ok('standings order', standings[0].id === 'p2' && standings[1].id === 'p1');
  session.startRace('mesa-9', 6, 420, 100);
  ok('host start broadcasts', sent.some((m) => m.event === 'race:start') && seen.includes('start:mesa-9'));
}

console.log(`\n${checks - failures}/${checks} race/mp checks passed`);
if (failures) { console.error(`FAILED ${failures}`); process.exit(1); }
console.log('RACE + MP LOGIC OK ✓');
