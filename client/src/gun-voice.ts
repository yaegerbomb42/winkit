import { WP, clamp } from "@winkit/shared";
import { env, lp, reso, rnd, type Gen } from "./synth";

/* The voice of every gun: a recording of a real one of its kind, and under it the parts a microphone misses: the slide of a pistol, the roar of a shotgun, the roll of a long rifle. */
const RECORDED = ["shot", "sniper", "mini", "pistolShot", "autoShot", "revolverShot", "heavyShot", "smgShot", "lmgShot", "marksmanShot", "shotgunShot", "doubleShot", "slugShot", "leverShot", "saddleShot", "bigShot", "glassShot"] as const;
const DISTANT = ["shotFar", "sniperFar", "miniFar", "pistolFar", "smgFar", "shotgunFar"] as const;
/** Every recording of a shot, near and far. */
export const GUNSHOTS: readonly string[] = [...RECORDED, ...DISTANT];
/** What a gun sounds like: which recording, which one far off, how high, and how loud to others and to whoever fires it. */
export interface GunVoice { id: (typeof RECORDED)[number]; far: (typeof DISTANT)[number]; rate: number; near: number; own: number; /** A push of bass under it. */ thump?: number }
const voice = (id: GunVoice["id"], far: GunVoice["far"], rate: number, near: number, own: number, thump?: number): GunVoice => ({ id, far, rate, near, own, ...(thump ? { thump } : {}) });
const RIFLE_VOICE = voice("shot", "shotFar", 1, 1, 0.72);
const GUN_VOICE: Readonly<Record<number, GunVoice>> = {
  [WP.burst]: voice("shot", "shotFar", 1.1, 0.9, 0.62), [WP.carbine]: voice("shot", "shotFar", 1.06, 0.8, 0.6), [WP.lmg]: voice("lmgShot", "shotFar", 0.94, 1, 0.72), [WP.minigun]: voice("mini", "miniFar", 1, 0.55, 0.42),
  [WP.pistol]: voice("pistolShot", "pistolFar", 1, 0.8, 0.7), [WP.machine]: voice("autoShot", "pistolFar", 1.06, 0.6, 0.46), [WP.revolver]: voice("revolverShot", "pistolFar", 0.95, 0.95, 0.78, 0.1), [WP.desert]: voice("heavyShot", "pistolFar", 0.9, 0.95, 0.8, 0.12),
  [WP.smg]: voice("smgShot", "smgFar", 1, 0.7, 0.56),
  [WP.shotgun]: voice("shotgunShot", "shotgunFar", 1, 1, 0.8, 0.12), [WP.double]: voice("doubleShot", "shotgunFar", 0.94, 1, 0.9, 0.18), [WP.slug]: voice("slugShot", "shotgunFar", 1.04, 0.95, 0.82, 0.1),
  [WP.sniper]: voice("sniper", "sniperFar", 1, 1, 0.95), [WP.marksman]: voice("marksmanShot", "sniperFar", 1, 0.9, 0.76), [WP.stitch]: voice("marksmanShot", "sniperFar", 1.14, 0.88, 0.7), [WP.skyglass]: voice("glassShot", "sniperFar", 1, 1, 0.96),
  [WP.sixfoot]: voice("bigShot", "sniperFar", 0.88, 1, 1, 0.16), [WP.lever]: voice("leverShot", "sniperFar", 1, 0.9, 0.76, 0.08), [WP.saddle]: voice("saddleShot", "sniperFar", 1, 0.9, 0.76, 0.08),
  [WP.rail]: voice("sniper", "sniperFar", 0.8, 1, 0.8), [WP.coil]: voice("sniper", "sniperFar", 0.76, 1, 0.82), [WP.whisper]: voice("sniper", "sniperFar", 1.22, 0.7, 0.55), [WP.needle]: voice("shot", "shotFar", 1.2, 0.7, 0.55), [WP.rivet]: voice("shot", "shotFar", 0.9, 0.7, 0.46, 0.2),
};
export const voiceOf = (weapon: number): GunVoice => GUN_VOICE[weapon] ?? RIFLE_VOICE;

/** What is heard with the recording, and how loud and how high. */
export interface Layer { id: "gunKick" | "gunSlap" | "gunRattle" | "gunRoar" | "gunPunch" | "gunRoll" | "gunClank"; gain: number; rate: number }
const KICK: Layer = { id: "gunKick", gain: 0.34, rate: 1 }, SLAP: Layer = { id: "gunSlap", gain: 0.42, rate: 1 }, RATTLE: Layer = { id: "gunRattle", gain: 0.34, rate: 1 }, ROAR: Layer = { id: "gunRoar", gain: 0.3, rate: 1 };
const PUNCH: Layer = { id: "gunPunch", gain: 0.28, rate: 1 }, ROLL: Layer = { id: "gunRoll", gain: 0.32, rate: 1 }, CLANK: Layer = { id: "gunClank", gain: 0.4, rate: 1 };
const at = (l: Layer, rate: number, gain = l.gain): Layer => ({ ...l, rate, gain });
const LAYERS: Readonly<Record<number, readonly Layer[]>> = {
  [WP.rifle]: [KICK], [WP.burst]: [at(KICK, 1.15), at(RATTLE, 0.8, 0.16)], [WP.carbine]: [at(KICK, 1.3)], [WP.needle]: [at(KICK, 1.5, 0.24), at(SLAP, 1.3, 0.2)],
  [WP.pistol]: [SLAP], [WP.machine]: [at(SLAP, 1.35, 0.3), at(RATTLE, 1.2, 0.2)], [WP.revolver]: [PUNCH], [WP.desert]: [at(PUNCH, 0.88, 0.3), at(SLAP, 0.75, 0.36)],
  [WP.smg]: [RATTLE], [WP.minigun]: [at(RATTLE, 1.45, 0.14)], [WP.lmg]: [CLANK, at(PUNCH, 1.2, 0.12)],
  [WP.shotgun]: [ROAR], [WP.double]: [at(ROAR, 0.8, 0.42), at(PUNCH, 0.8, 0.2)], [WP.slug]: [at(ROAR, 1.1, 0.22), PUNCH],
  [WP.sniper]: [ROLL], [WP.skyglass]: [at(ROLL, 0.92, 0.38)], [WP.sixfoot]: [at(ROLL, 0.74, 0.44), at(PUNCH, 0.72, 0.3)], [WP.marksman]: [at(ROLL, 1.3, 0.24), at(KICK, 0.8)], [WP.stitch]: [at(ROLL, 1.4, 0.2), at(CLANK, 1.3, 0.26)],
  [WP.lever]: [at(PUNCH, 1.15, 0.2), at(ROLL, 1.25, 0.22)], [WP.saddle]: [at(PUNCH, 1.05, 0.22), at(ROLL, 1.35, 0.2)],
};
export const layersOf = (weapon: number): readonly Layer[] => LAYERS[weapon] ?? [];

const TAU = Math.PI * 2;
/** A low note that falls as it fades: the push in the chest. */
const push = (t: number, low: number, drop: number, fade: number): number => Math.sin(TAU * (low * t + drop * (1 - Math.exp(-t * 34)))) * env(t, 0.0008, fade);
/** Steel on steel, `when` seconds after the shot. */
const clack = (f: number, when: number, fade: number, sr: number): Gen => { const a = reso(f, 12, sr), b = reso(f * 1.73, 14, sr); return (t) => { if (t < when) return 0; const n = rnd() * env(t - when, 0.0005, fade); return a(n) * 5 + b(n) * 3 + n * 0.2; }; };
const mix = (...g: Gen[]): Gen => (t, i) => Math.tanh(g.reduce((s, f) => s + f(t, i), 0));
/** Noise through a low-pass that closes from `open` to `shut`. */
const wash = (open: number, shut: number, rise: number, fade: number, gain: number): Gen => { const l = lp(); return (t) => l(rnd(), open * Math.exp(-t * 11) + shut) * env(t, rise, fade) * gain; };

/** Seconds and maker of each layer, in the form the audio system bakes. */
export const gunRecipes = (sr: number): Record<Layer["id"], [number, () => Gen]> => ({
  // The bolt running back against its spring
  gunKick: [0.24, () => mix(wash(0.3, 0.03, 0.0006, 0.035, 2.2), (t) => push(t, 62, 5, 0.05) * 0.9, clack(1500, 0.032, 0.008, sr), clack(2350, 0.071, 0.006, sr))],
  // A slide: snaps back, slams shut
  gunSlap: [0.2, () => { const h = lp(); return mix((t) => { const n = rnd(); return (n - h(n, 0.3)) * env(t, 0.0003, 0.009) * 1.5; }, (t) => push(t, 120, 3, 0.022) * 0.7, clack(2600, 0.024, 0.005, sr), clack(1850, 0.062, 0.008, sr)); }],
  // A light bolt, and hardly any weight
  gunRattle: [0.11, () => mix(wash(0.4, 0.05, 0.0005, 0.014, 1.5), clack(1950, 0.016, 0.005, sr), clack(3100, 0.046, 0.004, sr))],
  // A wide bore: everything at once, then air
  gunRoar: [0.75, () => mix(wash(0.34, 0.03, 0.001, 0.09, 4.2), wash(0.02, 0.016, 0.02, 0.2, 4), (t) => push(t, 41, 8, 0.13) * 1.7)],
  // A big cartridge in a short barrel
  gunPunch: [0.45, () => mix(wash(0.5, 0.025, 0.0004, 0.05, 2.8), (t) => push(t, 50, 10, 0.1) * 1.9)],
  // The crack going away over the hills
  gunRoll: [1.7, () => { const h = lp(), roll = wash(0.05, 0.016, 0.03, 0.42, 3.4); return mix((t) => { const n = rnd(); return (n - h(n, 0.45)) * env(t, 0.0002, 0.006) * 1.8; }, (t, i) => roll(t, i) * (0.75 + 0.25 * Math.sin(t * 17 + Math.sin(t * 5.3))), (t) => push(t, 38, 8, 0.16) * 1.1); }],
  // A heavy bolt dragging a belt along
  gunClank: [0.26, () => mix(wash(0.24, 0.03, 0.0008, 0.04, 2.2), clack(980, 0.026, 0.012, sr), clack(1420, 0.061, 0.009, sr), clack(3300, 0.094, 0.004, sr))],
});
/** Metres within which somebody else's gun is heard in such detail. */
const DETAIL = 40;
/** How much of the layers is left that far off. */
export const detailAt = (metres: number): number => clamp(1 - metres / DETAIL, 0, 1);
