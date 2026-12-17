import { emptyRace, formatTime, leaderboard, lerpAngle, noteProgress, stepGhost, type Pose } from '../src/sync.ts';

let fail = 0;
function ok(name: string, cond: boolean) {
  if (!cond) { fail++; console.error('FAIL', name); }
  else console.log('ok', name);
}

const a: Pose = { id: 'a', name: 'A', x: 0, y: 0, z: 0, yaw: 0, speed: 0, gear: 'D1', t: 0 };
const b: Pose = { ...a, x: 10, z: 10, yaw: Math.PI * 1.9 };
const g = stepGhost(a, b, 0.1, 0.1);
ok('ghost moves toward sample', g.x > 0 && g.x < 10 && g.z > 0);
ok('yaw takes short arc', Math.abs(g.yaw) < 0.5 || g.yaw > 6);

const wrapped = lerpAngle(Math.PI - 0.2, -Math.PI + 0.2, 0.5);
ok('angle wrap', Math.abs(wrapped) > 2.5);

let race = emptyRace();
race = { ...race, mode: 'race' };
const len = 1000;
race = noteProgress(race, 'p', 100, 0, len);
race = noteProgress(race, 'p', 900, 10000, len);
race = noteProgress(race, 'p', 50, 20000, len);
ok('lap counted', race.laps.p.lap === 1);
ok('best set', race.laps.p.best > 0);
race = noteProgress(race, 'p', 40, 20500, len);
ok('no double count', race.laps.p.lap === 1);
race = noteProgress(race, 'q', 10, 0, len);
const board = leaderboard(race);
ok('leader is lap leader', board[0].id === 'p');
ok('format', formatTime(65.2) === '1:05.20');
ok('roam ignores wrap', noteProgress(emptyRace(), 'p', 10, 30000, len).laps.p.lap === 0);

if (fail) { console.error(fail, 'failed'); process.exit(1); }
console.log('sync tests passed');
