// Node sanity checks for the procedural generators: node js/test.mjs
import { generate as matrix } from './games/matrix.js';
import { generate as series } from './games/series.js';
import { generate as logic } from './games/logic.js';
import { makeShape } from './games/rotate.js';
import { GAMES } from './games/index.js';
import { evaluate, estimateIQ } from './scoring.js';
import { runPlayTests, runMainBootTest } from './test-play.mjs';

let fails = 0;
const check = (ok, msg) => { if (!ok) { fails++; console.log('FAIL', msg); } };

// ---- Game registry invariants (drive the assessment + final profile) ----
const DOMAINS = ['Memory', 'Working Memory', 'Reasoning', 'Attention', 'Speed', 'Spatial'];
check(GAMES.length === 10, 'registry has 10 games');
check(new Set(GAMES.map((g) => g.id)).size === GAMES.length, 'game ids are unique');
check(GAMES.every((g) => typeof g.play === 'function'), 'every game has play()');
check(GAMES.every((g) => g.norm && Number.isFinite(g.norm.mean) && g.norm.sd > 0), 'every game has a finite norm with sd > 0');
check(GAMES.every((g) => DOMAINS.includes(g.domain)), 'every game domain is rendered by final()');
check(DOMAINS.every((d) => GAMES.some((g) => g.domain === d)), 'every rendered domain has at least one game (no NaN averages)');

// ---- Scoring math ----
const g0 = { id: 'x', norm: { mean: 10, sd: 2 } };
const avg = evaluate(g0, 10);
check(avg.pct > 0.49 && avg.pct < 0.51 && avg.points === 50, 'mean raw → ~50 points: ' + avg.points);
const hi = evaluate(g0, 12);
check(hi.z > 0.99 && hi.z < 1.01 && hi.points === 84, '+1 SD → ~84 points: ' + hi.points);
check(evaluate(g0, 1e9).points === 100, 'huge raw clamps to z=3 / 100 points');
check(evaluate(g0, -1e9).points === 0, 'tiny raw clamps to z=-3 / 0 points');
const iq0 = estimateIQ(Array.from({ length: 10 }, () => ({ z: 0 })));
check(iq0.iq === 100, 'all-average z-scores → IQ 100: ' + iq0.iq);
const iqHi = estimateIQ(Array.from({ length: 10 }, () => ({ z: 3 })));
check(iqHi.iq > 100 && iqHi.iq <= 145, 'high z-scores → higher IQ within clamp: ' + iqHi.iq);
const iqLo = estimateIQ(Array.from({ length: 10 }, () => ({ z: -3 })));
check(iqLo.iq >= 55 && iqLo.iq < 100, 'low z-scores → lower IQ within clamp: ' + iqLo.iq);

// ---- Generators ----
for (let L = 1; L <= 8; L++) for (let i = 0; i < 300; i++) {
  const m = matrix(L);
  const sigs = new Set(m.options.map((o) => JSON.stringify(o)));
  check(m.options.length === 6 && sigs.size === 6 && m.correct >= 0 && m.correct < m.options.length, `matrix L${L} options`);
  check(m.cells.length === 3 && m.cells.every((row) => row.length === 3), `matrix L${L} 3x3 grid`);
  const s = series(L);
  check(s.options.length === 4 && new Set(s.options).size === 4 && s.correct >= 0 && s.options.every(Number.isInteger), `series L${L} ${s.shown} ${s.options}`);
  check(s.options[s.correct] !== undefined, `series L${L} correct index resolves`);
  check(s.shown.length === 6, `series L${L} shows six numbers`);
}
for (let k = 3; k <= 6; k++) for (let i = 0; i < 200; i++) {
  const p = logic(k);
  check(p.premises.length === k - 1, 'logic');
  check(typeof p.truth === 'boolean' && /\?$/.test(p.question), 'logic question is a boolean yes/no');
}
for (let i = 0; i < 200; i++) {
  const shape = makeShape(7);
  check(shape.length === 7, 'shape');
  check(new Set(shape.map((c) => c.join(','))).size === 7, 'shape cells unique');
  // chirality: mirror can never be reached by rotation
  const norm = (cells) => {
    const mx = Math.min(...cells.map((c) => c[0])), my = Math.min(...cells.map((c) => c[1]));
    return cells.map(([x, y]) => [x - mx, y - my]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  };
  const key = (cells) => JSON.stringify(norm(cells));
  let rot = shape;
  const rotations = new Set();
  for (let r = 0; r < 4; r++) { rotations.add(key(rot)); rot = rot.map(([x, y]) => [y, -x]); }
  check(!rotations.has(key(shape.map(([x, y]) => [-x, y]))), 'shape is chiral (mirror not a rotation)');
}
console.log(fails ? `${fails} failures` : 'all generator checks passed');
await runPlayTests();
await runMainBootTest();
