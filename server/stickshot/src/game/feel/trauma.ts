// trauma.ts — Per-event screen-shake tuning (trauma 0..1, engine.addTrauma).
// The engine already applies trauma at its call sites; this table is the
// single source of truth for what each feel event SHOULD shake, so a
// coordinator wiring a new event takes the number from here instead of
// inventing one. Ordered: bigger moment = bigger trauma, always.

export const FEEL_TRAUMA = {
  hit: 0.22,
  headshot: 0.28,
  playerHurt: 0.3,
  kill: 0.35,
  explosion: 0.45,
  multikill: 0.47,
  roomClear: 0.5,
  bossKill: 0.6,
  landingHard: 0.18,
  shieldClink: 0.07,
} as const;

export type FeelTraumaEvent = keyof typeof FEEL_TRAUMA;

/** Trauma for a kill, escalating with streak and weight. Caps at 1. */
export function traumaForKill(opts: { streak?: number; heavy?: boolean; boss?: boolean }): number {
  if (opts.boss) return FEEL_TRAUMA.bossKill;
  let t = opts.heavy ? FEEL_TRAUMA.kill + 0.1 : FEEL_TRAUMA.kill;
  if ((opts.streak ?? 1) >= 3) t = Math.max(t, FEEL_TRAUMA.multikill);
  if ((opts.streak ?? 1) >= 5) t = Math.min(1, t + 0.1);
  return Math.min(1, t);
}

/** Trauma for a player landing, scaled by fall speed (px/s). */
export function traumaForLanding(fallSpeed: number): number {
  if (fallSpeed < 240) return 0;
  if (fallSpeed < 520) return FEEL_TRAUMA.landingHard * 0.6;
  return FEEL_TRAUMA.landingHard;
}
