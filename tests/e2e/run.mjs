/*
 * Plays the game in real browsers against the real server and checks the acceptance criteria.
 *   npm run test:e2e            everything
 *   npm run test:e2e -- duel    one scenario
 *   SHOTS=dir npm run test:e2e  also save screenshots
 */
import { A, ASIDE_TOO, B, FAR, FIELD, HIDDEN, NORTH, SANDBAGS, START, WALL } from "./spots.ts";
import { FL, PUBLIC_SIZE, RIDE, ST, WEAPONS, WP, meridian, zoneMargin } from "@winkit/shared";
import { arm, arrived, bystander, check, goLive, idOf, matchOf, open, place, player, privateMatch, revive, server, sleep, tidily, until } from "./lib.mjs";

const MAP = meridian();
const done = [], pass = (s, t) => { done.push(t); console.log(`  ok  [${s}] ${t}`); };
const close = (...ps) => Promise.all(ps.map((p) => p.close()));
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const own = (p) => p.g((g) => ({ x: g.predict.cur.x, y: g.predict.cur.y, z: g.predict.cur.z, mode: g.predict.cur.mode, fixes: g.predict.corrections }));
const seen = (p, id) => p.g((g, id) => { const t = g.remote.tracks.get(id); return t && t.shown ? { x: t.out.x, y: t.out.y, z: t.out.z, flags: t.out.flags } : null; }, id);
/** Fires at somebody's head until they are down. */
const finish = async (p, foe, at, tries = 14) => { await p.aim(at[0], 1.6, at[1]); for (let i = 0; i < tries && foe.alive; i++) { await p.shoot(); await sleep(120); await p.aim(at[0], 1.6, at[1]); } };
/** Sends the bots of a public match away, for checks that need to know who is where. */
const alone = (m) => { for (const p of [...m.players.values()]) if (p.bot) m.leave(p.id); };
const clean = (...ps) => { for (const p of ps) check(!p.errors.length, `${p.name} has browser errors`, p.errors.slice(0, 3)); };

const scenarios = {
  async duel(ok) {
    const [a, b] = await Promise.all([player("Ana"), player("Ben")]);
    const { code, m } = await privateMatch(a, [b]); ok(`private match ${code} created and joined by code from two browsers`);
    const ia = await idOf(a), ib = await idOf(b);
    await a.enter(); await b.enter(); place(m, ia, ...A); place(m, ib, ...B); await sleep(2000);
    for (const [p, id, q] of [[a, ib, B], [b, ia, A]]) { const s = await seen(p, id); check(s && Math.hypot(s.x - q[0], s.z - q[1]) < 0.3, `${p.name} sees the other player in the right place`, s); }
    ok("both players see each other where the server says they are");
    // Warm-up is the only time anyone comes back
    await sleep(700); await finish(a, m.players.get(ib), B); await until(() => !m.players.get(ib).alive, "warm-up kill", 3000); const t0 = Date.now(); await until(() => b.g((g) => !g.alive), "victim's browser dead", 2000); await sleep(300); await b.shot("dead"); check(await a.page.$eval(".feed", (e) => /Ana.*shot.*Ben/.test(e.textContent)), "kill feed");
    await until(() => m.players.get(ib).alive, "respawn", 5000); const rt = (Date.now() - t0) / 1000; await until(() => b.g((g) => g.alive && g.predict.active), "victim's browser respawned", 2000); check(rt > 2.5 && rt < 3.6, "respawn delay", rt); check(m.players.get(ia).kills === 0, "warm-up kills do not count"); ok(`warm-up: killed, and back after ${rt.toFixed(1)} s`);
    await a.page.keyboard.press("Escape").catch(() => {}); await a.g((g) => g.input.unlock()); await a.page.waitForSelector(".btn.go:not(.resume)"); await goLive(a, [a, b], m); ok("host starts, countdown runs, match goes live");

    // Movement, prediction, and what the other browser sees
    place(m, ia, ...A); place(m, ib, ...FAR); await sleep(500); await arrived(a, m, ia); await a.aim(A[0], 1.64, NORTH); const f0 = (await own(a)).fixes, p0 = { ...m.players.get(ia).sim };
    let pace = 0; await a.page.keyboard.down("KeyW"); await until(() => { const s = m.players.get(ia).sim; pace = Math.max(pace, Math.hypot(s.vx, s.vz)); return dist(p0, s) > 3; }, "walks three metres", 4000); await a.page.keyboard.up("KeyW"); await sleep(400); const p1 = { ...m.players.get(ia).sim }, c1 = await own(a); check(pace > 5 && pace < 6.5, "walking speed", pace); check(dist(c1, p1) < 0.02, "prediction agrees with server", dist(c1, p1));
    await a.page.keyboard.down("ShiftLeft"); await a.page.keyboard.down("KeyW"); await sleep(700); const sp = m.players.get(ia).sim, v = Math.hypot(sp.vx, sp.vz); await a.page.keyboard.up("KeyW"); await a.page.keyboard.up("ShiftLeft"); await a.hold(["KeyA"], 300); await a.hold(["Space", "KeyD"], 500); await sleep(400);
    const c2 = await own(a); check(dist(c2, m.players.get(ia).sim) < 0.02, "agreement after sprint and jump"); ok(`walk ${pace.toFixed(1)} m/s, sprint ${v.toFixed(1)} m/s, jump: browser and server agree to 2 cm with ${c2.fixes - f0} corrections`);
    place(m, ia, ...A); await sleep(400); await a.aim(A[0], 1.64, NORTH); await a.page.keyboard.down("ShiftLeft"); await a.page.keyboard.down("KeyW"); await sleep(600); await a.page.keyboard.down("KeyC");
    const slid = await until(() => m.players.get(ia).sim.mode === 1, "server enters slide", 1500).catch(() => false); const fast = Math.hypot(m.players.get(ia).sim.vx, m.players.get(ia).sim.vz); for (const k of ["KeyC", "KeyW", "ShiftLeft"]) await a.page.keyboard.up(k); check(slid && fast > 5, "slide", { slid, fast }); ok(`sliding works at ${fast.toFixed(1)} m/s`);
    place(m, ia, 0, 0); await sleep(800); await a.page.keyboard.down("KeyW"); await a.page.keyboard.down("ShiftLeft"); await until(() => m.players.get(ia).sim.sprint && Math.hypot(m.players.get(ia).sim.vx, m.players.get(ia).sim.vz) > 7, "sprints again", 3000);
    await a.hold(["KeyC"], 60); await until(() => m.players.get(ia).sim.mode === 1, "slides again", 1500); await sleep(120); await a.hold(["KeyC"], 60); const up = await until(() => { const s = m.players.get(ia).sim; return s.mode === 0 && !s.crouched && { t: s.slideCd }; }, "gets up", 700); await until(() => a.g((g) => g.predict.cur.mode === 0 && !g.predict.cur.crouched), "browser agrees", 1000);
    for (const k of ["KeyW", "ShiftLeft"]) await a.page.keyboard.up(k); check(up.t > 0, "got up before the slide was over", up); ok("a second press of crouch gets up from a slide at once");

    // Shooting
    place(m, ia, ...A); place(m, ib, ...B); await sleep(700); await a.aim(B[0], 1.25, B[1]); await a.shoot(); await until(() => m.players.get(ib).health < 100, "body shot lands", 3000);
    const h1 = m.players.get(ib).health; await until(() => b.g((g, h) => Math.abs(g.health - h) < 1.01, h1), "victim's browser shows the damage", 3000); ok(`aimed body shot: server took ${100 - h1} damage, victim's HUD shows ${h1}`);
    place(m, ib, ...B); await sleep(700); await b.aim(A[0] + 0.001, 1.6, A[1]); await a.aim(B[0] + 0.11, 0.3, B[1]); await a.shoot(); await sleep(100); if (m.players.get(ib).sim.leg === 0) { await a.aim(B[0] - 0.11, 0.3, B[1]); await a.shoot(); }
    await until(() => m.players.get(ib).sim.leg > 0, "leg shot", 3000); const limp = await until(() => b.g((g) => g.predict.cur.leg > 0.2 && document.querySelector(".limp").textContent), "limp HUD", 3000);
    await b.page.keyboard.down("KeyW"); await sleep(450); const lv = Math.hypot(m.players.get(ib).sim.vx, m.players.get(ib).sim.vz); await b.page.keyboard.up("KeyW"); check(lv > 0.5 && lv < 4.8, "slowed by leg wound", lv); ok(`leg shot: "${limp}", walking speed down to ${lv.toFixed(1)} m/s`);
    // A cheating client that says it is somewhere else, or fires at nobody, changes nothing
    await b.g((g) => { g.predict.cur.x = 30; g.health = 1000; }); await sleep(500); check(Math.abs(m.players.get(ib).sim.x - 30) > 5 && m.players.get(ib).health <= 100, "server ignores client position and health"); ok("tampered client state is ignored and corrected");
    // One life each: with two players the first kill is the last
    place(m, ia, ...A); place(m, ib, ...B); await sleep(700); await finish(a, m.players.get(ib), B); await until(() => m.phase === "ended", "the last kill ends the match", 3000); check(m.players.get(ia).place === 1 && m.players.get(ib).place === 2 && m.players.get(ia).kills === 1, "places and kills"); ok("the match ends when one player is left");
    await Promise.all([a, b].map((p) => until(() => p.g((g) => g.killcam.playing), `${p.name} killcam`, 6000))); const film = await a.page.textContent(".film"); await sleep(1200); await a.shot("killcam"); check(/Winning kill/.test(film) && /Ana eliminated Ben/.test(film), "killcam caption", film); ok(`killcam replays the real winning kill in both browsers: "${film}"`);
    await Promise.all([a, b].map((p) => p.page.waitForSelector(".again", { timeout: 15000 }))); check(await a.page.$eval(".end h2", (e) => /wins/.test(e.textContent)), "result"); await a.shot("result"); ok("scoreboard after the killcam");
    await a.click(".again"); await b.click(".again"); await until(() => m.phase === "countdown", "rematch countdown", 4000); await until(() => m.phase === "live", "rematch live", 12000); check([...m.players.values()].every((p) => p.kills === 0 && p.place === 0 && p.alive), "fresh start"); await until(() => a.g((g) => g.alive && g.predict.active), "alive again"); ok("rematch starts with everyone alive and a clean board"); clean(a, b); await close(a, b);
  },

  async lobby(ok) {
    const [a, b] = await Promise.all([player("Host", { w: 1280, h: 800 }), player("Guest", { w: 1280, h: 800 })]);
    await a.click(".create"); const code = await until(() => a.g((g) => g.state?.code), "invite code"); const m = matchOf(code);
    await until(() => a.g((g) => g.lobby.active && g.lobby.count === 1), "host standing in the 3D lobby");
    const hostMark = await until(() => a.g((g) => { const m = g.lobby.marks[0], p = m && g.view.project(m.x, 1.6, m.z); return p && p.x > 40 && p.x < 1240 && p.y > 20 && p.y < 520 ? p : null; }), "host soldier is on screen above the panel");
    await sleep(400); await a.shot("lobby-host");
    check(await a.page.$eval(".matchset", (e) => e.querySelector("[data-t='180']") && !e.querySelector("[data-m]")), "host sees editable settings");
    await a.shot("lobby-settings");
    await a.click("[data-t='180']"); await until(() => m.settings.timeLimit === 180, "time limit");
    if (await b.page.isVisible(".joinb")) await b.click(".joinb"); await b.page.fill(".code", code); await b.page.press(".code", "Enter"); await until(() => b.g((g) => g.me), "guest joined");
    await until(() => b.g((g) => g.state?.timeLimit === 180), "guest sees chosen settings");
    check(await b.page.$eval(".matchset", (e) => /3:00/.test(e.textContent) && !e.querySelector("[data-t]")), "guest sees settings read-only");
    await until(() => b.g((g) => g.lobby.active && g.lobby.count === 2), "guest sees both soldiers in the 3D lobby");
    const guestSees = await until(() => b.g((g) => { const rows = g.lobby.marks.map((m) => ({ name: m.name, p: g.view.project(m.x, 1.6, m.z) })); return rows.length === 2 && rows.every((m) => m.p && m.p.x > 40 && m.p.x < 1240 && m.p.y > 20 && m.p.y < 520) ? rows : null; }), "guest sees both soldiers on screen");
    check(await b.page.$eval(".labels", (e) => /Host/.test(e.textContent) && /Guest/.test(e.textContent)), "name labels in the lobby");
    await sleep(400); await b.shot("lobby-guest"); ok(`private lobby ${code}: host chose 3 minutes; guest joined by code and saw the host in the 3D lobby`);
    await goLive(a, [a, b], m); check(m.settings.timeLimit === 180 && m.phaseEnd - m.tickNo <= 180 * 60, "live match uses the chosen time", m.settings);
    const ia = await idOf(a), ib = await idOf(b);
    // On the road: a few metres apart with a clear view, each client must see the other.
    place(m, ia, ...A); place(m, ib, ...B);
    for (const [p, id, at] of [[a, ib, B], [b, ia, A]]) await until(async () => { const s = await seen(p, id); return s && Math.hypot(s.x - at[0], s.z - at[1]) < 0.4; }, `${p.name} sees the other on the road`, 8000);
    await a.page.bringToFront(); await a.enter(); await a.aim(B[0], 1.5, B[1]); await b.page.bringToFront(); await b.enter(); await b.aim(A[0], 1.5, A[1]); await sleep(400);
    for (const [p, id] of [[a, ib], [b, ia]]) {
      const s = await seen(p, id); check(s, `${p.name} has the other player in snapshot`);
      const drawn = await p.g((g, id) => { const actor = g.view.actors.get(id); return !!(actor && actor.soldier.root.visible); }, id);
      check(drawn, `${p.name} draws the other character`);
    }
    ok("both clients draw the other character");
    clean(a, b); await close(a, b);
  },

  async reports(ok) {
    const a = await player("Rae", { w: 1100, h: 700 }), log = [], real = console.error; console.error = (...x) => { log.push(x.join(" ")); };
    try {
      await a.click(".bug"); check(await a.page.isDisabled(".send"), "nothing to send yet"); await a.page.fill("textarea", "The door is stuck"); await a.shot("report"); await a.click(".report .back"); await a.click(".create"); await until(() => a.g((g) => g.me), "joined");
      await a.click(".bug"); check(await a.page.inputValue("textarea") === "The door is stuck", "the draft is kept"); await a.page.focus("textarea"); await a.page.keyboard.press("End"); await a.page.keyboard.type(" m WASD"); check(!(await a.g((g) => g.input.map)), "typing does not open the map");
      await a.click(".send"); await a.page.waitForSelector("text=Thank you"); const l = await until(() => log.find((x) => x.includes("[bug report]")), "report in the log"); check(/The door is stuck m WASD \| from Rae \| waiting/.test(l), "what the report says", l); await a.click(".report .back"); await a.page.waitForSelector(".resume"); ok("a typed report reaches the server with the name and the state of the match, and typing moves nobody");
      await a.page.evaluate(() => { for (let i = 0; i < 3; i++) setTimeout(() => { throw new Error("made up by the test"); }); }); await until(() => log.some((x) => x.includes("made up by the test")), "browser error in the log"); await sleep(500);
      check(log.filter((x) => x.includes("[browser error]")).length === 1, "a repeated error is told once", log); ok("an error in the browser reaches the server's log, once");
    } finally { console.error = real; }
  },
  async practice(ok) {
    const a = await player("Pia", { w: 1100, h: 800 }); await a.click(".practice"); const code = await until(() => a.g((g) => g.me && g.state?.code), "practice room"), m = matchOf(code), me = () => m.players.get(1);
    check(!(await a.page.isVisible(".btn.go:not(.resume)")), "nothing to start"); check(await a.page.$eval(".resume", (e) => e.getBoundingClientRect().bottom <= innerHeight), "Resume is in view without scrolling"); await a.shot("practice");
    await a.click("[data-give=weapon][data-i='1']"); await until(() => a.g((g) => g.row?.weapon === 1), "weapon in hand"); await a.click("[data-give=target]"); const t = await until(() => [...m.players.values()].find((p) => p.bot), "target");
    await a.enter(); await a.shot("practice-target"); await a.aim(t.sim.x, t.sim.y + 1.2, t.sim.z); await a.shoot(300); await until(() => t.health < 100 || !t.alive, "target hit"); ok("practice: a chosen weapon and a target, hit within seconds");
    await a.page.evaluate(() => document.exitPointerLock()); await a.click("[data-give=streak][data-i='5']"); await until(() => me().sim.ride > 0, "in the car"); ok("practice: a car on request");
  },
  async matchmaking(ok) {
    const ps = await Promise.all(["Cy", "Dot", "Eli"].map((n) => player(n))); for (const p of ps) { await p.click(".play"); await until(() => p.g((g) => g.state?.code && g.me), `${p.name} matched`); }
    const codes = await Promise.all(ps.map((p) => p.g((g) => g.state.code))); check(new Set(codes).size === 1, "public matchmaking put everyone together", codes); const m = matchOf(codes[0]); ok("Play finds the same public match for three browsers");
    m.phaseEnd = Math.min(m.phaseEnd, m.tickNo + 30); await until(() => m.phase === "live", "public match starts by itself", 20000); alone(m); m.zone.start = m.tickNo + 1e7; for (const p of ps) await p.enter(); const [a, b, c] = ps, ids = await Promise.all(ps.map(idOf)), [me, one, two] = ids.map((id) => m.players.get(id));
    place(m, ids[0], ...A); place(m, ids[1], ...B); place(m, ids[2], ...FAR); await sleep(800); await finish(a, one, B); await until(() => !one.alive, "first down", 3000); check(m.phase === "live" && one.place === 3, "goes on with two left, third place", one.place); await sleep(3500); check(!one.alive, "nobody comes back in a live match"); ok("one down: third place, no respawn, the match goes on");
    place(m, ids[0], ...A); place(m, ids[2], ...B); await sleep(700); await finish(a, two, B); await until(() => m.phase === "ended", "the last kill ends it", 3000); check(me.place === 1 && me.kills === 2, "winner's place and kills");
    await until(() => b.g((g) => g.killcam.playing), "the one who was watching gets the killcam", 6000); await b.page.keyboard.press("Space"); await b.page.waitForSelector(".again", { timeout: 4000 }); check(/Cy wins/.test(await b.page.textContent(".end h2")), "winner"); ok("the match ends with one left; everyone sees the killcam and can skip it");
    await b.click(".quit"); await b.page.waitForSelector(".play"); await until(() => m.players.size === 2, "left the room"); ok("return to menu frees the seat"); clean(a, b, c); await close(a, b, c);
  },

  async bots(ok) { // An earlier public match may still hold its seats for 20 s
    const count = (m) => [...m.players.values()].filter((p) => p.bot).length, menu = (p) => p.page.textContent(".live");
    const [a, b] = await Promise.all([player("Lou", { w: 1280, h: 720 }), player("Mia", { w: 1280, h: 720 })]); await until(async () => /No public match/.test(await menu(b)), "menu says nothing is running", 40000);
    await a.click(".play"); await until(() => a.g((g) => g.state?.code && g.me), "Lou matched"); const m = matchOf(await a.g((g) => g.state.code)), ia = await idOf(a); await until(async () => /1 person and 0 bots in 1 public match/.test(await menu(b)) && /bots join at the start/.test(await menu(b)), "menu counts the wait", 9000);
    await until(() => m.phaseEnd, "the wait has a clock"); m.phaseEnd = m.tickNo + 30; await until(() => m.phase === "countdown", "starts for one person"); m.phaseEnd = m.tickNo + 120; await until(() => m.phase === "live", "live", 9000); check(m.players.size === PUBLIC_SIZE && count(m) === PUBLIC_SIZE - 1, "filled up", m.players.size); ok(`one person alone gets a match of ${PUBLIC_SIZE}`);
    await until(async () => (await menu(b)).includes(`1 person, ${PUBLIC_SIZE - 1} bots`), "menu counts the bots", 9000); await b.shot("menu-count"); ok("the start menu shows how many people and bots are in the match");
    await a.enter(); m.players.get(ia).protectedUntil = Infinity; await a.page.keyboard.down("Tab"); await until(() => a.page.isVisible(".board table"), "scoreboard", 4000); const list = await a.g(() => { const e = document.querySelector(".board"), r = e.getBoundingClientRect(); return { tags: e.querySelectorAll(".bot").length, rows: e.querySelectorAll("tr").length - 1, mix: e.querySelector(".mix").textContent, fits: r.bottom <= innerHeight, you: e.querySelector(".me .bot") === null }; });
    check(list.tags === list.rows - 1 && list.you && list.fits && list.mix.startsWith(`1 person and ${PUBLIC_SIZE - 1} bots`), "every bot is marked and the list fits", list); await a.shot("bots-scoreboard"); await a.page.keyboard.up("Tab"); ok("every bot is marked in the player list");
    await until(async () => /\(bot\)/.test(await a.page.textContent(".feed")), "kill feed marks bots", 60000); await a.shot("bots-feed"); ok("bots fight each other, and the kill feed marks them");
    const joins = async () => { await b.click(".play"); await until(() => b.g((g) => g.state?.code && g.me), "Mia matched"); return b.g((g) => g.state.code); }, mine = await a.g((g) => g.state.code);
    check((await joins()) !== mine, "a new match, not the running one"); check((await b.g((g) => g.state.phase)) === "waiting" && count(m) === PUBLIC_SIZE - 1, "waits for the next start"); ok("somebody who comes mid-match gets a new match"); await b.click(".quit"); await b.page.waitForSelector(".play");
    m.phaseEnd = m.tickNo + 5; await until(() => m.phase === "ended", "over", 5000); await a.page.waitForSelector(".again", { timeout: 25000 }); await a.shot("bots-end"); await a.click(".again"); await until(() => m.phase === "countdown", "one vote is enough for one person", 4000); check(count(m) === PUBLIC_SIZE - 1, "filled up again"); ok("one person's vote starts a rematch with bots");
    m.phaseEnd = m.tickNo + 600; check((await joins()) === mine, "joins the countdown"); check(m.players.size === PUBLIC_SIZE && count(m) === PUBLIC_SIZE - 2, "took a bot's place", count(m)); ok("somebody joining a full match takes the place of a bot");
    clean(a, b); const code = await a.g((g) => g.state.code); await close(a, b); await until(() => !open(code), "room closed", 40000); ok("the match closes once both have left");
  },

  async plane(ok) { // Walk about in the plane in first person, see the others, go down the ramp, land where the ring says
    const a = await player("Ida", { w: 1280, h: 720 }); await a.click(".play"); const code = await until(() => a.g((g) => g.me && g.state?.code), "public match"), m = matchOf(code), id = await idOf(a); m.phaseEnd = Math.min(m.phaseEnd, m.tickNo + 30); await until(() => m.phase === "live", "live", 20000);
    const p = m.players.get(id), look = (yaw, pitch) => a.g((g, v) => { g.input.yaw = v[0]; g.input.pitch = v[1]; }, [yaw, pitch]), course = m.flight.courses[m.flight.seats.findIndex((l) => l.includes(id))], back = course.yaw + Math.PI; await until(() => a.g((g) => g.drop.inside), "inside the plane"); await a.enter();
    await sleep(700); await a.shot("plane-ramp"); const seen = await a.g((g) => [...g.view.actors.values()].filter((v) => v.soldier.root.visible).length); check(seen >= 5, "the others are aboard", seen); ok(`${seen} others stand in my plane`);
    await look(back + Math.PI, 0); await sleep(250); await a.shot("plane-front"); await look(back + Math.PI / 2, -0.25); await sleep(250); await a.shot("plane-window"); await look(back, -0.12);
    const fore = p.sim.fz; await a.page.keyboard.down("KeyW"); await until(() => p.sim.mode === 5 || p.sim.fz < -8, "on the ramp", 9000); await a.shot("plane-edge"); check(fore - p.sim.fz > 3 || p.sim.mode === 5, "walked", fore); await until(() => p.sim.mode === 5, "off the ramp", 4000); ok("walks down the ramp and off");
    await a.page.keyboard.up("KeyW"); await sleep(500); await look(back + Math.PI, -1.35); await sleep(900); await a.shot("plane-dive"); const ring = await a.g((g) => ({ on: g.view.target.mesh.visible, x: g.view.target.mesh.position.x, z: g.view.target.mesh.position.z })); check(ring.on, "ring shown", ring);
    await until(() => p.sim.mode < 4, "down", 15000); check(Math.hypot(p.sim.x - ring.x, p.sim.z - ring.z) < 9, "lands by the ring", { ring, x: p.sim.x, z: p.sim.z }); check(!(await a.g((g) => g.view.target.mesh.visible)), "ring gone"); ok("lands where the ring was"); clean(a); await close(a);
  },
  async drive(ok) { // Take a vehicle off the map, turbo, hop, honk, run a bot over, crash
    const a = await player("Vic", { w: 1280, h: 720 }); await a.click(".play"); const code = await until(() => a.g((g) => g.me && g.state?.code), "public match"), m = matchOf(code), id = await idOf(a); m.phaseEnd = Math.min(m.phaseEnd, m.tickNo + 30); await until(() => m.phase === "live", "live", 20000); m.zone.start = m.tickNo + 1e7; await a.enter();
    const me = m.players.get(id).sim, foe = [...m.players.values()].find((p) => p.bot).id; for (const p of [...m.players.values()]) if (p.bot && p.id !== foe && m.left > 6) m.leave(p.id); m.players.get(id).protectedUntil = Infinity;
    const lot = m.streaks.parked, n = lot.length; check(n >= 10 && await a.g((g) => [...g.streaks.lot].length) === n, "the browser knows every parked vehicle", n); ok(`${n} vehicles stand on the map`);
    const car = lot.find((v) => v.kind === RIDE.car), side = [Math.cos(car.yaw) * 2.2, -Math.sin(car.yaw) * 2.2]; place(m, id, car.x + side[0], car.z + side[1], car.y + 0.05); m.players.get(id).protectedUntil = Infinity; await sleep(700); await a.g((g, y) => { g.input.yaw = y + 1.2; g.input.pitch = -0.15; }, car.yaw); await sleep(300); await a.shot("drive-parked");
    await a.page.keyboard.press("KeyE", { delay: 80 }); await until(() => me.ride === RIDE.car, "in the car", 3000); ok("E takes a parked car");
    const [fx, fz] = await a.g((g, c) => { let best = [0, 0], far = -1; const at = [...g.streaks.lot, c]; for (const p of g.predict.phys?.map?.spawns ?? g.phys.map.spawns) for (let i = 0; i < 16; i++) { const y = i * Math.PI / 8, d = g.phys.rayDistance(p.x, p.y + 0.7, p.z, -Math.sin(y), 0, -Math.cos(y), 150), v = d < 0 ? 150 : d; if (v > far && at.every((o) => Math.hypot(o.x - p.x, o.z - p.z) > 6)) { far = v; best = [p.x, p.z, y, p.y, v]; } } window.__road = best; return best; }, { x: car.x, z: car.z });
    const [, , yaw, y, room] = await a.g(() => window.__road); const start = () => { Object.assign(me, { x: fx, y: y + 0.05, z: fz, vx: 0, vy: 0, vz: 0, rideYaw: yaw, wheel: 0, grounded: 1, tac: 4 }); }; start(); await sleep(400); await a.g((g, y) => { g.input.yaw = y + 0.35; g.input.pitch = -0.12; }, yaw);
    let top = 0; await a.page.keyboard.down("KeyW"); await a.page.keyboard.down("Shift"); for (let i = 0; i < 12 && Math.hypot(me.x - fx, me.z - fz) < room * 0.55; i++) { await sleep(90); top = Math.max(top, Math.hypot(me.vx, me.vz)); if (i === 8) await a.shot("drive-turbo"); } check(top > 20, "fast", { top, room }); ok(`turbo reaches ${top.toFixed(0)} m/s on ${room.toFixed(0)} m of road`);
    await a.page.keyboard.down("Space"); let high = 0; const y0 = me.y; for (let i = 0; i < 8; i++) { await sleep(50); high = Math.max(high, me.y - y0); if (i === 4) await a.shot("drive-hop"); } check(high > 0.3, "hops", high); ok(`Space hops ${high.toFixed(1)} m`);
    await a.page.keyboard.down("KeyD"); await sleep(350); await a.shot("drive-slide"); for (const k of ["KeyD", "Space", "Shift"]) await a.page.keyboard.up(k); let crash = 0; for (let i = 0; i < 40; i++) { const v = Math.hypot(me.vx, me.vz); await sleep(60); if (me.vy > 1.2 && v > 6) crash++; } await a.page.keyboard.up("KeyW");
    start(); const f = [-Math.sin(yaw), -Math.cos(yaw)]; place(m, foe, fx + f[0] * room * 0.4, fz + f[1] * room * 0.4, y + 0.05); await sleep(300); await a.g((g, y) => { g.input.yaw = y; g.input.pitch = -0.1; }, yaw); await a.page.keyboard.down("KeyW"); await a.page.keyboard.down("KeyC");
    await until(() => { if (m.players.get(foe).alive) place(m, foe, fx + f[0] * room * 0.4, fz + f[1] * room * 0.4, y + 0.05); return !m.players.get(foe).alive; }, "ran over", 8000); await until(() => a.g((g) => g.view.corpses.some((c) => c.fly)), "the body flies", 1500); await sleep(200); await a.shot("drive-fling"); check(m.players.get(id).flags(m.tickNo) & FL.horn, "honking"); ok("runs a bot over with the horn on, and the body flies");
    await a.page.keyboard.up("KeyC"); await a.page.keyboard.up("KeyW"); await sleep(2500); check(dist(await own(a), me) < 0.1, "browser agrees after the drive", dist(await own(a), me)); await a.page.keyboard.down("Tab"); await a.page.keyboard.press("KeyM"); await sleep(400); await a.shot("drive-map"); await a.page.keyboard.up("Tab"); const { fixes } = await own(a); check(fixes < 25, "browser and server agree while driving", fixes); ok(`${fixes} corrections`); clean(a); await close(a);
  },
  async season(ok) { // A public match brings stars, the menu shows them, and a reward can be put on
    const a = await player("Una"), stars = () => a.g((g) => g.season.profile?.stars ?? -1); await a.page.waitForSelector(".btn.season:not([hidden])"); check(await stars() === 0, "starts with nothing"); ok("the menu shows the season");
    await a.click(".play"); const code = await until(() => a.g((g) => g.me && g.state?.code), "public match"), m = matchOf(code), id = await idOf(a); m.phaseEnd = Math.min(m.phaseEnd, m.tickNo + 30); await until(() => m.phase === "live", "live", 20000); m.zone.start = m.tickNo + 1e7; await a.enter();
    m.players.get(id).tally.ran = 500; alone(m); if (m.phase === "live") m.phaseEnd = m.tickNo + 1; await until(() => m.phase === "ended", "over"); await a.page.waitForSelector(".stars:not([hidden])", { timeout: 25000 }); await a.shot("stars");
    const text = await a.page.textContent(".stars"); check(/Victory/.test(text) && /Unlocked: Pink splat/.test(text), "end screen lists the stars", text); ok(`end screen: ${text.slice(0, 90)}`);
    await a.click(".quit"); await a.click(".btn.season"); await a.click('[data-slot="crater"][data-i="1"]'); await until(() => a.g((g) => g.season.profile.look.crater === 1), "worn"); check(await a.page.locator('[data-slot="skin"][data-i="2"]').isDisabled(), "gold stays locked"); ok("a reward can be put on, a locked one cannot");
    await a.boot(""); await a.page.waitForSelector(".btn.season:not([hidden])"); check(await a.g((g) => g.season.profile.look.crater === 1 && g.season.profile.wins === 1), "kept after a reload"); check(!a.errors.length, "no errors", a.errors); ok("progress is still there after a reload");
    await close(a);
  },

  async standings(ok) {
    const a = await player("Ivy", { w: 1280, h: 720 }); await a.click(".play"); await until(() => a.g((g) => g.state?.code && g.me), "matched"); const m = matchOf(await a.g((g) => g.state.code)), id = await idOf(a);
    m.phaseEnd = m.tickNo + 1; await until(() => m.phase === "live", "live", 20000); m.zone.start = m.tickNo + 1e7; await a.enter(); const bots = [...m.players.values()].filter((p) => p.bot), me = m.players.get(id), fell = (from, to) => { to.protectedUntil = 0; m.harm(from, to, 104, 999); };
    for (let i = 0; i < 9; i++) fell(bots[i % 3], bots[10 + i]); fell(bots[4], me); await until(() => a.g((g) => !g.alive), "dead"); await a.g((g) => { g.killcam.stop(); g.input.unlock(); }); await until(async () => /You:/.test(await a.page.textContent(".ranking .teams")), "standings with my place", 5000);
    const look = () => a.page.evaluate(() => { const q = (s) => document.querySelector(`.ranking ${s}`), box = q(".standing"); return { text: q(".teams").innerText.replace(/\s+/g, " "), rows: box.querySelectorAll("li").length, scrolls: box.scrollHeight > box.clientHeight, wide: document.querySelector(".ranking").scrollWidth <= innerWidth, resume: q(".resume").getBoundingClientRect().bottom <= innerHeight }; });
    const s = await look(); check(s.rows === PUBLIC_SIZE && s.text.includes(`${m.left} left`) && new RegExp(`You: ${me.place}(st|nd|rd|th) place`).test(s.text) && s.text.includes("Still open") && s.text.includes("3 kills") && s.scrolls && s.wide && s.resume, "standings", s); await a.shot("standings"); ok(`out in place ${me.place}: Escape lists all ${s.rows} players and leaves Resume in view`);
    await a.g(() => { document.querySelector(".standing").scrollTop = 300; }); fell(bots[4], bots[25]); await until(async () => (await look()).text.includes(`${m.left} left`), "list follows the match"); check(await a.g(() => document.querySelector(".standing").scrollTop) === 300, "scroll position kept"); ok("the list follows the match and stays where it was scrolled");
    for (const [w, h] of [[375, 667], [667, 375], [480, 270]]) { await a.page.setViewportSize({ width: w, height: h }); await sleep(200); const r = await look(); check(r.wide, `fits ${w}x${h}`, r); await a.shot(`standings-${w}x${h}`); await a.g(() => document.querySelector(".ranking .resume").scrollIntoView({ block: "center" })); check((await look()).resume, `Resume can be reached at ${w}x${h}`); } ok("fits phones and small windows");
    await a.page.setViewportSize({ width: 1280, height: 720 }); for (const p of [...m.players.values()].filter((q) => q.alive).slice(2)) fell(bots[0].alive ? bots[0] : bots[4], p); await until(async () => (await a.page.$$(".podium .taken")).length === 1, "third place settled"); await a.shot("standings-podium"); ok("the podium fills as places are settled"); clean(a);
  },

  async replay(ok) {
    const [a, b, c] = await Promise.all([player("Ana"), player("Ben", { w: 1280, h: 720 }), player("Cy", { touch: true, w: 740, h: 360 })]), { m } = await privateMatch(a, [b, c]), away = bystander(m), ia = await idOf(a), ib = await idOf(b), ic = await idOf(c), film = (p = b) => p.g((g) => g.replaying && document.querySelector(".film")?.textContent);
    await a.click(".btn.go:not(.resume)"); await until(() => m.phase === "live", "live"); m.zone.start = m.tickNo + 1e7; for (const p of [a, b]) await p.enter(); await c.page.tap(".resume"); await until(() => c.g((g) => g.input.captured && g.alive), "Cy plays by touch"); away(); place(m, ic, ...ASIDE_TOO).protectedUntil = Infinity;
    const die = async (weapon, gap = 6, from = FIELD, id = ib, p = b) => { if (!m.players.get(id).alive) revive(m, id); const spot = [from[0], from[1] - gap], ben = place(m, id, ...spot); arm(m, ia, weapon); place(m, ia, ...from); await until(() => p.g((g) => g.alive && g.predict.active), "victim is up"); await until(() => a.g((g, w) => g.predict.cur.weapon === w && g.view.vm.weapon === w, weapon), "weapon in hand", 3000); await sleep(700); ben.health = 1; if (weapon === WP.sniper) { await a.page.mouse.down({ button: "right" }); await sleep(800); } for (let i = 0; i < 12 && ben.alive; i++) { await a.aim(spot[0], 1.35, spot[1]); await a.shoot(); await sleep(450); } await a.page.mouse.up({ button: "right" }); check(!ben.alive && m.phase === "live", "the victim is down and the match goes on", { weapon, phase: m.phase }); };
    const gone = (what) => until(async () => !(await b.g((g) => g.killcam.playing || document.querySelector(".film"))), what, 9000), at = async (t) => until(() => b.g((g, t) => !g.killcam.playing || g.killcam.seconds >= t, t), `film at ${t}`, 20000);
    for (const [weapon, gap, from] of [[WP.rifle, 30], [WP.pistol, 20, A], [WP.bow, 14], [WP.knife, 1.6], [WP.launcher, 12], [WP.shotgun, 6], [WP.sniper, 40]]) {
      const name = WEAPONS[weapon].id; await die(weapon, gap, from); const text = await until(film, `film of the ${name}`, 5000); check(/Ana eliminated you/.test(text) && text.includes(WEAPONS[weapon].name) && /Space to skip/.test(text), "caption", text);
      for (const t of [1.2, 2.3, 3.1, 4.1, 5.4]) { await at(t); await b.shot(`replay-${name}-${t}`); } check(!(await a.g((g) => g.killcam.playing)), "no film for the living killer"); await gone(`the ${name} film ends`); check(await b.g((g) => !g.alive && !g.ended && g.view.corpses.length === 0), "back to watching"); ok(`${name}: "${text}"`);
    }
    await b.shot("replay-after"); check(await until(() => b.g((g) => g.watching), "watching", 4000), "watches the killer afterwards"); ok("afterwards the dead watch on, and the killer never had a film");
    await die(WP.rifle); await b.page.keyboard.down("Space"); await until(film, "film with Space held", 5000); await sleep(900); check(await film(), "a held key does not skip"); await b.page.keyboard.up("Space"); await sleep(200); await b.page.keyboard.press("Space"); await gone("skipped"); ok("Space skips it, but not while still held from the fight");
    await die(WP.rifle); await until(film, "film before Escape", 5000); await b.g((g) => g.input.unlock()); await b.page.waitForSelector(".ranking", { timeout: 4000 }); check(!(await film()), "film gone"); await b.shot("replay-escape"); ok("Escape goes straight to the standings"); await b.enter();
    await die(WP.rifle, 6, FIELD, ic, c); const text = await until(() => film(c), "film on a phone", 5000); check(/Tap to skip/.test(text), "touch hint", text); await sleep(900); await c.shot("replay-phone"); check(!(await c.page.isVisible('#touch [data-b]')), "buttons are out of the way"); await c.page.touchscreen.tap(370, 180); await until(async () => !(await film(c)), "a tap skips", 3000); ok("on a phone a tap skips it");
    await die(WP.rifle); await until(film, "film before the end", 5000); m.phaseEnd = m.tickNo + 1; await until(() => m.phase === "ended", "over", 5000); await until(() => b.g((g) => g.ended && !g.replaying), "own film stops", 3000); await until(async () => /(Winning|Best) kill/.test(await b.page.textContent("#hud")), "the film of the match", 8000); await b.page.waitForSelector(".again", { timeout: 20000 }); ok("the end of the match takes over from it"); clean(a, b, c); await close(a, b, c);
  },

  async weapons(ok) {
    const [a, b] = await Promise.all([player("Fay"), player("Gus")]), { m } = await privateMatch(a, [b]), away = bystander(m); await goLive(a, [a, b], m); away(); const ia = await idOf(a), ib = await idOf(b), me = m.players.get(ia), foe = m.players.get(ib);
    const ready = async (w) => { arm(m, ia, w); if (!foe.alive) { revive(m, ib); await until(() => b.g((g) => g.alive && g.predict.active), "victim back", 3000); } place(m, ia, ...A); place(m, ib, ...B); await until(() => a.g((g, w) => g.predict.cur.weapon === w && g.view.vm.weapon === w, w), "weapon in hand", 3000); await sleep(500); };
    for (const [w, g] of WEAPONS.entries()) {
      if (w === WP.knife) { await ready(w); place(m, ia, ...A); place(m, ib, A[0], A[1] - 1.6); foe.health = 1; await sleep(400); await a.aim(A[0], 1.25, A[1] - 1.6); for (let i = 0; i < 6 && foe.alive; i++) { await a.shoot(); await sleep(450); } check(!foe.alive, "Knife kills"); ok("Knife hits and kills"); continue; }
      await ready(w); foe.health = 1; if (w === WP.sniper) { await a.page.mouse.down({ button: "right" }); await until(() => a.g((g) => g.predict.cur.ads === 1), "scoped", 3000); await sleep(200); check(await a.page.isVisible("#scope"), "scope shown"); } await a.aim(B[0], 1.25, B[1]);
      for (let i = 0; i < 6 && foe.alive; i++) { await a.shoot(w === WP.minigun ? 700 : 40); await sleep(500); await a.aim(B[0], 1.25, B[1]); } await a.page.mouse.up({ button: "right" }); check(!foe.alive, `${g.name} kills`); await until(() => b.g((g) => !g.alive), "victim's browser agrees", 3000);
      await until(async () => (await b.page.textContent(".dead")).includes(g.name), "death screen names the weapon", 2000); ok(`${g.name} hits and kills`);
    }
    // Five tomahawks out, five back. ready() refills the hand, so first clear the one thrown above
    for (const x of m.axes.splice(0)) m.sink.send(null, "axe", { id: x.id, by: 0 }); await ready(WP.tomahawk); place(m, ia, WALL[0][0], WALL[0][1] + 3); place(m, ib, ...FAR); await sleep(400); await a.aim(WALL[0][0], 1.2, 100); for (let i = 0; i < 12 && me.sim.ammo; i++) { await a.shoot(); await sleep(420); } await until(() => m.axes.length === 5, "five lying about", 3000); await until(() => b.g((g) => g.view.loose.rest.size === 5), "the other browser draws them", 3000); await until(() => a.g((g) => g.view.loose.air.length === 0), "no ghosts left flying", 4000); await a.shot("axes");
    const x = m.axes[0]; Object.assign(me.sim, { reload: 0 }); place(m, ia, x.x, x.z + 0.7); me.sim.ammo = 0; await a.page.keyboard.down("KeyE"); await until(() => m.axes.length === 0, "all picked up", 4000); await a.page.keyboard.up("KeyE"); check(me.sim.ammo === 5, "all five back in hand", me.sim.ammo); await until(() => a.g((g) => g.predict.cur.ammo === 5 && g.view.loose.rest.size === 0), "browser agrees", 3000); ok("five tomahawks thrown, seen by both, and collected again");
    // Heavy Rounds: off the wall, both browsers draw the bounce
    await ready(WP.rifle); me.sim.hasMega = 1; place(m, ia, ...WALL[0]); place(m, ib, ...WALL[1]); await sleep(500); await a.page.keyboard.press("KeyZ", { delay: 60 }); await until(() => me.sim.megaT > 0, "Heavy Rounds on", 2000); foe.health = 100; const wall = await a.g((g) => { const c = g.view.camera.position; return c.z - g.phys.rayDistance(c.x, c.y, c.z, 0, 0, -1, 20); }); for (let i = 0; i < 6 && foe.health === 100; i++) { await a.aim((WALL[0][0] + WALL[1][0]) / 2, 1.4, wall); await a.shoot(); await sleep(150); } await until(() => foe.health < 100, "ricochet hits", 2000); ok(`Heavy Rounds hit round the corner off a wall for ${100 - foe.health}`); clean(a, b); await close(a, b);
  },

  async hidden(ok) {
    const [a, b] = await Promise.all([player("Nia"), player("Oz")]), { m } = await privateMatch(a, [b]), away = bystander(m); await goLive(a, [a, b], m); away(); const ia = await idOf(a), ib = await idOf(b), foe = m.players.get(ib);
    const knows = () => a.g((g, id) => g.remote.tracks.has(id), ib), walk = async () => { for (let i = 0; i < 6; i++) { await b.hold([i % 2 ? "KeyS" : "KeyW"], 250); place(m, ib, ...spot); } };
    const [me, spot] = HIDDEN;
    place(m, ia, ...A); place(m, ib, ...B); await until(knows, "in view: known", 3000); place(m, ia, ...me); place(m, ib, ...spot); await until(async () => !(await knows()), "behind walls: gone from the page", 5000); await sleep(1000); check(!(await knows()), "stays gone"); ok(`somebody ${Math.hypot(spot[0] - me[0], spot[1] - me[1])} m away behind walls is not in the browser at all`);
    await a.g((g) => { g.heard = 0; const f = g.footstep.bind(g); g.footstep = (p, v, r, d) => { if (r !== null) g.heard++; f(p, v, r, d); }; }); await walk(); check(!(await knows()), "still unknown while walking", { x: foe.sim.x, z: foe.sim.z, loud: foe.loudUntil - m.tickNo }); check((await a.g((g) => g.heard)) > 0, "steps heard"); ok("their footsteps are still heard");
    arm(m, ib, WP.rifle); await b.shoot(); await until(knows, "a shot gives them away", 2000); await until(() => a.g((g) => [...g.contacts()].length > 0), "marked on the map", 1500); ok("firing marks them on the map, as before"); foe.loudUntil = -1; place(m, ia, ...A); place(m, ib, ...B); await until(knows, "back in view", 2000); clean(a, b); await close(a, b);
  },

  async powers(ok) {
    const [a, b] = await Promise.all([player("Vic"), player("Wyn")]), { m } = await privateMatch(a, [b]), away = bystander(m); await goLive(a, [a, b], m); away(); const ia = await idOf(a), ib = await idOf(b), me = m.players.get(ia), foe = m.players.get(ib);
    const reset = async () => { Object.assign(me.sim, { hasPounce: 1, hasFlash: 1, hasMega: 1, hasShield: 1, pounceCd: 0 }); place(m, ia, ...START); place(m, ib, ...FAR); await sleep(500); await arrived(a, m, ia); await a.aim(START[0], 1.64, NORTH); }, press = (k) => a.page.keyboard.press(k, { delay: 60 });
    await reset(); let top = 0, f0 = (await own(a)).fixes; const d0 = me.dropped; await a.page.keyboard.down("KeyW"); await press("KeyF"); await until(() => { top = Math.max(top, me.sim.y); return top > 3 && me.sim.grounded; }, "leaps and lands", 6000); await a.page.keyboard.up("KeyW"); await sleep(300); const o = await own(a); check(dist(o, me.sim) < 0.02, "browser agrees after the leap", dist(o, me.sim)); ok(`Pounce: ${top.toFixed(1)} m up, ${(START[1] - me.sim.z).toFixed(0)} m along, ${o.fixes - f0} corrections, ${me.dropped - d0} late inputs dropped`);
    await until(async () => (await a.page.$$(".power:not([hidden])")).length === 3, "a used power leaves the screen", 2000); check(await a.g((g) => g.ui.map.canvas.width > 50), "minimap drawn");
    await reset(); let v = 0; await a.page.keyboard.down("KeyW"); await press("KeyX"); await until(() => { v = Math.max(v, Math.hypot(me.sim.vx, me.sim.vz)); return v > 11; }, "adrenaline speed", 2000); await a.page.keyboard.up("KeyW"); await until(() => me.sim.flashT === 0, "over after nine seconds", 11000); ok(`Adrenaline: ${v.toFixed(0)} m/s for nine seconds`);
    await reset(); await press("KeyG"); await until(() => me.sim.shieldT > 0 && me.health === 175, "shield", 3000); await until(() => b.g((g, [id, k]) => (g.remote.tracks.get(id)?.out.flags & k) !== 0, [ia, FL.shield]), "the other browser sees a shield", 3000); await b.shot("shield"); await until(() => me.sim.shieldT === 0, "runs out", 24000); await sleep(100); check(me.health <= 100, "extra health gone", me.health); ok("Shield: 175 health, seen by the other player, runs out");
    // Things lying around
    revive(m, ib); await until(() => b.g((g) => g.alive), "back up", 3000);
    const pick = async (k) => { const i = MAP.items.findIndex((q) => q.kind === k), q = MAP.items[i]; await sleep(200); place(m, ia, q.x + 0.3, q.z, q.y); if (k === "med") me.health = 30; await sleep(250); await a.page.keyboard.down("KeyE"); await until(() => m.gone().includes(i), `${k} taken`, 3000); await a.page.keyboard.up("KeyE"); await until(() => b.g((g, i) => g.view.loose.taken(i), i), "gone for everyone", 2000); return i; };
    await pick("med"); check(me.health > 60, "healed", me.health); await pick("armor"); check(me.health > 100, "armoured", me.health); ok("field kit and armour plate can be picked up and vanish for everyone");
    me.sim.hasMega = 0; place(m, ia, ...START); m.crates.clear(); m.crates.drop(2, { x: START[0], y: 0, z: START[1] - 1.2 }, 60); await until(() => b.g((g) => [...g.view.crates.list()].length === 1), "the other browser knows of the crate", 3000); await sleep(400); await a.shot("crate"); await a.page.keyboard.down("KeyE"); await until(() => me.sim.hasMega === 1, "crate opened", 3000); await a.page.keyboard.up("KeyE"); await until(() => b.g((g) => [...g.view.crates.list()].length === 0), "gone for everyone", 2000); ok("a crate from the sky is on both radars, opens with E and is gone for everyone"); clean(a, b); await close(a, b);
  },

  async loot(ok) {
    const [a, b] = await Promise.all([player("Lou"), player("Moe")]), { m } = await privateMatch(a, [b]), away = bystander(m); await goLive(a, [a, b], m); away(); const ia = await idOf(a), ib = await idOf(b), me = m.players.get(ia), foe = m.players.get(ib);
    const lying = (p) => p.g((g) => [...g.view.loose.drops()].filter((d) => d.fallen).map((d) => d.weapon));
    arm(m, ib, WP.sniper); place(m, ia, ...A); place(m, ib, ...B); await sleep(700); await finish(a, foe, B); for (const p of [a, b]) await until(async () => (await lying(p)).includes(WP.sniper), `${p.name} sees the gun`, 3000); await sleep(400); await a.shot("fallen-gun"); ok("a gun lies where its owner died, for everyone");
    const gun = m.drops.find((d) => d.fallen); place(m, ia, gun.x, gun.z + 0.5); await until(() => a.g((g) => /Pick up Bolt-Action Sniper/.test(g.useHint())), "the prompt offers it", 3000); await a.page.keyboard.press("KeyE", { delay: 80 }); await until(() => me.sim.weapon === WP.sniper, "taken", 3000);
    await until(async () => !(await lying(b)).length, "gone for everyone", 3000); ok("E takes it, and it is gone for everyone"); clean(a, b);
  },

  async streaks(ok) {
    const [a, b] = await Promise.all([player("Rae"), player("Sol")]), { m } = await privateMatch(a, [b]), away = bystander(m); await goLive(a, [a, b], m); away(); const ia = await idOf(a), ib = await idOf(b), me = m.players.get(ia), foe = m.players.get(ib);
    // A real kill earns the first one, and B calls it in
    place(m, ia, ...A); place(m, ib, ...B); await sleep(700); await finish(a, foe, B); await until(() => a.g((g, uav) => g.streaks.list[0] === uav, ST.uav), "UAV earned", 3000); await a.page.keyboard.press("KeyB", { delay: 60 }); await until(() => me.sim.uavT > 0 && !me.earned.length, "UAV up", 2000); await until(() => a.g((g) => g.predict.cur.uavT > 0), "browser agrees", 2000); ok("one kill earns a UAV, and B calls it in");
    const hand = (n) => { me.earned = [n]; m.sink.send(ia, "earned", { list: [n], streak: 0 }); };
    const give = async (n) => { if (!foe.alive) { revive(m, ib); await until(() => b.g((g) => g.alive && g.predict.active), "back up", 3000); } place(m, ia, ...A); place(m, ib, ...FAR); hand(n); await sleep(500); await arrived(a, m, ia); await a.aim(A[0], 1.4, NORTH); await a.page.keyboard.press("KeyB", { delay: 60 }); };
    await give(ST.double); await until(() => me.sim.doubleT > 0, "Double Punch", 2000); ok("Double Punch switched on");
    await give(ST.juggernaut); await until(() => me.health === 200 && me.sim.juggT > 170, "juggernaut", 2000); await until(() => a.g((g) => Math.abs(g.health - 200) < 1.01), "HUD shows 200", 3000); ok("Juggernaut: 200 health for three minutes");
    for (const [n, kind, name, top] of [[ST.atv, RIDE.atv, "ATV", 9], [ST.car, RIDE.car, "Car", 11]]) {
      await give(n); await until(() => me.sim.ride === kind, `${name} delivered`, 2000); await until(() => b.g((g, [id, k]) => (g.remote.tracks.get(id)?.out.flags & k) !== 0, [ia, kind === RIDE.atv ? FL.atv : FL.car]), "the other browser sees it", 3000); const f0 = (await own(a)).fixes; let v = 0; await a.page.keyboard.down("KeyW"); await until(() => (v = Math.max(v, Math.hypot(me.sim.vx, me.sim.vz))) > top, `${name} gets going`, 4000); await a.page.keyboard.up("KeyW"); await a.hold(["KeyS"], 900); await sleep(1200);
      check(dist(await own(a), me.sim) < 0.05, "browser agrees after the drive", dist(await own(a), me.sim)); await a.page.keyboard.press("KeyE", { delay: 80 }); await until(() => me.sim.ride === 0 && m.streaks.parked.some((q) => q.kind === kind), "gets out and leaves it parked", 3000); ok(`${name}: ${v.toFixed(0)} m/s, ${(await own(a)).fixes - f0} corrections, parked for anyone`);
    }
    await give(ST.dog); await until(() => m.streaks.dogs.length === 1, "dog released", 2000); place(m, ia, ...A); place(m, ib, ...B); foe.health = 30; await until(() => !foe.alive, "dog gets them", 12000); check(/set a dog on/.test(await a.page.textContent(".feed")), "feed says so"); ok("Attack Dog hunts down the nearest enemy");
    m.streaks.dogs = []; revive(m, ib); await until(() => b.g((g) => g.alive && g.predict.active), "back up", 3000); place(m, ia, ...START); place(m, ib, ...A); foe.health = 100; await sleep(400); await a.aim(A[0], 0.2, A[1]); hand(ST.lightning); await sleep(200); await a.page.keyboard.press("KeyB", { delay: 60 }); await until(() => !foe.alive, "struck", 5000); await a.shot("bolt"); await until(async () => /struck down/.test(await a.page.textContent(".feed")), "feed says so", 2000); ok("Lightning Strike hits where you look"); clean(a, b); await close(a, b);
  },

  async royale(ok) {
    const [a, b, c] = await Promise.all(["Xan", "Yul", "Zoe"].map((n) => player(n, { w: 320, h: 180 }))), { m } = await privateMatch(a, [b, c]); for (const p of [a, b, c]) await until(() => p.g((g) => g.lobby.count === 3), "everyone in the lobby", 60000); ok("three players share the lobby");
    await goLive(a, [a, b, c], m, { fallout: true }); const [ia, ib, ic] = await Promise.all([a, b, c].map(idOf)), z = m.zone, first = z.blasts.reduce((p, q) => (p.at < q.at ? p : q)); check((await a.g((g) => g.zone.blasts.length)) === z.blasts.length, "same warheads in the browser");
    const jump = async (t) => { z.start = m.tickNo - Math.round(t * 60); for (const p of [a, b, c]) await p.g((g, s) => { g.zone.start = s; }, z.start); };
    place(m, ia, ...A); place(m, ib, ...B); place(m, ic, z.x, z.z); await jump(first.at - 9.6); await until(() => a.g(() => /Warhead inbound/.test(document.querySelector(".alert").textContent)), "warning", 4000); place(m, ic, first.x, first.z); await jump(first.at + 2.5); const zoe = m.players.get(ic); await until(() => zoe.health < 100, "fallout burns", 4000); await until(() => c.page.isVisible(".fall"), "told to move", 3000); await until(() => c.g((g) => g.view.blasts.all.some((q) => q.dome.visible && q.cloud.visible)), "cloud drawn", 3000); await c.shot("fallout"); check(zoneMargin(z, 2.5 + first.at, first.x, first.z) < 0, "inside"); await until(() => !zoe.alive, "fallout kills", 30000); check(zoe.place === 3, "third"); await until(async () => /3rd place/.test(await c.page.textContent(".dead")), "told their place", 3000); ok("a warhead is announced, explodes, and its fallout kills; no respawn, third place");
    await until(() => c.g((g) => g.watchingOthers && /Watching/.test(document.querySelector(".watching").textContent)), "watching the others", 8000); ok("the dead watch the living");
    place(m, ia, ...A); place(m, ib, ...B); m.players.get(ib).health = 1; await sleep(900); await a.aim(B[0], 1.3, B[1]); for (let i = 0; i < 10 && m.phase === "live"; i++) { await a.shoot(); await sleep(220); await a.aim(B[0], 1.3, B[1]); } await until(() => m.phase === "ended", "last one standing", 8000); check(m.players.get(ia).place === 1 && m.players.get(ib).place === 2, "places"); await a.page.waitForSelector(".again", { timeout: 25000 }); check(/Xan wins/.test(await a.page.textContent(".end h2")), "winner named", await a.page.textContent(".end h2")); ok("last one standing wins, with places on the board"); clean(a, b, c); await close(a, b, c);
  },

  async voice(ok) {
    const o = { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"], permissions: ["microphone"], w: 900, h: 600 }, [a, b] = await Promise.all([player("Abe", o), player("Bea", o)]), { m } = await privateMatch(a, [b]), ia = await idOf(a), ib = await idOf(b);
    check((await a.g((g) => g.voice.on)) === false, "off until asked for"); for (const p of [a, b]) await p.click("[data-v=open]"); await until(() => m.players.get(ia).voice && m.players.get(ib).voice, "both have voice on", 8000); for (const p of [a, b]) await until(() => p.g((g) => g.voice.links === 1), `${p.name} linked`, 15000);
    const gain = (p, id) => p.g((g, id) => g.voice.peers.get(id)?.gain?.gain.value ?? -1, id), level = (p, id) => p.g((g, id) => g.voice.peers.get(id)?.level ?? 0, id); let heard = 0; await until(async () => (heard = Math.max(heard, await level(a, ib))) > 0.005, "real sound arrives", 10000); check((await gain(a, ib)) > 0.9, "full volume in the lobby", await gain(a, ib)); await until(() => a.g((g, id) => g.voice.speaking(id, performance.now()), ib), "speaking light", 5000); ok(`lobby: two browsers hear each other directly (level ${heard.toFixed(3)})`);
    await goLive(a, [a, b], m); place(m, ia, ...A); place(m, ib, ...B); await until(async () => (await gain(a, ib)) > 0.6, "near: loud", 5000); const near = await gain(a, ib); place(m, ib, ...FAR); await until(async () => (await gain(a, ib)) < 0.01, "33 m away: silent", 5000); place(m, ib, ...B); await until(async () => (await gain(a, ib)) > 0.6, "back in range", 5000); ok(`match: ${near.toFixed(2)} at 6 m, silent at 33 m, back again when near`);
    await a.g((g, id) => { g.voice.muted.add(id); }, ib); await until(async () => (await gain(a, ib)) < 0.01, "muted", 3000); await a.g((g, id) => { g.voice.muted.delete(id); }, ib); await a.g((g) => g.input.unlock()); await a.page.waitForSelector("[data-v=off]"); await a.click("[data-v=off]"); await until(() => !m.players.get(ia).voice, "switched off", 3000); await until(() => b.g((g) => g.voice.links === 0), "link closed", 5000); ok("muting works, and switching voice off closes the link"); clean(a, b); await close(a, b);
  },

  async rooms(ok) {
    const [a, b, c, d] = await Promise.all(["Hal", "Ivy", "Jo", "Kit"].map((n) => player(n))), one = await privateMatch(a, [b]), two = await privateMatch(c, [d]); check(one.code !== two.code, "codes differ");
    await goLive(a, [a, b], one.m); await goLive(c, [c, d], two.m); const ids = await Promise.all([a, b, c, d].map((p) => idOf(p))); place(one.m, ids[0], ...A); place(one.m, ids[1], ...FAR); place(two.m, ids[2], ...B); place(two.m, ids[3], ...FAR); await sleep(700); await arrived(a, one.m, ids[0]);
    check((await a.g((g) => g.remote.tracks.size)) <= 1, "only sees own room"); await a.aim(B[0], 1.6, B[1]); for (let i = 0; i < 3; i++) await a.shoot(); await until(() => one.m.players.get(ids[0]).sim.ammo < WEAPONS[WP.pistol].magazine, "shots reach the server", 3000); await sleep(300); check(two.m.players.get(ids[2]).health === 100, "shots stay in their room", two.m.players.get(ids[2]).health); ok("two matches run at once and cannot see or shoot each other");
    // Reload the tab: same seat, same kills
    one.m.players.get(ids[1]).kills = 7; await b.page.reload(); await until(() => b.g((g) => g?.me), "seat resumed after reload", 40000); check((await idOf(b)) === ids[1] && one.m.players.get(ids[1]).kills === 7, "same seat"); await b.enter(); await until(() => b.g((g) => g.alive && g.predict.active), "playing again"); const p0 = { ...one.m.players.get(ids[1]).sim }; await b.hold(["KeyS"], 500); await b.hold(["KeyW"], 900); await sleep(200); check(dist(p0, one.m.players.get(ids[1]).sim) > 0.4, "can move after reload"); ok("reloading the page takes the same seat back");
    // Drop the socket under a player
    await a.g((g) => g.net.room.connection.close(4010)); await until(() => !one.m.players.get(ids[0])?.connected, "server notices", 5000); await until(() => one.m.players.get(ids[0])?.connected, "reconnects by itself", 15000); await until(() => a.g((g) => g.alive && g.predict.active), "playing again"); ok("a dropped connection is restored automatically");
    // Kill a browser outright
    await d.close(); const t0 = Date.now(); await until(() => !two.m.players.has(ids[3]), "seat freed", 40000); check(one.m.phase === "live" && one.m.players.size === 2, "the other match is untouched"); await until(() => two.m.phase === "ended", "abandoned match ends", 12000); ok(`a vanished player is removed after ${Math.round((Date.now() - t0) / 1000)} s and the match ends cleanly`);
    await c.page.waitForSelector(".quit", { timeout: 15000 }); await c.click(".quit"); await c.click(".joinb"); await c.page.fill(".code", "ZZZZZZ"); await c.page.press(".code", "Enter"); await until(async () => /No match/.test(await c.page.textContent(".error")), "wrong code message"); ok("a wrong code is explained"); clean(b); await close(a, b, c);
  },

  async terrain(ok) {
    const [a, b] = await Promise.all([player("Lee"), player("Max")]), { m } = await privateMatch(a, [b]); const id = await idOf(a), me = m.players.get(id); await a.enter(); await b.enter();
    m.players.get(await idOf(b)).sim.uavT = 120; // Told where everybody is, also without a clear view of the roof
    const l = MAP.ladders[1], x = (l.x0 + l.x1) / 2 + l.nx * 0.9, z = (l.z0 + l.z1) / 2 + l.nz * 0.9; place(m, id, x, z, l.y0); await sleep(500); await a.aim(x - l.nx * 5, 2, z - l.nz * 5); await a.page.keyboard.down("KeyW"); await until(() => me.sim.y > l.y1 - 0.1, "climbs the ladder", 8000); await a.page.keyboard.up("KeyW"); await sleep(400);
    const o = await own(a); check(me.sim.y > l.y1 - 0.2, "stays on the roof", me.sim.y); check(Math.abs(o.y - me.sim.y) < 0.02, "browser agrees", { browser: o, server: [me.sim.x, me.sim.y, me.sim.z, me.sim.mode, me.sim.vy] }); await until(async () => { const s = await seen(b, id); return s && Math.abs(s.y - me.sim.y) < 0.2; }, "other browser sees the climb", 3000); await a.shot("tower"); ok(`ladder climbed to ${me.sim.y.toFixed(1)} m, seen by the other player`);
    place(m, id, SANDBAGS[0], SANDBAGS[1] - 2.4); await sleep(400); await a.aim(SANDBAGS[0], 1.4, SANDBAGS[1] + 20); await a.page.keyboard.down("KeyW"); await a.page.keyboard.down("Space"); await until(() => me.sim.mode === 2 || me.sim.y > 0.9, "vaults sandbags", 4000); await until(() => me.sim.z > SANDBAGS[1] + 0.8, "gets across", 4000); await a.page.keyboard.up("Space"); await a.page.keyboard.up("KeyW"); ok("sandbags vaulted"); clean(a, b); await close(a, b);
  },

  async feel(ok) {
    const a = await player("Pip", { w: 240, h: 135 }), b = await player("Quin", { w: 160, h: 90 }), { m } = await privateMatch(a, [b]), away = bystander(m); await goLive(a, [a, b], m); away(); const ia = await idOf(a), ib = await idOf(b);
    // Input: time from the browser's own event timestamp to the simulation having acted on it
    const late = [], frame = []; for (let i = 0; i < 25; i++) { m.players.get(ia).sim.ammo = 12; const n = m.players.get(ia).sim.shots; await a.page.mouse.down(); await sleep(35 + Math.random() * 30); await a.page.mouse.up(); await sleep(90); const d = await a.g((g) => g.debug()); late.push(d.answered); frame.push(1000 / d.fps); void n; }
    late.sort((x, y) => x - y); frame.sort((x, y) => x - y); check(late[12] <= frame[12] + 2, "a press is answered within one frame", { press: late[12], frame: frame[12] }); ok(`press to shot: median ${late[12].toFixed(1)} ms, worst ${late.at(-1).toFixed(1)} ms, at ${frame[12].toFixed(1)} ms per frame`);
    await a.page.setViewportSize({ width: 960, height: 540 });
    // Sound: every generated buffer is finite, audible and unclipped
    await until(() => a.g((g) => g.audio.bufs.size >= 45 && g.audio.recorded.size === 36), "sounds generated and recordings loaded"); const snd = await a.g((g) => [...g.audio.bufs].flatMap(([n, l]) => l.map((x) => { const d = x.getChannelData(0); let p = 0, s = 0, bad = 0, clip = 0; for (const v of d) { if (!Number.isFinite(v)) bad++; const q = Math.abs(v); if (q > p) p = q; if (q > 1.001) clip++; s += v * v; } return { n, p, rms: Math.sqrt(s / d.length), bad, clip }; })));
    const wrong = snd.filter((s) => s.bad || s.p < 0.03 || s.clip); if (process.env.SOUND) console.log(snd.map((s) => `${s.n} ${s.p.toFixed(2)}`).join(", ")); check(!wrong.length, "sounds", wrong); ok(`${snd.length} sounds, recordings included, none silent, broken or clipped`);
    // Rewards: three quick kills
    for (let k = 1; k <= 3; k++) { place(m, ia, ...A); const v = m.players.get(ib); if (!v.alive) revive(m, ib); place(m, ib, ...B); v.health = 20; await sleep(450); await finish(a, v, B); await until(() => a.g((g, k) => g.rewards.kills === k, k), `kill ${k} rewarded`, 3000); }
    await sleep(350); await a.shot("reward"); const txt = await a.page.textContent("#hud .medals"); check(/Triple kill/.test(txt) && /On a run/.test(txt), "medals", txt); check(/^\+\d+/.test(await a.page.textContent(".elim")), "points shown"); ok(`three quick kills: ${await a.page.$$eval(".medals div", (l) => l.map((e) => e.textContent).join(", "))}`);
    m.leave(99); m.players.get(ib).health = 1; m.phaseEnd = m.tickNo + 1; await a.page.waitForSelector(".again", { timeout: 20000 }); await sleep(3600); await a.shot("earned"); const c = await a.g((g) => ({ ...g.rewards.career, stored: JSON.parse(localStorage.getItem("winkit.career")) })); check(c.kills === 3 && c.wins === 1 && c.stored.xp === c.xp && c.xp >= 700, "career saved", c); check(await a.page.isVisible(".earned.xp"), "XP shown"); ok(`match banked ${c.xp} XP and survives a reload`); await a.click(".quit"); check(/Level \d/.test(await a.page.textContent(".career")), "menu level"); await sleep(300); await a.shot("menu"); clean(a); await close(a, b);
  },

  async presets(ok) {
    for (const preset of ["low", "medium", "high"]) { const a = await player("Nia", { preset, w: 640, h: 360 }); await a.click(".create"); await until(() => a.g((g) => g.me), "joined"); await a.enter(); await sleep(1500); const d = await a.g((g) => g.debug()); check(d.preset === preset && d.draws > 20 && d.tris > 5000, "world drawn", d); clean(a); await a.shot(`preset-${preset}`); ok(`${preset}: ${d.draws} draws, ${Math.round(d.tris / 1000)}k triangles, no shader or script errors`); await a.close(); }
    const t = await player("Ola", { touch: true, w: 780, h: 360 }); await t.page.tap(".create"); const code = await until(() => t.g((g) => g.me && g.state?.code), "joined"); await t.page.tap(".resume"); await until(() => t.g((g) => g.input.touching), "touch controls on"); const s = matchOf(code).players.get(await idOf(t)).sim, p0 = { ...s }; const cdp = await t.page.context().newCDPSession(t.page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 120, y: 240, id: 1 }] }); await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 160, y: 200, id: 1 }] }); await sleep(900); await t.shot("touch"); await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); await sleep(200); check(dist(p0, s) > 1, "touch stick moves the player", dist(p0, s)); clean(t); ok("touch stick moves the player on the server"); await t.close();
  },
};

const pick = process.argv.slice(2), names = pick.length ? pick : Object.keys(scenarios), srv = await server(), t0 = Date.now(), failed = [];
const queue = [...names];
await Promise.all(Array.from({ length: Math.min(Number(process.env.E2E_PARALLEL) || 2, names.length) }, async () => { for (let n; (n = queue.shift()); ) try { await tidily(() => scenarios[n]((t) => pass(n, t))); } catch (e) { failed.push(n); console.log(`FAIL  [${n}] ${e.stack.split("\n").slice(0, 4).join("\n")}`); } }));
console.log(`${done.length} checks passed, ${failed.length} scenarios failed${failed.length ? `: ${failed}` : ""} in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
void srv; process.exit(failed.length ? 1 : 0);
