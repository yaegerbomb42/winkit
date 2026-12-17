// Unit tests for the race core (course determinism, checkpoint order, timing,
// best-time storage, ghost sampling), the multiplayer message layer and the
// input/quality edge cases. Run: npx tsx scripts/race-test.ts
import { World } from '../src/noise';
import { RoadNetwork } from '../src/road';
import { Course, RaceLogic, BestStore, GhostRecorder, sampleGhost, formatTime, StorageLike, GhostFrame } from '../src/race';
import { MultiplayerSession, WonderMPClientLike, normalizeRaceStart, normalizeCarState, packCarState, interpolateSamples, aggregateResults, MPRoom, RaceResult } from '../src/mp';
import { InputManager } from '../src/input';
import { QualityManager } from '../src/quality';
import { RemoteFleet, REMOTE_STALE_MS } from '../src/remote';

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

console.log('== best store corruption ==');
{
  const storage = new FakeStorage();
  const store = new BestStore(storage);
  const key = store.key('alpine-7', 6);
  storage.setItem(key, JSON.stringify({
    timeMs: 90000,
    splits: [1000, 'oops', null, 3000],
    ghost: [
      { t: 2, x: 0, y: 0, z: 0, yaw: 0 },
      { t: 1, x: 1, y: 2, z: 3, yaw: 0.5 },
      { t: 'bad', x: 1, y: 1, z: 1, yaw: 0 },
      { t: 3, x: NaN, y: 0, z: 0, yaw: 0 },
      null,
    ],
    date: 1, seed: 'alpine-7', gates: 6,
  }));
  const rec = store.get('alpine-7', 6);
  ok('corrupt best still loads', rec?.timeMs === 90000);
  ok('corrupt ghost frames dropped', rec?.ghost.length === 2, `(${rec?.ghost.length})`);
  ok('ghost frames restored in time order', rec?.ghost[0].t === 1 && rec?.ghost[1].t === 2);
  ok('corrupt splits dropped', JSON.stringify(rec?.splits) === '[1000,3000]', JSON.stringify(rec?.splits));
  storage.setItem(key, JSON.stringify({ timeMs: 90000, splits: 'nope', ghost: 'nope' }));
  const coerced = store.get('alpine-7', 6);
  ok('non-array ghost/splits coerced', coerced?.ghost.length === 0 && coerced?.splits.length === 0);
  storage.setItem(key, JSON.stringify({ timeMs: 'fast', ghost: [] }));
  ok('invalid best time rejected', store.get('alpine-7', 6) === null);
  const sub = store.submit('canyon-42', 6, 80000, [1000, NaN], [{ t: 0, x: 1, y: 2, z: 3, yaw: 0 }, { t: -1, x: 0, y: 0, z: 0, yaw: 0 }]);
  ok('submit stores only valid ghost/splits', sub.best.ghost.length === 1 && sub.best.splits.length === 1);
}

console.log('== course bounds ==');
{
  const roads = new RoadNetwork(new World('alpine-7'));
  const long = new Course(roads, 'alpine-7', { gateCount: 12, spacing: 1200 });
  ok('gates stay strictly ordered past the road end', long.gates.every((g, i) => i === 0 || g.s > long.gates[i - 1].s), `(${long.gates.length})`);
  ok('no duplicate gate positions', new Set(long.gates.map((g) => `${g.x},${g.z}`)).size === long.gates.length);
  ok('a stage that runs off the road keeps real gates', long.gates.length >= 2, `(${long.gates.length})`);
  ok('normal course keeps 6 gates', new Course(roads, 'alpine-7').gates.length === 6);
}

console.log('== mp guards ==');
{
  const room: MPRoom = { code: 'ABCD', game: 'drive', hostId: 'p1', players: [{ id: 'p1', name: 'Host', host: true }, { id: 'p2', name: 'Guest' }] };
  const sent: { event: string; data: unknown }[] = [];
  const client: WonderMPClientLike = {
    online: true, mode: 'online', code: 'ABCD', playerId: 'p1', isHost: true, room,
    send(event, data) { sent.push({ event, data }); return true; },
    setState() { return true; }, setReady() {}, leave() {}, inviteUrl() { return 'https://x/?room=ABCD'; },
  };
  const starts: string[] = [], cars: string[] = [], fins: string[] = [], seeds: string[] = [], gone: string[] = [];
  const results: RaceResult[] = [];
  const session = new MultiplayerSession({
    onRaceStart: (i) => starts.push(i.seed),
    onCar: (id) => cars.push(id),
    onFinish: (id) => fins.push(id),
    onResults: (rs) => results.push(...rs),
    onSeed: (s) => seeds.push(s),
    onPlayerGone: (id) => gone.push(id),
  });
  session.attach(client);
  session.handleMsg({ event: 'race:start', data: { seed: 'guest-hack' }, from: 'p2' });
  ok('guest race start ignored', starts.length === 0 && !session.raceStarted);
  session.handleMsg({ event: 'race:start', data: { seed: 'granite-13' }, from: 'p1' });
  ok('host race start accepted', starts[0] === 'granite-13');
  session.handleMsg({ event: 'car', data: { x: 1, y: 2, z: 3, yaw: 0 }, from: 'p9' });
  ok('car from a non-member ignored', cars.length === 0);
  session.handleMsg({ event: 'car', data: { x: 1, y: 2, z: 3, yaw: 0 }, from: 'p2', fromName: 'Guest' });
  ok('car from a room member routed', cars.length === 1 && cars[0] === 'p2');
  session.handleMsg({ event: 'finish', data: { timeMs: -5 }, from: 'p2' });
  ok('negative finish ignored', fins.length === 0 && !session.finishes.has('p2'));
  session.handleMsg({ event: 'finish', data: { timeMs: 70000 }, from: 'p2' });
  ok('valid finish recorded', fins[0] === 'p2' && session.finishes.get('p2') === 70000);
  session.handleMsg({ event: 'lobby:seed', data: { seed: 'spoof' }, from: 'p2' });
  ok('guest lobby seed ignored', seeds.length === 0);
  session.handleMsg({ event: 'lobby:seed', data: { seed: 'mesa-9' }, from: 'p1' });
  ok('host lobby seed accepted', seeds[0] === 'mesa-9');
  session.handleMsg({ event: 'results', data: { results: [{ id: 'p2', name: 'Guest', timeMs: 70000 }] }, from: 'p2' });
  ok('guest results ignored', results.length === 0);
  session.handleMsg({ event: 'results', data: { results: [{ id: 'p2', name: 'Guest', timeMs: 'fast' }, null, { id: 'p1', name: 'Host', timeMs: 65000 }] }, from: 'p1' });
  ok('host results sanitized', results.length === 2 && results[0].id === 'p2' && results[0].finished === false && results[1].timeMs === 65000, JSON.stringify(results));
  const info = session.startRace('mesa-9', 99, 5, 99999);
  ok('start contract matches receivers', info.gates === 12 && info.spacing === 120 && info.startInMs === 8000, JSON.stringify(info));
  const sentStart = sent.filter((m) => m.event === 'race:start').pop();
  ok('host broadcasts the normalized start', JSON.stringify(sentStart?.data) === JSON.stringify(info));
  session.handleRoom({ ...room, players: [room.players[0]] });
  ok('room update reports departed players', gone.length === 1 && gone[0] === 'p2', gone.join(','));
}

console.log('== remote fleet ==');
{
  const prevDoc = (globalThis as any).document;
  const canvas: any = { width: 1, height: 1, style: {} };
  const ctx: any = new Proxy({}, {
    get: (_t, k) => k === 'canvas' ? canvas : k === 'measureText' ? () => ({ width: 10 }) : () => {},
    set: () => true,
  });
  canvas.getContext = () => ctx;
  (globalThis as any).document = { createElement: () => canvas };
  const fleet = new RemoteFleet();
  const state = { x: 0, y: 1, z: 0, yaw: 0, p: 0, r: 0, v: 10, prog: 0, fin: false };
  fleet.ingest('a', 'Ann', state, 1000);
  ok('remote car created', fleet.latest().length === 1);
  fleet.update(2000);
  ok('fresh remote car kept', fleet.latest().length === 1);
  fleet.update(1000 + REMOTE_STALE_MS + 1);
  ok('stale remote car removed', fleet.latest().length === 0);
  if (prevDoc === undefined) delete (globalThis as any).document; else (globalThis as any).document = prevDoc;
}

console.log('== quality hysteresis ==');
{
  const mkQuality = () => {
    const renderer: any = { setPixelRatio() {}, setSize() {}, shadowMap: { enabled: true } };
    const sky: any = { sun: { shadow: { mapSize: { x: 2048, set() {} }, map: null } } };
    const scene: any = { traverse() {} };
    return new QualityManager(renderer, sky, scene, null);
  };
  const q = mkQuality();
  ok('quality starts at the requested level', q.resolved === 'high');
  for (let i = 0; i < 63; i++) q.update(0.05); // ~3.1 s of 50 ms frames
  ok('slow frames short of the threshold keep quality', q.resolved === 'high', q.resolved);
  q.set('auto');
  for (let i = 0; i < 4; i++) q.update(0.05);
  ok('re-selecting auto starts a fresh hysteresis window', q.resolved === 'high', q.resolved);
  for (let i = 0; i < 60; i++) q.update(0.05);
  ok('sustained slow frames still step quality down', q.resolved === 'medium', q.resolved);
  q.set('low');
  ok('manual quality applies immediately', q.resolved === 'low');
}

console.log('== input ==');
{
  const listeners: Record<string, ((e: any) => void)[]> = {};
  const prevAdd = (globalThis as any).addEventListener;
  const prevDoc = (globalThis as any).document;
  (globalThis as any).addEventListener = (t: string, f: any) => { (listeners[t] ||= []).push(f); };
  const mkBtn = () => {
    const h: Record<string, (e: any) => void> = {};
    return { addEventListener(t: string, f: any) { h[t] = f; }, fire(t: string) { h[t]?.({ preventDefault() {} }); } };
  };
  const touchEls: Record<string, any> = {};
  for (const id of ['tL', 'tR', 'tG', 'tB', 'tHB']) touchEls[id] = mkBtn();
  (globalThis as any).document = { getElementById: (id: string) => touchEls[id] ?? null };
  const input = new InputManager();
  const fire = (type: string, e: any) => { for (const f of listeners[type] || []) f(e); };
  let prevented = 0;
  const ev = (code: string, target: any, extra: any = {}) => ({ code, target, repeat: false, preventDefault() { prevented++; }, ...extra });

  fire('keydown', ev('Space', { tagName: 'INPUT' }));
  ok('typing in a field does not drive the car', !input.keys.Space && prevented === 0);
  fire('keydown', ev('KeyW', { tagName: 'BODY' }));
  ok('keydown still drives outside fields', input.keys.KeyW === true);
  fire('keydown', ev('ArrowLeft', { tagName: 'BODY' }));
  ok('arrow keys are prevented on the page', prevented === 1);
  fire('keyup', ev('ArrowLeft', { tagName: 'BODY' }));

  touchEls.tG.fire('pointerdown');
  ok('touch + keyboard held together → throttle', input.read().throttle === 1 && input.touch.gas);
  touchEls.tG.fire('pointerup');
  ok('releasing touch keeps keyboard throttle', input.read().throttle === 1 && !input.touch.gas);
  fire('keyup', ev('KeyW', { tagName: 'BODY' }));
  ok('keyboard release stops throttle', input.read().throttle === 0);
  touchEls.tL.fire('pointerdown');
  ok('touch steer works', input.read().steer === -1);
  touchEls.tL.fire('pointerleave');
  ok('pointer leave releases touch', input.read().steer === 0);

  fire('keydown', ev('KeyW', { tagName: 'BODY' }));
  touchEls.tG.fire('pointerdown');
  fire('blur', {});
  ok('window blur releases keys and touch', input.read().throttle === 0 && !input.touch.gas);

  const canvasHandlers: Record<string, (e: any) => void> = {};
  const input2 = new InputManager();
  input2.attachLook({ addEventListener(t: string, f: any) { canvasHandlers[t] = f; } } as any);
  canvasHandlers.pointerdown({});
  fire('pointermove', { movementX: 12, movementY: 3 });
  const look = input2.takeLook();
  ok('drag look accumulates', look.dx === 12 && look.dy === 3);
  canvasHandlers.pointerdown({});
  fire('pointermove', { movementX: 5 });
  fire('blur', {});
  fire('pointermove', { movementX: 7 });
  ok('blur cancels an active drag', input2.takeLook().dx === 0);

  (globalThis as any).document = { getElementById: () => null };
  let threw = false;
  try { new InputManager().read(); } catch { threw = true; }
  ok('missing touch buttons are ignored', !threw);

  if (prevAdd === undefined) delete (globalThis as any).addEventListener; else (globalThis as any).addEventListener = prevAdd;
  if (prevDoc === undefined) delete (globalThis as any).document; else (globalThis as any).document = prevDoc;
}

console.log(`\n${checks - failures}/${checks} race/mp checks passed`);
if (failures) { console.error(`FAILED ${failures}`); process.exit(1); }
console.log('RACE + MP LOGIC OK ✓');
