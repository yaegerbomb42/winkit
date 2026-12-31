import { REGION, WP, type KillClip } from "@winkit/shared";

type Facts = Pick<KillClip, "tick" | "region" | "distance"> & { weapon: Pick<KillClip["weapon"], "id" | "mega"> };
/** Metres from which a shot counts as far, and up to which as close. */
const FAR = 60, CLOSE = 4;
const PLAIN = ["Well, that happened", "You zigged. They also zigged", "In your defence, you had none", "Noted for next time", "Gravity did the rest", "Nobody saw that. Except everybody"];
const BY_WEAPON: Readonly<Record<number, readonly string[]>> = {
  [WP.knife]: ["They brought a knife to a gunfight. It worked", "Personal space, violated"],
  [WP.bow]: ["Medieval, but effective", "You have been arrowed"],
  [WP.tomahawk]: ["Axed", "Special delivery, no signature needed"],
  [WP.launcher]: ["Some assembly now required", "The floor disagreed with you"],
  [WP.shotgun]: ["All of it hit you", "Ventilation, installed free of charge"],
  [WP.minigun]: ["One of those had to hit", "They paid for all those bullets, too"],
  [WP.lmg]: ["They brought enough for everybody", "Belt-fed regret"],
  [WP.double]: ["Both barrels, one opinion", "Two shells. You were worth it"],
  [WP.crossbow]: ["You had half a second to notice", "Stuck to the plan. And to you"],
  [WP.carbine]: ["You never heard a thing", "Shh"],
  [WP.lever]: ["This town was not big enough", "Yee, and also, haw"],
  [WP.stars]: ["You never saw a ninja. That was the point", "Four points, all of them made"],
  [WP.smoker]: ["Lost to a stage effect", "Mostly smoke, somehow no mirrors"],
  [WP.blowdart]: ["It was only a little dart", "You felt fine, until you did not"],
  [WP.rail]: ["That bright light was not the exit", "Fully charged. You, less so"],
};
const HEAD = ["Right in the thinking part", "Lost your head for a second", "Hats would not have helped"], LONG = ["That came from another postcode", "You will hear the shot tomorrow"], NEAR = ["Close enough to shake hands", "They could smell your lunch"], LEGS = ["Kneecapped. Literally", "Leg day was cancelled"], HEAVY = ["That was a bit much", "Overkill, by the book"];

/** A line under your own death. Plain text; the rarest thing about it wins. */
export function quip(f: Facts): string {
  const lines = f.weapon.mega ? HEAVY : BY_WEAPON[f.weapon.id] ?? (f.region === REGION.head ? HEAD : f.distance >= FAR ? LONG : f.distance <= CLOSE ? NEAR : f.region === REGION.legs ? LEGS : PLAIN);
  return lines[f.tick % lines.length]!;
}
