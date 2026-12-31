/*
 * Records the two shop videos from real play: 18 seconds, no sound, no mouse pointer.
 *   E2E_CHANNEL=chrome npx tsx scripts/promo-video.mjs [landscape|portrait]     writes to portal/ (needs ffmpeg)
 * RECUT=1 cuts the last recording again without filming.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { matchMaker } from "@colyseus/core";
import { ST, WP, packLook } from "@winkit/shared";
import { arm, idOf, matchOf, place, player, revive, server, sleep, until } from "../tests/e2e/lib.mjs";

const OUT = process.env.OUT ?? "portal", RAW = process.env.RAW ?? `${OUT}/raw`, FPS = 60, COVER_SECONDS = 0.5;
const SHAPES = { landscape: { w: 1920, h: 1080, cover: "cover-1920x1080.png" }, portrait: { w: 1080, h: 1620, cover: "cover-800x1200.png" } };
/** Firing ends the protection, so whoever is filmed also has to outlive any one hit. Still 100 in the lowest byte. */
const TOUGH = 100 + 256 * 100;
/** The street east towards the bridge. */
const ROAD = { z: 50, from: -88 }, CLEAR_SKY = 0;
const wanted = process.argv[2], shapes = Object.entries(SHAPES).filter(([k]) => !wanted || k === wanted);

/** Films the game's own picture, without the mouse pointer or the page around it. */
const start = (p) => p.g((g, fps) => { const c = g.view.renderer.domElement, r = new MediaRecorder(c.captureStream(fps), { mimeType: "video/webm;codecs=vp9", videoBitsPerSecond: 45e6 }), parts = []; r.ondataavailable = (e) => parts.push(e.data); window.film = { r, parts }; r.start(200); }, FPS);
const stop = async (p, file) => { const b64 = await p.page.evaluate(() => new Promise((done) => { const { r, parts } = window.film; r.onstop = () => { const f = new FileReader(); f.onload = () => done(String(f.result).split(",")[1]); f.readAsDataURL(new Blob(parts)); }; r.stop(); })); writeFileSync(file, Buffer.from(b64, "base64")); return file; };
/** Turns smoothly towards whoever is nearest to the middle of the picture, or towards a fixed point. */
const follow = (p, at = null) => p.g((g, at) => {
  cancelAnimationFrame(window.turning); const step = () => {
    window.turning = requestAnimationFrame(step); const c = g.view.camera.position; let best = null, least = 1e9;
    const aims = at ? [{ x: at[0], y: at[1], z: at[2] }] : [...g.remote.tracks.values()].filter((t) => t.shown && t.out && !(g.state.players.get(String(t.id))?.alive === false)).map((t) => ({ x: t.out.x, y: t.out.y + 1.25, z: t.out.z }));
    for (const q of aims) { const w = Math.atan2(-(q.x - c.x), -(q.z - c.z)) - g.input.yaw, yaw = Math.atan2(Math.sin(w), Math.cos(w)), d = Math.hypot(q.x - c.x, q.z - c.z), score = Math.abs(yaw) * 12 + d; if (score < least) { least = score; best = { yaw, pitch: Math.atan2(q.y - c.y, d) - g.input.pitch }; } }
    if (best) document.dispatchEvent(new MouseEvent("mousemove", { movementX: Math.round(-best.yaw * 0.16 / 0.0021), movementY: Math.round(-best.pitch * 0.16 / 0.0021) }));
  }; step();
}, at);
const bots = (m) => [...m.players.values()].filter((q) => q.bot);
/** Puts some of the bots on the road ahead, back on their feet. */
const line = (m, n, ahead, gap = 2.2) => bots(m).slice(0, n).forEach((q, i) => { if (!q.alive) revive(m, q.id); place(m, q.id, ROAD.from + ahead + Math.floor(i / 3) * gap, ROAD.z + ((i % 3) - 1) * 2.1); });
const away = (m) => bots(m).forEach((q, i) => { if (q.alive) place(m, q.id, -150 + (i % 5) * 3, -70 + Math.floor(i / 5) * 3); });

async function film(name, { w, h, cover }) {
  const p = await player("Rae", { preset: "high", w, h, args: ["--enable-gpu", "--use-angle=metal"], extra: { lens: false } }), clips = [];
  await p.click(".play"); const code = await until(() => p.g((g) => g.me && g.state?.code), "match"), room = matchMaker.getLocalRoomById(code), m = matchOf(code), id = await idOf(p), me = () => m.players.get(id);
  await until(() => m.phaseEnd, "clock"); m.phaseEnd = m.tickNo + 30; await until(() => m.phase === "countdown", "countdown"); bots(m).forEach((q, i) => { q.look = packLook({ skin: 1 + (i % 6), crater: i % 4, trail: i % 4, pose: 0 }); }); m.sky = CLEAR_SKY; room.sync();
  await until(() => m.phase === "live", "live", 20000); m.zone.start = m.tickNo + 1e7; await p.enter(); const guard = setInterval(() => { const q = me(); if (q?.alive) { q.health = TOUGH; q.protectedUntil = Infinity; } m.crates.next = Infinity; }, 30);
  const clip = async (what, act) => { 
    await start(p); const t = Date.now(); await act();
    if (!me()?.alive) throw new Error(`${name} ${what}: died while filming`);
    const s = (Date.now() - t) / 1000; clips.push({ file: await stop(p, `${RAW}/${name}-${what}.webm`), what, s }); console.log(name, what, s.toFixed(1));
  };
  await clip("drop", async () => { await sleep(2500); await p.page.keyboard.press("Space", { delay: 60 }); await sleep(900); await follow(p, [ROAD.from + 20, 1, ROAD.z]); await until(() => me().sim.y < 1.5 && me().sim.grounded, "down", 60000); await sleep(1300); });
  const ready = async (weapon) => { away(m); arm(m, id, weapon); place(m, id, ROAD.from, ROAD.z); await follow(p, [ROAD.from + 30, 1.5, ROAD.z]); await sleep(1500); };
  const earn = (what) => { me().earned = [what]; m.sink.send(id, "earned", { list: [what], streak: 0 }); };
  await ready(WP.minigun); line(m, 9, 9); await sleep(200); await follow(p); await clip("fight", async () => { await p.page.mouse.down(); for (const k of ["KeyD", "KeyA"]) await p.hold([k], 1900); await p.page.mouse.up(); });
  await ready(WP.launcher); line(m, 9, 10, 1.3); await follow(p, [ROAD.from + 11.3, 1.5, ROAD.z]); await sleep(150); await clip("rocket", async () => { await p.shoot(); await sleep(2300); });
  await ready(WP.shotgun); line(m, 6, 5, 2.5); await sleep(150); await follow(p); await clip("shotgun", async () => { for (let k = 0; k < 4; k++) { await p.shoot(); await sleep(750); } });
  await ready(WP.pistol); line(m, 6, 9, 1.4); earn(ST.lightning); await follow(p, [ROAD.from + 9.7, 0.2, ROAD.z]); await sleep(250); await clip("lightning", async () => { await p.page.keyboard.press("KeyB", { delay: 60 }); await sleep(2600); });
  await ready(WP.pistol); earn(ST.car); await sleep(300); await p.page.keyboard.press("KeyB", { delay: 60 }); await sleep(900); await follow(p, [60, 1.5, ROAD.z]); line(m, 9, 16, 9); await clip("car", async () => { await p.page.keyboard.down("KeyW"); await sleep(5500); await p.page.keyboard.up("KeyW"); });
  clearInterval(guard); console.log("errors", p.errors.slice(0, 3)); await p.close(); return { clips, w, h, cover };
}
/** What goes in, in this order: seconds from the start of a scene, or from its end when negative, and how long. */
const CUT = [["drop", -5.3, 4.3], ["fight", 0.1, 3.2], ["rocket", 0, 2], ["shotgun", 0, 1.9], ["lightning", 0, 2.2], ["car", 0.4, 3.4]];
function edit(name, { clips, w, h, cover }) {
  const fit = `fps=${FPS},scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,format=yuv420p`, inputs = ["-loop", "1", "-t", String(COVER_SECONDS), "-i", `${OUT}/${cover}`], parts = [`[0:v]${fit}[v0]`];
  CUT.forEach(([what, at, long], i) => { const c = clips.find((x) => x.what === what), from = at < 0 ? Math.max(0, c.s + at) : at; inputs.push("-i", c.file); parts.push(`[${i + 1}:v]trim=${from}:${from + long},setpts=PTS-STARTPTS,${fit}[v${i + 1}]`); });
  const all = Array.from({ length: CUT.length + 1 }, (_, i) => `[v${i}]`).join("");
  execFileSync("ffmpeg", ["-v", "error", "-y", ...inputs, "-filter_complex", `${parts.join(";")};${all}concat=n=${CUT.length + 1}:v=1:a=0[v]`, "-map", "[v]", "-an", "-c:v", "libx264", "-preset", "slow", "-crf", "20", "-maxrate", "12M", "-bufsize", "24M", "-movflags", "+faststart", `${OUT}/video-${name}.mp4`]);
}
mkdirSync(RAW, { recursive: true }); await server();
try { for (const [name, shape] of shapes) { const saved = `${RAW}/${name}.json`; if (!process.env.RECUT) writeFileSync(saved, JSON.stringify(await film(name, shape))); edit(name, JSON.parse(readFileSync(saved, "utf8"))); } }
catch (e) { console.log(String(e.stack).slice(0, 700)); } finally { process.exit(0); }
