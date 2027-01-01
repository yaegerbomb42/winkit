import { SoundCues, allowVoice } from "./sound-cues";
import { MATERIALS, WP, clamp, gunOf, type Vec3, type WorldPhysics } from "@winkit/shared";
import { isMuffled } from "./gunfire";
import { isTouch, settings } from "./settings";

/*
 * Two sources. Every sound is synthesised at start-up, so the game is never silent; then recordings of
 * real guns, footsteps and impacts replace the ones they cover. Recordings are raw samples, not MP3,
 * because MP3 decoders add a gap before the sound and a shot must be heard on the frame it is fired.
 */
type Gen = (t: number, i: number) => number;
const rnd = () => Math.random() * 2 - 1;
const env = (t: number, a: number, d: number) => (t < a ? t / a : Math.exp(-(t - a) / d));
/** One-pole low-pass whose cutoff can move. */
const lp = () => { let y = 0; return (x: number, k: number) => (y += (x - y) * k); };
/** Two-pole resonator. */
const reso = (f: number, q: number, sr: number) => { const r = Math.exp((-Math.PI * f) / (q * sr)), c = 2 * r * Math.cos((2 * Math.PI * f) / sr); let a = 0, b = 0; return (x: number) => { const y = x * (1 - r) + c * a - r * r * b; b = a; a = y; return y; }; };

function recipes(sr: number): Record<string, [number, () => Gen]> {
  const click = (f: number, q: number, d: number, g = 1): Gen => { const a = reso(f, q, sr), b = reso(f * 1.73, q, sr); return (t) => { const n = rnd() * env(t, 0.0005, d); return (a(n) * 5 + b(n) * 3 + n * 0.2) * g; }; };
  const step = (cut: number, thump: number, grit: number, ring = 0): [number, () => Gen] => [0.2, () => { const l = lp(), h = lp(), z = reso(ring || 400, 9, sr), dt = 0.012 + Math.random() * 0.018; return (t) => { const n = rnd(); const heel = l(n, cut) * env(t, 0.003, 0.028) * 2.4, toe = t > dt ? (n - h(n, 0.4)) * env(t - dt, 0.006, 0.035) * grit : 0; return heel + toe + Math.sin(t * 6.28 * (82 - t * 160)) * env(t, 0.002, 0.03) * thump + (ring ? z(n * env(t, 0.001, 0.015)) * 5 : 0); }; }];
  const metal = (f: number) => () => { const a = reso(f, 40, sr), b = reso(f * 2.31, 36, sr), c = reso(f * 3.77, 30, sr); return (t: number) => { const n = rnd() * env(t, 0.0004, 0.004); return (a(n) + b(n) * 0.8 + c(n) * 0.6) * 24 + n * 0.5; }; };
  /** Struck notes: `at` seconds and pitch ratio each, with the slightly sharp partials that make a bell a bell. */
  const bell = (f: number, notes: [number, number][], ring: number): (() => Gen) => () => (t) => { let s = 0; for (const [at, r] of notes) { const u = t - at; if (u < 0) continue; const w = 6.283 * f * r * u; s += (Math.sin(w) + 0.45 * Math.sin(w * 2.003) * Math.exp(-u * 6) + 0.22 * Math.sin(w * 3.011) * Math.exp(-u * 14) + 0.1 * Math.sin(w * 5.02) * Math.exp(-u * 30)) * env(u, 0.0015, ring); } return Math.tanh(s * 0.42); };
  const seq = (...parts: [number, () => Gen][]): (() => Gen) => () => { const g = parts.map(([at, f]) => [at, f()] as const); return (t, i) => g.reduce((s, [at, f]) => s + (t >= at ? f(t - at, i) : 0), 0); };
  return {
    // Rifle: crack, blast, low body, then the mechanical cycle
    shot: [0.6, () => { const a = lp(), b = lp(), c = lp(), z = reso(1900, 7, sr), y = reso(3300, 9, sr); return (t) => {
      const n = rnd(), snap = (n - a(n, 0.35)) * env(t, 0.0002, 0.0045) * 2.1, blast = b(n, 0.38 * Math.exp(-t * 19) + 0.028) * env(t, 0.0006, 0.045) * 3.7, tail = c(n, 0.045) * env(t, 0.012, 0.12) * 1.5;
      const sub = Math.sin(6.283 * (48 * t + 7.5 * (1 - Math.exp(-t * 34)))) * env(t, 0.0008, 0.075) * 1.7, bolt = t > 0.03 ? z(n * env(t - 0.03, 0.0008, 0.009)) * 1.5 + y(n * env(Math.max(0, t - 0.052), 0.0005, 0.005)) * (t > 0.052 ? 1.5 : 0) : 0;
      return Math.tanh((snap + blast + tail + sub) * 1.75) * 0.92 + bolt * 0.8; }; }],
    // The same shot from far off: no crack, long roll
    shotFar: [1.5, () => { const a = lp(), b = lp(); return (t) => { const n = rnd(); return Math.tanh(a(n, 0.11 * Math.exp(-t * 4) + 0.012) * env(t, 0.004, 0.1) * 4.2 + b(n, 0.02) * env(t, 0.06, 0.38) * 3 * (1 + 0.5 * Math.sin(t * 19)) + Math.sin(6.283 * 55 * t) * env(t, 0.003, 0.08) * 0.6); }; }],
    crack: [0.09, () => { const a = lp(); return (t) => { const n = rnd(); return (n - a(n, 0.5)) * env(t, 0.0004, 0.006) * 1.6 + Math.sin(6.283 * (3400 * t - 14000 * t * t)) * env(t, 0.001, 0.02) * 0.25; }; }],
    dry: [0.08, () => click(2400, 14, 0.004, 0.9)],
    magOut: [0.3, seq([0, () => click(1500, 12, 0.006)], [0.06, () => { const l = lp(); return (t) => l(rnd(), 0.2) * env(t, 0.03, 0.06) * 0.9; }])],
    magIn: [0.25, seq([0, () => { const l = lp(); return (t) => l(rnd(), 0.25) * env(t, 0.02, 0.02) * 0.8; }], [0.055, () => click(900, 9, 0.009, 1.5)], [0.06, () => click(2100, 14, 0.004, 0.8)])],
    bolt: [0.3, seq([0, () => click(1700, 11, 0.007)], [0.085, () => click(1150, 9, 0.01, 1.5)], [0.09, () => click(2900, 16, 0.004, 0.7)])],
    step_concrete: step(0.14, 0.5, 0.42), step_dirt: step(0.07, 0.55, 0.3), step_wood: step(0.1, 0.9, 0.2, 210), step_metal: step(0.12, 0.6, 0.25, 460),
    wings: [1.3, () => { const l = lp(), h = lp(); return (t) => { const n = l(rnd(), 0.34); return (n - h(n, 0.05)) * (0.3 + 0.7 * Math.max(0, Math.sin(6.283 * 13 * t + Math.sin(t * 31))) ** 2) * env(t, 0.05, 0.42) * 2.4; }; }],
    jump: [0.2, () => { const l = lp(); return (t) => l(rnd(), 0.09) * env(t, 0.02, 0.05) * 1.8; }],
    land: [0.3, () => { const l = lp(); return (t) => l(rnd(), 0.08) * env(t, 0.002, 0.05) * 3 + Math.sin(6.283 * 58 * t) * env(t, 0.002, 0.05) * 0.8; }],
    slide: [0.75, () => { const l = lp(), h = lp(); return (t) => { const n = l(rnd(), 0.22); return (n - h(n, 0.02)) * env(t, 0.04, 0.26) * 1.6; }; }],
    mantle: [0.4, () => { const l = lp(); return (t) => l(rnd(), 0.12) * (env(t, 0.03, 0.05) + (t > 0.17 ? env(t - 0.17, 0.02, 0.06) : 0)) * 1.7; }],
    hit_concrete: [0.22, () => { const l = lp(); return (t) => { const n = rnd(); return l(n, 0.4) * env(t, 0.0005, 0.018) * 1.8 + n * env(t, 0.01, 0.05) * 0.16; }; }],
    hit_metal: [0.5, metal(840)], hit_wood: [0.18, () => { const z = reso(420, 7, sr); return (t) => { const n = rnd() * env(t, 0.0005, 0.01); return z(n) * 9 + n * 0.8; }; }],
    doorOpen: [0.5, seq([0, () => click(1300, 10, 0.006, 0.8)], [0.05, () => { const z = reso(610, 26, sr), y = reso(930, 30, sr); let q = 0; return (t) => { q -= 1; const bite = q <= 0 ? (q = sr * (0.004 + 0.007 * t + Math.random() * 0.002), 1) : 0; return (z(bite) * 14 + y(bite) * 9) * env(t, 0.04, 0.12); }; }])],
    doorShut: [0.35, () => { const l = lp(), z = reso(190, 7, sr); return (t) => { const n = rnd(); return l(n, 0.12) * env(t, 0.001, 0.035) * 2.6 + z(n * env(t, 0.0008, 0.012)) * 8 + Math.sin(6.283 * 74 * t) * env(t, 0.002, 0.05) * 0.7; }; }],
    doorKick: [0.5, () => { const l = lp(), z = reso(330, 6, sr); return (t) => { const n = rnd(); return Math.tanh(l(n, 0.2) * env(t, 0.0006, 0.04) * 4 + z(n * env(t, 0.0005, 0.02)) * 12 + Math.sin(6.283 * 62 * t) * env(t, 0.001, 0.08) * 1.3 + (t > 0.12 ? z(n * env(t - 0.12, 0.001, 0.012)) * 7 : 0)); }; }],
    hit_dirt: [0.18, () => { const l = lp(); return (t) => l(rnd(), 0.13) * env(t, 0.001, 0.025) * 2.8; }],
    ricochet: [0.55, () => { const f = 2300 + Math.random() * 900; return (t) => Math.sin(6.283 * (f * t - 1300 * t * t)) * env(t, 0.005, 0.12) * 0.32 + rnd() * env(t, 0.001, 0.006) * 0.4; }],
    flesh: [0.14, () => { const l = lp(); return (t) => l(rnd(), 0.18) * env(t, 0.001, 0.02) * 3; }],
    // Confirmation, sharpest first: a tick for a hit, glass for a head, and a chord you will want to hear again for a kill
    mark: [0.09, () => { const c = click(2900, 20, 0.0025, 0.8); return (t, i) => c(t, i) + Math.sin(6.283 * 2100 * t) * env(t, 0.0005, 0.012) * 0.3; }],
    markHead: [0.35, () => { const c = click(4300, 28, 0.002, 0.8); return (t, i) => c(t, i) + (Math.sin(6.283 * 3136 * t) * 0.5 + Math.sin(6.283 * 4699 * t) * 0.3 + Math.sin(6.283 * 7040 * t) * 0.14) * env(t, 0.0005, 0.055) * 0.8; }],
    killThump: [0.3, () => { const l = lp(); return (t) => Math.tanh(Math.sin(6.283 * (52 * t + 3.4 * (1 - Math.exp(-t * 42)))) * env(t, 0.001, 0.07) * 1.9 + l(rnd(), 0.2) * env(t, 0.0005, 0.012) * 1.5) * 0.85; }],
    killBell: [0.9, bell(784, [[0, 1], [0.055, 1.5], [0.11, 2]], 0.17)],
    medal: [1.2, bell(1046.5, [[0, 1], [0.07, 1.25], [0.14, 1.5], [0.21, 2]], 0.24)],
    medalBig: [2, () => { const g = bell(523.25, [[0, 1], [0.08, 1.5], [0.16, 2], [0.24, 2.5], [0.32, 3]], 0.42)(), l = lp(); return (t, i) => g(t, i) + Math.sin(6.283 * 65.4 * t) * env(t, 0.006, 0.3) * 0.7 + l(rnd(), 0.5) * env(t, 0.12, 0.2) * 0.12; }],
    victory: [4.2, () => { const ch = [[0, [261.6, 329.6, 392]], [0.36, [293.7, 370, 440]], [0.72, [392, 493.9, 587.3, 784]]] as [number, number[]][], l = lp(); return (t) => { let s = 0; for (const [at, f] of ch) { const u = t - at; if (u < 0) continue; const e = env(u, 0.012, at > 0.7 ? 1.15 : 0.3); for (const q of f) s += (Math.sin(6.283 * q * u) + 0.42 * Math.sin(12.566 * q * u + 0.4 * Math.sin(6.283 * 5 * u)) + 0.2 * Math.sin(18.85 * q * u)) * e * 0.13; s += Math.sin(6.283 * (f[0]! / 4) * u) * env(u, 0.004, 0.2) * 0.5; } return Math.tanh(s + l(rnd(), 0.3) * (t > 0.72 ? env(t - 0.72, 0.003, 0.3) * 0.35 : 0)); }; }],
    defeat: [2.6, () => (t) => { let s = 0; for (const [at, q] of [[0, 220], [0.3, 207.7], [0.6, 164.8]] as const) { const u = t - at; if (u > 0) s += (Math.sin(6.283 * q * u) + 0.3 * Math.sin(12.566 * q * u) + Math.sin(3.1416 * q * u) * 0.6) * env(u, 0.02, 0.5) * 0.26; } return s; }],
    xp: [0.05, () => (t) => Math.sin(6.283 * 1568 * t) * env(t, 0.001, 0.01) * 0.35],
    levelUp: [2.2, bell(659.3, [[0, 1], [0.09, 1.26], [0.18, 1.498], [0.27, 2], [0.4, 2.52]], 0.5)],
    heart: [0.55, () => (t) => Math.sin(6.283 * (46 * t + 1.2 * (1 - Math.exp(-t * 30)))) * env(t, 0.006, 0.05) * 1.1 + (t > 0.2 ? Math.sin(6.283 * 42 * (t - 0.2)) * env(t - 0.2, 0.006, 0.05) * 0.75 : 0)],
    hurt: [0.25, () => { const l = lp(); return (t) => l(rnd(), 0.07) * env(t, 0.002, 0.045) * 3 + Math.sin(6.283 * 70 * t) * env(t, 0.002, 0.045) * 0.8; }],
    throw: [0.3, () => { const l = lp(); return (t) => l(rnd(), 0.05 + t * 0.6) * Math.sin(Math.min(1, t / 0.28) * Math.PI) * 0.8; }],
    // Bow, tomahawk and minigun: string and limbs, tumbling steel, small motor
    bowDraw: [0.32, () => { const l = lp(), z = reso(310, 12, sr); return (t) => { const n = rnd() * (0.4 + 0.6 * Math.abs(Math.sin(t * 95 + t * t * 130))); return (z(n) * 2.2 + l(n, 0.2) * 0.35) * Math.sin(clamp(t / 0.31, 0, 1) * Math.PI) * 0.6; }; }],
    bowShot: [0.42, () => { const l = lp(), h = lp(); return (t) => Math.sin(6.283 * (142 * t + 2.4 * (1 - Math.exp(-t * 60)))) * env(t, 0.0006, 0.05) * 0.95 + Math.sin(6.283 * 431 * t + 2 * Math.sin(6.283 * 61 * t)) * env(t, 0.0006, 0.035) * 0.4 + rnd() * env(t, 0.0004, 0.005) * 1.1 + (() => { const n = l(rnd(), 0.5); return (n - h(n, 0.1)) * env(t, 0.012, 0.07) * 1.1; })(); }],
    arrowHit: [0.4, () => { const z = reso(240, 8, sr); return (t) => { const n = rnd() * env(t, 0.0004, 0.006); return z(n) * 10 + n * 1.2 + Math.sin(6.283 * 92 * t + 0.9 * Math.sin(6.283 * 23 * t)) * env(t, 0.001, 0.09) * 0.5; }; }],
    axeThrow: [0.45, () => { const l = lp(), h = lp(); return (t) => { const n = l(rnd(), 0.12 + 0.3 * t); return (n - h(n, 0.03)) * (0.45 + 0.55 * Math.sin(6.283 * 9 * t) ** 2) * env(t, 0.05, 0.16) * 2.6; }; }],
    axeHit: [0.55, () => { const a = reso(1480, 60, sr), b = reso(2660, 70, sr), z = reso(180, 6, sr); return (t) => { const n = rnd() * env(t, 0.0003, 0.005); return z(n) * 11 + n * 1.4 + (a(n) + b(n) * 0.7) * 9; }; }],
    spin: [0.5, () => { const l = lp(); let w = 0; return (t) => { const f = 90 + 330 * clamp(t / 0.28, 0, 1); w += (6.283 * f) / sr; return (Math.sin(w) * 0.3 + Math.sin(w * 2.02) * 0.22 + Math.sign(Math.sin(w * 0.5)) * 0.08 + l(rnd(), 0.4) * 0.12) * Math.min(1, t / 0.04) * clamp((0.5 - t) / 0.18, 0, 1); }; }],
    pickup: [0.3, seq([0, () => click(1250, 10, 0.008, 1.2)], [0.05, () => { const l = lp(); return (t) => l(rnd(), 0.3) * env(t, 0.02, 0.05) * 0.8; }])],
    // Powers
    pounce: [0.8, () => { const l = lp(), h = lp(); return (t) => { const n = l(rnd(), 0.06 + 0.5 * Math.exp(-t * 5)); return (n - h(n, 0.02)) * env(t, 0.03, 0.2) * 2.8 + Math.sin(6.283 * (64 * t + 4 * (1 - Math.exp(-t * 18)))) * env(t, 0.002, 0.13) * 1.35 + Math.sin(6.283 * 880 * t) * env(t, 0.004, 0.08) * 0.22; }; }],
    flash: [1.1, () => { const h = lp(); let w = 0; return (t) => { const f = 180 + 1500 * Math.min(1, t * 5) - 700 * Math.max(0, t - 0.75); w += (6.283 * f) / sr; const n = rnd(); return (Math.sin(w) * 0.2 + Math.sin(w * 1.503) * 0.12 + (n - h(n, 0.5)) * 0.34 * (0.5 + 0.5 * Math.sin(t * 210))) * env(t, 0.015, 0.45) * 2.1 + (Math.random() < 0.004 ? 0.5 * Math.exp(-t * 3) : 0); }; }],
    mega: [1.2, () => { const l = lp(); return (t) => { let q = 0; for (const [i, f] of [98, 146.8, 196, 293.7].entries()) q += Math.tanh(Math.sin(6.283 * f * t + Math.sin(6.283 * f * 0.501 * t)) * 2) * env(Math.max(0, t - i * 0.045), 0.01, 0.35) * 0.3; return q + l(rnd(), 0.2) * env(t, 0.001, 0.03) * 2.3; }; }],
    shield: [0.9, bell(330, [[0, 1], [0.06, 1.5], [0.12, 2]], 0.26)],
    med: [0.7, bell(523.25, [[0, 1], [0.09, 1.335], [0.18, 1.5]], 0.2)], armor: [0.4, seq([0, () => click(620, 8, 0.012, 2.1)], [0.08, () => click(980, 10, 0.012, 1.9)], [0.14, () => click(1320, 12, 0.01, 1.4)])], crate: [1.1, bell(392, [[0, 1], [0.05, 1.5], [0.1, 2], [0.15, 3], [0.22, 4]], 0.28)],
    honk: [0.34, () => { const l = lp(); return (t) => l(Math.sign(Math.sin(6.283 * 392 * t)) * 0.5 + Math.sign(Math.sin(6.283 * 494 * t)) * 0.4, 0.3) * Math.min(1, t / 0.012, Math.max(0, (0.34 - t) / 0.03)) * 0.7; }],
    // Kill streaks: thunder, the crackle before it, a dog, an engine turning over
    thunder: [4.2, () => { const a = lp(), b = lp(), c = lp(); return (t) => { const n = rnd(), tear = t < 0.22 ? (Math.random() < 0.35 ? n : 0) * env(t, 0.0005, 0.09) * 1.9 : 0; return Math.tanh(tear + a(n, 0.4 * Math.exp(-t * 9) + 0.02) * env(t, 0.002, 0.2) * 3.4 + b(n, 0.014) * env(t, 0.08, 1.1) * 6 * (1 + 0.6 * Math.sin(t * 13) * Math.sin(t * 5.1)) + c(n, 0.005) * env(t, 0.3, 1.3) * 7); }; }],
    crackle: [0.95, () => { const h = lp(); let q = 0; return (t) => { if (Math.random() < 0.004 + t * 0.02) q = 1; q *= 0.9; const n = rnd(); return (n - h(n, 0.5)) * q * (0.3 + t) + Math.sin(6.283 * 118 * t) * 0.09 * t; }; }],
    bark: [0.32, () => { const a = reso(620, 4, sr), b = reso(1250, 5, sr); let w = 0; return (t) => { const f = 210 + 190 * Math.sin(Math.min(1, t / 0.13) * Math.PI); w += (6.283 * f) / sr; const s = (Math.sin(w) > 0.3 ? 1 : -0.4) + rnd() * 0.6; return Math.tanh((a(s) * 2.4 + b(s) * 1.7 + s * 0.12) * env(t, 0.012, 0.075) * 1.6); }; }],
    // A sentry's twin barrels, four small rotors, a big one, a pulse that takes the lights with it, and the alarm of being aimed at
    sentryShot: [0.2, () => { const l = lp(), h = lp(); let w = 0; return (t) => { w += (6.283 * (90 + 160 * env(t, 0.0005, 0.02))) / sr; const n = rnd(); return Math.tanh((n - h(n, 0.25)) * env(t, 0.0004, 0.014) * 1.6 + l(rnd(), 0.2) * env(t, 0.0008, 0.05) * 1.7 + Math.sin(w) * env(t, 0.0008, 0.04)); }; }],
    buzz: [0.3, () => { const l = lp(); let a = 0, b = 0; return (t) => { a += (6.283 * 196) / sr; b += (6.283 * 207) / sr; const s = Math.sin(a) + 0.55 * Math.sin(a * 2.02) + 0.8 * Math.sin(b) + 0.4 * Math.sin(b * 3.01) + rnd() * 0.35; return l(Math.tanh(s), 0.4) * Math.sin(clamp(t / 0.3, 0, 1) * Math.PI) ** 2 * 0.8; }; }],
    rotor: [0.42, () => { const l = lp(), m = lp(); let w = 0; return (t) => { w += (6.283 * 46) / sr; const beat = env(t % 0.085, 0.006, 0.026); return Math.tanh((l(rnd(), 0.09) * 3.2 + Math.sin(w)) * beat * 1.5 + m(rnd(), 0.3) * 0.16) * Math.sin(clamp(t / 0.42, 0, 1) * Math.PI) ** 0.8; }; }],
    emp: [2.2, () => { const l = lp(); let w = 0, v = 0; return (t) => { const f = t < 0.18 ? 120 + 2600 * (t / 0.18) ** 2 : 40 + 900 * Math.exp(-(t - 0.18) * 4.5); w += (6.283 * f) / sr; v += (6.283 * 38) / sr; const zap = Math.random() < 0.02 * Math.exp(-t * 2) ? rnd() : 0; return Math.tanh(Math.sin(w + 1.6 * Math.sin(w * 0.503)) * env(t, 0.02, 0.6) * 0.8 + Math.sin(v) * env(t, 0.19, 0.7) + zap + l(rnd(), 0.05) * env(t, 0.18, 0.5) * 2); }; }],
    lock: [0.42, () => { let w = 0; return (t) => { const k = t % 0.14; w += (6.283 * 1480) / sr; return k < 0.085 ? (Math.sin(w) + 0.3 * Math.sin(w * 3)) * Math.min(1, k / 0.004, (0.085 - k) / 0.008) * 0.6 : 0; }; }],
    engine: [0.34, () => { const l = lp(); let w = 0; return (t) => { w += (6.283 * 58) / sr; const s = Math.sin(w) + 0.6 * Math.sin(w * 2.01) + 0.45 * Math.sin(w * 3.98) + rnd() * 0.5; return l(Math.tanh(s * 1.6), 0.16) * Math.sin(clamp(t / 0.34, 0, 1) * Math.PI) ** 2; }; }],
    /** Overdrive's beat: a soft kick with a tick on top. */
    pulse: [0.3, () => { const h = lp(); return (t) => { const n = rnd(); return Math.sin(6.283 * (47 * t + 2.6 * (1 - Math.exp(-t * 38)))) * env(t, 0.002, 0.075) * 1.2 + (n - h(n, 0.6)) * env(t, 0.0005, 0.012) * 0.16; }; }],
    streakReady: [0.9, bell(440, [[0, 1], [0.1, 1.25], [0.2, 1.5], [0.3, 2]], 0.24)],
    // The end of the world
    siren: [4.4, () => { let w = 0; const l = lp(); return (t) => { const f = 260 + 300 * Math.sin(clamp((t % 2.2) / 2.2, 0, 1) * Math.PI); w += (6.283 * f) / sr; return l(Math.tanh(Math.sin(w) * 2.4) + 0.3 * Math.sin(w * 1.005), 0.22) * Math.min(1, t / 0.25) * clamp((4.4 - t) / 0.7, 0, 1) * 0.7; }; }],
    nuke: [8, () => { const a = lp(), b = lp(), c = lp(); return (t) => { const n = rnd(); return Math.tanh((a(n, 0.3 * Math.exp(-t * 3) + 0.02) * env(t, 0.004, 0.35) * 3.2 + b(n, 0.012) * env(t, 0.25, 2) * 5.4 * (1 + 0.4 * Math.sin(t * 11) * Math.sin(t * 3.7)) + c(n, 0.004) * env(t, 0.6, 2.6) * 8 + Math.sin(6.283 * (24 * t + 5 * (1 - Math.exp(-t * 6)))) * env(t, 0.01, 0.8) * 1.1) * 0.85); }; }],
    // A warhead on its way down: a whistle that drops as it nears, and the air tearing louder behind it. As long as the last of the fall
    falling: [6, () => { let w = 0; const a = lp(), b = lp(); return (t) => { const k = t / 6, n = rnd(); w += (6.283 * (1750 - 1150 * k * k)) / sr; return (Math.sin(w + 0.6 * Math.sin(w * 0.013)) * 0.2 * (1 - 0.5 * k) + a(n, 0.06 + 0.2 * k) * 1.5 * k * k + b(n, 0.012) * 3.4 * k * k * k) * Math.min(1, t / 0.8) * clamp((6 - t) / 0.03, 0, 1); }; }],
    // A spent case on something hard: brass rings high, and skips twice
    casing: [0.34, () => { const f = 4300 + Math.random() * 1500; return (t) => { let s = 0; for (const [at, g] of [[0, 1], [0.085, 0.5], [0.14, 0.3], [0.175, 0.16]] as const) { const u = t - at; if (u > 0) s += (Math.sin(6.283 * f * u) + 0.6 * Math.sin(6.283 * f * 1.62 * u) + 0.3 * rnd() * Math.exp(-u * 900)) * env(u, 0.0004, 0.017) * g; } return s * 0.5; }; }],
    // A shot through a can: the gas is gone, the action and a dull cough are left
    muffled: [0.32, () => { const l = lp(), h = lp(); return (t) => { const n = rnd(); return Math.tanh(l(n, 0.22) * env(t, 0.0008, 0.035) * 3.4 + (n - h(n, 0.3)) * env(t, 0.0004, 0.006) * 0.7 + Math.sin(6.283 * 150 * t) * env(t, 0.001, 0.03) * 0.8 + Math.sin(6.283 * 2300 * t) * env(Math.max(0, t - 0.045), 0.0006, 0.008) * (t > 0.045 ? 0.22 : 0)) * 0.8; }; }],
    // Coils letting go: a crack, a falling whine and a crackle after it
    arc: [1.1, () => { const l = lp(), h = lp(); return (t) => { const n = rnd(); return Math.tanh((n - h(n, 0.25)) * env(t, 0.0003, 0.02) * 2.6 + l(n, 0.12) * env(t, 0.001, 0.14) * 3.2 + Math.sin(6.283 * (240 * t + 120 * (1 - Math.exp(-t * 9)))) * env(t, 0.001, 0.2) * 0.9 + (Math.random() < 0.02 * Math.exp(-t * 6) ? rnd() * 0.7 : 0)) * 0.85; }; }],
    knife: [0.22, () => { const l = lp(), h = lp(); return (t) => { const n = l(rnd(), 0.18 + 0.4 * t); return (n - h(n, 0.04)) * env(t, 0.012, 0.07) * 2.2 + Math.sin(6.283 * 180 * t) * env(t, 0.001, 0.03) * 0.25; }; }],
    geiger: [0.5, () => { let q = 0; return (t) => { if (Math.random() < 0.0011) q = 1; q *= 0.94; return q * (Math.random() > 0.5 ? 0.8 : -0.8) * clamp((0.5 - t) / 0.05, 0, 1); }; }],
    riser: [0.7, () => { let w = 0; const h = lp(); return (t) => { w += (6.283 * (300 + 1500 * t * t)) / sr; const n = rnd(); return (Math.sin(w) * 0.2 + (n - h(n, 0.4)) * 0.2) * clamp(t / 0.6, 0, 1) ** 2 * clamp((0.7 - t) / 0.05, 0, 1); }; }],
    // A grenade leaving the tube, and any charge going off: a slap, a short roar, then debris coming down
    thunk: [0.35, () => { const l = lp(); return (t) => Math.tanh(Math.sin(6.283 * (118 * t + 3 * (1 - Math.exp(-t * 40)))) * env(t, 0.001, 0.045) * 1.8 + l(rnd(), 0.3) * env(t, 0.0008, 0.02) * 2.2) * 0.85; }],
    blast: [2.2, () => { const a = lp(), b = lp(), c = lp(); return (t) => { const n = rnd(), patter = Math.random() < 0.02 * Math.exp(-t * 1.6) && t > 0.25 ? n * 0.35 : 0; return Math.tanh((n - a(n, 0.4)) * env(t, 0.0004, 0.008) * 1.6 + b(n, 0.26 * Math.exp(-t * 7) + 0.02) * env(t, 0.001, 0.16) * 4 + c(n, 0.014) * env(t, 0.03, 0.55) * 4.5 + Math.sin(6.283 * (38 * t + 5 * (1 - Math.exp(-t * 22)))) * env(t, 0.001, 0.2) * 1.7) * 0.9 + patter; }; }],
    pump: [0.36, seq([0, () => click(1050, 9, 0.011, 1.5)], [0.02, () => { const l = lp(); return (t) => l(rnd(), 0.24) * env(t, 0.02, 0.05) * 0.8; }], [0.19, () => click(1350, 10, 0.01, 1.7)], [0.2, () => click(2700, 15, 0.004, 0.7)])],
    bell: [5, () => (t) => { let s = 0; for (const [q, g, d] of [[0.5, 0.5, 2.4], [1, 0.8, 1.7], [1.19, 0.5, 1.2], [1.5, 0.35, 0.9], [2, 0.5, 0.7], [2.74, 0.25, 0.4], [4.1, 0.16, 0.2]] as const) s += Math.sin(6.283 * 311 * q * t) * g * env(t, 0.0015, d); return Math.tanh(s * 0.6); }],
    boom: [1.1, () => { const l = lp(); return (t) => Math.tanh(Math.sin(6.283 * (36 * t + 4.2 * (1 - Math.exp(-t * 26)))) * env(t, 0.001, 0.22) * 2.4 + l(rnd(), 0.12) * env(t, 0.001, 0.05) * 3) * 0.9; }],
    bounce: [0.12, () => click(1300, 12, 0.006, 0.9)],
    // A body into the ground: the crack of it, a boom that rolls, and earth coming down again
    crash: [2.4, () => { const a = lp(), b = lp(), c = lp(); return (t) => { const n = rnd(); return Math.tanh(((n - a(n, 0.4)) * env(t, 0.0004, 0.012) * 2.2 + b(n, 0.16 * Math.exp(-t * 7) + 0.02) * env(t, 0.002, 0.2) * 4.6 + Math.sin(6.283 * (31 * t + 4.6 * (1 - Math.exp(-t * 17)))) * env(t, 0.002, 0.34) * 2.4) * 1.2) * 0.9 + (Math.random() < 0.004 * Math.exp(-(t - 0.5) * 2) && t > 0.35 ? rnd() : c(n, 0.3) * 0.02) * env(Math.max(0, t - 0.35), 0.05, 0.6) * 0.8; }; }],
    hatch: [1.1, () => { const a = lp(), z = reso(410, 14, sr), y = reso(935, 18, sr), w = lp(); return (t) => { const n = rnd(), hit = env(t, 0.0008, 0.03); return a(n * hit, 0.3) * 2 + z(n * hit) * 5 + y(n * hit) * 3 + w(n, 0.12 + 0.2 * Math.min(1, t * 2)) * env(t, 0.22, 0.32) * 1.7; }; }],
    // Loops: four radials a little out of tune with one another, and air going past the ears
    drone: [4.8, () => { const l = lp(), m = lp(); return (t) => { let s = 0; for (const [f, g] of [[54, 1], [54.75, 0.8], [81.25, 0.5], [108.5, 0.45], [162.5, 0.22], [217, 0.14]] as const) { const p = (t * f) % 1; s += (Math.sin(6.283 * p) + 0.5 * Math.sin(12.566 * p + 0.7)) * g; } return Math.tanh(s * 0.5) * (0.62 + 0.14 * Math.sin(6.283 * 13.5 * t)) + m(l(rnd(), 0.2), 0.3) * 0.5; }; }],
    rush: [4.8, () => { const a = lp(), b = lp(), h = lp(); return (t) => { const n = rnd(), g = 0.7 + 0.2 * Math.sin((t / 4) * 6.283 * 3) + 0.1 * Math.sin((t / 4) * 6.283 * 7 + 1); return (a(n, 0.09) * 2.4 + (b(n, 0.42) - h(n, 0.12)) * 0.55) * g; }; }],
    beep: [0.12, () => (t) => Math.sin(6.283 * 760 * t) * Math.min(1, t / 0.004) * clamp((0.11 - t) / 0.02, 0, 1) * 0.35], go: [0.4, () => (t) => Math.sin(6.283 * 1140 * t) * Math.min(1, t / 0.004) * clamp((0.38 - t) / 0.1, 0, 1) * 0.35],
    ui: [0.04, () => click(1900, 12, 0.003, 0.5)],
    wind: [9, () => { const a = lp(), b = lp(); return (t) => { const g = 0.5 + 0.28 * Math.sin((t / 9) * 6.283 * 2) + 0.18 * Math.sin((t / 9) * 6.283 * 5 + 1); return b(a(rnd(), 0.035 + 0.03 * g), 0.12) * g * 2.6; }; }],
  };
}
/** Metres a second. Anything nearer than the second number is heard at once: the ear would not tell. */
export const SPEED_OF_SOUND = 343;
const NEAR_ENOUGH = 17;
export const soundDelay = (metres: number): number => (metres < NEAR_ENOUGH ? 0 : metres / SPEED_OF_SOUND);
/** Baked with their ends overlapping by `SEAM` seconds, so that they can go round for ever. */
const LOOPS: ReadonlySet<string> = new Set(["wind", "drone", "rush"]), SEAM = 0.8;
/** Sounds loud enough to come back off the walls, and sounds that must never be ducked. */
/** Cut-off (Hz) of ears that nothing has happened to. */
const OPEN_EAR = 20000;
const ECHO = new Set(["bell", "falling", "casing", "shot", "shotFar", "sniper", "sniperFar", "mini", "miniFar", "axeHit", "blast", "crash", "thunk", "arc", "sentryShot", "bark", "ricochet", "hit_metal", "land", "step_metal", "step_concrete"]);
const FEEDBACK = new Set(["mark", "markHead", "killThump", "killBell", "medal", "medalBig", "victory", "defeat", "xp", "levelUp", "heart", "hurt", "ui", "beep", "go", "med", "armor", "crate", "boom", "riser", "pulse", "siren", "geiger", "streakReady", "lock"]);
/** The rock around the valley answers a loud noise: seconds later, and how strongly. */
const CLIFFS = [[0.46, 0.2], [0.83, 0.11]] as const;
/** What a gun sounds like next to the rifle: which recording, how high, and how loud to others and to whoever fires it. */
interface GunVoice { id: "shot" | "sniper" | "mini"; rate: number; near: number; own: number; /** A push of bass under it. */ thump?: number }
const RIFLE_VOICE: GunVoice = { id: "shot", rate: 1, near: 1, own: 0.72 };
const GUN_VOICE: Readonly<Record<number, GunVoice>> = {
  [WP.sniper]: { id: "sniper", rate: 1, near: 1, own: 0.95 }, [WP.minigun]: { id: "mini", rate: 1, near: 0.55, own: 0.42 }, [WP.pistol]: { id: "shot", rate: 1.17, near: 0.7, own: 0.62 },
  [WP.shotgun]: { id: "shot", rate: 0.66, near: 1, own: 0.8, thump: 0.34 }, [WP.smg]: { id: "shot", rate: 1.32, near: 0.6, own: 0.46 }, [WP.marksman]: { id: "sniper", rate: 1.18, near: 0.85, own: 0.72 }, [WP.revolver]: { id: "shot", rate: 0.82, near: 0.95, own: 0.78, thump: 0.24 },
  [WP.lmg]: { id: "shot", rate: 0.88, near: 1, own: 0.72, thump: 0.12 }, [WP.burst]: { id: "shot", rate: 1.1, near: 0.9, own: 0.62 }, [WP.double]: { id: "shot", rate: 0.58, near: 1, own: 0.9, thump: 0.46 }, [WP.carbine]: { id: "shot", rate: 1.06, near: 0.8, own: 0.6 },
  [WP.lever]: { id: "sniper", rate: 1.3, near: 0.9, own: 0.74, thump: 0.18 }, [WP.machine]: { id: "shot", rate: 1.42, near: 0.55, own: 0.42 }, [WP.rail]: { id: "sniper", rate: 0.8, near: 1, own: 0.8 },
  [WP.skyglass]: { id: "sniper", rate: 0.92, near: 1, own: 0.96 }, [WP.sixfoot]: { id: "sniper", rate: 0.78, near: 1, own: 1, thump: 0.28 }, [WP.desert]: { id: "shot", rate: 0.78, near: 0.95, own: 0.8, thump: 0.26 },
  [WP.slug]: { id: "sniper", rate: 1.05, near: 0.95, own: 0.82, thump: 0.22 }, [WP.whisper]: { id: "sniper", rate: 1.22, near: 0.7, own: 0.55 }, [WP.saddle]: { id: "sniper", rate: 1.25, near: 0.9, own: 0.74, thump: 0.16 },
  [WP.coil]: { id: "sniper", rate: 0.76, near: 1, own: 0.82 }, [WP.stitch]: { id: "sniper", rate: 1.12, near: 0.88, own: 0.7 }, [WP.needle]: { id: "shot", rate: 1.2, near: 0.7, own: 0.55 }, [WP.rivet]: { id: "shot", rate: 0.9, near: 0.7, own: 0.46, thump: 0.2 },
};
const voiceOf = (weapon: number): GunVoice => GUN_VOICE[weapon] ?? RIFLE_VOICE;
const VARIANTS: Record<string, number> = { shot: 5, step_concrete: 4, step_dirt: 4, step_wood: 3, step_metal: 3, hit_metal: 2, ricochet: 3, crack: 2, casing: 4, arrowHit: 2, axeHit: 2 };
export const footSurface = (m: number) => { const n = MATERIALS[m]; return n === "metal" ? "step_metal" : n === "wood" || n === "tatami" ? "step_wood" : n === "dirt" || n === "sandbag" ? "step_dirt" : "step_concrete"; };
export const impactSound = (m: number) => { const n = MATERIALS[m]; return n === "metal" ? "hit_metal" : n === "wood" || n === "tatami" || n === "shoji" ? "hit_wood" : n === "dirt" || n === "sandbag" ? "hit_dirt" : "hit_concrete"; };

export class AudioSystem {
  private ctx: AudioContext | null = null; private master!: GainNode; private muffle!: BiquadFilterNode; private world!: GainNode; private yard!: GainNode; private room!: GainNode; private voiceBus!: GainNode; private windGain: GainNode | null = null; private inside = -1; private nextBeat = 0;
  private cues = new SoundCues();
  private bufs = new Map<string, AudioBuffer[]>(); private playing = 0; private pos: Vec3 = { x: 0, y: 0, z: 0 };
  volume = 0.8;
  constructor(private phys: () => WorldPhysics | null) {}
  get context() { return this.ctx; }
  /** Where other people's voices go: past the world's ducking, and never through its echo. */
  get voices() { return this.ctx ? this.voiceBus : null; }

  /** Browsers only allow sound after a gesture, so this is called from the first click or key. */
  unlock() {
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return; // Browsers refuse sound before the first click; the next one gets here again
    if (this.ctx) { if (this.ctx.state === "suspended") void this.ctx.resume(); return; }
    const c = (this.ctx = new AudioContext({ latencyHint: "interactive" }));
    this.master = c.createGain(); this.muffle = c.createBiquadFilter(); this.muffle.type = "lowpass"; this.muffle.frequency.value = 20000;
    const comp = c.createDynamicsCompressor(); comp.threshold.value = -12; comp.ratio.value = 6; comp.attack.value = 0.002; comp.release.value = 0.14; comp.knee.value = 8;
    // The world goes through its own bus so it can dip for a moment under a kill, and through a room: open yard or concrete interior
    this.world = c.createGain(); this.world.connect(this.master); this.voiceBus = c.createGain(); this.voiceBus.connect(this.master); this.yard = c.createGain(); this.room = c.createGain(); this.room.gain.value = 0;
    for (const [g, len, first, bright] of [[this.yard, 1.3, 0.05, 0.14], [this.room, 0.4, 0.008, 0.3]] as const) { const v = c.createConvolver(); v.buffer = this.impulse(isTouch ? len * 0.5 : len, first, bright, g === this.yard ? CLIFFS : []); g.connect(v).connect(this.world); }
    // Keep transient peaks below full scale even during a dense firefight.
    const limiter = c.createWaveShaper();
    limiter.curve = Float32Array.from({ length: 1025 }, (_, i) => {
      const x = i / 512 - 1;
      return Math.abs(x) <= 0.75 ? x : Math.sign(x) * (0.75 + 0.2 * Math.tanh((Math.abs(x) - 0.75) / 0.2));
    });
    this.master.connect(this.muffle).connect(comp).connect(limiter).connect(c.destination); this.setVolume(this.volume);
    const r = recipes(c.sampleRate), names = Object.keys(r).sort((a, b) => Number(FEEDBACK.has(b)) - Number(FEEDBACK.has(a)));
    const make = () => { // A few per frame keeps the menu smooth
      for (let k = 0; k < 3 && names.length; k++) { const n = names.shift()!, [len, gen] = r[n]!; if (!this.recorded.has(n)) this.bufs.set(n, Array.from({ length: VARIANTS[n] ?? 1 }, () => this.bake(len, gen(), LOOPS.has(n)))); if (n === "wind" && !this.recorded.has(n)) this.ambience(); }
      if (names.length) setTimeout(make, 4);
    };
    make(); void this.recordings("sounds.bin").then(() => this.recordings("voices.bin"));
  }
  /** Names with real recordings, once loaded. */
  readonly recorded = new Set<string>();
  /** Pack layout: u32 header length, JSON [name, sample rate, samples][] and then 16-bit mono samples in that order. */
  private async recordings(file: string) {
    try {
      const r = await fetch(import.meta.env.BASE_URL + file); if (!r.ok) throw new Error(String(r.status));
      const b = await r.arrayBuffer(), h = new DataView(b).getUint32(0, true), list = JSON.parse(new TextDecoder().decode(new Uint8Array(b, 4, h))) as [string, number, number][], got = new Map<string, AudioBuffer[]>(); let at = 4 + h;
      for (const [name, rate, n] of list) { const q = new Int16Array(b, at, n), a = this.ctx!.createBuffer(1, n, rate), d = a.getChannelData(0); for (let i = 0; i < n; i++) d[i] = q[i]! / 32768; at += n * 2; got.set(name, [...(got.get(name) ?? []), a]); }
      for (const [name, l] of got) { this.recorded.add(name); this.bufs.set(name, l); } if (got.has("wind")) this.ambience();
    } catch (e) { console.warn(`${file} did not load; the game goes on without it.`, e); }
  }
  /** Echo of a place: a few distinct slaps, then a dense tail that darkens as it fades. */
  private impulse(len: number, first: number, bright: number, far: readonly (readonly [number, number])[]) {
    const sr = this.ctx!.sampleRate, n = Math.floor(len * sr), b = this.ctx!.createBuffer(2, n, sr);
    for (let ch = 0; ch < 2; ch++) { const d = b.getChannelData(ch), l = lp(), slaps = Array.from({ length: 3 }, (_, i) => Math.floor((first * (1 + i * 0.9 + Math.random() * 0.7)) * sr)); for (let i = 0; i < n; i++) { const t = i / sr; d[i] = t < first ? 0 : l(rnd(), bright * Math.exp(-t * 2.2 / len) + 0.02) * Math.exp((-5.5 * t) / len) * Math.min(1, (t - first) / (first * 2)); } slaps.forEach((s, k) => { for (let i = 0; i < 220 && s + i < n; i++) d[s + i]! += rnd() * Math.exp(-i / 60) * 0.16 / (k + 1); });
      for (const [at, loud] of far) { const s = Math.floor((at + ch * 0.013) * sr), q = lp(), m = Math.floor(sr * 0.09); for (let i = 0; i < m && s + i < n; i++) d[s + i]! += q(rnd(), 0.09) * Math.sin((i / m) * Math.PI) ** 2 * loud; } }
    return b;
  }
  /** Follows the listener: which echo they are in, and a heartbeat when badly hurt. */
  surroundings(indoors: number, health: number, now: number) {
    const c = this.ctx; if (!c) return;
    if (indoors !== this.inside) { this.inside = indoors; this.yard.gain.setTargetAtTime(indoors ? 0.04 : 0.17, c.currentTime, 0.12); this.room.gain.setTargetAtTime(indoors ? 0.26 : 0, c.currentTime, 0.12); if (this.windGain) this.windGain.gain.setTargetAtTime(indoors ? 0.05 : 0.16, c.currentTime, 0.4); }
    if (health > 0 && health <= 35 && now > this.nextBeat) { this.nextBeat = now + 620 + health * 9; this.play("heart", 0.75 - health * 0.008); }
  }
  /** A kill. The world ducks for a beat, a thump lands at once, and the chime climbs with every kill in the chain. */
  reward(chain: number, tier: number, head: boolean) {
    const c = this.ctx; if (!c) return; const t = c.currentTime, g = this.world.gain; g.cancelScheduledValues(t); g.setValueAtTime(1, t); g.linearRampToValueAtTime(0.5, t + 0.02); g.setTargetAtTime(1, t + 0.14, 0.12);
    const up = Math.pow(2, [0, 0, 2, 4, 7, 12][Math.min(chain, 5)]! / 12);
    this.play("killThump", 1); this.play("boom", 0.35 + tier * 0.2); this.play("killBell", 0.5, up); if (tier >= 2) this.play("riser", 0.3, 1 + tier * 0.06); if (head) this.play("markHead", 0.6, 1, 0.02);
    if (tier >= 3) this.play("medalBig", 0.6, 1, 0.2); else if (tier === 2) this.play("medal", 0.42, up, 0.2);
  }
  private bake(len: number, g: Gen, loop: boolean) {
    const sr = this.ctx!.sampleRate, n = Math.floor(len * sr), b = this.ctx!.createBuffer(1, n, sr), d = b.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = g(i / sr, i);
    let peak = 0; for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(d[i]!)); if (peak > 1) for (let i = 0; i < n; i++) d[i]! /= peak; // Resonators overshoot by luck; level them
    if (loop) { const f = Math.floor(sr * SEAM); for (let i = 0; i < f; i++) { const k = i / f; d[i] = d[i]! * k + d[n - f + i]! * (1 - k); } for (let i = 0; i < f; i++) d[n - f + i]! *= 1; }
    else { const f = Math.min(n, Math.floor(sr * 0.01)); for (let i = 0; i < f; i++) d[n - 1 - i]! *= i / f; }
    return b;
  }
  private loops = new Map<string, { gain: GainNode; source: AudioBufferSourceNode }>();
  /** How loud a loop is right now, 0 to 1, and how high. It starts when first heard and is let go once silent. */
  loop(name: "drone" | "rush", gain: number, rate = 1): void {
    const c = this.ctx, b = this.bufs.get(name)?.[0]; if (!c || !b) return; let l = this.loops.get(name);
    if (!l) { if (gain < 0.004) return; const source = c.createBufferSource(), g = c.createGain(); source.buffer = b; source.loop = true; source.loopEnd = b.duration - SEAM; g.gain.value = 0; source.connect(g).connect(this.world); source.start(); this.loops.set(name, (l = { gain: g, source })); }
    if (gain < 0.004 && l.gain.gain.value < 0.004) { l.source.stop(); l.gain.disconnect(); this.loops.delete(name); return; }
    l.gain.gain.setTargetAtTime(gain, c.currentTime, 0.12); l.source.playbackRate.setTargetAtTime(rate, c.currentTime, 0.2);
  }
  private windSource: AudioBufferSourceNode | null = null;
  private ambience() { this.windSource?.stop(); const s = this.ctx!.createBufferSource(), g = this.ctx!.createGain(); s.buffer = this.bufs.get("wind")![0]!; s.loop = true; s.loopEnd = this.recorded.has("wind") ? s.buffer.duration : 8.2; g.gain.value = this.inside === 1 ? 0.05 : 0.16; this.windSource = s; s.connect(g).connect(this.world); this.windGain = g; s.start(); }
  setVolume(v: number) { this.volume = v; if (this.ctx) this.master.gain.setTargetAtTime(this.hushed ? 0 : v, this.ctx.currentTime, 0.02); }
  private hushed = false;
  /** Silence from outside, whatever the volume is set to. */
  hush(on: boolean): void { this.hushed = on; this.setVolume(this.volume); }
  listener(p: Vec3, yaw: number, pitch: number) {
    this.pos = p; const c = this.ctx; if (!c) return;
    this.cues.draw(c.currentTime, p.x, p.z, yaw, settings.soundCues && !this.hushed);
    const l = c.listener, cp = Math.cos(pitch), fx = -Math.sin(yaw) * cp, fy = Math.sin(pitch), fz = -Math.cos(yaw) * cp;
    if (l.positionX) { l.positionX.value = p.x; l.positionY.value = p.y; l.positionZ.value = p.z; l.forwardX.value = fx; l.forwardY.value = fy; l.forwardZ.value = fz; l.upX.value = 0; l.upY.value = 1; l.upZ.value = 0; }
    else { l.setPosition(p.x, p.y, p.z); l.setOrientation(fx, fy, fz, 0, 1, 0); }
  }
  /** A random take of a sound, other than `not` when there is a choice. A source accepts a buffer only once. */
  private source(name: string, rate: number, not: AudioBuffer | null = null) {
    const b = this.bufs.get(name); if (!this.ctx || !b) return null;
    const s = this.ctx.createBufferSource(), fresh = b.length > 1 ? b.filter((x) => x !== not) : b; s.buffer = fresh[Math.floor(Math.random() * fresh.length)]!; s.playbackRate.value = rate; return s;
  }
  /** Sound in the player's own head. */
  play(name: string, gain = 1, rate = 1, delay = 0) {
    const s = this.source(name, rate); if (!s) return;
    const g = this.ctx!.createGain(); g.gain.value = gain; s.connect(g).connect(FEEDBACK.has(name) ? this.master : this.world); if (ECHO.has(name)) { g.connect(this.yard); g.connect(this.room); } s.start(this.ctx!.currentTime + delay);
  }
  /** Sound in the world. `range` is where it fades to nothing; walls dull it. */
  at(name: string, p: Vec3, gain = 1, range = 40, rate = 1) {
    if (!this.ctx) return;
    const d = Math.hypot(p.x - this.pos.x, p.y - this.pos.y, p.z - this.pos.z);
    const foot = name.startsWith("step_");
    if (!allowVoice(this.playing, d / range, foot)) return;
    const s = this.source(name, rate); if (!s) return;
    const c = this.ctx, g = c.createGain(), pan = c.createPanner(), blocked = d > 1 && !(this.phys()?.clear(this.pos.x, this.pos.y, this.pos.z, p.x, p.y + 0.1, p.z) ?? true);
    pan.panningModel = this.playing < 14 || (foot && d < 14) ? "HRTF" : "equalpower"; pan.distanceModel = "linear"; pan.refDistance = 0.01; pan.maxDistance = 1e4; pan.rolloffFactor = 0;
    pan.positionX.value = p.x; pan.positionY.value = p.y; pan.positionZ.value = p.z;
    const fade = 1 - d / range; g.gain.value = gain * fade * fade * (blocked ? 0.55 : 1);
    let n: AudioNode = s;
    if (blocked || d > 30) { const f = c.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = blocked ? 1100 : clamp(14000 - d * 130, 2500, 14000); n = n.connect(f); }
    n.connect(g).connect(pan).connect(this.world); if (ECHO.has(name)) { const e = c.createGain(); e.gain.value = foot ? 0.38 : blocked ? 0.52 : 0.7 + 0.2 * (1 - fade); pan.connect(e); e.connect(this.yard); e.connect(this.room); }
    this.playing++; s.onended = () => { this.playing--; pan.disconnect(); };
    const when = c.currentTime + soundDelay(d);
    s.start(when);
    if (settings.soundCues && !this.hushed) this.cues.add(name, p.x, p.z, when, g.gain.value);
  }
  /** One shot by somebody else, with whatever they carry. */
  gunshot(p: Vec3, weapon: number, mega: boolean, fit = 0) {
    if (weapon === WP.knife) { this.at("knife", p, 0.7, 10); return; }
    if (weapon === WP.launcher) { this.at("thunk", p, 0.9, 90); return; }
    if (isMuffled(weapon, fit)) { this.at("muffled", p, 0.9 * (mega ? 1.5 : 1), gunOf(weapon, fit).sound, voiceOf(weapon).rate * (0.96 + Math.random() * 0.08)); return; }
    if (weapon === WP.rail || weapon === WP.coil) { this.at("arc", p, 1.1, gunOf(weapon, fit).sound, mega ? 0.75 : 0.97 + Math.random() * 0.06); return; }
    const w = gunOf(weapon, fit), g = voiceOf(weapon), id = g.id, near = this.bufs.has(id) ? id : "shot", dist = this.bufs.has(`${id}Far`) ? `${id}Far` : "shotFar";
    const d = Math.hypot(p.x - this.pos.x, p.y - this.pos.y, p.z - this.pos.z), rate = (0.96 + Math.random() * 0.08) * (mega ? 0.72 : 1) * g.rate, loud = g.near;
    const far = clamp((d - 22) / 18, 0, 1); // One hands over to the other: both at full at once sounds like an echo
    if (far < 1) this.at(near, p, 1.05 * (1 - far) * loud, 75, rate);
    if (far > 0) this.at(dist, p, 0.9 * far * loud, w.sound, rate);
  }
  /** Something big went off close by: the world goes dull, then comes back over a couple of seconds. `k` is 0 to 1. */
  deafen(k: number): void {
    const c = this.ctx; if (!c || k < 0.15) return; const f = this.muffle.frequency, t = c.currentTime; f.cancelScheduledValues(t); f.setValueAtTime(Math.min(f.value, OPEN_EAR), t); f.exponentialRampToValueAtTime(5200 - 4300 * Math.min(1, k), t + 0.03); f.setTargetAtTime(OPEN_EAR, t + 0.25 + 0.5 * k, 0.5);
  }
  private caseAt = 0;
  /** The case of a shot just fired reaching the floor. Not one for every round of a fast gun: they run together. */
  casing(material: number): void { const c = this.ctx; if (!c || footSurface(material) === "step_dirt" || c.currentTime < this.caseAt) return; this.caseAt = c.currentTime + 0.1; this.play("casing", 0.09, 0.92 + Math.random() * 0.16, 0.42 + Math.random() * 0.12); }
  /** The player's own shot. */
  ownShot(weapon: number, mega: boolean, fit = 0) {
    const v = 0.97 + Math.random() * 0.06, low = mega ? 0.7 : 1;
    if (weapon === WP.bow) this.play("bowShot", 0.9, v * low); else if (weapon === WP.tomahawk) this.play("axeThrow", 0.9, v * low); else if (weapon === WP.knife) this.play("knife", 0.85, v);
    else if (weapon === WP.launcher) this.play("thunk", 0.7, v * low); else if (weapon === WP.rivet) { this.play("thunk", 0.75, v * low * 1.6); this.play("bolt", 0.4, 1.5); } else if (weapon === WP.crossbow || weapon === WP.quarrel) { this.play("bowShot", 0.8, v * low * 0.78); this.play("thunk", 0.3, 1.5); }
    else if (weapon === WP.stars) this.play("axeThrow", 0.7, v * low * 1.5); else if (weapon === WP.blowdart) this.play("jump", 0.9, v * low * 1.9); else if (weapon === WP.smoker) this.play("slide", 0.6, v * low * 1.6);
    else if (isMuffled(weapon, fit)) this.play("muffled", 0.75, v * low * voiceOf(weapon).rate); else if (weapon === WP.rail || weapon === WP.coil) { this.play("arc", 0.8, v * low); this.play("boom", 0.3, 1.4); }
    else { const g = voiceOf(weapon); this.play(this.bufs.has(g.id) ? g.id : "shot", g.own, v * low * g.rate); if (g.thump) this.play("boom", g.thump, 1.5); }
    if (mega) this.play("boom", weapon === WP.minigun ? 0.12 : 0.4, 1.3);
  }

  // ---- Voices: the announcer speaks over everything, the radio mutters underneath

  private speakingUntil = 0; private nextRadio = 0;
  say(line: string, delay = 0) {
    const c = this.ctx, b = this.bufs.get(`a_${line}`)?.[0]; if (!c || !b || !settings.announcer) return;
    const at = Math.max(c.currentTime + delay, this.speakingUntil); if (at > c.currentTime + 1.6) return; // Old news
    this.speakingUntil = at + b.duration * 0.8; const s = c.createBufferSource(), g = c.createGain(); s.buffer = b; g.gain.value = 0.42; s.connect(g).connect(this.master); s.start(at);
  }
  /** Somebody on the net every so often. */
  chatter(now: number) {
    if (!this.ctx || !settings.radio || !this.bufs.has("radio")) return; if (!this.nextRadio) this.nextRadio = now + 6000; if (now < this.nextRadio) return;
    this.nextRadio = now + 30000 + Math.random() * 40000; const s = this.source("radio", 1, this.lastLine); if (!s) return; this.lastLine = s.buffer;
    const g = this.ctx.createGain(); g.gain.value = 0.035; s.connect(g).connect(this.world); s.start();
  }
  private lastLine: AudioBuffer | null = null;
}
