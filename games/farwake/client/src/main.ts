import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { makeWorld } from "../../shared/src/world.ts";
import { Game } from "./game.ts";
import type { Link } from "./net.ts";
import { files } from "./render/files.ts";
import { PRESETS, View } from "./render/view.ts";
import { Workers } from "./render/workers.ts";
import { isTouch, settings } from "./settings.ts";
import "./style.css";
import { $, el, esc, ICON, WORD } from "./ui/dom.ts";
import { Screens } from "./ui/screens.ts";

const ui = $("#ui"), canvas = $<HTMLCanvasElement>("#view"), env = import.meta.env as { BASE_URL: string; VITE_FARWAKE_SERVER?: string }; files.base = env.BASE_URL; let game: Game | null = null, work: Workers | null = null;
/** Back to the front door, or wherever the lobby says it lives. */
const leave = (): void => { game?.dispose(); work?.stop(); game = null; location.href = new URL(env.BASE_URL.replace(/farwake\/$/, ""), location.origin).href; };
function trouble(title: string, text: string, acts: [string, () => void][] = []): HTMLElement { const e = el(`<section class="screen solid trouble" role="alertdialog" aria-label="${esc(title)}" style="z-index:5">${WORD}<h2>${esc(title)}</h2><p>${esc(text)}</p><div class="row"></div></section>`), r = $(".row", e); for (const [t, f] of [...acts, ["Back to Winkit", leave] as [string, () => void]]) { const b = el(`<button class="btn">${t === "Back to Winkit" ? ICON.out : ""} ${t}</button>`); b.addEventListener("click", f); r.append(b); } r.firstElementChild?.classList.add("go"); return e; }
function wait(): { step: (f: number, t: string) => void; done: () => void } { const e = el(`<section class="screen wait" style="background-image:linear-gradient(0deg,rgb(16 22 23/.8),rgb(16 22 23/.25)),url(${files.base}still.webp)" aria-label="Loading">${WORD}<p id="wt" role="status">Opening the valley</p><div class="bar"><i></i></div></section>`); ui.replaceChildren(e); return { step: (f, t) => { $<HTMLElement>(".bar i", e).style.width = `${Math.round(f * 100)}%`; $("#wt", e).textContent = t; }, done: () => e.remove() }; }
/** Starts at what the machine is likely to manage. Resolution follows the frame time from there. */
function guess(r: THREE.WebGLRenderer): "low" | "medium" | "high" { if (isTouch) return "low"; const g = r.getContext(), x = g.getExtension("WEBGL_debug_renderer_info"), n = String(x ? g.getParameter(x.UNMASKED_RENDERER_WEBGL) : ""); if (/swiftshader|llvmpipe|basic render/i.test(n)) return "low"; if (/apple m\d (pro|max|ultra)|rtx|radeon rx|apple m[3-9]/i.test(n)) return "high"; return "medium"; }

async function boot(): Promise<void> {
  const w = wait(); let r: THREE.WebGLRenderer; try { r = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, stencil: false, depth: false, powerPreference: "high-performance" }); } catch { ui.replaceChildren(trouble("This browser can't draw the valley", "Farwake needs WebGL 2. Turn on hardware acceleration in the browser's settings, or use a current Chrome, Edge, Firefox or Safari.", [["Try again", () => location.reload()]])); return; }
  canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); if (!game) return; game.pauseDrawing(true); ui.append(trouble("The graphics card let go", "It happens after sleep or a driver update. Your place in the world is safe.", [["Start again", () => location.reload()]])); }); const q = new URLSearchParams(location.search).get("quality") as keyof typeof PRESETS | null, quality = PRESETS[q && PRESETS[q] ? q : settings.quality === "auto" ? guess(r) : settings.quality];
  w.step(0.04, "Surveying the ground"); await new Promise((f) => setTimeout(f)); const world = makeWorld(), view = new View(r, world, quality), wk = (work = new Workers()); await view.load((x, z, s) => wk.tile(x, z, s), (f) => w.step(0.08 + f * 0.5, "Unpacking stone, steel and weather"));
  w.step(0.62, "Letting in the light"); await files.bytes("alder.sky").then((b) => view.grid.load(new Uint8Array(b))).catch(() => { view.grid.begin(2); }); const base = env.VITE_FARWAKE_SERVER || location.origin.replace(/^http/, "ws"), g = (game = new Game(view, world, base, $("#hud"), canvas)); g.resize(); addEventListener("resize", () => g.resize());
  w.step(0.7, "Assembling the weapon"); const gl = new GLTFLoader(); await g.armoury.load((b) => gl.parseAsync(b, files.base + "models/").then((m) => m.scene as unknown as THREE.Group)); g.hands.fit(g.me.fit); w.step(0.8, "Raising the ridges"); await view.ground.fill(-24, 24); w.step(1, "Ready");
  const s = new Screens(ui, g, wk, leave); s.apply(); if (isTouch) { const t = $("#touch"); g.input.touch(t); const see = (): void => { t.hidden = g.phase !== "play" || g.menuOpen; }; setInterval(see, 200); } setInterval(() => { if (g.phase === "play") { const b = g.body, l = s.walked.at(-1); if (!l || Math.hypot(l[0] - b.x, l[1] - b.z) > 6) s.walked.push([b.x, b.z]); if (s.walked.length > 4000) s.walked.shift(); } }, 1000);
  let over: HTMLElement | null = null; const live = $("#live"); g.onLink = (l: Link, why: string) => { over?.remove(); over = null; s.linkLine(); if (l === "on") { live.textContent = "Connected"; return; } if (l === "lost") { live.textContent = why; if (g.phase === "play" || s.now === "none") { over = trouble("Finding the way back", `${why} Trying again. Nothing you built is lost.`, [["Try now", () => g.net.retry()]]); ui.append(over); } } if (l === "refused") { over = trouble(/version|update/i.test(why) ? "There is a newer Farwake" : "Not this time", why, [[/version|update/i.test(why) ? "Load it" : "Try again", () => location.reload()]]); ui.append(over); } };
  const code = location.hash.slice(1).toUpperCase(); s.show("home"); w.done(); g.start(); g.net.join(settings.name, /^[A-Z0-9]{5}$/.test(code) ? code : undefined); document.addEventListener("visibilitychange", () => { g.sound.hush(document.hidden); if (document.hidden) g.input.clear(); }); addEventListener("pagehide", () => { g.net.send({ t: "leave" }); }); if (new URLSearchParams(location.search).has("probe")) (window as unknown as { farwake: unknown }).farwake = { game: g, screens: s, view, THREE };
}
boot().catch((e: unknown) => { console.error(e); ui.replaceChildren(trouble("Something didn't load", `${e instanceof Error ? e.message : "Unknown trouble"}. Check the connection and try once more.`, [["Try again", () => location.reload()]])); });
