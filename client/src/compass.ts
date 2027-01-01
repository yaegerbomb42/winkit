import type { Game } from "./game";

/* The strip at the top: which way one looks, and in which direction the team, its markers and the safe ground are. */
const POINTS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"], /** Degrees from one end of the strip to the other. */ WIDE = 150;
/** Degrees clockwise from north, which is where -Z is. */
export const bearing = (yaw: number): number => { const d = (-yaw * 180) / Math.PI % 360; return d < 0 ? d + 360 : d; };
export const bearingTo = (dx: number, dz: number): number => bearing(Math.atan2(-dx, -dz));
/** From one bearing to another the short way, in degrees: to the right is positive. */
export const swing = (from: number, to: number): number => ((((to - from) % 360) + 540) % 360) - 180;

export class Compass {
  private readonly c: CanvasRenderingContext2D; private seen = "";
  constructor(readonly canvas: HTMLCanvasElement) { this.c = canvas.getContext("2d")!; }
  draw(g: Game, now: number): void {
    const dpr = Math.min(devicePixelRatio, 2), w = Math.round(this.canvas.clientWidth * dpr), h = Math.round(this.canvas.clientHeight * dpr), { c } = this; if (!w || !h) return;
    const eye = g.view.camera.position, at = bearing(g.view.camera.rotation.y), marks: { b: number; color: string; kind: "mate" | "ping" | "safe" }[] = [], z = g.zone;
    if (z && Math.hypot(z.x - eye.x, z.z - eye.z) > 14) marks.push({ b: bearingTo(z.x - eye.x, z.z - eye.z), color: "#8fe0c8", kind: "safe" });
    for (const q of g.team()) marks.push({ b: bearingTo(q.x - eye.x, q.z - eye.z), color: q.color, kind: "mate" }); for (const p of g.callouts.marks(now)) marks.push({ b: bearingTo(p.x - eye.x, p.z - eye.z), color: p.kind === 1 ? "#ff5b3a" : g.colorOf(p.from) || "#ffd24a", kind: "ping" });
    const key = `${w}|${Math.round(at * 4)}|${marks.map((m) => `${Math.round(m.b * 2)}${m.color}`).join()}`; if (key === this.seen) return; this.seen = key; if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, w, h); const k = w / WIDE, x = (b: number): number => w / 2 + swing(at, b) * k, edge = (px: number): number => Math.max(0, Math.min(1, Math.min(px, w - px) / (w * 0.16))), base = h * 0.62;
    c.textAlign = "center"; c.textBaseline = "alphabetic"; c.shadowColor = "rgba(0,0,0,.85)"; c.shadowBlur = 4 * dpr;
    for (let d = 0; d < 360; d += 5) {
      const px = x(d); if (px < 0 || px > w) continue; const named = d % 45 === 0, tens = d % 15 === 0; c.globalAlpha = edge(px) * (named ? 1 : tens ? 0.92 : 0.6); c.fillStyle = "#f4f1e8"; c.fillRect(px - dpr * 0.6, base + 4 * dpr, dpr * 1.2, (named ? 7 : tens ? 5 : 3) * dpr);
      if (named) { c.font = `600 ${(d % 90 ? 16 : 21) * dpr}px "Barlow Condensed", sans-serif`; c.fillText(POINTS[d / 45]!, px, base); } else if (tens) { c.font = `600 ${13 * dpr}px "Barlow Condensed", sans-serif`; c.fillText(String(d), px, base - dpr); }
    }
    for (const m of marks) { // Those behind sit at the end they are nearer to
      const px = Math.max(7 * dpr, Math.min(w - 7 * dpr, x(m.b))), y = h - 7 * dpr, s = 5 * dpr; c.globalAlpha = 1; c.fillStyle = m.color; c.beginPath();
      if (m.kind === "ping") { c.moveTo(px, y - s); c.lineTo(px + s, y); c.lineTo(px, y + s); c.lineTo(px - s, y); } else if (m.kind === "safe") c.arc(px, y, s * 0.8, 0, 7); else { c.moveTo(px - s, y - s * 0.7); c.lineTo(px + s, y - s * 0.7); c.lineTo(px, y + s * 0.9); } c.closePath(); c.fill();
    }
    c.globalAlpha = 1; c.shadowBlur = 0;
  }
}
