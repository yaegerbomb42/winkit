import type { DayCount } from "./store";

const HEAD = ["day", "visitors", "new", "players", "matches joined", "finished", "minutes played", "new ones back next day"] as const;
/** The play counts as a table for a terminal. */
export function report(days: readonly DayCount[]): string {
  if (!days.length) return "Nobody has been here in that time.";
  const rows = days.map((d) => [d.day, d.visitors, d.fresh, d.players, d.joins, d.finished, d.minutes, d.fresh ? `${d.back} (${Math.round((d.back / d.fresh) * 100)}%)` : "-"].map(String));
  const wide = HEAD.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length))), line = (r: readonly string[]): string => r.map((v, i) => v.padEnd(wide[i]!)).join("  ").trimEnd();
  return [line(HEAD), ...rows.map(line)].join("\n");
}
