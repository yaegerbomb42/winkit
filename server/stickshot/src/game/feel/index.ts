// feel/index.ts — Barrel for the game-feel systems (worker 3, playability).
export { FeelDirector, feelDirector, STREAK_NAMES, STREAK_WINDOW, COMBO_WINDOW, BANNER_TTL, KILL_FLASH_TTL, HURT_TTL } from "./FeelDirector.ts";
export type { FeelBanner, FeelDirectorOpts } from "./FeelDirector.ts";
export { DamageNumberPool, damageNumberColor, damageNumberSize, DAMAGE_NUMBER_TTL, DAMAGE_NUMBER_CAP } from "./DamageNumbers.ts";
export type { DamageNumber } from "./DamageNumbers.ts";
export { FEEL_TRAUMA, traumaForKill, traumaForLanding } from "./trauma.ts";
export type { FeelTraumaEvent } from "./trauma.ts";
