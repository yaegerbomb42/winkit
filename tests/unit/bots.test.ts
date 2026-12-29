import { beforeAll, describe, expect, it } from "vitest";
import { BTN, CAUSE, RULES, WP, WorldPhysics, initPhysics, meridian, type ServerMessages } from "@winkit/shared";
import { Bot } from "../../server/src/game/bot";
import { Crew } from "../../server/src/game/crew";
import { Match } from "../../server/src/game/match";
import { Nav } from "../../server/src/game/nav";
import { duel, loadWorlds, setup } from "./harness";

beforeAll(loadWorlds);

/** Runs `bot` for a while and reports what it pressed. */
function drive(g: ReturnType<typeof setup>, bot: Bot, ticks: number) {
  let pressed = 0;
  g.ticks(ticks, () => { const c = bot.think(g.m); if (c) { pressed |= c.buttons; g.m.command(bot.id, c); } });
  return pressed;
}

describe("computer opponents", () => {
  it("finds and hits somebody standing in the open, once the quiet opening is over", () => {
    const hits = [1, 2, 3, 4, 5, 6, 7, 8].filter((seed) => { const g = duel(); g.b.health = 100; const bot = new Bot(g.a.id, 1, seed, new Nav(g.m.phys)); drive(g, bot, 545); g.place(g.a, -30, -30.5, -Math.PI / 2); drive(g, bot, 400); return g.b.health < 100; });
    expect(hits.length).toBeGreaterThanOrEqual(7);
  });
  it("does not shoot during the first moments after seeing someone", () => {
    const g = duel(), bot = new Bot(g.a.id, 1, 5, new Nav(g.m.phys));
    expect(drive(g, bot, 10) & BTN.fire).toBe(0);
    expect(drive(g, bot, 700) & BTN.fire).toBe(BTN.fire);
  });
  it("holds fire when a wall hides the enemy", () => {
    const g = setup(3); g.live(); const [a, b, c] = g.p as [any, any, any];
    g.arm(a, WP.rifle); g.place(c, 42, 42); c.protectedUntil = Infinity;
    g.place(a, -35, -17, Math.PI / 2); g.place(b, -39, -17, 0); g.ticks(1);
    expect(drive(g, new Bot(a.id, 1, 5, new Nav(g.m.phys)), 20) & BTN.fire).toBe(0);
  });
  it("watches where somebody went instead of following them through a wall", () => {
    const g = duel(), bot = new Bot(g.a.id, 1, 5, new Nav(g.m.phys)); drive(g, bot, 545); g.place(g.a, -30, -30.5, -Math.PI / 2); g.place(g.b, -20, -30.5); g.b.health = 1e6; drive(g, bot, 60); expect(bot.targeting).toBe(g.b.id); const seen = g.aim(g.a, g.b).yaw;
    let hidden: [number, number] | undefined; for (let x = -42; x <= 42 && !hidden; x += 3) for (let z = -42; z <= 42 && !hidden; z += 3) if (!g.m.phys.clear(g.a.sim.x, 1.6, g.a.sim.z, x, 1.3, z)) hidden = [x, z];
    g.place(g.b, ...hidden!); let yaw = 0; g.ticks(40, () => { const c = bot.think(g.m)!; yaw = c.yaw; }); expect(Math.abs(yaw - seen)).toBeLessThan(0.3);
  });
  it("aims with a steady hand: no jumps from one tick to the next", () => {
    const flips = (seed: number): number => {
      const g = duel(), bot = new Bot(g.a.id, 0.3, seed, new Nav(g.m.phys)); drive(g, bot, 700); g.b.protectedUntil = Infinity; let count = 0, last = 0, before = 0, n = 0;
      g.ticks(240, () => { g.place(g.a, -30, -30.5, -Math.PI / 2); const c = bot.think(g.m)!, d = c.yaw - last; if (n++ > 60 && d * before < 0 && Math.abs(d - before) > 0.01) count++; before = d; last = c.yaw; });
      return count;
    };
    // One that walks round a corner turns its head for good reason, so this looks at several.
    const all = [1, 2, 3, 4, 5, 6, 7, 8].map(flips); expect(all.reduce((x, y) => x + y) / all.length).toBeLessThan(2);
  });
  it("gives ground while the magazine is empty", () => {
    const g = duel(), bot = new Bot(g.a.id, 1, 5, new Nav(g.m.phys)); drive(g, bot, 545); g.b.health = 1e6; g.place(g.a, -30, -30.5, -Math.PI / 2); g.place(g.b, -20, -30.5); drive(g, bot, 60); expect(bot.targeting).toBe(g.b.id);
    let back = 0; g.ticks(30, () => { g.a.sim.ammo = 0; const c = bot.think(g.m)!; if (c.my < -0.5) back++; }); expect(back).toBeGreaterThan(25);
  });
  it("goes to look when it hears a gun, rather than knowing who is nearest", () => {
    const loud = { x: -40, z: 40 }; let toward = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const g = duel(), bot = new Bot(g.a.id, 1, seed, new Nav(g.m.phys)); g.place(g.b, 5, 30); g.place(g.c, loud.x, loud.z); g.arm(g.c, WP.rifle);
      g.ticks(9, () => { g.place(g.a, 30, 30); g.a.sim.y = 1.5; g.c.sim.sinceShot = 0; bot.think(g.m); }); // Off the ground, so nothing lying about distracts it
      if (Math.hypot(bot.headedFor!.x - loud.x, bot.headedFor!.z - loud.z) < 18) toward++;
    }
    expect(toward).toBeGreaterThan(12);
  });
  it("sends nothing while out of the match", () => {
    const g = duel(); g.a.alive = false;
    expect(new Bot(g.a.id, 1, 5, new Nav(g.m.phys)).think(g.m)).toBeNull();
  });
  it("plays the same way twice from the same seed", () => {
    const run = () => { const g = duel(), bot = new Bot(g.a.id, 1, 9, new Nav(g.m.phys)); drive(g, bot, 120); return [g.a.sim.x, g.a.sim.z, g.b.health]; };
    expect(run()).toEqual(run());
  });
});

describe("a whole match between computer opponents on the real map", () => {
  const COUNT = 12;
  it.each([1, 2, 3])("ends with one winner, mostly through fighting (seed %i)", async (seed) => {
    await initPhysics();
    const kills: ServerMessages["kill"][] = []; let end: ServerMessages["end"] | null = null;
    const m = new Match({ isPrivate: true, seed }, new WorldPhysics(meridian()), { send: (_to, type, msg) => { if (type === "kill") kills.push(msg as never); if (type === "end") end = msg as never; } });
    const nav = new Nav(m.phys), bots = Array.from({ length: COUNT }, (_, i) => { m.join(i + 1, `B${i}`); return new Bot(i + 1, 0.5, seed * 100 + i, nav); });
    m.applySettings(1, { timeLimit: 300 }); m.requestStart(1);
    const walked = new Map<number, number>(), last = new Map<number, [number, number]>();
    const upgraded = new Set<number>(); let cost = 0, worst = 0, n = 0;
    while (!end && m.tickNo < 60 * (300 + RULES.countdown + 5)) {
      const t = performance.now();
      nav.work(150); for (const b of bots) { const c = b.think(m); if (c) m.command(b.id, c); }
      m.tick(); const d = performance.now() - t; cost += d; worst = Math.max(worst, d); n++;
      if (m.phase === "live") for (const p of m.players.values()) if (p.alive) { if (p.sim.weapon !== WP.pistol && p.sim.weapon !== WP.knife) upgraded.add(p.id); const l = last.get(p.id); if (l) walked.set(p.id, (walked.get(p.id) ?? 0) + Math.hypot(p.sim.x - l[0], p.sim.z - l[1])); last.set(p.id, [p.sim.x, p.sim.z]); }
    }
    const armed = upgraded.size;
    const blasted = kills.filter((k) => k.weapon === CAUSE.blast).length, far = [...walked.values()].filter((d) => d > 40).length;
    console.info(JSON.stringify({ seed, seconds: Math.round(m.tickNo / 60), kills: kills.length, armed, blasted, far, avgMs: +(cost / n).toFixed(3), worstMs: +worst.toFixed(1) }));
    expect(end).not.toBeNull();
    expect(m.left).toBeLessThanOrEqual(1);
    expect(blasted).toBeLessThanOrEqual(COUNT / 3);
    expect(armed).toBeGreaterThanOrEqual(COUNT / 2);
    expect(far).toBeGreaterThanOrEqual(COUNT * 0.75);
  });
});

describe("finding a way", () => {
  it("works on routes a slice at a time and ends up with the same ones", async () => {
    await initPhysics(); const map = meridian(), phys = new WorldPhysics(map), nav = new Nav(phys), from = { x: map.spawns[0]!.x, z: map.spawns[0]!.z };
    const goals = map.items.filter((i) => i.y < 0.5 && Math.hypot(i.x - from.x, i.z - from.z) < 120).map(({ x, z }) => ({ x, z })), plans = goals.map((g) => nav.ask(from, g));
    expect(plans.every((p) => p.way === null)).toBe(true);
    let rays = 0, most = 0, slices = 0; const ray = phys.rayDistance.bind(phys); phys.rayDistance = (...a) => { rays++; return ray(...a); };
    while (plans.some((p) => p.way === null) && slices < 5000) { rays = 0; nav.work(100); most = Math.max(most, rays); slices++; }
    expect(most).toBeLessThanOrEqual(110); expect(slices).toBeGreaterThan(5);
    const whole = new Nav(new WorldPhysics(map)); whole.survey(); expect(plans.map((p) => p.way)).toEqual(goals.map((g) => whole.path(from, g)));
  });
  it("spends nothing on a route nobody wants any more", async () => {
    await initPhysics(); const map = meridian(), nav = new Nav(new WorldPhysics(map)), a = nav.ask(map.spawns[0]!, map.items[0]!), b = nav.ask(map.spawns[0]!, { x: map.spawns[0]!.x + 0.5, z: map.spawns[0]!.z });
    a.wanted = false; nav.work(20); expect(a.way).toBeNull(); expect(b.way).not.toBeNull();
  });
  it("leads through doors to most of what lies on the ground floor", async () => {
    await initPhysics(); const map = meridian(), nav = new Nav(new WorldPhysics(map)), from = { x: map.spawns[0]!.x, z: map.spawns[0]!.z };
    const near = map.items.filter((i) => i.y < 0.5 && Math.hypot(i.x - from.x, i.z - from.z) < 45); let found = 0, worst = 0;
    for (const i of near) { const t = performance.now(), p = nav.path(from, i); worst = Math.max(worst, performance.now() - t); const l = p.at(-1)!; if (Math.hypot(l.x - i.x, l.z - i.z) < 1) found++; let at = from; for (const q of p) { expect(nav.walkable(at, q)).toBe(true); at = q; } }
    console.info(JSON.stringify({ near: near.length, found, worst }));
    expect(near.length).toBeGreaterThan(0); expect(found).toBeGreaterThanOrEqual(near.length * 0.6);
  });
});

describe("good company", () => {
  const world = async (count: number, seed = 4) => { await initPhysics(); const m = new Match({ isPrivate: true, seed }, new WorldPhysics(meridian()), { send: () => {} }), nav = new Nav(m.phys), crew = new Crew(m, seed, nav); m.join(1, "Ada"); crew.fill(Array.from({ length: count }, (_, i) => i + 2)); return { m, crew, nav }; };
  it("gives a person warning: being shot at does not mean being hit at once", async () => {
    let quick = 0, kills = 0;
    for (let seed = 1; seed <= 150; seed++) { // Fewer say more about the dice than about the bots
      const g = duel(); g.b.health = 100; const nav = new Nav(g.m.phys), bot = new Bot(g.a.id, 0.5, seed, nav); let shot = 0, down = 0;
      for (let i = 1; i <= 1500 && !down; i++) { nav.work(150); const c = bot.think(g.m); if (c) { if (c.buttons & BTN.fire && !shot) shot = i; g.m.command(bot.id, c); } g.ticks(1); if (!g.b.alive || g.b.health < 1) down = i; }
      if (down) kills++; if (down && down - shot < 45) quick++;
    }
    expect(kills).toBeGreaterThan(50); expect(quick / kills).toBeLessThan(0.25);
  }, 60000);
  it("does not gang up on one person", async () => {
    const { m, crew } = await world(15); m.requestStart(1); let worst = 0, sum = 0, n = 0;
    while (m.tickNo < 60 * 70 && m.phase !== "ended") { crew.drive(); m.tick(); const me = m.players.get(1)!; me.health = 100; if (m.phase === "live") { const on = crew.after(1); worst = Math.max(worst, on); sum += on; n++; } }
    expect(worst).toBeLessThanOrEqual(5); expect(sum / n).toBeLessThan(2.5);
  });
  it("does not take the countdown, when nobody can move, for being stuck", async () => {
    const { m, crew, nav } = await world(15); let asked = 0; const ask = nav.ask.bind(nav); nav.ask = (a, b) => { asked++; return ask(a, b); };
    m.requestStart(1); while (m.phase === "countdown") { crew.drive(); m.tick(); }
    expect(asked).toBeGreaterThan(0); expect(asked).toBeLessThanOrEqual(crew.size * 2);
  });
  it("runs for a med kit when hurt", async () => {
    const { m, crew } = await world(5); m.requestStart(1); let hurt = 0, healed = 0; const low = new Set<number>();
    while (m.tickNo < 60 * 200 && m.phase !== "ended") { crew.drive(); m.tick(); for (const p of m.players.values()) { if (p.id === 1) { p.health = 100; continue; } if (p.alive && p.health < 42 && !low.has(p.id)) { low.add(p.id); hurt++; } if (low.has(p.id) && p.alive && p.health > 60) { low.delete(p.id); healed++; } if (!p.alive) low.delete(p.id); } }
    expect(hurt).toBeGreaterThan(0); expect(healed).toBeGreaterThan(0);
  });
  it("makes room for a person and comes in when there is room", async () => {
    const { m, crew } = await world(5); const id = crew.dismiss(); expect(id).toBeGreaterThan(1); expect(m.players.get(id)?.connected ?? false).toBe(false); expect(crew.size).toBe(4);
    crew.fill([id]); expect(crew.has(id)).toBe(true); expect(new Set([...m.players.values()].map((p) => p.name)).size).toBe(m.players.size);
  });
});
