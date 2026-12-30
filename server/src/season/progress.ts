import { DARES_A_DAY, FOUNDER, FREE, GOLD, PLAIN, SEASONS, STARS, cosmetic, dayOf, daresOf, nextReward, seasonAt, starsFor, tookPart, type MatchFacts, type Profile, type Progress } from "@winkit/shared";

const none = (): number[] => Array.from({ length: DARES_A_DAY }, () => 0);
export const fresh = (now: number): Profile => ({ season: seasonAt(now), stars: 0, finished: 0, wins: 0, best: 0, owned: FREE, look: PLAIN, day: dayOf(now), dares: none() });
/** The same profile as of this moment: a new day brings new dares, a new season an empty track. What is owned stays owned. */
export function current(p: Profile, now: number): Profile {
  const season = seasonAt(now), day = dayOf(now);
  return { ...p, ...(season === p.season ? {} : { season, stars: 0 }), ...(day === p.day ? {} : { day, dares: none() }) };
}

const plural = (n: number, one: string, more: string): string => `${n} ${n === 1 ? one : more}`;
const ordinal = (n: number): string => `${n}${n % 100 > 10 && n % 100 < 14 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
/** Only ever says what is so. */
function close(before: Profile, p: Profile, f: MatchFacts): string {
  const best = before.best === 0 || f.place < before.best ? ", your best yet" : "", missing = FOUNDER.matches - p.finished, next = nextReward(p);
  if (f.won) return "";
  if (f.place === 2) return `2nd place${best}. The crown was right there`;
  if (p.season === FOUNDER.season && missing > 0) return `${plural(missing, "more match", "more matches")} and the Founder skin is yours for good`;
  const dare = daresOf(p.day).find((d, i) => p.dares[i]! < d.goal && p.dares[i]! >= d.goal * 0.8);
  if (dare) return `Almost there: ${dare.text}`;
  if (next && next.stars - p.stars <= 2) return `${plural(next.stars - p.stars, "star", "stars")} from ${cosmetic(next.id)!.name}`;
  if (best && f.place > 0) return `${ordinal(f.place)} place${best}`;
  return next ? `${plural(next.stars - p.stars, "star", "stars")} from ${cosmetic(next.id)!.name}` : "";
}

/** Adds one match to a profile. Gives back a new one, with what the match brought. */
export function settle(old: Profile, f: MatchFacts, now: number): Progress {
  const p = current(old, now); if (!tookPart(f)) return { profile: p, from: p.stars, gained: [], unlocked: [], close: "" };
  const running = p.season >= 0, today = daresOf(p.day), dares = today.map((d, i) => Math.min(d.goal, p.dares[i]! + d.adds(f)));
  const met = today.filter((d, i) => dares[i] === d.goal && p.dares[i]! < d.goal);
  const gained: [string, number][] = running ? [...starsFor(f), ...met.map((d): [string, number] => [`Dare: ${d.text}`, STARS.dare])] : [];
  const stars = p.stars + gained.reduce((n, [, s]) => n + s, 0), finished = p.finished + 1, wins = p.wins + (f.won ? 1 : 0);
  const due = [
    ...(SEASONS[p.season]?.track ?? []).filter((t) => t.stars <= stars).map((t) => t.id),
    ...(p.season === FOUNDER.season && finished >= FOUNDER.matches ? [FOUNDER.id] : []), ...(wins >= GOLD.wins ? [GOLD.id] : []),
  ];
  const unlocked = due.filter((id) => !p.owned.includes(id)), best = f.place > 0 && (p.best === 0 || f.place < p.best) ? f.place : p.best;
  const profile: Profile = { ...p, stars, finished, wins, best, dares, owned: [...p.owned, ...unlocked] };
  return { profile, from: p.stars, gained, unlocked, close: close(p, profile, f) };
}
