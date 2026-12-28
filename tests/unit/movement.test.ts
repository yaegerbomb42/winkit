import { beforeAll, describe, expect, it } from "vitest";
import { BODY, BTN, EV, MODE, MOVE, OUTPOST, POWER, POWERS, WEAPONS, WP, WorldPhysics, buildMapMeshes, copySim, createSim, createZone, closes, eyePosition, initPhysics, mapAt, zoneMargin } from "@winkit/shared";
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
  it("tactical sprint runs out", () => {
    const s = at(0, 30); run(s, flat, 60 * MOVE.tacTime + 30, { my: 1, buttons: BTN.sprint | BTN.tac });
    expect(speed(s)).toBeCloseTo(MOVE.sprint, 1);
  });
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
  it("pounce clears a two-storey building", () => {
    const s = at(0, 30); run(s, flat, 30, { my: 1, buttons: BTN.sprint }); let top = 0; const z = s.z, ev = run(s, flat, 1, { my: 1, buttons: BTN.sprint | BTN.pounce }); expect(ev & EV.pounce).toBeTruthy();
    run(s, flat, 100, { my: 1, buttons: BTN.sprint }, () => { top = Math.max(top, s.y); }); expect(top).toBeGreaterThan(6); expect(z - s.z).toBeGreaterThan(18);
  });
  it("flash run is three times as fast as sprinting, for one second", () => {
    const s = at(0, 38); run(s, flat, 1, { my: 1, buttons: BTN.flash }); let fast = 0; run(s, flat, 100, { my: 1, buttons: BTN.sprint }, () => { if (speed(s) > MOVE.sprint * 2.5) fast++; s.z = 20; }); expect(fast).toBeGreaterThan(60); expect(fast).toBeLessThan(82);
  });
  it("giant grows to five times the size, shrinks back, and is refused indoors", async () => {
    const s = at(0, 0); run(s, flat, 60, { buttons: BTN.giant }); expect(s.size).toBeCloseTo(POWER.giantSize, 2); expect(eyePosition(s).y).toBeCloseTo(5 * BODY.standEye, 1); run(s, flat, 60 * 7, {}); expect(s.size).toBeCloseTo(1, 2);
    const w = await flatWorld((b) => b.box(0, 3, 0, 8, 0.3, 8, "concrete")), t = at(0, 0); expect(run(t, w, 5, { buttons: BTN.giant }) & EV.denied).toBeTruthy(); expect(t.size).toBe(1); expect(t.cdGiant).toBeLessThan(1);
  });
  it("a giant cannot become a giant again until it has shrunk, even with the cooldown reset", () => {
    const s = at(0, 0); run(s, flat, 1, { buttons: BTN.giant }); run(s, flat, 10, {}); s.cdGiant = 0; const left = s.giantT;
    expect(run(s, flat, 1, { buttons: BTN.giant }) & (EV.giant | EV.denied)).toBe(0); expect(s.giantT).toBeLessThan(left); expect(s.cdGiant).toBe(0);
    run(s, flat, 60 * 7, {}); expect(s.giantT).toBe(0); expect(run(s, flat, 1, { buttons: BTN.giant }) & EV.giant).toBeTruthy();
  });
  it("every power has its own cooldown", () => {
    for (const [i, b] of [BTN.pounce, BTN.flash, BTN.mega, BTN.giant].entries()) { const s = at(0, 0), e = [EV.pounce, EV.flash, EV.mega, EV.giant][i]!; let n = 0; const ticks = Math.round(60 * (POWERS[i]!.cooldown * 1.5)); for (let k = 0; k < ticks; k++) if (run(s, flat, 1, { buttons: k % 10 < 5 ? b : 0 }) & e) n++; expect(n, POWERS[i]!.name).toBe(2); }
  });
});

describe("weapons in the hand", () => {
  it.each(WEAPONS.map((w, i) => [w.name, i] as const))("%s: rate of fire, magazine and reload hold", (_, i) => {
    const g = WEAPONS[i]!, s = at(0, 0, 0, i); let shots = 0; const count = (o: { ev: number }) => { if (o.ev & EV.fire) shots++; }, secs = Math.min(1.5, (g.magazine - 1) * g.interval * 0.9);
    run(s, flat, Math.round((secs + g.spin) * 60), { buttons: BTN.fire }, count); expect(shots).toBeGreaterThanOrEqual(Math.floor(secs / g.interval) - 1); expect(shots).toBeLessThanOrEqual(Math.ceil(secs / g.interval) + 2); expect(s.ammo).toBe(g.magazine - shots);
    run(s, flat, 40, {}); run(s, flat, 1, { buttons: BTN.reload }); run(s, flat, Math.ceil(g.reloadEmpty * 60) + 5, {}); expect(s.ammo).toBe(g.magazine);
  });
});

describe("Meridian", () => {
  const map = mapAt(1); let w: WorldPhysics; beforeAll(async () => { await initPhysics(); w = new WorldPhysics(map); });
  it("covers twenty times the ground of Outpost", () => { const k = (map.bounds.x * map.bounds.z) / (OUTPOST.bounds.x * OUTPOST.bounds.z); console.log(`Meridian is ${k.toFixed(1)} times Outpost`); expect(k).toBeGreaterThan(18); });
  it("every spawn is clear and every item can be reached", () => {
    for (const p of map.spawns) expect(w.fits(p.x, p.y + 0.01, p.z, BODY.standHeight, BODY.radius), `spawn ${p.x},${p.z}`).toBe(true);
    for (const i of map.items) expect(w.fits(i.x, i.y + 0.05, i.z, 1, 0.2), `item ${i.x},${i.z}`).toBe(true);
  });
  it("warheads differ every match and always leave exactly one place to go", () => {
    const seen = new Set<string>(); for (let k = 1; k <= 12; k++) { const z = createZone(map, k * 977, 480, 0); expect(closes(map, z)).toBe(true); expect(z.blasts.length).toBeGreaterThanOrEqual(5); expect(zoneMargin(z, z.pocketAt - 1, z.x, z.z)).toBeGreaterThan(0); expect(zoneMargin(z, z.closeAt + 1, z.x, z.z)).toBeLessThan(0); expect(zoneMargin(z, 5, z.x, z.z)).toBe(Infinity); seen.add(z.blasts.map((b) => Math.round(b.x)).join()); } expect(seen.size).toBe(12);
  });
  it("few enough draws and triangles for a browser", () => { const m = buildMapMeshes(map); expect(m.length).toBeLessThan(450); expect(m.reduce((n, q) => n + q.index.length / 3, 0)).toBeLessThan(300000); });
});

describe("nobody gets out", () => {
  it.each([["Outpost", 0], ["Meridian", 1]] as const)("%s holds players who use every power against its edges", (_, i) => {
    const map = mapAt(i), w = new WorldPhysics(map); let seed = 9 + i; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let p = 0; p < 36; p++) {
      const sp = map.spawns[Math.floor(rnd() * map.spawns.length)]!, s = at(sp.x, sp.z, sp.y), side = p % 4, out = [0, Math.PI / 2, Math.PI, -Math.PI / 2][side]!;
      for (let k = 0; k < 45; k++) { s.cdPounce = s.cdFlash = 0; if (k % 9 === 8) s.cdGiant = 0; const b = [BTN.pounce, BTN.flash, BTN.jump, k % 9 === 8 ? BTN.giant : 0][Math.floor(rnd() * 4)]!; run(s, w, 1, { my: 1, yaw: out + rnd() - 0.5, buttons: b | BTN.sprint }); run(s, w, 24, { my: 1, mx: rnd() - 0.5, yaw: out + (rnd() - 0.5) * 1.2, buttons: BTN.sprint | (rnd() < 0.4 ? BTN.jump : 0) }); expect(Math.abs(s.x), `x after ${k}`).toBeLessThan(map.bounds.x + 3); expect(Math.abs(s.z), `z after ${k}`).toBeLessThan(map.bounds.z + 3); expect(s.y).toBeGreaterThan(-4); expect(s.y).toBeLessThan(60); }
    }
  }, 30000);
});

describe("Outpost", () => {
  let w: WorldPhysics;
  beforeAll(async () => { await initPhysics(); w = new WorldPhysics(OUTPOST); });
  it("every spawn point is clear and on the ground", () => {
    for (const p of OUTPOST.spawns) expect(w.fits(p.x, p.y + 0.01, p.z, BODY.standHeight, BODY.radius), `spawn ${p.x},${p.z}`).toBe(true);
  });
  it("is rotationally symmetric", () => {
    const key = (b: (typeof OUTPOST.boxes)[number], f: number) => [b.x * f, b.y, b.z * f, b.sx, b.sy, b.sz].map((n) => (Math.round(n * 1000) || 0)).join();
    const all = new Set(OUTPOST.boxes.map((b) => key(b, 1)));
    for (const b of OUTPOST.boxes) expect(all.has(key(b, -1))).toBe(true);
  });
  it("HQ stairs lead upstairs and back down on foot", () => {
    const s = at(1, -0.9); run(s, w, 130, { my: 1, yaw: -Math.PI / 2 });
    expect(s.y).toBeCloseTo(3.45, 1); expect(s.x).toBeGreaterThan(7);
    run(s, w, 150, { my: 1, yaw: Math.PI / 2 }); expect(s.y).toBeLessThan(0.1); expect(s.x).toBeLessThan(2);
  });
  it("the garage catwalk is reachable", () => {
    const s = at(-23.4, 21.2); run(s, w, 150, { my: 1, yaw: Math.PI / 2 }); expect(s.y).toBeCloseTo(2.35, 1);
  });
  it("the watchtower ladder leads onto the platform", () => {
    const s = at(-17.6, -25.5); run(s, w, 200, { my: 1, yaw: -Math.PI / 2 }); expect(s.y).toBeCloseTo(5, 1);
  });
  it("random movement never escapes or falls out of the map", () => {
    let seed = 1; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let p = 0; p < 40; p++) {
      const sp = OUTPOST.spawns[p % OUTPOST.spawns.length]!, s = at(sp.x, sp.z);
      let yaw = rnd() * 6;
      for (let i = 0; i < 60; i++) {
        yaw += (rnd() - 0.5) * 2;
        const buttons = (rnd() < 0.7 ? BTN.sprint | BTN.tac : 0) | (rnd() < 0.5 ? BTN.jump : 0) | (rnd() < 0.3 ? BTN.crouch : 0);
        run(s, w, 25, { my: 1, mx: rnd() - 0.5, yaw, pitch: rnd() - 0.5, buttons });
        expect(Math.abs(s.x)).toBeLessThan(46); expect(Math.abs(s.z)).toBeLessThan(33); expect(s.y).toBeGreaterThan(-2.9);
      }
    }
  });
  it("the footbridge runs from the yard over the lane into HQ, and is railed", () => {
    const s = at(-32.4, -3); run(s, w, 400, { my: 1, yaw: -Math.PI / 2 }); expect(s.y).toBeCloseTo(3.45, 1); expect(s.x).toBeGreaterThan(-8.5);
    const r = Object.assign(at(-15, -3), { y: 3.45 }); run(r, w, 60, { my: 1, yaw: Math.PI }); expect(r.y).toBeCloseTo(3.45, 1);
  });
  it("the breach can be climbed into the upper floor", () => {
    const s = at(-7.35, -11.2); run(s, w, 130, { my: 1, yaw: Math.PI }); expect(s.y).toBeCloseTo(3.45, 1); expect(s.z).toBeGreaterThan(-5.7);
  });
  it("the trench can be entered, hides a standing man's body and can be left", () => {
    const s = at(2, -23.7); run(s, w, 100, { my: 1, yaw: -Math.PI / 2 }); expect(s.y).toBeCloseTo(-1.3, 1);
    expect(w.rayDistance(10, 0.5, -30, 0, 0, 1, 5)).toBe(-1); expect(w.rayDistance(10, -0.4, -23.7, 0, 0, 1, 3)).toBeGreaterThan(0);
    run(s, w, 200, { my: 1, yaw: -Math.PI / 2 }); expect(s.y).toBeCloseTo(0, 1); expect(s.x).toBeGreaterThan(18);
  });
  it("the bunker connects the trench to the north road on foot", () => {
    for (const f of [1, -1]) { // Both sides
      const s = at(10.85 * f, -23.7 * f), t = f > 0 ? 0 : Math.PI; s.y = -1.3;
      run(s, w, 140, { my: 1, yaw: Math.PI + t }); expect(s.y).toBeCloseTo(-2.85, 1); expect(s.z * f).toBeGreaterThan(-19.6);
      s.x = 9.4 * f; s.z = -14.6 * f; run(s, w, 170, { my: 1, yaw: Math.PI / 2 + t }); expect(s.y).toBeCloseTo(0, 1); expect(s.x * f).toBeLessThan(-1.2);
    }
  });
  it("the armoury and hospital can be walked through", () => {
    const a = at(-30, -20.4); run(a, w, 40, { my: 1 }); a.x = -29.6; run(a, w, 70, { my: 1 }); expect(a.z).toBeLessThan(-25); a.z = -26.4; run(a, w, 90, { my: 1, yaw: -Math.PI / 2 }); expect(a.x).toBeGreaterThan(-27.6);
    const h = at(-39, 28.6); run(h, w, 135, { my: 1, yaw: -Math.PI / 2 }); expect(h.x).toBeGreaterThan(-31);
  });
  it("is deterministic: the same inputs give the same state", () => {
    const a = at(-40, 0, 0, WP.bow), b = copySim(a, createSim());
    for (let i = 0; i < 400; i++) { const c = { my: 1, yaw: Math.sin(i / 40) * 2, buttons: i % 90 < 10 ? BTN.jump : i % 70 < 20 ? BTN.crouch | BTN.sprint : BTN.sprint }; run(a, w, 1, c); run(b, w, 1, c); }
    expect(a).toEqual(b);
  });
  it("one simulation step is cheap", () => {
    const s = at(-40, 0); const t = performance.now(); run(s, w, 20000, { my: 1, yaw: 0.7, buttons: BTN.sprint });
    const us = (performance.now() - t) / 20; console.log(`step: ${us.toFixed(1)} us`); expect(us).toBeLessThan(60);
  });
});
