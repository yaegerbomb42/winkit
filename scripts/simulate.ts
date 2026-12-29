/*
 * Plays whole matches between bots without a server or a browser, and prints what came of them:
 *   npm run simulate            8 matches
 *   npm run simulate -- 30      more, for steadier figures
 *   npm run simulate -- 8 100   other matches: the first one's number
 * Ends with an error when somebody falls out of the world or a match does not end.
 */
import { TICK_RATE, WEAPONS, WorldPhysics, initPhysics, lowestGround, meridian, type ServerMessages } from "@winkit/shared";
import { Crew } from "../server/src/game/crew";
import { Match, type MatchSink } from "../server/src/game/match";
import { Nav } from "../server/src/game/nav";

const BOTS = 50, HOST = 100, LONGEST = 500 * TICK_RATE, SLACK = 1.5;
interface Tally { kills: Map<string, number>; held: Map<string, number>; lengths: number[]; ms: number[]; falls: string[]; endless: number[] }
const add = (m: Map<string, number>, k: string): void => { m.set(k, (m.get(k) ?? 0) + 1); };

function play(seed: number, phys: WorldPhysics, nav: Nav, t: Tally): void {
  let over = false, begun = 0; const lost = new Set<number>(), bottom = lowestGround(phys.map) - SLACK;
  const send = (_to: number | null, type: keyof ServerMessages, msg: unknown): void => {
    if (type === "end") over = true;
    if (type === "kill") add(t.kills, WEAPONS[(msg as ServerMessages["kill"]).weapon]?.name ?? "Vehicles, rewards, fallout");
  };
  const m = new Match({ isPrivate: true, seed }, phys, { send } as MatchSink), crew = new Crew(m, seed, nav);
  m.join(HOST, "Host"); crew.fill(Array.from({ length: BOTS }, (_, i) => i + 1)); m.requestStart(HOST);
  while (!over && m.tickNo < LONGEST) {
    const at = performance.now(); crew.drive(); m.tick(); t.ms.push(performance.now() - at);
    if (m.phase !== "live") continue;
    if (!begun) { begun = m.tickNo; m.leave(HOST); }
    for (const p of m.players.values()) {
      if (!p.alive) continue; add(t.held, WEAPONS[p.sim.weapon]!.name);
      if (p.sim.y < bottom && !lost.has(p.id)) { lost.add(p.id); t.falls.push(`match ${seed}, second ${Math.round(m.tickNo / TICK_RATE)}, x ${p.sim.x.toFixed(1)} z ${p.sim.z.toFixed(1)}`); }
    }
  }
  if (over) t.lengths.push(Math.round((m.tickNo - begun) / TICK_RATE)); else t.endless.push(seed);
}
function report(t: Tally): void {
  const sum = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0) || 1, kills = sum(t.kills), held = sum(t.held), share = (n: number, of: number) => `${((100 * n) / of).toFixed(1)}%`.padStart(8);
  const ms = [...t.ms].sort((a, b) => a - b), rows = [...new Set([...t.kills.keys(), ...t.held.keys()])].sort((a, b) => (t.kills.get(b) ?? 0) - (t.kills.get(a) ?? 0));
  const out = [`${"Weapon".padEnd(28)}   Kills    Held`, ...rows.map((k) => `${k.padEnd(28)}${share(t.kills.get(k) ?? 0, kills)}${share(t.held.get(k) ?? 0, held)}`),
    `Match length: ${t.lengths.join(", ")} s`, `Server time per update: average ${(ms.reduce((a, b) => a + b, 0) / ms.length).toFixed(3)} ms, slowest 1% above ${ms[Math.floor(ms.length * 0.99)]!.toFixed(2)} ms`,
    `Fell out of the world: ${t.falls.length}`, ...t.falls.map((f) => `  ${f}`), `Matches that never ended: ${t.endless.length ? t.endless.join(", ") : 0}`];
  process.stdout.write(`${out.join("\n")}\n`);
}

const count = Number(process.argv[2] ?? 8), first = Number(process.argv[3] ?? 1);
if (!Number.isInteger(count) || count < 1 || !Number.isInteger(first)) { process.stderr.write("Usage: npm run simulate -- [matches] [first number]\n"); process.exit(2); }
await initPhysics(); const phys = new WorldPhysics(meridian()), nav = new Nav(phys); nav.survey();
const tally: Tally = { kills: new Map(), held: new Map(), lengths: [], ms: [], falls: [], endless: [] };
for (let i = 0; i < count; i++) play(first + i, phys, nav, tally);
report(tally); process.exit(tally.falls.length || tally.endless.length ? 1 : 0);
