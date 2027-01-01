/* The small parts every synthesised sound is made of. */
/** A sound: its value at `t` seconds, sample `i`. */
export type Gen = (t: number, i: number) => number;
export const rnd = () => Math.random() * 2 - 1;
export const env = (t: number, a: number, d: number) => (t < a ? t / a : Math.exp(-(t - a) / d));
/** One-pole low-pass whose cutoff can move. */
export const lp = () => { let y = 0; return (x: number, k: number) => (y += (x - y) * k); };
/** Two-pole resonator. */
export const reso = (f: number, q: number, sr: number) => { const r = Math.exp((-Math.PI * f) / (q * sr)), c = 2 * r * Math.cos((2 * Math.PI * f) / sr); let a = 0, b = 0; return (x: number) => { const y = x * (1 - r) + c * a - r * r * b; b = a; a = y; return y; }; };
