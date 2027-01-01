import { FIT_SLOTS, WEAPONS, packFit, partsFor, type Fit } from "@winkit/shared";
import { rangeEstimate } from "../client/src/range-card";

const ranges = [5, 25, 60, 100];
console.log("Estimated chest elimination time (ms), stock / fastest fit");
console.log("weapon,builds," + ranges.map(d => d + "m").join(","));
let total = 0;
WEAPONS.forEach((g, weapon) => {
  const fits = FIT_SLOTS.reduce<number[][]>((rows, slot) =>
    rows.flatMap(row => [0, ...partsFor(weapon, slot).map(p => p.id)].map(id => [...row, id])), [[]]);
  total += fits.length;
  const cells = ranges.map(d => {
    const times = fits.map(f => rangeEstimate(weapon, packFit(f as unknown as Fit), d)?.ms ?? Infinity);
    const best = Math.min(...times);
    return Number.isFinite(best) ? `${times[0]}/${best}` : "—";
  });
  console.log([g.id, fits.length, ...cells].join(","));
});
console.log(total + " configurations including stock");
