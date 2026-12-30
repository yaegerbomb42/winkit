import { defaultBuildRules, type BuildRules } from "@winkit/shared";

/** A number from the settings, or what it is otherwise when it is missing or out of bounds. */
const within = (value: string | undefined, from: number, to: number, otherwise: number): number => { const n = Number(value); return value?.trim() && n >= from && n <= to ? n : otherwise; };

/** The rules of building as the server's settings have them. */
export function buildRules(env: Record<string, string | undefined>): BuildRules {
  const d = defaultBuildRules(), whole = (value: string | undefined, from: number, to: number, otherwise: number): number => Math.floor(within(value, from, to, otherwise));
  return {
    ...d, charges: whole(env.BUILD_CHARGES, 0, 100, d.charges), recharge: within(env.BUILD_RECHARGE, 0.1, 600, d.recharge), health: whole(env.BUILD_HEALTH, 1, 10_000, d.health),
    perPlayer: whole(env.BUILD_PER_PLAYER, 1, 1000, d.perPlayer), perMatch: whole(env.BUILD_PER_MATCH, 1, 5000, d.perMatch),
  };
}
