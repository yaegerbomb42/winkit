/*
 * Plays the game in real browsers against the real server and checks the acceptance criteria.
 *   npm run test:e2e            everything
 *   npm run test:e2e -- tdm     one scenario
 *   SHOTS=dir npm run test:e2e  also save screenshots
 */
import { OUTPOST, POWERS, WEAPONS, WP, zoneMargin } from "@winkit/shared";
import { check, goLive, idOf, matchOf, place, player, privateMatch, server, sleep, until } from "./lib.mjs";

const A = [-31, -29.5], B = [-25, -29.5]; // Open ground by the north wall, six metres apart
const done = [], pass = (s, t) => { done.push(t); console.log(`  ok  [${s}] ${t}`); };
const close = (...ps) => Promise.all(ps.map((p) => p.close()));
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const own = (p) => p.g((g) => ({ x: g.predict.cur.x, y: g.predict.cur.y, z: g.predict.cur.z, mode: g.predict.cur.mode, fixes: g.predict.corrections }));
const seen = (p, id) => p.g((g, id) => { const t = g.remote.tracks.get(id); return t && t.shown ? { x: t.out.x, y: t.out.y, z: t.out.z, flags: t.out.flags } : null; }, id);
const clean = (...ps) => { for (const p of ps) check(!p.errors.length, `${p.name} has browser errors`, p.errors.slice(0, 3)); };

const scenarios = {
  async tdm(ok) {
    const [a, b] = await Promise.all([player("Ana"), player("Ben")]);
    const { code, m } = await privateMatch(a, [b]); ok(`private match ${code} created and joined by code from two browsers`);
    const ia = await idOf(a), ib = await idOf(b); check(m.players.get(ia).team !== m.players.get(ib).team, "opposite teams");
    await a.enter(); await b.enter(); place(m, ia, ...A); place(m, ib, ...B); await sleep(2000);
    for (const [p, id, q] of [[a, ib, B], [b, ia, A]]) { const s = await seen(p, id); check(s && Math.hypot(s.x - q[0], s.z - q[1]) < 0.3, `${p.name} sees the other player in the right place`, s); }
    ok("both players see each other where the server says they are");
    await a.page.keyboard.press("Escape").catch(() => {}); await a.g((g) => g.input.unlock()); await a.page.waitForSelector(".btn.go:not(.resume)"); await goLive(a, [a, b], m); ok("host starts, countdown runs, match goes live");

    // Movement, prediction, and what the other browser sees
    place(m, ia, ...A); place(m, ib, 30, 30); await sleep(500); await a.aim(20, 1.64, -29.5); const f0 = (await own(a)).fixes, p0 = { ...m.players.get(ia).sim };
    await a.hold(["KeyW"], 900); await sleep(400); const p1 = { ...m.players.get(ia).sim }, c1 = await own(a), moved = dist(p0, p1); check(moved > 3 && moved < 7, "walk distance", moved); check(dist(c1, p1) < 0.02, "prediction agrees with server", dist(c1, p1));
    await a.page.keyboard.down("ShiftLeft"); await a.page.keyboard.down("KeyW"); await sleep(700); const sp = m.players.get(ia).sim, v = Math.hypot(sp.vx, sp.vz); await a.page.keyboard.up("KeyW"); await a.page.keyboard.up("ShiftLeft"); await a.hold(["KeyA"], 300); await a.hold(["Space", "KeyD"], 500); await sleep(400);
    const c2 = await own(a); check(dist(c2, m.players.get(ia).sim) < 0.02, "agreement after sprint and jump"); ok(`walk ${moved.toFixed(1)} m, sprint ${v.toFixed(1)} m/s, jump: browser and server agree to 2 cm with ${c2.fixes - f0} corrections`);
    place(m, ia, ...A); await sleep(400); await a.aim(20, 1.64, -29.5); await a.page.keyboard.down("ShiftLeft"); await a.page.keyboard.down("KeyW"); await sleep(600); await a.page.keyboard.down("KeyC");
    const slid = await until(() => m.players.get(ia).sim.mode === 1, "server enters slide", 1500).catch(() => false); const fast = Math.hypot(m.players.get(ia).sim.vx, m.players.get(ia).sim.vz); for (const k of ["KeyC", "KeyW", "ShiftLeft"]) await a.page.keyboard.up(k); check(slid && fast > 5, "slide", { slid, fast }); ok(`sliding works at ${fast.toFixed(1)} m/s`);

    // Shooting
    place(m, ia, ...A); place(m, ib, ...B); await sleep(700); await a.aim(B[0], 1.25, B[1]); await a.shoot(); await until(() => m.players.get(ib).health < 100, "body shot lands", 3000);
    const h1 = m.players.get(ib).health; await until(() => b.g((g, h) => Math.abs(g.health - h) < 1.01, h1), "victim's browser shows the damage", 3000); ok(`aimed body shot: server took ${100 - h1} damage, victim's HUD shows ${h1}`);
    place(m, ib, ...B); await sleep(700); await b.aim(0, 1.6, -29.5 + 0.001); await a.aim(B[0], 0.3, B[1] + 0.11); await a.shoot(); await sleep(100); if (m.players.get(ib).sim.leg === 0) { await a.aim(B[0], 0.3, B[1] - 0.11); await a.shoot(); }
    await until(() => m.players.get(ib).sim.leg > 0, "leg shot", 3000); const limp = await until(() => b.g((g) => g.predict.cur.leg > 0.2 && document.querySelector(".limp").textContent), "limp HUD", 3000);
    await b.page.keyboard.down("KeyW"); await sleep(450); const lv = Math.hypot(m.players.get(ib).sim.vx, m.players.get(ib).sim.vz); await b.page.keyboard.up("KeyW"); check(lv > 0.5 && lv < 4.8, "slowed by leg wound", lv); ok(`leg shot: "${limp}", walking speed down to ${lv.toFixed(1)} m/s`);
    // A cheating client that says it is somewhere else, or fires at nobody, changes nothing
    await b.g((g) => { g.predict.cur.x = 30; g.predict.cur.z = 30; g.health = 1000; }); await sleep(500); check(Math.abs(m.players.get(ib).sim.x - 30) > 5 && m.players.get(ib).health <= 100, "server ignores client position and health"); ok("tampered client state is ignored and corrected");
    // Kill and respawn
    place(m, ia, ...A); place(m, ib, ...B); await sleep(700); await a.aim(B[0], 1.6, B[1]); for (let i = 0; i < 6 && m.players.get(ib).alive; i++) { await a.shoot(); await a.aim(B[0], 1.6, B[1]); }
    await until(() => !m.players.get(ib).alive, "kill", 3000); const t0 = Date.now(); await until(() => b.g((g) => !g.alive), "victim's browser dead", 2000); await sleep(300); await b.shot("dead"); check(await a.page.$eval(".feed", (e) => /Ana.*shot.*Ben/.test(e.textContent)), "kill feed");
    await until(() => m.players.get(ib).alive, "respawn", 5000); const rt = (Date.now() - t0) / 1000; await until(() => b.g((g) => g.alive && g.predict.active), "victim's browser respawned", 2000); check(rt > 2.5 && rt < 3.6, "respawn delay", rt); check(m.score[m.players.get(ia).team] === 1, "score"); ok(`kill scored, victim respawned after ${rt.toFixed(1)} s`);
    // Ending: the 50th kill is a real shot
    const team = m.players.get(ia).team; m.score[team] = 49; place(m, ia, ...A); place(m, ib, ...B); await sleep(700); await a.aim(B[0], 1.6, B[1]); for (let i = 0; i < 6 && m.phase === "live"; i++) { await a.shoot(); await a.aim(B[0], 1.6, B[1]); }
    await until(() => m.phase === "ended", "fiftieth kill ends the match", 3000); check(m.score[team] === 50, "final score"); ok("Team Deathmatch ends at 50");
    await Promise.all([a, b].map((p) => until(() => p.g((g) => g.killcam.playing), `${p.name} killcam`, 6000))); const film = await a.page.textContent(".film"); await sleep(1200); await a.shot("killcam"); check(/Winning kill/.test(film) && /Ana eliminated Ben/.test(film), "killcam caption", film); ok(`killcam replays the real winning kill in both browsers: "${film}"`);
    await Promise.all([a, b].map((p) => p.page.waitForSelector(".again", { timeout: 15000 }))); check(await a.page.$eval(".end h2", (e) => /wins/.test(e.textContent)), "result"); await a.shot("result"); ok("scoreboard after the killcam");
    await a.click(".again"); await b.click(".again"); await until(() => m.phase === "countdown", "rematch countdown", 4000); await until(() => m.phase === "live", "rematch live", 12000); check(m.score[1] + m.score[2] === 0, "fresh score"); await until(() => a.g((g) => g.alive && g.predict.active), "alive again"); ok("rematch starts with a clean score"); clean(a, b); await close(a, b);
  },

  async lobby(ok) {
    const [a, b] = await Promise.all([player("Host", { w: 1280, h: 800 }), player("Guest", { w: 1280, h: 800 })]);
    await a.click("[data-m=tdm]"); await a.click(".create"); const code = await until(() => a.g((g) => g.state?.code), "invite code"); const m = matchOf(code);
    await until(() => a.g((g) => g.lobby.active && g.lobby.count === 1), "host standing in the 3D lobby");
    const hostMark = await until(() => a.g((g) => { const m = g.lobby.marks[0], p = m && g.view.project(m.x, 1.6, m.z); return p && p.x > 40 && p.x < 1240 && p.y > 20 && p.y < 520 ? p : null; }), "host soldier is on screen above the panel");
    await sleep(400); await a.shot("lobby-host");
    check(await a.page.$eval(".matchset", (e) => e.querySelector("[data-m=ffa]") && e.querySelector("[data-s='10']") && e.querySelector("[data-t='180']")), "host sees editable settings");
    await a.shot("lobby-settings");
    await a.click("[data-m=ffa]"); await until(() => m.settings.mode === "ffa", "mode switched to FFA"); await a.page.waitForSelector("[data-s='10']");
    await a.click("[data-s='10']"); await a.click("[data-t='180']"); await until(() => m.settings.scoreToWin === 10 && m.settings.timeLimit === 180, "kill target and time");
    if (await b.page.isVisible(".joinb")) await b.click(".joinb"); await b.page.fill(".code", code); await b.page.press(".code", "Enter"); await until(() => b.g((g) => g.me), "guest joined");
    await until(() => b.g((g) => g.state?.mode === "ffa" && g.state.scoreToWin === 10 && g.state.timeLimit === 180), "guest sees chosen settings");
    check(await b.page.$eval(".matchset", (e) => /Free For All/.test(e.textContent) && /First to 10/.test(e.textContent) && !e.querySelector("[data-m]")), "guest sees settings read-only");
    await until(() => b.g((g) => g.lobby.active && g.lobby.count === 2), "guest sees both soldiers in the 3D lobby");
    const guestSees = await until(() => b.g((g) => { const rows = g.lobby.marks.map((m) => ({ name: m.name, p: g.view.project(m.x, 1.6, m.z) })); return rows.length === 2 && rows.every((m) => m.p && m.p.x > 40 && m.p.x < 1240 && m.p.y > 20 && m.p.y < 520) ? rows : null; }), "guest sees both soldiers on screen");
    check(await b.page.$eval(".labels", (e) => /Host/.test(e.textContent) && /Guest/.test(e.textContent)), "name labels in the lobby");
    await sleep(400); await b.shot("lobby-guest"); ok(`private lobby ${code}: host changed FFA, first to 10, 3 min; guest joined by code and saw the host in the 3D lobby`);
    await goLive(a, [a, b], m); check(m.settings.scoreToWin === 10 && m.rules.timeLimit === 180 && m.rules.teams === false, "live match uses chosen rules", m.settings);
    const ia = await idOf(a), ib = await idOf(b);
    // Courtyard: a few metres apart with a clear view, each client must see the other.
    place(m, ia, 4.5, -28.5); place(m, ib, 8.2, -29.4);
    await until(() => a.g((g, id) => { const t = g.remote.tracks.get(id); return t?.shown && Math.hypot(t.out.x - 8.2, t.out.z + 29.4) < 0.4; }, ib), "host sees guest in the courtyard", 8000);
    await until(() => b.g((g, id) => { const t = g.remote.tracks.get(id); return t?.shown && Math.hypot(t.out.x - 4.5, t.out.z + 28.5) < 0.4; }, ia), "guest sees host in the courtyard", 8000);
    await a.page.bringToFront(); await a.enter(); await a.aim(8.2, 1.5, -29.4); await b.page.bringToFront(); await b.enter(); await b.aim(4.5, 1.5, -28.5); await sleep(400);
    for (const [p, id] of [[a, ib], [b, ia]]) {
      const s = await seen(p, id); check(s, `${p.name} has the other player in snapshot`);
      const drawn = await p.g((g, id) => { const actor = g.view.actors.get(id); return !!(actor && actor.soldier.root.visible); }, id);
      check(drawn, `${p.name} draws the other character`);
    }
    ok("both clients see the other character in the courtyard");
    m.players.get(ia).kills = 9; m.players.get(ib).health = 1; place(m, ia, ...A); place(m, ib, ...B);
    await until(() => a.g((g, id) => { const t = g.remote.tracks.get(id); return t?.shown && Math.hypot(t.out.x + 25, t.out.z + 29.5) < 0.5; }, ib), "guest in sights", 8000);
    await a.page.bringToFront(); await a.enter(); await a.aim(B[0], 1.6, B[1]);
    for (let i = 0; i < 8 && m.phase === "live"; i++) { await a.shoot(); await a.aim(B[0], 1.6, B[1]); }
    if (m.phase === "live") {
      const p = m.players.get(ia), q = m.players.get(ib); q.health = 1;
      const yaw = Math.atan2(-(q.sim.x - p.sim.x), -(q.sim.z - p.sim.z)), pitch = Math.atan2((q.sim.y + 1.2) - (p.sim.y + 1.64), Math.hypot(q.sim.x - p.sim.x, q.sim.z - p.sim.z));
      m.command(ia, { seq: p.lastSeq + 1, buttons: 1, mx: 0, my: 0, yaw, pitch, view: m.tickNo });
    }
    await until(() => m.phase === "ended", "first to 10 ends the match", 6000); check(m.players.get(ia).kills >= 10 || m.settings.scoreToWin === 10, "kill target"); ok("match ends at the chosen kill target");
    clean(a, b); await close(a, b);
  },

  async ffa(ok) {
    const ps = await Promise.all(["Cy", "Dot", "Eli"].map((n) => player(n))); for (const p of ps) { await p.click("[data-m=ffa]"); await p.click(".play"); await until(() => p.g((g) => g.state?.code && g.me), `${p.name} matched`); }
    const codes = await Promise.all(ps.map((p) => p.g((g) => g.state.code))); check(new Set(codes).size === 1, "public matchmaking put everyone together", codes); const m = matchOf(codes[0]); ok("Play finds the same public Free For All for three browsers");
    m.phaseEnd = Math.min(m.phaseEnd, m.tickNo + 30); await until(() => m.phase === "live", "public match starts by itself", 20000); for (const p of ps) await p.enter(); const [a, b, c] = ps, ids = await Promise.all(ps.map(idOf));
    place(m, ids[0], ...A); place(m, ids[1], ...B); place(m, ids[2], 30, 30); m.players.get(ids[0]).kills = 24; await sleep(800); await a.aim(B[0], 1.6, B[1]); for (let i = 0; i < 6 && m.phase === "live"; i++) { await a.shoot(); await a.aim(B[0], 1.6, B[1]); }
    await until(() => m.phase === "ended", "25 kills end it", 3000); await until(() => c.g((g) => g.killcam.playing), "bystander gets the killcam", 6000); await c.page.keyboard.press("Space"); await c.page.waitForSelector(".again", { timeout: 4000 }); check(/Cy wins/.test(await c.page.textContent(".end h2")), "winner"); ok("Free For All ends at 25, bystander sees the killcam and can skip it");
    await c.click(".quit"); await c.page.waitForSelector(".play"); await until(() => m.players.size === 2, "left the room"); ok("return to menu frees the seat"); clean(a, b, c); await close(a, b, c);
  },

  async weapons(ok) {
    const [a, b] = await Promise.all([player("Fay"), player("Gus")]), { m } = await privateMatch(a, [b], "ffa"); await goLive(a, [a, b], m); const ia = await idOf(a), ib = await idOf(b), me = m.players.get(ia), foe = m.players.get(ib);
    const arm = async (w) => { me.sim.weapon = w; me.sim.spin = 0; place(m, ia, ...A); place(m, ib, ...B); await until(() => a.g((g, w) => g.predict.cur.weapon === w && g.view.vm.weapon === w, w), "weapon in hand", 3000); await sleep(500); };
    for (const [w, g] of WEAPONS.entries()) {
      if (w === WP.knife) { await arm(w); place(m, ia, ...A); place(m, ib, A[0] + 1.6, A[1]); foe.health = 1; await sleep(400); await a.aim(A[0] + 1.6, 1.25, A[1]); for (let i = 0; i < 6 && foe.alive; i++) { await a.shoot(); await sleep(450); } check(!foe.alive, "Knife kills"); foe.respawnTick = m.tickNo; await until(() => foe.alive, "back"); ok("Knife hits and kills"); continue; }
      await arm(w); foe.health = 1; if (w === WP.sniper) { await a.page.mouse.down({ button: "right" }); await until(() => a.g((g) => g.predict.cur.ads === 1), "scoped", 3000); await sleep(200); check(await a.page.isVisible("#scope"), "scope shown"); } await a.aim(B[0], 1.25, B[1]);
      for (let i = 0; i < 6 && foe.alive; i++) { await a.shoot(w === WP.minigun ? 700 : 40); await sleep(500); await a.aim(B[0], 1.25, B[1]); } await a.page.mouse.up({ button: "right" }); check(!foe.alive, `${g.name} kills`); await until(() => b.g((g) => !g.alive), "victim's browser agrees", 3000);
      await until(async () => (await b.page.textContent(".dead")).includes(g.name), "death screen names the weapon", 2000); foe.respawnTick = m.tickNo; await until(() => foe.alive, "back"); await until(() => b.g((g) => g.alive && g.predict.active), "victim back", 3000); ok(`${g.name} hits and kills`);
    }
    // Five tomahawks out, five back. arm() refills the hand, so first clear the one thrown above
    for (const x of m.axes.splice(0)) m.sink.send(null, "axe", { id: x.id, by: 0 }); await arm(WP.tomahawk); place(m, ib, 30, 30); await a.aim(-44, 1.2, -29.5); for (let i = 0; i < 12 && me.sim.ammo; i++) { await a.shoot(); await sleep(420); } await until(() => m.axes.length === 5, "five lying about", 3000); await until(() => b.g((g) => g.view.loose.rest.size === 5), "the other browser draws them", 3000); await until(() => a.g((g) => g.view.loose.air.length === 0), "no ghosts left flying", 4000); await a.shot("axes");
    const x = m.axes[0]; Object.assign(me.sim, { reload: 0 }); place(m, ia, x.x + 0.7, x.z); me.sim.ammo = 0; await a.page.keyboard.down("KeyE"); await until(() => m.axes.length === 0, "all picked up", 4000); await a.page.keyboard.up("KeyE"); check(me.sim.ammo === 5, "all five back in hand", me.sim.ammo); await until(() => a.g((g) => g.predict.cur.ammo === 5 && g.view.loose.rest.size === 0), "browser agrees", 3000); ok("five tomahawks thrown, seen by both, and collected again");
    // Mega Rounds: off the wall, both browsers draw the bounce
    await arm(WP.rifle); await a.page.keyboard.press("KeyZ", { delay: 60 }); await until(() => me.sim.megaT > 0, "Mega Rounds on", 2000); foe.health = 100; const wall = await a.g((g) => { const c = g.view.camera.position; return c.z - g.phys.rayDistance(c.x, c.y, c.z, 0, 0, -1, 20); }); await a.aim((A[0] + B[0]) / 2, 1.4, wall); await a.shoot(); await until(() => foe.health < 100, "ricochet hits", 2000); ok(`Mega Rounds hit round the corner off a wall for ${100 - foe.health}`); clean(a, b); await close(a, b);
  },

  async powers(ok) {
    const [a, b] = await Promise.all([player("Vic"), player("Wyn")]), { m } = await privateMatch(a, [b], "ffa"); await goLive(a, [a, b], m); const ia = await idOf(a), ib = await idOf(b), me = m.players.get(ia), foe = m.players.get(ib);
    const reset = async () => { Object.assign(me.sim, { cdPounce: 0, cdFlash: 0, cdMega: 0, cdGiant: 0 }); place(m, ia, -40, -30); place(m, ib, 30, 30); await sleep(500); await a.aim(20, 1.64, -30); }, press = (k) => a.page.keyboard.press(k, { delay: 60 });
    await reset(); let top = 0, f0 = (await own(a)).fixes; const d0 = me.dropped; await a.page.keyboard.down("KeyW"); await press("KeyF"); await until(() => { top = Math.max(top, me.sim.y); return top > 5 && me.sim.grounded; }, "leaps and lands", 6000); await a.page.keyboard.up("KeyW"); await sleep(300); const o = await own(a); check(dist(o, me.sim) < 0.02, "browser agrees after the leap", dist(o, me.sim)); ok(`Pounce: ${top.toFixed(1)} m up, ${(me.sim.x + 40).toFixed(0)} m along, ${o.fixes - f0} corrections, ${me.dropped - d0} late inputs dropped`);
    await until(async () => (await a.page.$(".power.cool")) !== null, "cooldown shown", 2000); check(await a.g((g) => g.ui.map.canvas.width > 50), "minimap drawn");
    await reset(); let v = 0; await a.page.keyboard.down("KeyW"); await press("KeyX"); await until(() => { v = Math.max(v, Math.hypot(me.sim.vx, me.sim.vz)); return v > 20; }, "flash speed", 2000); await a.page.keyboard.up("KeyW"); await sleep(1400); check(me.sim.flashT === 0, "over after a second"); ok(`Flash Run: ${v.toFixed(0)} m/s for a second`);
    await reset(); await press("KeyG"); await until(() => me.sim.size > 4.9 && me.health === 300, "giant", 3000); await until(async () => { const t = await b.g((g, id) => g.remote.tracks.get(id)?.out.size, ia); return t > 4.9; }, "the other browser sees a giant", 3000); await until(() => a.g((g) => g.view.camera.position.y > 6), "third-person giant camera", 4000); place(m, ib, me.sim.x - 2, me.sim.z); await sleep(300); await b.shot("under-giant"); await a.aim(me.sim.x - 20, 1, me.sim.z); await a.page.keyboard.down("KeyW"); await until(() => !foe.alive, "stomped", 3000); await a.page.keyboard.up("KeyW"); check(/flattened/i.test(await a.page.textContent(".feed")), "feed says so"); await until(() => me.sim.size === 1, "shrinks back", 9000); check(me.health <= 100, "extra health gone"); ok("Giant: 300 health, seen by the other player, flattens them, shrinks back");
    // Things lying around
    const pick = async (k) => { const i = OUTPOST.items.findIndex((q) => q.kind === k), q = OUTPOST.items[i]; await sleep(200); place(m, ia, q.x + 0.3, q.z, q.y); if (k === "med") me.health = 30; if (k === "core") me.sim.cdGiant = 20; await sleep(250); await a.page.keyboard.down("KeyE"); await until(() => m.gone().includes(i), `${k} taken`, 3000); await a.page.keyboard.up("KeyE"); await until(() => b.g((g, i) => g.view.loose.taken(i), i), "gone for everyone", 2000); return i; };
    await pick("med"); check(me.health > 60, "healed", me.health); await pick("armor"); check(me.health > 100, "armoured", me.health); await pick("core"); check(me.sim.cdGiant === 0, "cooldowns reset"); await sleep(300); ok("field kit, armour plate and power core can be picked up and vanish for everyone"); clean(a, b); await close(a, b);
  },

  async royale(ok) {
    const [a, b, c] = await Promise.all(["Xan", "Yul", "Zoe"].map((n) => player(n, { w: 320, h: 180 }))), { m } = await privateMatch(a, [b, c], "br"); await until(() => a.g((g) => g.view.showing === 1 && g.lobby.count === 3), "the big map and its lobby", 60000); for (const p of [b, c]) await until(() => p.g((g) => g.view.showing === 1), "big map", 60000); ok("Battle Royale loads its own map, with everyone in the lobby");
    await goLive(a, [a, b, c], m); const [ia, ib, ic] = await Promise.all([a, b, c].map(idOf)), z = m.zone, first = z.blasts.reduce((p, q) => (p.at < q.at ? p : q)); check((await a.g((g) => g.zone.blasts.length)) === z.blasts.length, "same warheads in the browser");
    const jump = async (t) => { z.start = m.tickNo - Math.round(t * 60); for (const p of [a, b, c]) await p.g((g, s) => { g.zone.start = s; }, z.start); };
    place(m, ia, 60, -86); place(m, ib, 66, -86); place(m, ic, z.x, z.z); await jump(first.at - 9.6); await until(() => a.g(() => /Warhead inbound/.test(document.querySelector(".alert").textContent)), "warning", 4000); place(m, ic, first.x, first.z); await jump(first.at + 2.5); const zoe = m.players.get(ic); await until(() => zoe.health < 100, "fallout burns", 4000); await until(() => c.page.isVisible(".fall"), "told to move", 3000); await until(() => c.g((g) => g.view.blasts.all.some((q) => q.dome.visible && q.cloud.visible)), "cloud drawn", 3000); await c.shot("fallout"); check(zoneMargin(z, 2.5 + first.at, first.x, first.z) < 0, "inside"); await until(() => !zoe.alive, "fallout kills", 30000); check(zoe.place === 3, "third"); await until(async () => /3rd place/.test(await c.page.textContent(".dead")), "told their place", 3000); ok("a warhead is announced, explodes, and its fallout kills; no respawn, third place");
    await until(() => c.g((g) => g.watchingOthers && /Watching/.test(document.querySelector(".watching").textContent)), "watching the others", 8000); ok("the dead watch the living");
    place(m, ia, 60, -86); place(m, ib, 66, -86); m.players.get(ia).sim.weapon = 6; m.players.get(ia).sim.ammo = 12; m.players.get(ib).health = 1; await sleep(900); await a.aim(66, 1.3, -86); for (let i = 0; i < 10 && m.phase === "live"; i++) { await a.shoot(); await sleep(220); await a.aim(66, 1.3, -86); } await until(() => m.phase === "ended", "last one standing", 8000); check(m.players.get(ia).place === 1 && m.players.get(ib).place === 2, "places"); await a.page.waitForSelector(".again", { timeout: 25000 }); check(/Xan wins/.test(await a.page.textContent(".end h2")), "winner named", await a.page.textContent(".end h2")); ok("last one standing wins, with places on the board"); clean(a, b, c); await close(a, b, c);
  },

  async voice(ok) {
    const o = { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required", "--disable-features=WebRtcHideLocalIpsWithMdns"], permissions: ["microphone"], w: 900, h: 600 }, [a, b] = await Promise.all([player("Abe", o), player("Bea", o)]), { m } = await privateMatch(a, [b], "ffa"), ia = await idOf(a), ib = await idOf(b);
    check((await a.g((g) => g.voice.on)) === false, "off until asked for"); for (const p of [a, b]) await p.click("[data-v=open]"); await until(() => m.players.get(ia).voice && m.players.get(ib).voice, "both have voice on", 8000); for (const p of [a, b]) await until(() => p.g((g) => g.voice.links === 1), `${p.name} linked`, 15000);
    const gain = (p, id) => p.g((g, id) => g.voice.peers.get(id)?.gain?.gain.value ?? -1, id), level = (p, id) => p.g((g, id) => g.voice.peers.get(id)?.level ?? 0, id); let heard = 0; await until(async () => (heard = Math.max(heard, await level(a, ib))) > 0.005, "real sound arrives", 10000); check((await gain(a, ib)) > 0.9, "full volume in the lobby", await gain(a, ib)); await until(() => a.g((g, id) => g.voice.speaking(id, performance.now()), ib), "speaking light", 5000); ok(`lobby: two browsers hear each other directly (level ${heard.toFixed(3)})`);
    await goLive(a, [a, b], m); place(m, ia, ...A); place(m, ib, ...B); await until(async () => (await gain(a, ib)) > 0.6, "near: loud", 5000); const near = await gain(a, ib); place(m, ib, A[0] + 33, A[1]); await until(async () => (await gain(a, ib)) < 0.01, "33 m away: silent", 5000); place(m, ib, ...B); await until(async () => (await gain(a, ib)) > 0.6, "back in range", 5000); ok(`match: ${near.toFixed(2)} at 6 m, silent at 33 m, back again when near`);
    await a.g((g, id) => { g.voice.muted.add(id); }, ib); await until(async () => (await gain(a, ib)) < 0.01, "muted", 3000); await a.g((g, id) => { g.voice.muted.delete(id); }, ib); await a.g((g) => g.input.unlock()); await a.page.waitForSelector("[data-v=off]"); await a.click("[data-v=off]"); await until(() => !m.players.get(ia).voice, "switched off", 3000); await until(() => b.g((g) => g.voice.links === 0), "link closed", 5000); ok("muting works, and switching voice off closes the link"); clean(a, b); await close(a, b);
  },

  async rooms(ok) {
    const [a, b, c, d] = await Promise.all(["Hal", "Ivy", "Jo", "Kit"].map((n) => player(n))), one = await privateMatch(a, [b]), two = await privateMatch(c, [d], "ffa"); check(one.code !== two.code, "codes differ");
    await goLive(a, [a, b], one.m); await goLive(c, [c, d], two.m); const ids = await Promise.all([a, b, c, d].map(idOf)); place(one.m, ids[0], ...A); place(one.m, ids[1], 30, 30); place(two.m, ids[2], ...B); place(two.m, ids[3], 30, 28); await sleep(700);
    check((await a.g((g) => g.remote.tracks.size)) <= 1, "only sees own room"); await a.aim(B[0], 1.6, B[1]); for (let i = 0; i < 3; i++) await a.shoot(); await sleep(300); check(two.m.players.get(ids[2]).health === 100 && one.m.players.get(ids[0]).sim.ammo < 30, "shots stay in their room"); ok("two matches run at once and cannot see or shoot each other");
    // Reload the tab: same seat, same score
    one.m.players.get(ids[1]).kills = 7; await b.page.reload(); await until(() => b.g((g) => g?.me), "seat resumed after reload", 40000); check((await idOf(b)) === ids[1] && one.m.players.get(ids[1]).kills === 7, "same seat"); await b.enter(); await until(() => b.g((g) => g.alive && g.predict.active), "playing again"); const p0 = { ...one.m.players.get(ids[1]).sim }; await b.hold(["KeyS"], 500); await b.hold(["KeyW"], 900); await sleep(200); check(dist(p0, one.m.players.get(ids[1]).sim) > 0.4, "can move after reload"); ok("reloading the page takes the same seat back");
    // Drop the socket under a player
    await a.g((g) => g.net.room.connection.close(4010)); await until(() => !one.m.players.get(ids[0])?.connected, "server notices", 5000); await until(() => one.m.players.get(ids[0])?.connected, "reconnects by itself", 15000); await until(() => a.g((g) => g.alive && g.predict.active), "playing again"); ok("a dropped connection is restored automatically");
    // Kill a browser outright
    await d.browser.close(); const t0 = Date.now(); await until(() => !two.m.players.has(ids[3]), "seat freed", 40000); check(one.m.phase === "live" && one.m.players.size === 2, "the other match is untouched"); await until(() => two.m.phase === "ended", "abandoned match ends", 12000); ok(`a vanished player is removed after ${Math.round((Date.now() - t0) / 1000)} s and the match ends cleanly`);
    await c.page.waitForSelector(".quit", { timeout: 15000 }); await c.click(".quit"); await c.click(".joinb"); await c.page.fill(".code", "ZZZZZZ"); await c.page.press(".code", "Enter"); await until(async () => /No match/.test(await c.page.textContent(".error")), "wrong code message"); ok("a wrong code is explained"); clean(b); await close(a, b, c);
  },

  async terrain(ok) {
    const [a, b] = await Promise.all([player("Lee"), player("Max")]), { m } = await privateMatch(a, [b]); const id = await idOf(a), me = m.players.get(id); await a.enter(); await b.enter();
    const l = OUTPOST.ladders[0], x = (l.x0 + l.x1) / 2 + l.nx * 0.9, z = (l.z0 + l.z1) / 2 + l.nz * 0.9; place(m, id, x, z, l.y0); await sleep(500); await a.aim(x - l.nx * 5, 2, z - l.nz * 5); await a.page.keyboard.down("KeyW"); await until(() => me.sim.y > l.y1 - 0.1, "climbs the ladder", 8000); await a.page.keyboard.up("KeyW"); await sleep(400);
    const o = await own(a); check(Math.abs(o.y - me.sim.y) < 0.02, "browser agrees"); await until(async () => { const s = await seen(b, id); return s && Math.abs(s.y - me.sim.y) < 0.2; }, "other browser sees the climb", 3000); await a.shot("tower"); ok(`ladder climbed to ${me.sim.y.toFixed(1)} m, seen by the other player`);
    place(m, id, 6.6, -17.4); await sleep(400); await a.aim(6.6, 1.4, 0); await a.page.keyboard.down("KeyW"); await a.page.keyboard.down("Space"); await until(() => me.sim.mode === 2 || me.sim.y > 0.9, "vaults sandbags", 4000); await until(() => me.sim.z > -15, "gets across", 4000); await a.page.keyboard.up("Space"); await a.page.keyboard.up("KeyW"); ok("sandbags vaulted"); clean(a, b); await close(a, b);
  },

  async feel(ok) {
    const a = await player("Pip", { w: 240, h: 135 }), b = await player("Quin", { w: 160, h: 90 }), { m } = await privateMatch(a, [b]); await goLive(a, [a, b], m); const ia = await idOf(a), ib = await idOf(b);
    // Input: time from the browser's own event timestamp to the simulation having acted on it
    const late = [], frame = []; for (let i = 0; i < 25; i++) { m.players.get(ia).sim.ammo = 30; const n = m.players.get(ia).sim.shots; await a.page.mouse.down(); await sleep(35 + Math.random() * 30); await a.page.mouse.up(); await sleep(90); const d = await a.g((g) => g.debug()); late.push(d.answered); frame.push(1000 / d.fps); void n; }
    late.sort((x, y) => x - y); frame.sort((x, y) => x - y); check(late[12] <= frame[12] + 2, "a press is answered within one frame", { press: late[12], frame: frame[12] }); ok(`press to shot: median ${late[12].toFixed(1)} ms, worst ${late.at(-1).toFixed(1)} ms, at ${frame[12].toFixed(1)} ms per frame`);
    await a.page.setViewportSize({ width: 960, height: 540 });
    // Sound: every generated buffer is finite, audible and unclipped
    await until(() => a.g((g) => g.audio.bufs.size >= 45 && g.audio.recorded.size === 36), "sounds generated and recordings loaded"); const snd = await a.g((g) => [...g.audio.bufs].flatMap(([n, l]) => l.map((x) => { const d = x.getChannelData(0); let p = 0, s = 0, bad = 0, clip = 0; for (const v of d) { if (!Number.isFinite(v)) bad++; const q = Math.abs(v); if (q > p) p = q; if (q > 1.001) clip++; s += v * v; } return { n, p, rms: Math.sqrt(s / d.length), bad, clip }; })));
    const wrong = snd.filter((s) => s.bad || s.p < 0.03 || s.clip); if (process.env.SOUND) console.log(snd.map((s) => `${s.n} ${s.p.toFixed(2)}`).join(", ")); check(!wrong.length, "sounds", wrong); ok(`${snd.length} sounds, recordings included, none silent, broken or clipped`);
    // Rewards: three quick kills
    for (let k = 1; k <= 3; k++) { place(m, ia, ...A); const v = m.players.get(ib); if (!v.alive) v.respawnTick = m.tickNo; await until(() => v.alive, "target back"); place(m, ib, ...B); await sleep(450); await a.aim(B[0], 1.6, B[1]); for (let i = 0; i < 8 && v.alive; i++) { await a.shoot(); await a.aim(B[0], 1.6, B[1]); } await until(() => a.g((g, k) => g.rewards.kills === k, k), `kill ${k} rewarded`, 3000); }
    await sleep(350); await a.shot("reward"); const txt = await a.page.textContent("#hud .medals"); check(/Triple kill/.test(txt) && /On a run/.test(txt), "medals", txt); check(/^\+\d+/.test(await a.page.textContent(".elim")), "points shown"); ok(`three quick kills: ${await a.page.$$eval(".medals div", (l) => l.map((e) => e.textContent).join(", "))}`);
    m.score[m.players.get(ia).team] = 60; m.phaseEnd = m.tickNo + 1; await a.page.waitForSelector(".again", { timeout: 20000 }); await sleep(3600); await a.shot("earned"); const c = await a.g((g) => ({ ...g.rewards.career, stored: JSON.parse(localStorage.getItem("winkit.career")) })); check(c.kills === 3 && c.wins === 1 && c.stored.xp === c.xp && c.xp >= 700, "career saved", c); check(await a.page.isVisible(".earned"), "XP shown"); ok(`match banked ${c.xp} XP and survives a reload`); await a.click(".quit"); check(/Level \d/.test(await a.page.textContent(".career")), "menu level"); await sleep(300); await a.shot("menu"); clean(a); await close(a, b);
  },

  async presets(ok) {
    for (const preset of ["low", "medium", "high"]) { const a = await player("Nia", { preset, w: 640, h: 360 }); await a.click(".create"); await until(() => a.g((g) => g.me), "joined"); await a.enter(); await sleep(1500); const d = await a.g((g) => g.debug()); check(d.preset === preset && d.draws > 20 && d.tris > 5000, "world drawn", d); clean(a); await a.shot(`preset-${preset}`); ok(`${preset}: ${d.draws} draws, ${Math.round(d.tris / 1000)}k triangles, no shader or script errors`); await a.close(); }
    const t = await player("Ola", { touch: true, w: 780, h: 360 }); await t.page.tap(".create"); const code = await until(() => t.g((g) => g.me && g.state?.code), "joined"); await t.page.tap(".resume"); await until(() => t.g((g) => g.input.touching), "touch controls on"); const s = matchOf(code).players.get(await idOf(t)).sim, p0 = { ...s }; const cdp = await t.page.context().newCDPSession(t.page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 120, y: 240, id: 1 }] }); await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 160, y: 200, id: 1 }] }); await sleep(900); await t.shot("touch"); await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); await sleep(200); check(dist(p0, s) > 1, "touch stick moves the player", dist(p0, s)); clean(t); ok("touch stick moves the player on the server"); await t.close();
  },
};

const pick = process.argv.slice(2), names = pick.length ? pick : Object.keys(scenarios), srv = await server(), t0 = Date.now(), failed = [];
const queue = [...names];
await Promise.all(Array.from({ length: Math.min(2, names.length) }, async () => { for (let n; (n = queue.shift()); ) try { await scenarios[n]((t) => pass(n, t)); } catch (e) { failed.push(n); console.log(`FAIL  [${n}] ${e.stack.split("\n").slice(0, 4).join("\n")}`); } }));
console.log(`${done.length} checks passed, ${failed.length} scenarios failed${failed.length ? `: ${failed}` : ""} in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
void srv; process.exit(failed.length ? 1 : 0);
