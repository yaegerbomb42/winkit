import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";
import { matchMaker } from "@colyseus/core";
import { WEAPONS, viewDir } from "@winkit/shared";
import { ASIDE } from "./spots.ts";
const { chromium } = createRequire(import.meta.url)("playwright");
// A closed browser keeps its seat, and so its match, for a while. With the usual two private matches the next scenario would find the server busy.
process.env.PRIVATE_ROOMS ??= "8"; const { startServer } = await import("../../server/src/app.ts"); // Read when the server is loaded, so set first

export const PORT = Number(process.env.E2E_PORT ?? 2571), URL_ = `http://127.0.0.1:${PORT}/?debug`;
/** The real server, in this process so that tests can put people in known places. Browsers still talk to it over real sockets. */
export const server = (more = {}) => startServer({ ...more, port: PORT, staticDir: new URL("../../client/dist", import.meta.url).pathname, metrics: true });
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(fn, what, ms = 30000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error(`Timed out: ${what}`); await sleep(50); } }
export const open = (code) => !!matchMaker.getLocalRoomById(code);
export const matchOf = (code) => matchMaker.getLocalRoomById(code).match;

/** Puts someone at a spot on the server. Their browser finds out the way it finds out about anything: from a snapshot. */
export function place(m, id, x, z, y = 0) { const p = m.players.get(id), s = p.sim; Object.assign(s, { x, y, z, vx: 0, vy: 0, vz: 0, mode: 0, grounded: 1, leg: 0, legFloor: 0, ammo: WEAPONS[s.weapon].magazine, reload: 0, fireCd: 0 }); p.health = 100; p.protectedUntil = 0; p.clearHistory(); p.record(m.tickNo); return p; }

/** Waits until a browser stands, and looks from, where the server has its player. Aiming before that is aiming from the old place. */
export async function arrived(p, m, id) {
  const near = ({ x, z }) => p.g((g, [x, z]) => { const c = g.predict.cur, eye = g.view.camera.position; return Math.hypot(c.x - x, c.z - z) < 0.1 && Math.hypot(eye.x - x, eye.z - z) < 0.3; }, [x, z]);
  await until(() => near(m.players.get(id).sim), `${p.name} arrived`, 5000);
}

/** Hands someone a loaded weapon. Everyone starts with a pistol and finds the rest. */
export function arm(m, id, weapon) { const p = m.players.get(id); p.weapon = p.sim.weapon = weapon; Object.assign(p.sim, { ammo: WEAPONS[weapon].magazine, reload: 0, fireCd: 0, spin: 0 }); return p; }
/** Somebody far off whom nothing can hurt, so that a kill between the others does not end the match. Join before the start. */
export function bystander(m) { const p = m.join(99, "Zed"); return () => { place(m, 99, ...ASIDE); p.protectedUntil = Infinity; }; }
/** Back on their feet during a live match, which only a test may do. */
export function revive(m, id) { const p = m.players.get(id); p.place = 0; m.spawn(p); return p; }

/** Chrome sometimes goes away without telling Playwright, whose close() then never returns. */
const shut = (b) => Promise.race([b.close().catch(() => {}), sleep(5000)]);
const opened = new AsyncLocalStorage();
/** Runs a scenario and closes every browser it opened, also when it fails: leftovers would slow down everything after it. */
export function tidily(fn) { const mine = []; return opened.run(mine, async () => { try { await fn(); } finally { await Promise.all(mine.filter((b) => b.isConnected()).map(shut)); } }); }

let turn = Promise.resolve();
/** One at a time, for scenarios in a public match: two players who press Play at once are matched together, and each would move the other's vehicles and bots. */
export function inTurn(fn) {
  const mine = turn.then(async () => { try { await fn(); } finally { await closePublic(); } });
  turn = mine.catch(() => {}); return mine;
}
/** A match whose players have left keeps their seats for a while, and the next one must not land in it. */
async function closePublic() { const rooms = (await matchMaker.query({ name: "match" })).map((r) => matchMaker.getLocalRoomById(r.roomId)).filter((r) => r?.crew); await Promise.all(rooms.map((r) => r.disconnect())); }

/**
 * Captures the mouse inside the page only. The real thing makes an installed Chrome, also a hidden one, drag the pointer
 * of whoever sits at this computer to the middle of its window. Runs in the page before the game does.
 */
const pretendCapture = () => {
  let holder = null; const hold = (el) => { holder = el; document.dispatchEvent(new Event("pointerlockchange")); };
  Object.defineProperty(Document.prototype, "pointerLockElement", { configurable: true, get: () => holder });
  Element.prototype.requestPointerLock = async function () { hold(this); }; Document.prototype.exitPointerLock = () => hold(null);
};

/** One player in their own browser process, driven by a real mouse and keyboard. */
export async function player(name, { preset = "low", w = 480, h = 270, hash = "", adaptive = false, touch = false, extra = {}, args = [], permissions = [] } = {}) {
  // Our own --disable-features also replaces Playwright's list, with which a recent headless Chrome refuses to capture the mouse.
  // E2E_CHANNEL=chrome uses the Chrome that is installed instead of Playwright's own Chromium
  const browser = await chromium.launch({ channel: process.env.E2E_CHANNEL, args: ["--disable-features=WebRtcHideLocalIpsWithMdns", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", ...args] });
  opened.getStore()?.push(browser);
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch, permissions });
  await ctx.addInitScript(([s]) => { if (!localStorage.getItem("winkit.settings")) localStorage.setItem("winkit.settings", s); }, [JSON.stringify({ name, preset, adaptive, ...extra })]);
  await ctx.addInitScript(pretendCapture);
  const page = await ctx.newPage(), errors = [];
  page.on("pageerror", (e) => errors.push(String(e))); page.on("console", (m) => { if ((m.type() === "error" || m.type() === "warning") && !/GL Driver|GPU stall|KHR_parallel_shader_compile/.test(m.text())) errors.push(m.text()); });
  const p = {
    name, browser, page, errors, close: () => shut(browser),
    boot: async (at = hash) => { await page.goto(URL_ + at); await page.waitForSelector(".play", { timeout: 90000 }); },
    g: (fn, arg) => page.evaluate(`(${fn})(window.winkit, ${JSON.stringify(arg ?? null)})`),
    click: (sel) => page.click(sel, { timeout: 20000 }),
    /** Captures the mouse from the lobby, as a click on "Warm up" or "Resume" does. */
    enter: async () => { if (!(await p.g((g) => g.input.locked))) { await p.click(".resume"); await until(() => p.g((g) => g.input.locked), `${name} mouse capture`); } },
    /** Turns with mouse movement until the crosshair is on the point. */
    aim: async (x, y, z) => {
      for (let i = 0; i < 12; i++) {
        const d = await p.g((g, [x, y, z]) => { const c = g.view.camera.position, dx = x - c.x, dy = y - c.y, dz = z - c.z, w = Math.atan2(-dx, -dz) - g.input.yaw; return [Math.atan2(Math.sin(w), Math.cos(w)) / g.input.zoom, (Math.atan2(dy, Math.hypot(dx, dz)) - g.input.pitch) / g.input.zoom]; }, [x, y, z]);
        const px = -d[0] / 0.0021, py = -d[1] / 0.0021; if (Math.abs(px) < 1 && Math.abs(py) < 1) return;
        const k = Math.min(1, 400 / Math.max(Math.abs(px), Math.abs(py))); await page.evaluate(([movementX, movementY]) => document.dispatchEvent(new MouseEvent("mousemove", { movementX, movementY })), [Math.round(px * k), Math.round(py * k)]); await sleep(40);
      }
    },
    shoot: async (ms = 40) => { await page.mouse.down(); await sleep(ms); await page.mouse.up(); await sleep(60); },
    hold: async (keys, ms) => { for (const k of keys) await page.keyboard.down(k); await sleep(ms); for (const k of [...keys].reverse()) await page.keyboard.up(k); },
    shot: (file) => process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${file}.png` }) : null,
  };
  await p.boot(); return p;
}
/** Host makes a private match, everyone else joins with the code, host starts it. */
export async function privateMatch(host, guests) {
  await host.click(".create"); const code = await until(() => host.g((g) => g.state?.code), "invite code");
  for (const b of guests) { if (await b.page.isVisible(".joinb")) await b.click(".joinb"); await b.page.fill(".code", code); await b.page.press(".code", "Enter"); await until(() => b.g((g) => g.me), `${b.name} joined`); }
  await until(() => host.g((g, n) => [...g.state.players.values()].filter((p) => !p.bot).length === n, guests.length + 1), "everyone in the room"); return { code, m: matchOf(code) };
}
/** Starts the match. The warheads wait unless the test is about them. */
export async function goLive(host, all, m, { fallout = false } = {}) { await host.click(".btn.go:not(.resume)"); await until(() => m.phase === "live", "live"); if (!fallout) m.zone.start = m.tickNo + 1e7; for (const p of all) { await p.enter(); await until(() => p.g((g) => g.phase === "live" && g.alive && g.predict.active), `${p.name} live`); } }
export const idOf = (p) => p.g((g) => g.me);
export const look = (yaw, pitch = 0) => viewDir(yaw, pitch);
export function check(ok, what, detail = "") { if (!ok) throw new Error(`${what}${detail === "" ? "" : ` (${typeof detail === "string" ? detail : JSON.stringify(detail)})`}`); }
