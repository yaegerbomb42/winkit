import * as THREE from "three";
import { mulberry, type GameMap, type WorldPhysics } from "@winkit/shared";

/*
 * Signs, posters, maps and screens. Every picture is drawn once into one canvas, and every sign on the
 * map is one quad of a single mesh, so all of them together cost two draw calls (paint, and lit screens).
 */
type Art = [x: number, y: number, w: number, h: number, lit: boolean, draw: (c: CanvasRenderingContext2D, w: number, h: number) => void];
/** The sheet the pictures are drawn on. */
const SIZE = 1024, TALL = 2048, PAINT = "#e4dfcf", FONT = "Barlow, 'Arial Narrow', sans-serif";
const rnd = mulberry(5);
const plate = (bg: string, text: string, fg = PAINT) => (c: CanvasRenderingContext2D, w: number, h: number) => {
  c.fillStyle = bg; c.fillRect(0, 0, w, h); c.strokeStyle = fg; c.lineWidth = 4; c.strokeRect(8, 8, w - 16, h - 16); word(c, text, w / 2, h / 2 + 2, h * 0.56, w * 0.86, fg);
};
function word(c: CanvasRenderingContext2D, t: string, x: number, y: number, size: number, max: number, fill: string) { c.font = `800 ${size}px ${FONT}`; c.textAlign = "center"; c.textBaseline = "middle"; c.fillStyle = fill; c.fillText(t, x, y, max); }
/** Letters cut into a band of stone, tile or board, with a shadow along their upper edge. */
const carved = (bg: string, text: string, fg: string) => (c: CanvasRenderingContext2D, w: number, h: number): void => { c.fillStyle = bg; c.fillRect(0, 0, w, h); word(c, text, w / 2, h / 2 + 3.5, h * 0.66, w * 0.92, "rgba(255,255,255,.35)"); word(c, text, w / 2, h / 2 + 2, h * 0.66, w * 0.92, fg); };
/** Eats into paint so it looks sprayed on and weathered. */
function wear(c: CanvasRenderingContext2D, w: number, h: number, n: number) { c.globalCompositeOperation = "destination-out"; for (let i = 0; i < n; i++) { c.globalAlpha = 0.2 + rnd() * 0.7; c.beginPath(); c.ellipse(rnd() * w, rnd() * h, 0.6 + rnd() ** 3 * 9, 0.6 + rnd() ** 3 * 4, rnd() * 3, 0, 7); c.fill(); } c.globalAlpha = 1; c.globalCompositeOperation = "source-over"; }
function map(c: CanvasRenderingContext2D, w: number, h: number) {
  c.fillStyle = "#0b2226"; c.fillRect(0, 0, w, h); c.lineWidth = 1.5;
  for (let k = 0; k < 9; k++) { c.strokeStyle = `rgba(90,190,170,${0.15 + (k % 3 === 0 ? 0.25 : 0)})`; for (const [x, y, s] of [[0.28, 0.35, 1], [0.74, 0.66, 1.25]] as const) { c.beginPath(); for (let a = 0; a <= 6.3; a += 0.1) { const r = (14 + k * 15) * s * (1 + 0.16 * Math.sin(a * 3 + k * 0.4) + 0.08 * Math.sin(a * 5)); c.lineTo(w * x + Math.cos(a) * r, h * y + Math.sin(a) * r * 0.8); } c.stroke(); } }
  c.strokeStyle = "rgba(140,220,200,.18)"; for (let i = 1; i < 10; i++) { c.beginPath(); c.moveTo(w * i / 10, 0); c.lineTo(w * i / 10, h); c.moveTo(0, h * i / 10); c.lineTo(w, h * i / 10); c.stroke(); }
  c.fillStyle = "#e9b04a"; c.fillRect(w * 0.44, h * 0.42, w * 0.12, h * 0.16); c.strokeStyle = "#e9b04a"; for (const [x, y] of [[0.2, 0.3], [0.8, 0.7], [0.25, 0.75], [0.75, 0.25]] as const) c.strokeRect(w * x - 14, h * y - 9, 28, 18);
  c.strokeStyle = "#ff6a4a"; c.lineWidth = 3; c.setLineDash([9, 6]); c.beginPath(); c.moveTo(w * 0.06, h * 0.5); c.quadraticCurveTo(w * 0.25, h * 0.1, w * 0.44, h * 0.45); c.stroke(); c.setLineDash([]); word(c, "MERIDIAN", w * 0.5, h * 0.93, 18, w, "#9fe0cf");
}
function screens(c: CanvasRenderingContext2D, w: number, h: number) {
  c.fillStyle = "#121617"; c.fillRect(0, 0, w, h);
  for (let i = 0; i < 6; i++) {
    const cw = w / 3, ch = h / 2, x = (i % 3) * cw + 5, y = Math.floor(i / 3) * ch + 5, W = cw - 10, H = ch - 10; c.save(); c.beginPath(); c.rect(x, y, W, H); c.clip(); c.translate(x, y); c.fillStyle = ["#0d2b30", "#10240f", "#2b1c0c", "#0e1f33", "#0d2b30", "#10240f"][i]!; c.fillRect(0, 0, W, H); const col = ["#7fe3d4", "#92e27a", "#f0b055", "#83b9f2", "#7fe3d4", "#92e27a"][i]!; c.strokeStyle = c.fillStyle = col; c.lineWidth = 1.5;
    if (i === 1 || i === 3) { for (let r = 1; r < 4; r++) { c.beginPath(); c.arc(W / 2, H / 2, r * H / 7, 0, 7); c.stroke(); } c.beginPath(); c.moveTo(W / 2, H / 2); c.lineTo(W * 0.78, H * 0.25); c.stroke(); for (let k = 0; k < 5; k++) c.fillRect(W * (0.25 + rnd() * 0.5), H * (0.2 + rnd() * 0.6), 4, 4); }
    else if (i === 2 || i === 4) { for (let k = 0; k < 2; k++) { c.beginPath(); for (let q = 0; q <= W; q += 4) c.lineTo(q, H * (0.35 + k * 0.3) + Math.sin(q * 0.11 + k) * 8 * rnd() + (rnd() - 0.5) * 8); c.stroke(); } }
    else for (let k = 0; k < 8; k++) c.fillRect(8, 9 + k * (H - 14) / 8, W * (0.2 + rnd() * 0.6), 3.5);
    c.restore();
  }
}
const poster = (sky: string, ground: string, top: string, bottom: string, figure: (c: CanvasRenderingContext2D, w: number, h: number) => void) => (c: CanvasRenderingContext2D, w: number, h: number) => {
  c.fillStyle = "#d9cdb0"; c.fillRect(0, 0, w, h); c.fillStyle = sky; c.fillRect(8, 8, w - 16, h - 16);
  c.fillStyle = "rgba(255,240,200,.16)"; for (let i = 0; i < 12; i++) { const a = (i / 12) * 6.283; c.beginPath(); c.moveTo(w / 2, h * 0.5); c.arc(w / 2, h * 0.5, h, a, a + 0.26); c.fill(); }
  c.fillStyle = "#d9cdb0"; c.fillRect(0, 0, 8, h); c.fillRect(w - 8, 0, 8, h); c.fillStyle = ground; c.fillRect(8, h * 0.76, w - 16, h * 0.24 - 8); figure(c, w, h); word(c, top, w / 2, h * 0.12, h * 0.12, w * 0.84, "#efe4c6"); word(c, bottom, w / 2, h * 0.87, h * 0.1, w * 0.84, "#efe4c6");
};
/** The sun over the canyon: the mark that goes with the name. */
function crest(c: CanvasRenderingContext2D, x: number, y: number, r: number, sun: string, rock: string): void {
  c.fillStyle = sun; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill(); c.fillStyle = rock; c.beginPath(); c.moveTo(x - r * 1.25, y + r); c.lineTo(x - r * 1.25, y + r * 0.1); c.lineTo(x - r * 0.42, y + r * 0.1); c.lineTo(x - r * 0.2, y + r); c.closePath(); c.moveTo(x + r * 1.25, y + r); c.lineTo(x + r * 1.25, y + r * 0.1); c.lineTo(x + r * 0.42, y + r * 0.1); c.lineTo(x + r * 0.2, y + r); c.closePath(); c.fill(); c.lineWidth = r * 0.13; c.strokeStyle = rock; c.beginPath(); c.moveTo(x - r * 0.5, y + r * 0.2); c.quadraticCurveTo(x, y + r * 0.42, x + r * 0.5, y + r * 0.2); c.stroke();
}
/** Billboards and banners with the name on them. */
const BRAND: Record<string, Art> = {
  bridge: [0, 1040, 720, 180, false, (c, w, h) => { c.fillStyle = "#7d2f1e"; c.fillRect(0, 0, w, h); c.strokeStyle = PAINT; c.lineWidth = 7; c.strokeRect(12, 12, w - 24, h - 24); word(c, "WINKIT", w / 2, h * 0.4, 100, w * 0.8, PAINT); word(c, "CANYON BRIDGE", w / 2, h * 0.79, 34, w * 0.8, "#e9b04a"); for (const x of [92, w - 92]) crest(c, x, h * 0.45, 34, "#e9b04a", "#4e1c11"); wear(c, w, h, 150); c.globalCompositeOperation = "destination-over"; c.fillStyle = "#6a2a1b"; c.fillRect(0, 0, w, h); c.globalCompositeOperation = "source-over"; }],
  billboard: [0, 1230, 720, 340, false, (c, w, h) => { const g = c.createLinearGradient(0, 0, 0, h); g.addColorStop(0, "#c8502c"); g.addColorStop(0.62, "#eeb25c"); c.fillStyle = g; c.fillRect(0, 0, w, h); crest(c, w / 2, h * 0.58, 92, "#f8e3b4", "#6e2c1c"); c.fillStyle = "#6e2c1c"; c.fillRect(0, h * 0.84, w, h * 0.16); word(c, "WINKIT", w / 2, h * 0.27, 150, w * 0.9, "#fff4d8"); word(c, "FIFTY JUMP. ONE WALKS AWAY", w / 2, h * 0.925, 32, w * 0.9, "#f8e3b4"); wear(c, w, h, 60); c.globalCompositeOperation = "destination-over"; c.fillStyle = "#8d5a3c"; c.fillRect(0, 0, w, h); c.globalCompositeOperation = "source-over"; }],
  banner: [740, 1040, 190, 530, false, (c, w, h) => { c.fillStyle = "#1f2b2a"; c.fillRect(0, 0, w, h); c.fillStyle = "#b4482c"; c.fillRect(0, h - 74, w, 40); c.save(); c.translate(w / 2, h * 0.55); c.rotate(-Math.PI / 2); word(c, "WINKIT", 0, 8, 128, h * 0.66, PAINT); c.restore(); crest(c, w / 2, 62, 36, "#e9b04a", "#b4482c"); }],
  neon: [0, 1580, 600, 170, true, (c, w, h) => { c.fillStyle = "#11181c"; c.fillRect(0, 0, w, h); c.shadowColor = "#ff7a3a"; c.shadowBlur = 24; c.strokeStyle = "#ff7a3a"; c.lineWidth = 6; c.strokeRect(16, 16, w - 32, h - 32); word(c, "WINKIT", w / 2, h * 0.54, 124, w * 0.82, "#ffe0b8"); c.shadowBlur = 0; }],
  ground: [0, 1760, 720, 190, false, (c, w, h) => { word(c, "WINKIT", w / 2, h * 0.54, 190, w * 0.98, PAINT); wear(c, w, h, 520); }],
};
const ART: Record<string, Art> = {
  ...BRAND,
  mural: [0, 0, 640, 270, false, (c, w, h) => { // Unit emblem sprayed across a wall
    c.strokeStyle = PAINT; c.lineWidth = 14; c.beginPath(); c.moveTo(w / 2, 14); c.lineTo(w / 2 + 104, 52); c.lineTo(w / 2 + 88, 176); c.lineTo(w / 2, 254); c.lineTo(w / 2 - 88, 176); c.lineTo(w / 2 - 104, 52); c.closePath(); c.fillStyle = "rgba(150,52,34,.92)"; c.fill(); c.stroke();
    c.lineWidth = 24; c.lineJoin = "miter"; c.beginPath(); c.moveTo(w / 2 + 44, 70); c.lineTo(w / 2 - 40, 70); c.lineTo(w / 2 - 40, 122); c.lineTo(w / 2 + 40, 122); c.lineTo(w / 2 + 40, 176); c.lineTo(w / 2 - 44, 176); c.stroke();
    word(c, "HOLD", w * 0.155, h * 0.5, 84, 190, PAINT); word(c, "FAST", w * 0.845, h * 0.5, 84, 190, PAINT); wear(c, w, h, 420); }],
  winkit: [0, 276, 420, 140, false, (c, w, h) => { word(c, "WINKIT", w / 2, h * 0.42, 104, w * 0.96, PAINT); word(c, "UNIT 04   MAX 24 000 KG", w / 2, h * 0.86, 24, w * 0.9, PAINT); wear(c, w, h, 260); }],
  diner: [650, 0, 370, 130, true, (c, w, h) => { c.fillStyle = "#1d2a30"; c.fillRect(0, 0, w, h); c.strokeStyle = "#ff5a4a"; c.lineWidth = 7; c.strokeRect(10, 10, w - 20, h - 20); c.shadowColor = "#ff8a5a"; c.shadowBlur = 16; word(c, "MEL'S DINER", w / 2, h * 0.44, 70, w * 0.86, "#ffd9a0"); word(c, "OPEN ALL NIGHT", w / 2, h * 0.79, 24, w * 0.7, "#7fe6ff"); c.shadowBlur = 0; }],
  museum: [650, 134, 370, 44, false, carved("#e2dccd", "MUSEUM OF NATURAL HISTORY", "#4a453c")], baths: [650, 180, 370, 44, false, carved("#f0ead8", "MERIDIAN BATHS", "#2f5470")], pagoda: [650, 226, 370, 44, false, carved("#2a2320", "HOUSE OF THE STILL POND", "#d8a840")],
  bunker: [430, 276, 260, 64, false, plate("#3d4a35", "COMMAND BUNKER")], armoury: [430, 344, 260, 64, false, plate("#3d4a35", "ARMOURY")], medical: [700, 276, 260, 64, false, plate("#e6e6de", "MEDICAL", "#a02c22")],
  barracks: [700, 344, 260, 64, false, plate("#3d4a35", "BARRACKS")], motor: [430, 412, 260, 64, false, plate("#3d4a35", "MOTOR POOL")], hq: [700, 412, 128, 64, false, plate("#8d2f20", "HQ")],
  hazard: [0, 424, 420, 48, false, (c, w, h) => { c.fillStyle = "#d9a520"; c.fillRect(0, 0, w, h); c.fillStyle = "#191815"; for (let x = -h; x < w; x += h * 1.1) { c.beginPath(); c.moveTo(x, h); c.lineTo(x + h, 0); c.lineTo(x + h * 1.5, 0); c.lineTo(x + h * 0.5, h); c.fill(); } wear(c, w, h, 90); }],
  map: [0, 484, 440, 250, true, map], screens: [0, 742, 600, 240, true, screens],
  monitor: [840, 412, 120, 70, true, (c, w, h) => { c.fillStyle = "#071b12"; c.fillRect(0, 0, w, h); c.strokeStyle = "#6df09a"; c.lineWidth = 2.5; c.beginPath(); for (let x = 0; x < w; x++) { const u = (x % 40) / 40; c.lineTo(x, h * 0.55 - (u > 0.4 && u < 0.5 ? 24 : u >= 0.5 && u < 0.56 ? -12 : Math.sin(u * 6) * 2)); } c.stroke(); }],
  rack: [610, 742, 90, 240, true, (c, w, h) => { c.fillStyle = "#15191a"; c.fillRect(0, 0, w, h); for (let y = 8; y < h - 8; y += 15) { c.fillStyle = "#23292a"; c.fillRect(5, y, w - 10, 11); for (let x = 10; x < w - 12; x += 9) if (rnd() > 0.4) { c.fillStyle = ["#59f08a", "#59f08a", "#ffb04a", "#5ab8ff"][Math.floor(rnd() * 4)]!; c.fillRect(x, y + 4, 3.5, 3.5); } } }],
  poster1: [450, 484, 170, 250, false, poster("#7c2f22", "#2f2a22", "HOLD", "THE LINE", (c, w, h) => { c.fillStyle = "#221e19"; c.beginPath(); c.arc(w / 2, h * 0.38, 21, 3.14, 0); c.lineTo(w / 2 + 26, h * 0.4); c.lineTo(w / 2 - 26, h * 0.4); c.fill(); c.fillRect(w / 2 - 14, h * 0.4, 28, 22); c.beginPath(); c.moveTo(w / 2 - 46, h * 0.76); c.lineTo(w / 2 - 34, h * 0.5); c.lineTo(w / 2 + 34, h * 0.5); c.lineTo(w / 2 + 46, h * 0.76); c.fill(); c.save(); c.translate(w / 2 + 10, h * 0.55); c.rotate(-0.9); c.fillRect(-52, -4, 110, 7); c.fillRect(-52, -4, 24, 15); c.fillRect(-4, 0, 9, 20); c.restore(); })],
  poster2: [630, 484, 170, 250, false, poster("#2f4a4c", "#1d2a2a", "EYES UP", "CHECK CORNERS", (c, w, h) => { c.strokeStyle = "#e3c46a"; c.lineWidth = 7; c.beginPath(); c.moveTo(w * 0.16, h * 0.48); c.quadraticCurveTo(w / 2, h * 0.24, w * 0.84, h * 0.48); c.quadraticCurveTo(w / 2, h * 0.7, w * 0.16, h * 0.48); c.stroke(); c.fillStyle = "#e3c46a"; c.beginPath(); c.arc(w / 2, h * 0.47, 24, 0, 7); c.fill(); c.fillStyle = "#16201f"; c.beginPath(); c.arc(w / 2, h * 0.47, 11, 0, 7); c.fill(); })],
  target: [810, 490, 130, 230, false, (c, w, h) => { c.fillStyle = "#e8e2cf"; c.fillRect(0, 0, w, h); c.fillStyle = "#23221f"; c.beginPath(); c.arc(w / 2, h * 0.2, 24, 0, 7); c.fill(); c.beginPath(); c.moveTo(12, h * 0.98); c.lineTo(20, h * 0.4); c.quadraticCurveTo(w / 2, h * 0.27, w - 20, h * 0.4); c.lineTo(w - 12, h * 0.98); c.fill(); c.strokeStyle = "#e8e2cf"; c.lineWidth = 2; for (const r of [12, 25, 38]) { c.beginPath(); c.arc(w / 2, h * 0.58, r, 0, 7); c.stroke(); } c.fillStyle = "#e8e2cf"; for (let i = 0; i < 13; i++) { c.beginPath(); c.arc(w / 2 + (rnd() - 0.5) * 50, h * 0.56 + (rnd() - 0.5) * 60, 2.6, 0, 7); c.fill(); } }],
  school: [0, 1960, 520, 72, false, carved("#2f5a45", "MERIDIAN SCHOOL", "#efe6cc")], park: [530, 1960, 480, 64, false, carved("#2f5a3c", "WILLOW PARK", "#efe6cc")],
  site: [740, 1590, 270, 144, false, (c, w, h) => { c.fillStyle = "#e9b02a"; c.fillRect(0, 0, w, h); c.fillStyle = "#1c1b18"; c.fillRect(6, 6, w - 12, 46); word(c, "SITE AHEAD", w / 2, 31, 34, w * 0.84, "#e9b02a"); word(c, "HARD HATS ON", w / 2, 78, 30, w * 0.84, "#1c1b18"); word(c, "MIND THE EDGES", w / 2, 114, 24, w * 0.84, "#1c1b18"); wear(c, w, h, 70); }],
  cross: [720, 742, 240, 240, false, (c, w, h) => { c.fillStyle = "#ece9df"; c.fillRect(0, 0, w, h); c.fillStyle = "#b02a20"; c.fillRect(w * 0.37, h * 0.12, w * 0.26, h * 0.76); c.fillRect(w * 0.12, h * 0.37, w * 0.76, h * 0.26); wear(c, w, h, 260); }],
};

export function addSigns(group: THREE.Group, map: GameMap, phys: WorldPhysics, aniso: number) {
  const cv = document.createElement("canvas"); cv.width = SIZE; cv.height = TALL; const c = cv.getContext("2d")!;
  for (const [x, y, w, h, , draw] of Object.values(ART)) { const t = document.createElement("canvas"); t.width = w; t.height = h; draw(t.getContext("2d")!, w, h); c.drawImage(t, x, y); }
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = Math.max(2, aniso);
  for (const lit of [false, true]) {
    const pos: number[] = [], nor: number[] = [], uv: number[] = [], col: number[] = [], idx: number[] = [];
    for (const s of map.signs) {
      const a = ART[s.art]; if (!a || a[4] !== lit) continue;
      const sy = Math.sin(s.yaw), cy = Math.cos(s.yaw), n = s.flat ? [0, 1, 0] : [sy, 0, cy], up = s.flat ? [-sy, 0, -cy] : [0, 1, 0], right = [cy, 0, -sy], base = pos.length / 3;
      // Paint is as bright as the spot it is on: open to the sky, or under a roof
      let sky = 0; const p = [s.x + n[0]! * 0.06, s.y + n[1]! * 0.06, s.z + n[2]! * 0.06] as const; for (let i = 0; i < 16; i++) { const e = 0.25 + (i % 4) * 0.35, q = (i / 16) * 6.283; let d = [Math.cos(q) * Math.cos(e), Math.sin(e), Math.sin(q) * Math.cos(e)]; const k = d[0]! * n[0]! + d[1]! * n[1]! + d[2]! * n[2]!; if (k < 0) d = d.map((v, j) => v - 2 * k * n[j]!); sky += phys.rayDistance(...p, d[0]!, d[1]!, d[2]!, 14) < 0 ? 1 : 0; }
      const b = lit ? 1 : 0.42 + 0.58 * (sky / 16);
      for (const [u, v] of [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]] as const) {
        pos.push(s.x + right[0]! * u * s.w + up[0]! * v * s.h + n[0]! * 0.006, s.y + up[1]! * v * s.h + n[1]! * 0.006, s.z + right[2]! * u * s.w + up[2]! * v * s.h + n[2]! * 0.006); nor.push(...n); col.push(b, b, b);
        uv.push((a[0] + 1 + (u + 0.5) * (a[2] - 2)) / SIZE, 1 - (a[1] + 1 + (0.5 - v) * (a[3] - 2)) / TALL);
      }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    if (!idx.length) continue;
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx);
    const o = { map: tex, vertexColors: true, transparent: !lit, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }, m = new THREE.Mesh(g, lit ? new THREE.MeshBasicMaterial({ ...o, color: new THREE.Color(1.25, 1.25, 1.25) }) : new THREE.MeshLambertMaterial({ ...o, depthWrite: false }));
    m.receiveShadow = !lit; group.add(m);
  }
}
