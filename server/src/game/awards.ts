/** What one person did in one match, for the end screen. Metres and points of health. */
export interface Tally { dealt: number; taken: number; longest: number; ran: number; crates: number; drums: number; /** Kills with a knife or tomahawk, and with a vehicle. */ blade: number; road: number }
export const emptyTally = (): Tally => ({ dealt: 0, taken: 0, longest: 0, ran: 0, crates: 0, drums: 0, blade: 0, road: 0 });
export interface Award { id: number; title: string; detail: string }
export interface Contender { id: number; bot: boolean; kills: number; headshots: number; place: number; tally: Tally }
export const AWARDS_SHOWN = 4;

/** `least` is what it takes at the very least: nobody is praised for next to nothing. */
interface Kind { title: string; least: number; score: (c: Contender) => number; detail: (n: number, c: Contender) => string }
const KINDS: readonly Kind[] = [
  { title: "Pyromaniac", least: 1, score: (c) => c.tally.drums, detail: (n) => `${n} fuel ${n === 1 ? "drum" : "drums"} set off` },
  { title: "Eagle eye", least: 40, score: (c) => c.tally.longest, detail: (n) => `A kill from ${Math.round(n)} m` },
  { title: "Head hunter", least: 2, score: (c) => c.headshots, detail: (n) => `${n} headshot kills` },
  { title: "Heavy hitter", least: 100, score: (c) => c.tally.dealt, detail: (n) => `${Math.round(n)} damage dealt` },
  { title: "Special delivery", least: 1, score: (c) => c.tally.crates, detail: (n) => `${n} sky ${n === 1 ? "crate" : "crates"} opened` },
  { title: "Bullet magnet", least: 100, score: (c) => c.tally.taken, detail: (n) => `Soaked up ${Math.round(n)} damage` },
  { title: "Marathon", least: 300, score: (c) => c.tally.ran, detail: (n) => `${(n / 1000).toFixed(1)} km on foot` },
  { title: "Pacifist", least: 1, score: (c) => (c.kills === 0 && c.place > 0 && c.place <= 5 ? 6 - c.place : 0), detail: (_, c) => `Place ${c.place} without a single kill` },
];

/** Best first by rarity. Nobody gets two, and a person beats a bot who did as much. */
export function awardsOf(all: readonly Contender[]): Award[] {
  return KINDS.reduce<Award[]>((given, k) => {
    if (given.length >= AWARDS_SHOWN) return given;
    const best = all.filter((c) => k.score(c) >= k.least && !given.some((a) => a.id === c.id)).sort((a, b) => k.score(b) - k.score(a) || Number(a.bot) - Number(b.bot))[0];
    return best ? [...given, { id: best.id, title: k.title, detail: k.detail(k.score(best), best) }] : given;
  }, []);
}
