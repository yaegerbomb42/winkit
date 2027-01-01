import { PING, POWER_COLOR, RIG, ZONE, clamp, riverAt, riverHalf, wallAt, type GameMap, type Material } from "@winkit/shared";
import type { Game } from "./game";

const GROUND: Record<Material, string> = { concrete: "#5b5d5a", plaster: "#6b655a", asphalt: "#3b3f41", dirt: "#544a39", wood: "#5d4a33", metal: "#4d5557", sandbag: "#665c44", lamp: "#777", brick: "#5c463c", grass: "#3d4a2c", rock: "#5a5850", marble: "#77736a", tile: "#4f7472", shingle: "#44544f", tatami: "#6d6444", shoji: "#74694f" };
const drawn = new Map<string, { img: HTMLCanvasElement; k: number }>();
/** The canyon, darker toward the middle, and the river in it. */
function gorge(c: CanvasRenderingContext2D, Z: number): void {
  const band = (half: (side: -1 | 1, z: number) => number, fill: string): void => { c.fillStyle = fill; c.beginPath(); for (let z = -Z; z <= Z; z += 3) c.lineTo(-half(-1, z), z); for (let z = Z; z >= -Z; z -= 3) c.lineTo(half(1, z), z); c.fill(); };
  ["#7a4a30", "#64402c", "#4e3527", "#3f2f25"].forEach((fill, k) => band((side, z) => wallAt(side, z)[k]!.x, fill)); band((side, z) => side * riverAt(z) + riverHalf(z), "#3f7f86");
}
/** The whole map from above, drawn once: walls bright, roofs lighter the higher they are. */
function plan(m: GameMap) {
  const old = drawn.get(m.id); if (old) return old;
  const k = 3.5, img = document.createElement("canvas"); img.width = m.bounds.x * 2 * k; img.height = m.bounds.z * 2 * k; const c = img.getContext("2d")!; c.fillStyle = GROUND.grass; c.fillRect(0, 0, img.width, img.height); c.setTransform(k, 0, 0, k, img.width / 2, img.height / 2);
  if (m.canyon) gorge(c, m.bounds.z);
  const boxes = m.boxes.filter((b) => b.vis && b.sx * b.sz > 0.05 && b.y - b.sy / 2 < 26).sort((a, b) => a.y + a.sy / 2 - b.y - b.sy / 2);
  for (const b of boxes) {
    const top = b.y + b.sy / 2; c.save(); c.translate(b.x, b.z); c.rotate(-b.yaw);
    if (top < 0.35) { c.fillStyle = GROUND[b.mat]; c.fillRect(-b.sx / 2, -b.sz / 2, b.sx, b.sz); }
    else { const l = Math.round(clamp(118 + top * 7, 118, 205)), w = Math.max(b.sx, 0.3), d = Math.max(b.sz, 0.3); c.fillStyle = `rgba(${l},${l - 5},${l - 17},${b.sx > 3 && b.sz > 3 && b.y - b.sy / 2 > 2 ? 0.55 : 0.9})`; c.fillRect(-w / 2, -d / 2, w, d); }
    c.restore();
  }
  c.fillStyle = "rgba(38,54,28,.8)"; for (const p of m.props) if (p.kind !== "rock" && p.kind !== "bush") { c.beginPath(); c.arc(p.x, p.z, p.size * 2, 0, 7); c.fill(); }
  const o = { img, k }; drawn.set(m.id, o); return o;
}

/** A square for a sentry, a cross of rotors for whatever flies, bigger for a gunship. */
function machineMark(c: CanvasRenderingContext2D, r: { kind: number; x: number; z: number; yaw: number }, u: number): void {
  c.save(); c.translate(r.x, r.z); c.rotate(-r.yaw); c.beginPath(); const s = (r.kind === RIG.gunship ? 7 : 4) * u;
  if (r.kind === RIG.sentry) { c.rect(-s * 0.8, -s * 0.8, s * 1.6, s * 1.6); c.rect(-s * 0.2, -s * 1.9, s * 0.4, s * 1.1); } else for (const a of [0, Math.PI / 2]) { c.save(); c.rotate(a + Math.PI / 4); c.rect(-s, -s * 0.25, s * 2, s * 0.5); c.restore(); }
  c.stroke(); c.fill(); c.restore();
}

/** The little map in the corner, and the full one on M. Heading up; enemies show only when they give themselves away. */
export class Minimap {
  private c: CanvasRenderingContext2D; private n = 0;
  constructor(readonly canvas: HTMLCanvasElement) { this.c = canvas.getContext("2d")!; }
  draw(g: Game, full: boolean) {
    if (this.canvas.classList.contains("full") !== full) { this.canvas.classList.toggle("full", full); this.n = 0; } if (this.n++ % 3) return; // 20 times a second is plenty
    const dpr = Math.min(devicePixelRatio, 2), w = Math.round(this.canvas.clientWidth * dpr), h = Math.round(this.canvas.clientHeight * dpr), c = this.c; if (!w || !h) return; if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    const m = g.map, p = plan(m), eye = g.view.camera.position, yaw = full ? 0 : g.view.camera.rotation.y, scale = full ? Math.min(w / (m.bounds.x * 2), h / (m.bounds.z * 2)) : (w / 2) / 62, x0 = full ? 0 : eye.x, z0 = full ? 0 : eye.z, u = dpr / scale;
    c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, w, h); c.save(); c.fillStyle = "#23271f"; c.fillRect(0, 0, w, h);
    c.translate(w / 2, h / 2); c.rotate(yaw); c.scale(scale, scale); c.translate(-x0, -z0); c.drawImage(p.img, -m.bounds.x, -m.bounds.z, m.bounds.x * 2, m.bounds.z * 2);
    if (full) this.grid(m, u); const z = g.zone; if (z) {
      const t = g.zoneTime; z.blasts.forEach((b, i) => { const wait = b.at - t; if (wait > ZONE.warning) return; c.beginPath(); if (wait > 0) { c.strokeStyle = Math.floor(t * 4) % 2 ? "#ff5b3a" : "#ffd08a"; c.lineWidth = 3 * u; c.arc(b.x, b.z, ZONE.burst, 0, 7); c.stroke(); } else { c.fillStyle = "rgba(226,98,34,.42)"; c.strokeStyle = "#ff8a4a"; c.lineWidth = 2 * u; c.arc(b.x, b.z, g.radiusOf(i), 0, 7); c.fill(); c.stroke(); } });
      c.strokeStyle = "#8fe0c8"; c.lineWidth = 2 * u; c.setLineDash([5 * u, 4 * u]); c.beginPath(); c.arc(z.x, z.z, ZONE.pocket, 0, 7); c.stroke(); c.setLineDash([]);
      if (!full) { const dx = z.x - x0, dz = z.z - z0, d = Math.hypot(dx, dz), r = (w / 2) / scale; if (d > r) { c.fillStyle = "#8fe0c8"; c.beginPath(); c.arc(x0 + (dx / d) * (r - 7 * u), z0 + (dz / d) * (r - 7 * u), 4 * u, 0, 7); c.fill(); } }
    }
    for (const q of g.view.crates.list()) { // Everybody sees these, however far: they sit on the rim until they are in range
      const dx = q.x - x0, dz = q.z - z0, d = Math.hypot(dx, dz), r = (w / 2) / scale - 9 * u, far = !full && d > r, x = far ? x0 + (dx / d) * r : q.x, y = far ? z0 + (dz / d) * r : q.z, hot = q.team ? "#3ed598" : POWER_COLOR[q.power] ?? "#fff", s = (far ? 4.2 : 5.4) * u, beat = 1 + 0.18 * Math.sin(performance.now() / 180);
      c.save(); c.translate(x, y); c.rotate(-yaw); if (!far) { c.strokeStyle = hot; c.lineWidth = 1.6 * u; c.beginPath(); c.arc(0, 0, s * 1.9 * beat, 0, 7); c.stroke(); }
      c.fillStyle = hot; c.strokeStyle = "rgba(0,0,0,.8)"; c.lineWidth = 1.4 * u; c.beginPath(); c.moveTo(0, -s * 1.2); c.lineTo(s * 1.2, 0); c.lineTo(0, s * 1.2); c.lineTo(-s * 1.2, 0); c.closePath(); c.fill(); c.stroke(); c.restore();
    }
    m.items.forEach((it, i) => { if (g.view.loose.taken(i) || (!full && Math.hypot(it.x - x0, it.z - z0) > 60)) return; c.fillStyle = it.kind === "med" ? "#7fe0a0" : it.kind === "armor" ? "#7fb8ff" : "#ffb347"; c.fillRect(it.x - 1.6 * u, it.z - 1.6 * u, 3.2 * u, 3.2 * u); });
    for (const d of g.view.loose.drops()) { // Where somebody died with a gun worth having
      if (!d.fallen || (!full && Math.hypot(d.x - x0, d.z - z0) > 60)) continue; const s = 3.4 * u;
      c.fillStyle = "#ffb020"; c.strokeStyle = "#fff"; c.lineWidth = u; c.beginPath(); c.moveTo(d.x, d.z - s); c.lineTo(d.x + s, d.z); c.lineTo(d.x, d.z + s); c.lineTo(d.x - s, d.z); c.closePath(); c.fill(); c.stroke();
    }
    c.strokeStyle = "#fff"; c.lineWidth = 1.6 * u; for (const r of g.view.loose.mine()) { c.beginPath(); c.moveTo(r.x - 3 * u, r.z - 3 * u); c.lineTo(r.x + 3 * u, r.z + 3 * u); c.moveTo(r.x + 3 * u, r.z - 3 * u); c.lineTo(r.x - 3 * u, r.z + 3 * u); c.stroke(); }
    const arrow = (x: number, q: number, a: number, s: number, fill: string) => { c.save(); c.translate(x, q); c.rotate(-a); c.beginPath(); c.moveTo(0, -s * 1.25); c.lineTo(s * 0.85, s); c.lineTo(0, s * 0.5); c.lineTo(-s * 0.85, s); c.closePath(); c.fillStyle = fill; c.strokeStyle = "rgba(0,0,0,.7)"; c.lineWidth = u; c.fill(); c.stroke(); c.restore(); };
    const course = g.drop.course; if (course) { c.strokeStyle = "#ffd08a"; c.lineWidth = 1.6 * u; c.setLineDash([6 * u, 5 * u]); c.beginPath(); c.moveTo(course.x, course.z); c.lineTo(course.x + course.dx * course.length, course.z + course.dz * course.length); c.stroke(); c.setLineDash([]); }
    const spot = g.view.target.at; if (spot) { c.strokeStyle = "#ffd24a"; c.lineWidth = 2.4 * u; c.beginPath(); c.arc(spot.x, spot.z, 5 * u, 0, 7); c.stroke(); }
    for (const v of g.streaks.lot) { if (!full && Math.hypot(v.x - x0, v.z - z0) > 62) continue; c.save(); c.translate(v.x, v.z); c.rotate(-v.yaw); if (full) c.scale(1.7, 1.7); c.fillStyle = "#f2ead2"; c.strokeStyle = "rgba(0,0,0,.8)"; c.lineWidth = u; c.beginPath(); c.rect(-2.4 * u, -4 * u, 4.8 * u, 8 * u); c.fill(); c.stroke(); c.fillStyle = "#2b3236"; c.fillRect(-1.7 * u, -2.4 * u, 3.4 * u, 1.8 * u); c.restore(); }
    const now = performance.now(); for (const r of g.calls.marks(now, g.alive && g.predict.cur.uavT > 0)) { c.fillStyle = r.mine ? "#54e08a" : "#ff5b3a"; c.strokeStyle = "rgba(0,0,0,.8)"; c.lineWidth = u; machineMark(c, r, (full ? 1.5 : 1) * u); }
    for (const p of g.callouts.marks(now)) { const dx = p.x - x0, dz = p.z - z0, d = Math.hypot(dx, dz), r = (w / 2) / scale - 7 * u, far = !full && d > r, s = (full ? 6 : 4.6) * u; c.save(); c.translate(far ? x0 + (dx / d) * r : p.x, far ? z0 + (dz / d) * r : p.z); c.rotate(-yaw); c.globalAlpha = p.fade; c.fillStyle = p.kind === PING.enemy ? "#ff5b3a" : g.state?.teams ? g.colorOf(p.from) : "#ffd24a"; c.strokeStyle = "rgba(0,0,0,.85)"; c.lineWidth = 1.4 * u; c.beginPath(); c.moveTo(0, -s); c.lineTo(s, 0); c.lineTo(0, s); c.lineTo(-s, 0); c.closePath(); c.fill(); c.stroke(); c.restore(); }
    for (const p of g.drop.planes) arrow(p.x, p.z, p.yaw, 8 * u, "#ffd08a");
    for (const q of g.contacts()) { c.globalAlpha = q.fade; c.fillStyle = "#ff5b3a"; c.strokeStyle = "rgba(0,0,0,.7)"; c.lineWidth = u; c.beginPath(); c.arc(q.x, q.z, 4 * u, 0, 7); c.fill(); c.stroke(); } c.globalAlpha = 1;
    for (const q of g.team()) { const dx = q.x - x0, dz = q.z - z0, d = Math.hypot(dx, dz), r = (w / 2) / scale - 7 * u, far = !full && d > r; arrow(far ? x0 + (dx / d) * r : q.x, far ? z0 + (dz / d) * r : q.z, far ? Math.atan2(-dx, -dz) : q.yaw, (far ? 4.2 : 5.4) * u, q.color); } // Out of range they sit on the rim and point outward
    arrow(eye.x, eye.z, g.view.camera.rotation.y, 6 * u, "#fff"); c.restore(); if (g.alive && g.predict.cur.jamT > 0) this.snow(w, h);
  }
  /** Squares with letters and numbers, to tell each other a place. */
  private grid(m: GameMap, u: number): void {
    const c = this.c, n = 8, sx = (m.bounds.x * 2) / n, sz = (m.bounds.z * 2) / n; c.strokeStyle = "rgba(244,241,232,.16)"; c.lineWidth = u; c.fillStyle = "rgba(244,241,232,.5)"; c.font = `600 ${11 * u}px "Barlow Condensed", sans-serif`; c.textAlign = "left"; c.textBaseline = "top"; c.beginPath();
    for (let i = 1; i < n; i++) { c.moveTo(-m.bounds.x + i * sx, -m.bounds.z); c.lineTo(-m.bounds.x + i * sx, m.bounds.z); c.moveTo(-m.bounds.x, -m.bounds.z + i * sz); c.lineTo(m.bounds.x, -m.bounds.z + i * sz); } c.stroke();
    for (let i = 0; i < n; i++) for (let k = 0; k < n; k++) c.fillText(`${"ABCDEFGH"[i]}${k + 1}`, -m.bounds.x + i * sx + 4 * u, -m.bounds.z + k * sz + 3 * u);
  }
  /** Silenced: nothing but noise, and the outline of the map under it. */
  private snow(w: number, h: number): void {
    const c = this.c; c.save(); c.fillStyle = "rgba(12,20,26,.72)"; c.fillRect(0, 0, w, h); for (let i = 0; i < 90; i++) { c.fillStyle = `rgba(160,215,240,${Math.random() * 0.6})`; c.fillRect(Math.random() * w, Math.random() * h, w * 0.05 * (0.3 + Math.random()), h * 0.012); } c.restore();
  }
}
