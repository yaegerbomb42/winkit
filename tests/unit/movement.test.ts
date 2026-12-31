import { beforeAll, describe, expect, it } from "vitest";
import { BODY, BTN, CANYON, DETAIL_RANGE, EV, MODE, MOVE, MapBuilder, POWERS, grantPower, WEAPONS, WP, WorldPhysics, buildMapMeshes, copySim, createSim, createZone, closes, initPhysics, meridian, zoneMargin } from "@winkit/shared";
import { at, flatWorld, run, speed } from "./helpers";

let flat: WorldPhysics;
beforeAll(async () => { flat = await flatWorld(); });

describe("ground movement", () => {
  it("reaches each stance speed and never exceeds it", () => {
    const cases = [[0, MOVE.walk], [BTN.sprint, MOVE.sprint], [BTN.sprint | BTN.tac, MOVE.tacSprint], [BTN.crouch, MOVE.crouch]] as const;
    for (const [buttons, want] of cases) {
      const s = at(0, 20); run(s, flat, 60, { my: 1, buttons });
      expect(speed(s)).toBeCloseTo(want, 1); expect(s.y).toBeCloseTo(0, 3); expect(s.grounded).toBe(1);
    }
  });
  it("diagonal input is not faster", () => {
    const s = at(0, 20); run(s, flat, 60, { my: 1, mx: 1 }); expect(speed(s)).toBeCloseTo(MOVE.walk, 1);
  });
  it("responds on the very first tick", () => {
    const s = at(0, 0); run(s, flat, 1, { my: 1 }); expect(speed(s)).toBeGreaterThan(0.8);
  });
  it("starts, stops and turns within a few ticks", () => {
    const until = (s: ReturnType<typeof at>, c: Parameters<typeof run>[3], done: () => boolean): number => { for (let i = 1; i < 60; i++) { run(s, flat, 1, c); if (done()) return i; } return 60; };
    const walk = at(0, 20); expect(until(walk, { my: 1 }, () => speed(walk) > MOVE.walk * 0.97), "to a walk").toBeLessThanOrEqual(3);
    const strafe = at(0, 20); run(strafe, flat, 30, { mx: 1 }); expect(until(strafe, { mx: -1 }, () => strafe.vx < -MOVE.walk * 0.97), "from one side to the other").toBeLessThanOrEqual(5);
    const s = at(0, 20), sprint = { my: 1, buttons: BTN.sprint }; expect(until(s, sprint, () => speed(s) > MOVE.sprint * 0.97), "to a sprint").toBeLessThanOrEqual(5);
    expect(until(s, { ...sprint, yaw: -Math.PI / 2 }, () => s.vx > MOVE.sprint * 0.97), "round a corner").toBeLessThanOrEqual(7);
    expect(until(s, {}, () => speed(s) < 0.1), "to a stop").toBeLessThanOrEqual(5);
  });
  it("tactical sprint runs out", () => {
    const s = at(0, 30); run(s, flat, 60 * MOVE.tacTime + 30, { my: 1, buttons: BTN.sprint | BTN.tac });
    expect(speed(s)).toBeCloseTo(MOVE.sprint, 1);
  });
  it("a tap of crouch while sprinting is a whole slide, and holding it after ends in a crouch", () => {
    const s = at(0, 30); run(s, flat, 40, { my: 1, buttons: BTN.sprint }); const from = s.z; expect(run(s, flat, 1, { my: 1, buttons: BTN.sprint | BTN.crouch }) & EV.slide).toBeTruthy();
    run(s, flat, 20, { my: 1, buttons: BTN.sprint }); expect(s.mode).toBe(MODE.slide); run(s, flat, 70, { my: 1 }); expect(s.mode).not.toBe(MODE.slide); expect(from - s.z).toBeGreaterThan(6);
  });
  it("crouching while walking does not slide", () => { const s = at(0, 30); run(s, flat, 40, { my: 1 }); expect(run(s, flat, 5, { my: 1, buttons: BTN.crouch }) & EV.slide).toBe(0); });
  it("chained slide-jumps cannot build speed beyond the slide cap", () => {
    const s = at(0, 38); let top = 0;
    for (let i = 0; i < 40; i++) {
      run(s, flat, 8, { my: 1, buttons: BTN.sprint | BTN.tac }); run(s, flat, 6, { my: 1, buttons: BTN.sprint | BTN.crouch });
      run(s, flat, 3, { my: 1, buttons: BTN.sprint | BTN.jump }); top = Math.max(top, speed(s));
      s.z = 38; s.x = 0;
    }
    expect(top).toBeLessThanOrEqual(MOVE.slideMax + 0.1);
  });
});

describe("transitions", () => {
  it("sprint -> slide -> crouch -> aim -> fire without waiting on anything", () => {
    const s = at(0, 20); run(s, flat, 40, { my: 1, buttons: BTN.sprint });
    const before = speed(s);
    expect(run(s, flat, 1, { my: 1, buttons: BTN.sprint | BTN.crouch }) & EV.slide).toBeTruthy();
    expect(s.mode).toBe(MODE.slide); expect(speed(s)).toBeGreaterThan(before);
    // Aim and fire during the slide itself.
    let fired = -1; run(s, flat, 30, { buttons: BTN.crouch | BTN.ads | BTN.fire }, (o, i) => { if (o.ev & EV.fire && fired < 0) fired = i; });
    expect(fired).toBeGreaterThanOrEqual(0); expect(fired).toBeLessThan(12);
    run(s, flat, 60, { buttons: BTN.crouch }); expect(s.mode).toBe(MODE.walk); expect(s.crouched).toBe(1); expect(s.eye).toBeCloseTo(BODY.crouchEye, 1);
  });
  it("jumps, lands, and keeps horizontal momentum", () => {
    const s = at(0, 20); run(s, flat, 40, { my: 1, buttons: BTN.sprint }); const v = speed(s);
    expect(run(s, flat, 1, { my: 1, buttons: BTN.sprint | BTN.jump }) & EV.jump).toBeTruthy();
    let peak = 0; const ev = run(s, flat, 60, { my: 1, buttons: BTN.sprint }, () => { peak = Math.max(peak, s.y); });
    expect(peak).toBeGreaterThan(0.8); expect(peak).toBeLessThan(1.1); expect(ev & EV.land).toBeTruthy(); expect(speed(s)).toBeGreaterThan(v * 0.95);
  });
  it("stays crouched under a low ceiling", async () => {
    const w = await flatWorld((b) => b.box(0, 1.35, 0, 4, 0.3, 4, "concrete"));
    const s = at(0, 0); s.crouched = 1; run(s, w, 10, {}); expect(s.crouched).toBe(1);
    run(s, w, 200, { my: 1 }); expect(s.crouched).toBe(0);
  });
});

describe("getting up from a slide", () => {
  const RUN = { my: 1, buttons: BTN.sprint }, DUCK = { my: 1, buttons: BTN.sprint | BTN.crouch };
  /** Sprinting, then a tap of crouch and a moment of sliding. */
  const sliding = (w = flat, z = 30): ReturnType<typeof at> => { const s = at(0, z); run(s, w, 40, RUN); run(s, w, 4, DUCK); run(s, w, 8, RUN); expect(s.mode).toBe(MODE.slide); return s; };
  it("happens at once on a second press of crouch, back at a sprint", () => {
    const s = sliding(); run(s, flat, 1, DUCK); expect(s.mode).toBe(MODE.walk); expect(s.crouched).toBe(0);
    run(s, flat, 5, DUCK); expect(s.crouched, "while the press lasts").toBe(0); run(s, flat, 12, RUN); expect(speed(s)).toBeGreaterThanOrEqual(MOVE.sprint * 0.97); expect(s.eye).toBeGreaterThan(BODY.standEye - 0.1);
  });
  it("still ends in a crouch for somebody who keeps the key down", () => { const s = sliding(); run(s, flat, 60, { buttons: BTN.crouch }); expect(s.crouched).toBe(1); });
  it("is never quicker than a tactical sprint, nor a way into the next slide at once", () => {
    const s = sliding(); run(s, flat, 1, DUCK); expect(speed(s)).toBeLessThanOrEqual(MOVE.tacSprint + 0.01); run(s, flat, 3, RUN); expect(run(s, flat, 1, DUCK) & EV.slide).toBe(0);
  });
  it("over and over is no way to outrun somebody who slides and jumps", () => {
    const far = (every: number, cut: number, then: number): number => { const s = at(0, 0); let sum = 0; for (let i = 0; i < 1200; i++) { const k = i % every, z = s.z; run(s, flat, 1, { my: 1, buttons: BTN.sprint | BTN.tac | (k < 3 ? BTN.crouch : 0) | (k >= cut && k < cut + 3 ? then : 0) }); sum += z - s.z; s.z = 0; } return sum; }, jumps = far(44, 5, BTN.jump);
    for (const cut of [6, 14, 27, 40]) expect(far(56, cut, BTN.crouch), `after ${cut} ticks`).toBeLessThan(jumps * 0.95);
  });
  it("waits where there is no room to stand", async () => {
    const w = await flatWorld((b) => b.box(0, 1.35, 20, 4, 0.3, 14, "concrete")), s = sliding(w, 33); run(s, w, 1, DUCK); expect(s.mode).toBe(MODE.slide); expect(s.crouched).toBe(1);
  });
});

describe("obstacles", () => {
  it("does not pass through walls and slides along them", async () => {
    const w = await flatWorld((b) => b.box(0, 0, -3, 20, 3, 0.2, "concrete"));
    const s = at(0, 0); run(s, w, 120, { my: 1, buttons: BTN.sprint | BTN.tac }); expect(s.z).toBeGreaterThan(-3 + 0.1 + BODY.radius - 0.02);
    const x = s.x; run(s, w, 60, { my: 1, yaw: -Math.PI / 4 }); expect(s.x).toBeGreaterThan(x + 1.5); expect(s.z).toBeGreaterThan(-2.6);
  });
  it("steps over kerbs without a jump and without losing speed", async () => {
    const w = await flatWorld((b) => b.box(0, 0, -5, 6, 0.3, 4, "concrete"));
    const s = at(0, 0); run(s, w, 70, { my: 1 }); expect(s.y).toBeCloseTo(0.3, 1); expect(speed(s)).toBeCloseTo(MOVE.walk, 0);
  });
  it("vaults a low barrier and climbs a chest-high ledge", async () => {
    const w = await flatWorld((b) => { b.box(-5, 0, -3, 3, 0.95, 0.4, "concrete"); b.box(5, 0, -4, 3, 1.9, 3, "concrete"); });
    const a = at(-5, 0); run(a, w, 25, { my: 1, buttons: BTN.sprint });
    let ev = 0; for (let i = 0; i < 60; i++) ev |= run(a, w, 1, { my: 1, buttons: BTN.sprint | BTN.jump });
    expect(ev & EV.mantle).toBeTruthy(); expect(a.z).toBeLessThan(-3.5);
    const c = at(5, -1.6); ev = 0; for (let i = 0; i < 35; i++) ev |= run(c, w, 1, { my: 1, buttons: BTN.jump });
    expect(ev & EV.mantle).toBeTruthy(); expect(c.y).toBeCloseTo(1.9, 1);
  });
  it("cannot climb a wall above the limit", async () => {
    const w = await flatWorld((b) => b.box(0, 0, -3, 10, 3.6, 0.4, "concrete"));
    const s = at(0, -2); let top = 0; run(s, w, 240, { my: 1, buttons: BTN.jump }, () => { top = Math.max(top, s.y); }); expect(top).toBeLessThan(1.2);
  });
});

describe("leg injury", () => {
  it("slows running and direction changes, then recovers to the wound's floor", () => {
    const ok = at(0, 20), hurt = at(4, 20); hurt.leg = 1; hurt.legFloor = 0.35;
    run(ok, flat, 60, { my: 1, buttons: BTN.sprint }); run(hurt, flat, 60, { my: 1, buttons: BTN.sprint });
    expect(speed(hurt)).toBeLessThan(speed(ok) * 0.7); expect(speed(hurt)).toBeGreaterThan(2);
    const v = (s: typeof ok) => { const x0 = s.vx; run(s, flat, 3, { mx: 1 }); return s.vx - x0; };
    expect(v(hurt)).toBeLessThan(v(ok) * 0.75);
    run(hurt, flat, 60 * 60, {}); expect(hurt.leg).toBeCloseTo(0.35, 3);
  });
});

describe("powers", () => {
  it("Boost Jump reaches a low roof but not over a house", () => {
    const s = at(0, 30); s.hasPounce = 1; run(s, flat, 30, { my: 1, buttons: BTN.sprint }); let top = 0; const z = s.z, ev = run(s, flat, 1, { my: 1, buttons: BTN.sprint | BTN.pounce }); expect(ev & EV.pounce).toBeTruthy();
    run(s, flat, 90, { my: 1, buttons: BTN.sprint }, () => { top = Math.max(top, s.y); }); expect(top).toBeGreaterThan(3); expect(top).toBeLessThan(4); expect(z - s.z).toBeGreaterThan(9);
  });
  it("Adrenaline is faster than a tactical sprint for nine seconds", () => {
    const s = at(0, 38); s.hasFlash = 1; run(s, flat, 1, { my: 1, buttons: BTN.flash }); let fast = 0; run(s, flat, 640, { my: 1, buttons: BTN.sprint }, () => { if (speed(s) > MOVE.tacSprint * 1.2) fast++; s.z = 20; }); expect(fast).toBeGreaterThan(515); expect(fast).toBeLessThan(550);
  });
  it("a Shield cannot be renewed while it lasts, even with another in hand", () => {
    const s = at(0, 0); s.hasShield = 2; run(s, flat, 1, { buttons: BTN.shield }); run(s, flat, 10, {}); const left = s.shieldT;
    expect(run(s, flat, 1, { buttons: BTN.shield }) & EV.shield).toBe(0); expect(s.shieldT).toBeLessThan(left); expect(s.hasShield).toBe(1);
    run(s, flat, 60 * 21, {}); expect(s.shieldT).toBe(0); expect(run(s, flat, 1, { buttons: BTN.shield }) & EV.shield).toBeTruthy(); expect(s.hasShield).toBe(0);
  });
  it("nobody is born with a power, and a crate holds only so many uses", () => {
    for (const [i, b] of [BTN.pounce, BTN.flash, BTN.mega, BTN.shield].entries()) {
      const s = at(0, 0), e = [EV.pounce, EV.flash, EV.mega, EV.shield][i]!, press = () => { let n = 0; for (let k = 0; k < 60 * 100; k++) if (run(s, flat, 1, { buttons: k % 10 < 5 ? b : 0 }) & e) n++; return n; };
      expect(press(), POWERS[i]!.name).toBe(0); grantPower(s, i); expect(press(), POWERS[i]!.name).toBe(POWERS[i]!.uses);
    }
  });
  it("lasts three times as long as it used to", () => { expect(POWERS.map((p) => p.duration)).toEqual([0, 9, 18, 21]); });
});

describe("weapons in the hand", () => {
  it.each(WEAPONS.map((w, i) => [w.name, i] as const))("%s: rate of fire, magazine and reload hold", (_, i) => {
    const g = WEAPONS[i]!, s = at(0, 0, 0, i), beat = g.interval + (g.charges ? g.spin : 0) + (g.salvo && !g.salvo.aimed ? (g.salvo.wait - g.interval) / g.salvo.count : 0); let shots = 0; const count = (o: { ev: number }) => { if (o.ev & EV.fire) shots++; }, secs = Math.min(1.5, (g.magazine - 1) * beat * 0.9);
    run(s, flat, Math.round((secs + g.spin) * 60), { buttons: BTN.fire }, count); expect(shots).toBeGreaterThanOrEqual(Math.floor(secs / beat) - 1); expect(shots).toBeLessThanOrEqual(Math.ceil(secs / beat) + 2); expect(s.ammo).toBe(g.magazine - shots);
    run(s, flat, 40, {}); run(s, flat, 1, { buttons: BTN.reload }); run(s, flat, Math.ceil(g.reloadEmpty * 60) + 5, {}); expect(s.ammo).toBe(g.magazine);
  });
});

describe("Meridian", () => {
  const map = meridian(); let w: WorldPhysics; beforeAll(async () => { await initPhysics(); w = new WorldPhysics(map); });
  it("every spawn is clear and every item can be reached", () => {
    for (const p of map.spawns) expect(w.fits(p.x, p.y + 0.01, p.z, BODY.standHeight, BODY.radius), `spawn ${p.x},${p.z}`).toBe(true);
    for (const i of map.items) expect(w.fits(i.x, i.y + 0.05, i.z, 1, 0.2), `item ${i.x},${i.z}`).toBe(true);
  });
  it("warheads differ every match and always leave exactly one place to go", () => {
    const seen = new Set<string>(); for (let k = 1; k <= 12; k++) { const z = createZone(map, k * 977, 480, 0); expect(closes(map, z)).toBe(true); expect(z.blasts.length).toBeGreaterThanOrEqual(5); expect(zoneMargin(z, z.pocketAt - 1, z.x, z.z)).toBeGreaterThan(0); expect(zoneMargin(z, z.closeAt + 1, z.x, z.z)).toBeLessThan(0); expect(zoneMargin(z, 5, z.x, z.z)).toBe(Infinity); seen.add(z.blasts.map((b) => Math.round(b.x)).join()); } expect(seen.size).toBe(12);
  });
  it("faces buried in the next box are left out, and only those", () => {
    const build = (gap: number) => { const b = new MapBuilder("Two", "two", 20, 20); b.box(0, 2, 0, 2, 2, 2, "concrete"); b.box(2 + gap, 2, 0, 2, 2, 2, "brick"); return buildMapMeshes(b.map).reduce((n, m) => n + m.index.length / 3, 0); };
    expect(build(0.01)).toBe(24); expect(build(0)).toBe(20);
    const b = new MapBuilder("Small", "small", 20, 20); b.box(0, 2, 0, 2, 2, 2, "concrete"); b.box(1.5, 2, 0, 1, 1, 1, "brick"); expect(buildMapMeshes(b.map).reduce((n, m) => n + m.index.length / 3, 0)).toBe(22); // The small one hides only its own back
  });
  it("furniture hides the faces of other furniture, which comes and goes with it, but never those of a wall", () => {
    const build = (first: object, second: object): number => { const b = new MapBuilder("Two", "two", 20, 20); b.box(0, 2, 0, 1, 1, 1, "wood", first); b.box(1, 2, 0, 1, 1, 1, "wood", second); return buildMapMeshes(b.map).reduce((n, m) => n + m.index.length / 3, 0); };
    const fine = { move: false, shot: false, fine: true }; expect(build(fine, fine)).toBe(16); // Without two undersides and the two that touch
    expect(build({}, fine)).toBe(20); // The wall keeps the face that shows once the furniture is too far away to be drawn
  });
  it("few enough draws and triangles for a browser, wherever you stand", () => {
    const all = buildMapMeshes(map).map((m) => { let x = 0, z = 0; const n = m.position.length / 3; for (let i = 0; i < n * 3; i += 3) { x += m.position[i]! / n; z += m.position[i + 2]! / n; } let r = 0; for (let i = 0; i < n * 3; i += 3) r = Math.max(r, Math.hypot(m.position[i]! - x, m.position[i + 2]! - z)); return { x, z, range: r + DETAIL_RANGE[m.detail], tris: m.index.length / 3 }; });
    for (const p of map.spawns) { const near = all.filter((m) => Math.hypot(m.x - p.x, m.z - p.z) < m.range); expect(near.length).toBeLessThan(450); expect(near.reduce((n, m) => n + m.tris, 0)).toBeLessThan(330000); }
    expect(all.reduce((n, m) => n + m.tris, 0)).toBeLessThan(600000);
  });
});

describe("nobody gets out", () => {
  it("pressed a little into the ground, a body comes up where it is, not out at the far side", async () => {
    const w = await flatWorld(() => {});
    for (const deep of [0.05, 0.12, 0.19, 0.4]) for (const vy of [0, 3, -6]) { const s = at(5, 5); s.y = -deep; s.vy = vy; run(s, w, 30, {}); expect(Math.hypot(s.x - 5, s.z - 5), `${deep} m deep, vy ${vy}`).toBeLessThan(0.5); expect(s.y).toBeCloseTo(0, 2); }
  });
  it("jumping under a low beam leaves you where you are", async () => {
    const w = await flatWorld((b) => b.box(0, 1.9, 0, 6, 0.3, 6, "concrete"));
    for (let k = 0; k < 40; k++) { const s = at(-3.6 + k * 0.18, 0.4); run(s, w, 90, { my: k % 2, buttons: k % 3 ? BTN.jump : BTN.pounce }); run(s, w, 40, { buttons: BTN.jump }); expect(Math.hypot(s.x, s.z), `start ${k}`).toBeLessThan(25); expect(s.y).toBeGreaterThan(-0.1); }
  });
  it("Meridian holds players who use every power against its edges", () => {
    const map = meridian(), w = new WorldPhysics(map); let seed = 10; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let p = 0; p < 36; p++) {
      const sp = map.spawns[Math.floor(rnd() * map.spawns.length)]!, s = at(sp.x, sp.z, sp.y), side = p % 4, out = [0, Math.PI / 2, Math.PI, -Math.PI / 2][side]!;
      for (let k = 0; k < 45; k++) { s.hasPounce = s.hasFlash = s.hasShield = 1; const b = [BTN.pounce, BTN.flash, BTN.jump, k % 9 === 8 ? BTN.shield : 0][Math.floor(rnd() * 4)]!; run(s, w, 1, { my: 1, yaw: out + rnd() - 0.5, buttons: b | BTN.sprint }); run(s, w, 24, { my: 1, mx: rnd() - 0.5, yaw: out + (rnd() - 0.5) * 1.2, buttons: BTN.sprint | (rnd() < 0.4 ? BTN.jump : 0) }); expect(Math.abs(s.x), `x after ${k}`).toBeLessThan(map.bounds.x + 3); expect(Math.abs(s.z), `z after ${k}`).toBeLessThan(map.bounds.z + 3); expect(s.y).toBeGreaterThan(CANYON.floor - 1); expect(s.y).toBeLessThan(60); }
    }
  }, 30000);
});

describe("the simulation on the real map", () => {
  let w: WorldPhysics;
  beforeAll(async () => { await initPhysics(); w = new WorldPhysics(meridian()); });
  it("is deterministic: the same inputs give the same state", () => {
    const a = at(-60, 0, 0, WP.bow), b = copySim(a, createSim());
    for (let i = 0; i < 400; i++) { const c = { my: 1, yaw: Math.sin(i / 40) * 2, buttons: i % 90 < 10 ? BTN.jump : i % 70 < 20 ? BTN.crouch | BTN.sprint : BTN.sprint }; run(a, w, 1, c); run(b, w, 1, c); }
    expect(a).toEqual(b);
  });
  it("one simulation step is cheap", () => {
    const s = at(-60, 0); const t = performance.now(); run(s, w, 20000, { my: 1, yaw: 0.7, buttons: BTN.sprint });
    const us = (performance.now() - t) / 20; expect(us).toBeLessThan(60);
  });
});
