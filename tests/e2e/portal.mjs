/*
 * The CrazyGames build as it runs there: in a frame on somebody else's page, from a folder, with their kit (a stand-in).
 *   npm run portal:test
 */
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { PORT, check, matchOf, player, server, sleep, until } from "./lib.mjs";

const HERE = PORT + 1, root = resolve(import.meta.dirname, "../.."), dir = join(root, "client/dist-portal-test"), TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".webp": "image/webp", ".woff2": "font/woff2" };
const SIZES = [[800, 450], [907, 510], [1216, 684], [1920, 1080]], LEAST_TEXT = 11;
const KIT = `window.calls=[];const c=(n)=>(...a)=>{window.calls.push([n,...a.filter((x)=>typeof x!=="function")]);};const kept={};
window.CrazyGames={SDK:{init:async()=>c("init")(),game:{settings:{disableChat:false,muteAudio:false},isInstantMultiplayer:false,inviteParams:JSON.parse(new URLSearchParams(location.search).get("invite")||"null"),gameplayStart:c("start"),gameplayStop:c("stop"),loadingStart:c("loading"),loadingStop:c("loaded"),happytime:c("happy"),updateRoom:c("room"),leftRoom:c("left"),inviteLink:(p)=>"https://portal.test/?code="+p.code,addSettingsChangeListener:(f)=>{window.setMute=(m)=>f({muteAudio:m});},addJoinRoomListener:c("listen")},user:{getUser:async()=>({username:"SingingCheeses.TLNUx"})},data:{getItem:(k)=>kept[k]??null,setItem:(k,v)=>{kept[k]=v;},removeItem:(k)=>{delete kept[k];}}}};`;
const ok = (t) => console.log(`  ok  [portal] ${t}`);

execFileSync("npm", ["run", "build", "-w", "client", "--", "--outDir", "dist-portal-test", "--emptyOutDir"], { cwd: root, stdio: "ignore", env: { ...process.env, VITE_PORTAL: "crazygames", BASE_PATH: "./", VITE_SERVER_URL: `http://127.0.0.1:${PORT}` } });
createServer((q, r) => {
  const u = new URL(q.url, "http://x"); if (!u.pathname.startsWith("/games/winkit/")) { r.setHeader("Content-Type", "text/html"); r.end(`<body style="margin:0"><iframe allow="autoplay; gamepad" style="border:0;width:100vw;height:100vh;display:block" src="http://localhost:${HERE}/games/winkit/index.html${u.search}"></iframe>`); return; }
  try { const f = join(dir, u.pathname.slice(14)); r.setHeader("Content-Type", TYPES[extname(f)] ?? "application/octet-stream"); r.end(readFileSync(f)); } catch { r.statusCode = 404; r.end(); }
}).listen(HERE); await server();
const visit = async (p, query = "") => { await p.page.route("https://sdk.crazygames.com/**", (r) => r.fulfill({ contentType: "text/javascript", body: KIT })); await p.page.goto(`http://127.0.0.1:${HERE}/${query}`); return until(() => p.page.frames().find((f) => f.url().includes("/games/winkit/")), "frame"); };
/** A frame of another site may still be moving when it is clicked, and Playwright then aims at where the button was. */
const press = async (f, sel, done) => { for (let i = 0; i < 4; i++) { await f.click(sel, { timeout: 8000 }).catch((e) => { if (process.env.SHOTS) console.log(e.message.slice(0, 900)); }); try { return await until(done, sel, 3000); } catch { if (process.env.SHOTS) console.log(`  click ${i + 1} on ${sel} landed on`, await f.evaluate(() => window.landed)); } } throw new Error(`Nothing happened after ${sel}`); };
const calls = (f, name) => f.evaluate((n) => window.calls.filter((c) => c[0] === n), name);

let code = 1; const a = await player("A", { w: 907, h: 510 }), b = await player("B", { w: 907, h: 510 });
try {
  const t0 = Date.now(), f = await visit(a, "?debug"); await f.waitForSelector(".play", { timeout: 60000 }); await until(async () => (await calls(f, "loaded")).length, "loading reported"); ok(`menu after ${((Date.now() - t0) / 1000).toFixed(1)} s, loading reported`);
  check(await f.evaluate(() => window.winkit.ui && document.querySelector(".field").hidden) !== false, "their name is used, no second one asked for");
  await f.evaluate(() => addEventListener("click", (e) => { (window.landed ??= []).push(e.target.className || e.target.tagName); }, true)); const room = await press(f, ".create", () => f.evaluate(() => window.winkit.me && window.winkit.state?.code)), m = matchOf(room), told = (await until(async () => { const c = await calls(f, "room"); return c.length && c; }, "room told"))[0][1];
  check(told.roomId === room && told.isJoinable && told.inviteParams.code === room, "room shared", told); check(!(await f.$(".vox")), "no voice chat"); check([...m.players.values()][0].name === "SingingCheeses.TLNUx", "their name in the match"); ok("friends can join the room, voice chat is not offered, the portal's name is shown");
  const g = await visit(b, `?debug&invite=${encodeURIComponent(JSON.stringify({ code: room }))}`); await until(() => [...m.players.values()].filter((q) => !q.bot).length === 2, "invited friend is in", 60000); ok("an invite leads straight into the same match");
  check((await calls(f, "start")).length === 0, "waiting is not playing"); await press(f, ".btn.go:not(.resume)", () => m.phase !== "waiting"); await until(() => m.phase === "live", "live", 30000); await press(f, ".resume", async () => (await calls(f, "start")).length === 1); ok("playing is reported once the match is on");
  await f.evaluate(() => window.setMute(true)); await sleep(300); check(await f.evaluate(() => window.winkit.audio.master.gain.value) < 0.01, "muted"); await f.evaluate(() => window.setMute(false)); await sleep(300); check(await f.evaluate(() => window.winkit.audio.master.gain.value) > 0.3, "heard again"); ok("the portal can mute the game");
  await f.evaluate(() => window.winkit.leave()); await until(async () => (await calls(f, "left")).length === 1 && (await calls(f, "stop")).length === 1, "leaving reported"); ok("leaving is reported"); void g;
  // Last, because Chrome sometimes sends clicks nowhere after its window size has been faked
  await f.waitForSelector(".play");
  for (const [w, h] of SIZES) {
    await a.page.setViewportSize({ width: w, height: h }); await sleep(250);
    const bad = await f.evaluate((least) => { const play = document.querySelector(".play").getBoundingClientRect(), small = [...document.querySelectorAll("#screens *")].filter((e) => e.childNodes.length && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && e.getClientRects().length && parseFloat(getComputedStyle(e).fontSize) < least).map((e) => e.textContent.slice(0, 20)); return { small, hidden: play.bottom > innerHeight || play.top < 0, wide: document.documentElement.scrollWidth > innerWidth }; }, LEAST_TEXT);
    check(!bad.small.length && !bad.hidden && !bad.wide, `menu at ${w}x${h}`, bad); if (process.env.SHOTS) await a.page.screenshot({ path: `${process.env.SHOTS}/portal-${w}.png` });
  }
  ok("the Play button is in view and all text readable at their four sizes");
  const loud = [...a.errors, ...b.errors]; check(!loud.length, "no errors in the console", loud); ok("no errors in the console"); code = 0;
} catch (e) { console.log(`FAIL  [portal] ${e.stack.split("\n").slice(0, 3).join("\n")}\n${JSON.stringify(a.errors).slice(0, 600)}`); console.log(await a.page.frames().at(-1).evaluate(() => document.querySelector(".error")?.textContent).catch(String)); if (process.env.SHOTS) await a.page.screenshot({ path: `${process.env.SHOTS}/portal-fail.png` }); }
await Promise.all([a.close(), b.close()]); process.exit(code);
