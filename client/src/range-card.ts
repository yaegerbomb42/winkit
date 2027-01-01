import { HEALTH, REGION, gunOf, sag, weaponDamage } from "@winkit/shared";

/** Ideal aimed chest hits. Timings are estimates, excluding aim time, spread and server tick rounding. */
export function rangeEstimate(weapon: number, fit: number, distance: number) {
  const g = gunOf(weapon, fit);
  if (distance > g.range || g.smoke) return null;
  const impact = weaponDamage(weapon, REGION.chest, g.blast ? 0 : distance, fit);
  const damage = impact * (g.pellets?.count ?? 1) + (g.blast?.damage ?? 0);
  if (damage <= 0) return null;
  const shots = Math.ceil(HEALTH / damage);
  let seconds = g.spin + (g.flight ? distance / g.flight.speed : 0);
  for (let n = 1; n < shots; n++) {
    const fired = n % g.magazine;
    seconds += !fired ? g.reloadEmpty : g.salvo && fired % g.salvo.count === 0 ? g.salvo.wait : g.interval;
    if (g.charges) seconds += g.spin;
  }
  return { damage, shots, ms: Math.round(seconds * 1000) };
}

export function rangeCard(weapon: number, fit: number): string {
  const g = gunOf(weapon, fit);
  if (g.smoke) return "";
  const ranges = g.range < 5 ? [1, 2, 3] : [5, 25, 60, 100];
  const rows = ranges.map(d => {
    const result = rangeEstimate(weapon, fit, d), stock = rangeEstimate(weapon, 0, d);
    if (!result && !stock) return "";
    const time = (r: typeof result) => !r ? "—" : r.shots === 1 && !r.ms ? "1 hit" : r.ms + " ms";
    return `<tr><th scope="row">${d} m</th><td>${result?.damage ?? "—"}</td><td>${result?.shots ?? "—"}</td><td>${time(result)}</td>${fit ? `<td>${time(stock)}</td>` : ""}</tr>`;
  }).join("");
  const note = g.pellets ? " All pellets hit." : g.blast ? " Includes maximum blast damage." : g.poison ? " Excludes poison." : g.bullet ? ` Rounds fall ${Math.round(sag(g, 100) * 100)} cm in 100 m and ${Math.round(sag(g, 200) * 100)} cm in 200 m.` : "";
  return `<h3>Range test</h3><table class="gunstats"><thead><tr><th>Range</th><th>Hit</th><th>Shots</th><th>Time</th>${fit ? "<th>Stock</th>" : ""}</tr></thead><tbody>${rows}</tbody></table>
    <p class="sub">Estimated time to eliminate a ${HEALTH} HP target with aimed chest hits. Includes spin-up, travel and reloads.${note}</p>`;
}
