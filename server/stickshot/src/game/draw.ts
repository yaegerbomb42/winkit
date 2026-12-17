import {
  COLORS,
  SNIPER_AIM,
  WEAPONS,
  WEAPON_ORDER,
  type Bullet,
  type Core,
  type Decal,
  type Enemy,
  type Hostage,
  type Particle,
  type Pickup,
  type Platform,
  type Player,
  type Plate,
  type Prop,
  type Rect,
  type ThemeId,
  type WeaponId,
} from "./types";
import type { SectorHazard } from "./environment/SectorHazards.ts";
import type { CompanionDef } from "./companions/CompanionRegistry.ts";
import { feelDirector } from "./feel/FeelDirector.ts";
import type { DamageNumber } from "./feel/DamageNumbers.ts";

export type Cam = { x: number; y: number; w: number; h: number };

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function themeSky(theme: ThemeId): [string, string] {
  switch (theme) {
    case "sewer":
      return ["#0c1210", "#141c18"];
    case "archive":
      return ["#14130f", "#1c1b16"];
    case "roof":
    case "spire":
      return ["#0a0c12", "#141820"];
    case "keep":
      return ["#101014", "#1a1a20"];
    case "rain":
      return ["#0a0c10", "#151820"];
    case "docks":
      return ["#0c1014", "#161c22"];
    case "metro":
      return ["#0e1012", "#16181c"];
    case "chapel":
      return ["#101014", "#1a1816"];
    case "ash":
      return ["#120e0d", "#1e1512"];
    case "foundry":
      return ["#170d0b", "#26130f"];
    case "railyard":
      return ["#0a0b16", "#141830"];
    case "lab":
      return ["#0a100d", "#111a14"];
    default:
      return [COLORS.skyTop, COLORS.skyBot];
  }
}

let skyCache: { key: string; g: CanvasGradient } | null = null;

/** Outdoor themes get the starfield pass (module-level Set: no per-frame array + scan). */
const OUTDOOR_SET: ReadonlySet<ThemeId> = new Set(["city", "yard", "roof", "spire", "docks", "rain", "ash", "foundry", "railyard"]);

/** Foundry furnace glow: one gradient per horizon (all 6 mouths share it). */
let foundryGrad: { key: number; g: CanvasGradient } | null = null;

/**
 * Cached radial vignette. The inner stop is fully transparent either way,
 * so the only color that matters is the outer one; alpha is bucketed to
 * 1/50 steps (sub-perceptual) so a fading vignette reuses its gradient
 * instead of rebuilding one per frame.
 */
function cachedVignette(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  innerFrac: number,
  outerFrac: number,
  outerRgb: string,
  alpha: number,
  slot: { key: string; g: CanvasGradient } | null,
): { key: string; g: CanvasGradient } {
  const aBucket = Math.round(alpha * 50) / 50;
  const key = `${w}x${h}|${innerFrac}|${outerFrac}|${outerRgb}|${aBucket}`;
  if (slot && slot.key === key) return slot;
  const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * innerFrac, w / 2, h / 2, Math.max(w, h) * outerFrac);
  g.addColorStop(0, "rgba(0,0,0,0)");
  g.addColorStop(1, `rgba(${outerRgb},${aBucket})`);
  return { key, g };
}

let slowmoVignette: { key: string; g: CanvasGradient } | null = null;
let hurtVignette: { key: string; g: CanvasGradient } | null = null;

export function drawBackground(ctx: CanvasRenderingContext2D, cam: Cam, t: number, theme: ThemeId) {
  const [top, bot] = themeSky(theme);
  const skyKey = `${theme}:${Math.round(cam.h)}`;
  if (!skyCache || skyCache.key !== skyKey) {
    const g = ctx.createLinearGradient(0, 0, 0, cam.h);
    g.addColorStop(0, top);
    g.addColorStop(1, bot);
    skyCache = { key: skyKey, g };
  }
  ctx.fillStyle = skyCache.g;
  // Overdraw past the camera bounds so screen shake never exposes the canvas edge.
  ctx.fillRect(-24, -24, cam.w + 48, cam.h + 48);

  if (OUTDOOR_SET.has(theme)) {
    ctx.save();
    ctx.globalAlpha = theme === "spire" || theme === "roof" ? 0.55 : 0.35;
    const n = theme === "spire" ? 64 : 48;
    for (let pass = 0; pass < 2; pass++) {
      ctx.fillStyle = pass === 0 ? "#c5ccd6" : "#6a7080";
      for (let i = 0; i < n; i++) {
        if ((i % 5 === 0) !== (pass === 0)) continue;
        const sx = ((i * 197 + t * 3) % (cam.w + 80)) - 40;
        const sy = (i * 53) % Math.max(80, (656 - cam.y) * 0.7);
        const big = i % 7 === 0 ? 2 : 1;
        ctx.fillRect(sx, sy, big, big);
      }
    }
    ctx.restore();
  }

  const horizon = 656 - cam.y;
  const parFar = cam.x * 0.18;
  const parNear = cam.x * 0.38;

  if (theme === "sewer") {
    ctx.fillStyle = "#101612";
    ctx.fillRect(-24, horizon - 40, cam.w + 48, cam.h + 48);
    ctx.fillStyle = "#0c120f";
    for (let i = 0; i < 10; i++) {
      const bx = i * 260 - (parNear % 260) - 40;
      roundRect(ctx, bx, horizon - 90, 180, 50, 20);
      ctx.fill();
    }
  } else if (theme === "metro") {
    ctx.fillStyle = "#121416";
    ctx.fillRect(-24, -24, cam.w + 48, cam.h + 48);
    ctx.fillStyle = "#1a1c20";
    ctx.fillRect(-24, horizon - 8, cam.w + 48, cam.h + 48);
    ctx.fillStyle = "rgba(197,204,214,0.06)";
    for (let i = 0; i < 12; i++) {
      const bx = i * 160 - (parNear % 160);
      ctx.fillRect(bx, 40, 8, horizon - 48);
    }
    ctx.fillStyle = "rgba(197,204,214,0.12)";
    ctx.fillRect(0, 36, cam.w, 3);
  } else if (theme === "chapel") {
    ctx.fillStyle = "#141318";
    for (let i = 0; i < 8; i++) {
      const bx = i * 220 - (parFar % 220) - 40;
      ctx.beginPath();
      ctx.moveTo(bx, horizon);
      ctx.lineTo(bx + 50, horizon - 180);
      ctx.lineTo(bx + 100, horizon);
      ctx.fill();
      ctx.fillStyle = "rgba(197,204,214,0.05)";
      ctx.fillRect(bx + 30, horizon - 160, 18, 90);
      ctx.fillStyle = "#141318";
    }
  } else if (theme === "docks") {
    ctx.fillStyle = "#121820";
    for (let i = 0; i < 16; i++) {
      const bx = i * 240 - (parFar % 240) - 60;
      const bh = 50 + ((i * 37) % 90);
      ctx.fillRect(bx, horizon - bh, 40, bh);
    }
    ctx.fillStyle = "#0e1418";
    ctx.fillRect(-24, horizon, cam.w + 48, cam.h + 48);
    ctx.fillStyle = "rgba(80,100,110,0.18)";
    for (let i = 0; i < 8; i++) {
      const wx = ((i * 180 + t * 12) % (cam.w + 40)) - 20;
      ctx.fillRect(wx, horizon + 10 + (i % 3) * 8, 60, 2);
    }
  } else if (theme === "foundry") {
    ctx.fillStyle = "#1a100c";
    ctx.fillRect(0, horizon, cam.w, cam.h);
    // Furnace mouths glow on the far wall behind the deck. All six share
    // one gradient (same y-range); it is rebuilt only when the horizon moves.
    const hz = Math.round(horizon);
    if (!foundryGrad || foundryGrad.key !== hz) {
      const g = ctx.createLinearGradient(0, hz - 92, 0, hz);
      g.addColorStop(0, "rgba(255,110,50,0)");
      g.addColorStop(1, "rgba(255,110,50,0.22)");
      foundryGrad = { key: hz, g };
    }
    for (let i = 0; i < 6; i++) {
      const gx = i * 240 - (parFar % 240) - 60;
      ctx.fillStyle = foundryGrad.g;
      ctx.fillRect(gx, hz - 92, 130, 92);
    }
    ctx.fillStyle = "#0d0705";
    for (let i = 0; i < 12; i++) {
      const cx = i * 300 - (parNear % 300) - 60;
      const ch = 70 + ((i * 47) % 110);
      ctx.fillRect(cx, horizon - ch, 90, ch);
    }
  } else if (theme === "railyard") {
    ctx.fillStyle = "#0e1122";
    ctx.fillRect(0, horizon, cam.w, cam.h);
    // Gantry cranes on the far tracks.
    ctx.fillStyle = "#101428";
    for (let i = 0; i < 10; i++) {
      const bx = i * 260 - (parFar % 260) - 40;
      ctx.fillRect(bx, horizon - 58, 22, 58);
      ctx.fillRect(bx - 32, horizon - 46, 140, 7);
    }
    // Yard lamps breathe on the near approach.
    for (let i = 0; i < 6; i++) {
      const lx = i * 380 - (parNear % 380) - 60;
      ctx.fillStyle = "rgba(160,190,255,0.1)";
      ctx.fillRect(lx, horizon - 128, 4, 128);
      const pulse = Math.max(0.05, 0.12 + Math.sin(t * 2 + i * 1.3) * 0.06);
      ctx.fillStyle = `rgba(160,190,255,${pulse})`;
      ctx.fillRect(lx - 4, horizon - 134, 12, 4);
    }
  } else if (theme === "lab") {
    ctx.fillStyle = "#0c140f";
    ctx.fillRect(0, 0, cam.w, cam.h);
    // Panel grid walls with a soft haze.
    ctx.fillStyle = "rgba(120,200,160,0.05)";
    for (let i = 0; i < 14; i++) {
      const px = i * 120 - (parNear % 120);
      ctx.fillRect(px, 0, 6, cam.h);
    }
    ctx.fillStyle = "rgba(120,200,160,0.1)";
    for (let i = 0; i < 9; i++) {
      const ly = i * 88;
      ctx.fillRect(0, ly, cam.w, 2);
    }
    // Ceiling light bars throb faintly.
    for (let i = 0; i < 8; i++) {
      const lx = i * 200 - (parNear % 200);
      const a = Math.max(0.04, 0.11 + Math.sin(t * 1.6 + i * 1.7) * 0.06);
      ctx.fillStyle = `rgba(170,240,200,${a})`;
      ctx.fillRect(lx, 0, 90, 7);
    }
  } else {
    ctx.fillStyle = theme === "keep" ? "#16141a" : "#151820";
    for (let i = 0; i < 20; i++) {
      const bx = i * 280 - (parFar % 280) - 80;
      const bh = 80 + ((i * 67) % 150);
      ctx.fillRect(bx, horizon - bh - 8, 150 + ((i * 13) % 80), bh);
    }
    ctx.fillStyle = theme === "keep" ? "#121018" : "#12151c";
    for (let i = 0; i < 24; i++) {
      const bx = i * 210 - (parNear % 210) - 40;
      const bh = 40 + ((i * 41) % 90);
      ctx.fillRect(bx, horizon - bh, 110 + ((i * 17) % 60), bh);
    }
    ctx.fillStyle = "#0e1015";
    ctx.fillRect(-24, horizon, cam.w + 48, cam.h + 48);
  }

  if (theme === "rain") {
    ctx.save();
    ctx.globalAlpha = 0.28;
    ctx.strokeStyle = "#9aa3b0";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < 50; i++) {
      const x = ((i * 73 + t * 380) % (cam.w + 20)) - 10;
      const y = ((i * 97 + t * 620) % (cam.h + 30)) - 10;
      ctx.moveTo(x, y);
      ctx.lineTo(x + 2, y + 12);
    }
    ctx.stroke();
    ctx.restore();
  }

  if (theme === "ash") {
    // Slow embers drifting up through the burned district.
    ctx.save();
    for (let i = 0; i < 34; i++) {
      const x = ((i * 111 + Math.sin(t * 0.6 + i) * 26 + t * 14) % (cam.w + 40)) - 20;
      const y = cam.h - ((i * 137 + t * 34) % (cam.h + 40)) + 20;
      ctx.globalAlpha = 0.25 + ((i * 7) % 10) / 28;
      ctx.fillStyle = i % 4 === 0 ? "#e08a5a" : "#a05a48";
      const s = i % 5 === 0 ? 2 : 1.4;
      ctx.fillRect(x, y, s, s);
    }
    ctx.restore();
  }

  if (theme === "foundry") {
    // Slow embers drifting up through the heat shimmer over the deck.
    ctx.save();
    for (let i = 0; i < 26; i++) {
      const x = ((i * 131 + Math.sin(t * 0.8 + i * 1.7) * 20 + t * 20) % (cam.w + 40)) - 20;
      const y = cam.h - ((i * 149 + t * 40) % (cam.h + 40)) + 20;
      ctx.globalAlpha = 0.16 + ((i * 7) % 10) / 30;
      ctx.fillStyle = i % 5 === 0 ? "#ffae6a" : "#e0704a";
      const s = i % 6 === 0 ? 2 : 1.3;
      ctx.fillRect(x, y, s, s);
    }
    ctx.restore();
  }
}

export function drawPlatforms(ctx: CanvasRenderingContext2D, cam: Cam, plats: Platform[]) {
  for (const p of plats) {
    const x = p.x - cam.x;
    const y = p.y - cam.y;
    if (x + p.w < -20 || x > cam.w + 20 || y + p.h < -20 || y > cam.h + 20) continue;
    if (p.bounce) {
      ctx.fillStyle = "#3a424c";
      roundRect(ctx, x, y, p.w, p.h, 4);
      ctx.fill();
      ctx.fillStyle = "#c5ccd6";
      ctx.fillRect(x + 4, y, p.w - 8, 3);
      ctx.strokeStyle = "rgba(197,204,214,0.45)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x + 8, y + p.h + 4);
      ctx.lineTo(x + p.w / 2, y + p.h + 10);
      ctx.lineTo(x + p.w - 8, y + p.h + 4);
      ctx.stroke();
      continue;
    }
    ctx.fillStyle = p.oneWay ? "#32363f" : COLORS.platform;
    roundRect(ctx, x, y, p.w, p.h, p.oneWay ? 3 : 4);
    ctx.fill();
    ctx.fillStyle = p.moving ? "#5a6270" : p.oneWay ? "#4a5160" : COLORS.platformTop;
    ctx.fillRect(x, y, p.w, 3);
    if (p.moving) {
      ctx.fillStyle = "rgba(197,204,214,0.25)";
      const mid = x + p.w / 2;
      ctx.fillRect(mid - 8, y + 6, 16, 2);
      ctx.fillRect(mid - 5, y + 10, 10, 2);
    }
    ctx.strokeStyle = "rgba(236,236,232,0.08)";
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

export function drawProps(ctx: CanvasRenderingContext2D, cam: Cam, props: Prop[]) {
  for (const p of props) {
    const x = p.x - cam.x;
    const y = p.y - cam.y;
    if (x + p.w < -20 || x > cam.w + 20 || y + p.h < -20 || y > cam.h + 20) continue;
    ctx.save();
    ctx.strokeStyle = "#4a4e58";
    ctx.fillStyle = "#2a2d36";
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    if (p.kind === "lamp") {
      ctx.beginPath();
      ctx.moveTo(x + p.w / 2, y + p.h);
      ctx.lineTo(x + p.w / 2, y + 10);
      ctx.stroke();
      ctx.fillStyle = "rgba(236,236,232,0.16)";
      ctx.beginPath();
      ctx.arc(x + p.w / 2, y + 8, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#8b8e98";
      ctx.stroke();
    } else if (p.kind === "rail") {
      ctx.strokeStyle = "#3a3e48";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + p.w, y);
      ctx.stroke();
    } else if (p.kind === "pipe") {
      ctx.fillStyle = "#2a322e";
      roundRect(ctx, x, y, p.w, p.h, 6);
      ctx.fill();
      ctx.strokeStyle = "#3a443e";
      ctx.stroke();
    } else if (p.kind === "antenna") {
      ctx.beginPath();
      ctx.moveTo(x + p.w / 2, y + p.h);
      ctx.lineTo(x + p.w / 2, y);
      ctx.moveTo(x, y + 12);
      ctx.lineTo(x + p.w, y + 12);
      ctx.moveTo(x + 2, y + 24);
      ctx.lineTo(x + p.w - 2, y + 24);
      ctx.stroke();
    } else if (p.kind === "window") {
      ctx.strokeStyle = "#3a3e48";
      roundRect(ctx, x, y, p.w, p.h, 2);
      ctx.stroke();
      ctx.fillStyle = "rgba(197,204,214,0.06)";
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(x + p.w / 2, y);
      ctx.lineTo(x + p.w / 2, y + p.h);
      ctx.moveTo(x, y + p.h / 2);
      ctx.lineTo(x + p.w, y + p.h / 2);
      ctx.stroke();
    } else if (p.kind === "banner") {
      ctx.fillStyle = "#3a2e2e";
      ctx.fillRect(x, y, p.w, p.h);
      ctx.fillStyle = "#c45c52";
      ctx.fillRect(x, y, p.w, 4);
    } else if (p.kind === "crate") {
      ctx.fillStyle = "#262830";
      ctx.fillRect(x, y, p.w, p.h);
      ctx.strokeStyle = "#3a3e48";
      ctx.strokeRect(x, y, p.w, p.h);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + p.w, y + p.h);
      ctx.moveTo(x + p.w, y);
      ctx.lineTo(x, y + p.h);
      ctx.stroke();
    } else if (p.kind === "vent") {
      ctx.fillStyle = "#24262c";
      ctx.fillRect(x, y, p.w, p.h);
      ctx.strokeStyle = "#3a3e48";
      for (let i = 1; i < 4; i++) {
        ctx.beginPath();
        ctx.moveTo(x + 4, y + (p.h * i) / 4);
        ctx.lineTo(x + p.w - 4, y + (p.h * i) / 4);
        ctx.stroke();
      }
    } else if (p.kind === "tank") {
      ctx.fillStyle = "#262a30";
      roundRect(ctx, x, y, p.w, p.h, 8);
      ctx.fill();
      ctx.strokeStyle = "#3a4048";
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x + 8, y + p.h * 0.4);
      ctx.lineTo(x + p.w - 8, y + p.h * 0.4);
      ctx.stroke();
    }
    ctx.restore();
  }
}

export function drawSpikes(ctx: CanvasRenderingContext2D, cam: Cam, spikes: Rect[]) {
  ctx.fillStyle = COLORS.spike;
  for (const s of spikes) {
    const x = s.x - cam.x;
    const y = s.y - cam.y;
    const count = Math.max(2, Math.floor(s.w / 14));
    const step = s.w / count;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const sx = x + i * step;
      ctx.moveTo(sx, y + s.h);
      ctx.lineTo(sx + step / 2, y);
      ctx.lineTo(sx + step, y + s.h);
    }
    ctx.closePath();
    ctx.fill();
  }
}

/**
 * Sector hazard zone visuals (Wave 0.2). Data-driven: the look is chosen
 * from the hazard's own schema (damage / slow / tick) rather than its id,
 * so hazards a later worker adds render sensibly with no draw change —
 * the id only picks the palette. `telegraph` is true during the 0.5 s
 * warning before a heavy burst tick (arc_surge): the zone flashes and
 * the arcs brighten. All motion is a pure function of (t, zone, index),
 * so the visuals are deterministic.
 */
export function drawHazard(
  ctx: CanvasRenderingContext2D,
  cam: Cam,
  hazard: SectorHazard,
  zone: Rect,
  t: number,
  telegraph: boolean,
) {
  const x = zone.x - cam.x;
  const y = zone.y - cam.y;
  const w = zone.w;
  const h = zone.h;
  if (x + w < 0 || x > cam.w || y + h < 0 || y > cam.h) return;
  const isSludge = hazard.id === "toxic_sludge" || (hazard.damagePerTick !== undefined && hazard.slowFactor === undefined && (hazard.tickIntervalMs ?? 0) <= 1000);
  const isMist = hazard.slowFactor !== undefined && hazard.damagePerTick === undefined;
  const isSurge = hazard.damagePerTick !== undefined && (hazard.tickIntervalMs ?? 0) >= 1500;
  ctx.save();

  if (isSludge) {
    // Toxic sludge: murky pool with rising bubbles.
    ctx.fillStyle = "rgba(96, 140, 60, 0.35)";
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = "rgba(140, 190, 80, 0.5)";
    ctx.fillRect(x, y, w, 3);
    const bubbles = Math.max(2, Math.floor(w / 46));
    for (let i = 0; i < bubbles; i++) {
      const bx = x + ((i * 47 + 13) % Math.max(1, w - 10)) + 5;
      const phase = (t * 0.9 + i * 1.7) % 1;
      const by = y + h - 4 - phase * (h - 8);
      const r = 2 + (i % 3);
      ctx.globalAlpha = 0.75 * (1 - phase);
      ctx.beginPath();
      ctx.arc(bx, by, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  } else if (isMist) {
    // Cryo mist: cold drifting bands, denser near the floor.
    for (let band = 0; band < 3; band++) {
      const drift = Math.sin(t * 0.6 + band * 2.1) * 14;
      const by = y + h * (0.25 + band * 0.28);
      ctx.fillStyle = `rgba(170, 210, 235, ${0.10 + band * 0.04})`;
      ctx.beginPath();
      ctx.ellipse(x + w / 2 + drift, by, w * 0.52, h * 0.16, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = "rgba(190, 225, 245, 0.10)";
    ctx.fillRect(x, y, w, h);
  } else if (isSurge) {
    // Arc surge: jagged conduits; the flash + arcs flare during telegraph.
    ctx.fillStyle = telegraph ? "rgba(120, 200, 255, 0.22)" : "rgba(120, 200, 255, 0.08)";
    ctx.fillRect(x, y, w, h);
    const arcs = Math.max(2, Math.floor(w / 90));
    for (let i = 0; i < arcs; i++) {
      const ax = x + ((i + 0.5) * w) / arcs;
      const top = y + 4;
      const bot = y + h - 4;
      const segs = 5;
      ctx.strokeStyle = telegraph ? "#cfeaff" : "rgba(140, 200, 255, 0.55)";
      ctx.lineWidth = telegraph ? 2.5 : 1.5;
      ctx.beginPath();
      ctx.moveTo(ax, top);
      for (let s = 1; s <= segs; s++) {
        const yy = top + ((bot - top) * s) / segs;
        const jog = Math.sin(t * 9 + i * 3.3 + s * 1.9) * 9;
        ctx.lineTo(ax + jog, yy);
      }
      ctx.stroke();
      // Floor nodes the arcs discharge from.
      ctx.fillStyle = telegraph ? "#e8f6ff" : "rgba(160, 210, 255, 0.7)";
      ctx.fillRect(ax - 3, bot - 2, 6, 4);
    }
    if (telegraph) {
      ctx.fillStyle = "#e8f6ff";
      ctx.font = "700 10px Outfit, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("⚡ SURGE INCOMING", x + w / 2, y - 6);
    }
  } else {
    // Generic fallback (any future hazard): shimmering warning zone.
    const pulse = 0.10 + 0.06 * Math.sin(t * 3);
    ctx.fillStyle = `rgba(226, 192, 122, ${pulse})`;
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = "rgba(226, 192, 122, 0.6)";
    ctx.setLineDash([6, 5]);
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
    ctx.setLineDash([]);
  }
  ctx.restore();
}

export function drawExit(ctx: CanvasRenderingContext2D, cam: Cam, exit: Rect, t: number, open: boolean) {
  const x = exit.x - cam.x;
  const y = exit.y - cam.y;
  ctx.save();
  ctx.strokeStyle = open ? COLORS.exit : "#4a4e58";
  ctx.lineWidth = 2;
  ctx.globalAlpha = open ? 0.85 + Math.sin(t * 3) * 0.15 : 0.45;
  roundRect(ctx, x, y, exit.w, exit.h, 6);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x + 10, y + 18);
  ctx.lineTo(x + exit.w - 10, y + 18);
  ctx.moveTo(x + 10, y + exit.h - 18);
  ctx.lineTo(x + exit.w - 10, y + exit.h - 18);
  ctx.stroke();
  if (open) {
    ctx.fillStyle = COLORS.exit;
    ctx.beginPath();
    ctx.arc(x + exit.w - 14, y + exit.h / 2, 3, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.moveTo(x + 16, y + exit.h / 2 - 8);
    ctx.lineTo(x + exit.w - 16, y + exit.h / 2 + 8);
    ctx.moveTo(x + exit.w - 16, y + exit.h / 2 - 8);
    ctx.lineTo(x + 16, y + exit.h / 2 + 8);
    ctx.stroke();
  }
  ctx.restore();
}

export function drawPickup(ctx: CanvasRenderingContext2D, cam: Cam, p: Pickup, t: number) {
  if (p.taken) return;
  const bob = Math.sin(t * 3 + p.bob) * 4;
  const x = p.x - cam.x + p.w / 2;
  const y = p.y - cam.y + p.h / 2 + bob;
  ctx.save();
  if (p.kind === "intel") {
    ctx.strokeStyle = COLORS.intel;
    ctx.fillStyle = "rgba(197,204,214,0.12)";
    ctx.lineWidth = 1.8;
    roundRect(ctx, x - 7, y - 8, 14, 16, 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - 4, y - 3);
    ctx.lineTo(x + 4, y - 3);
    ctx.moveTo(x - 4, y + 1);
    ctx.lineTo(x + 3, y + 1);
    ctx.stroke();
  } else if (p.kind === "armor") {
    // Armor plate: a small angled slab with a bold diagonal slash.
    ctx.translate(x, y);
    ctx.rotate(-0.35);
    ctx.strokeStyle = COLORS.armor;
    ctx.fillStyle = "rgba(174,191,200,0.22)";
    ctx.lineWidth = 2;
    roundRect(ctx, -8, -9, 16, 18, 3);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-5, -11);
    ctx.lineTo(-11, 0);
    ctx.moveTo(11, -11);
    ctx.lineTo(5, 0);
    ctx.moveTo(-5, 2);
    ctx.lineTo(5, 2);
    ctx.stroke();
  } else if (p.kind === "overdrive") {
    // Overdrive can: twin chevrons pulsing with charge.
    const throb = 1 + Math.sin(t * 6) * 0.12;
    ctx.strokeStyle = COLORS.overdrive;
    ctx.lineWidth = 2.4;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(x - 3 * throb, y - 5);
    ctx.lineTo(x + 3, y);
    ctx.lineTo(x - 3 * throb, y + 5);
    ctx.moveTo(x + 3 * throb, y - 5);
    ctx.lineTo(x + 9 + throb, y);
    ctx.lineTo(x + 3 * throb, y + 5);
    ctx.stroke();
    ctx.strokeStyle = "rgba(226,192,122,0.22)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(x, y, 12, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    ctx.strokeStyle = COLORS.health;
    ctx.lineWidth = 2.5;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x - 6, y);
    ctx.lineTo(x + 6, y);
    ctx.moveTo(x, y - 6);
    ctx.lineTo(x, y + 6);
    ctx.stroke();
    ctx.strokeStyle = "rgba(216,221,212,0.25)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(x, y, 11, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

type StickOpts = {
  x: number;
  y: number;
  facing: number;
  color: string;
  walk: number;
  grounded: boolean;
  vy: number;
  aim: number;
  recoil: number;
  squash: number;
  flash: number;
  gun: boolean;
  thick?: number;
  scale?: number;
  /** Forward tilt in radians (slide / wall grip). */
  lean?: number;
};

export function drawStick(ctx: CanvasRenderingContext2D, cam: Cam, o: StickOpts) {
  const s = o.scale ?? 1;
  const px = o.x - cam.x;
  const py = o.y - cam.y;
  const squash = o.squash || 1;
  ctx.save();
  ctx.translate(px, py);
  ctx.scale(o.facing >= 0 ? 1 : -1, 1);
  if (o.lean) ctx.rotate(o.lean);
  ctx.scale(s / squash, s * squash);
  if (o.flash > 0) ctx.globalAlpha = 0.45 + Math.sin(o.flash * 40) * 0.35;

  const lw = (o.thick ?? 2.4) * s;
  ctx.strokeStyle = o.color;
  ctx.fillStyle = o.color;
  ctx.lineWidth = lw;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const headR = 7;
  const headY = -42;
  const shoulderY = -32;
  const hipY = -16;

  const walk = o.grounded ? o.walk : 0;
  const swing = Math.sin(walk) * (o.grounded ? 10 : 4);
  const swing2 = Math.cos(walk) * (o.grounded ? 10 : 4);
  const air = o.grounded ? 0 : Math.max(-8, Math.min(10, -o.vy * 0.012));

  ctx.beginPath();
  ctx.moveTo(0, hipY);
  ctx.lineTo(-5 + swing * 0.15, -2);
  ctx.lineTo(-7 + swing, 0 + air * 0.2);
  ctx.moveTo(0, hipY);
  ctx.lineTo(5 - swing2 * 0.15, -2);
  ctx.lineTo(7 - swing2, 0 - air * 0.15);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(0, hipY);
  ctx.lineTo(0, shoulderY);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(0, headY, headR, 0, Math.PI * 2);
  ctx.stroke();

  const aim = o.facing >= 0 ? o.aim : Math.PI - o.aim;
  const recoil = o.recoil;
  const gunLen = 16;
  const armLen = 14;

  if (o.gun) {
    const ax = Math.cos(aim) * (armLen - recoil * 6);
    const ay = Math.sin(aim) * (armLen - recoil * 6);
    ctx.beginPath();
    ctx.moveTo(0, shoulderY);
    ctx.lineTo(ax, shoulderY + ay);
    ctx.stroke();
    ctx.lineWidth = lw + 1.2;
    ctx.beginPath();
    ctx.moveTo(ax, shoulderY + ay);
    ctx.lineTo(ax + Math.cos(aim) * gunLen, shoulderY + ay + Math.sin(aim) * gunLen);
    ctx.stroke();
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(0, shoulderY + 3);
    ctx.lineTo(ax * 0.55 - 2, shoulderY + ay * 0.55 + 4);
    ctx.stroke();
    if (o.recoil > 0.2) {
      ctx.fillStyle = "#f4f1ea";
      ctx.globalAlpha = o.recoil;
      const mx = ax + Math.cos(aim) * (gunLen + 4);
      const my = shoulderY + ay + Math.sin(aim) * (gunLen + 4);
      ctx.beginPath();
      ctx.moveTo(mx, my);
      ctx.lineTo(mx + Math.cos(aim - 0.5) * 10, my + Math.sin(aim - 0.5) * 10);
      ctx.lineTo(mx + Math.cos(aim + 0.5) * 10, my + Math.sin(aim + 0.5) * 10);
      ctx.closePath();
      ctx.fill();
    }
  } else {
    ctx.beginPath();
    ctx.moveTo(0, shoulderY);
    ctx.lineTo(-8 - swing * 0.2, shoulderY + 10);
    ctx.moveTo(0, shoulderY);
    ctx.lineTo(9 + swing2 * 0.2, shoulderY + 11);
    ctx.stroke();
  }

  // Hit flash: a white ghost of the head + spine over the body, strongest the
  // instant damage lands (engine sets flash=0.12 in damageEnemy). The base
  // alpha flicker above reads as a flinch; this reads as an impact.
  if (o.flash > 0) {
    const fa = Math.min(0.85, (o.flash / 0.12) * 0.85);
    ctx.globalAlpha = fa;
    ctx.strokeStyle = "#ffffff";
    ctx.fillStyle = "#ffffff";
    ctx.lineWidth = lw + 1;
    ctx.beginPath();
    ctx.arc(0, headY, headR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, hipY);
    ctx.lineTo(0, shoulderY);
    ctx.stroke();
  }

  ctx.restore();
}

export function drawPlayer(ctx: CanvasRenderingContext2D, cam: Cam, p: Player, colorOverride?: string) {
  const flash = p.invuln > 0 ? p.invuln : 0;
  const px = p.x + p.w / 2 - cam.x;
  const py = p.y + p.h - cam.y;
  const playerColor = colorOverride || COLORS.player;
  // Overdrive: warm phantom glow while the twin-muzzle charge is live.
  if (p.overdrive > 0) {
    ctx.save();
    ctx.globalAlpha = 0.14 + Math.sin(p.walk * 1.6) * 0.05;
    ctx.fillStyle = COLORS.overdrive;
    ctx.beginPath();
    ctx.arc(px, py - 20, 16, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha *= 0.7;
    ctx.beginPath();
    ctx.arc(px, py - 20, 23, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  // Armor plates: a small steel chevron hovering over the head.
  if (p.armor > 0) {
    ctx.save();
    ctx.strokeStyle = COLORS.armor;
    ctx.lineWidth = 1.8;
    ctx.lineJoin = "round";
    const hy = py - 50 - (p.armor - 1) * 4;
    for (let i = 0; i < p.armor; i++) {
      const oy = hy + i * 4;
      ctx.beginPath();
      ctx.moveTo(px, oy - 7);
      ctx.lineTo(px + 6, oy);
      ctx.lineTo(px, oy + 7);
      ctx.lineTo(px - 6, oy);
      ctx.closePath();
      ctx.stroke();
    }
    ctx.restore();
  }
  if (p.dash > 0) {
    ctx.save();
    ctx.globalAlpha = 0.25;
    drawStick(ctx, cam, {
      x: p.x + p.w / 2 - p.facing * 16,
      y: p.y + p.h,
      facing: p.facing,
      color: playerColor,
      walk: p.walk,
      grounded: p.grounded,
      vy: p.vy,
      aim: p.aim,
      recoil: p.recoil,
      squash: p.squash,
      flash: 0,
      gun: true,
    });
    ctx.restore();
  }
  // Rail spool: a crackling ball rides the muzzle while the shot charges.
  const wdef = WEAPONS[p.weapon];
  if (wdef.charge > 0 && p.charge > 0.02) {
    const t = Math.min(1, p.charge / wdef.charge);
    ctx.save();
    ctx.globalAlpha = 0.35 + t * 0.45;
    ctx.fillStyle = "#9fd8ff";
    ctx.beginPath();
    ctx.arc(px + Math.cos(p.aim) * 26, py - (p.h - 16) + Math.sin(p.aim) * 14, 2 + t * 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  if (p.wallSlide) {
    ctx.save();
    ctx.globalAlpha = 0.25;
    ctx.strokeStyle = "#c5ccd6";
    ctx.lineWidth = 1.4;
    for (let i = 0; i < 3; i++) {
      const sy = py - 8 - i * 10;
      ctx.beginPath();
      ctx.moveTo(px + (p.wallDir > 0 ? 6 : -6), sy);
      ctx.lineTo(px + (p.wallDir > 0 ? 13 : -13), sy - 6);
      ctx.stroke();
    }
    ctx.restore();
  }
  drawStick(ctx, cam, {
    x: p.x + p.w / 2,
    y: p.y + p.h,
    facing: p.facing,
    color: playerColor,
    walk: p.walk,
    grounded: p.grounded,
    vy: p.vy,
    aim: p.aim,
    recoil: p.recoil,
    squash: p.squash,
    flash,
    gun: true,
    lean: p.slide > 0 ? 1.15 : p.wallSlide ? -0.18 : 0,
  });

  // Operative Silhouettes & Class Specific Gear
  if (p.operative) {
    const op = p.operative;
    const facing = p.facing >= 0 ? 1 : -1;
    ctx.save();
    ctx.translate(px, py);
    ctx.scale(facing, 1);
    ctx.strokeStyle = op.accentColor || "#3a86ff";
    ctx.fillStyle = op.accentColor || "#3a86ff";
    ctx.lineWidth = 1.5;

    // Head accessories
    if (op.headExtra === "visor") {
      ctx.beginPath();
      ctx.arc(3, -43, 5, -0.4, 0.4);
      ctx.stroke();
    } else if (op.headExtra === "hood") {
      ctx.beginPath();
      ctx.moveTo(-6, -40);
      ctx.lineTo(-2, -50);
      ctx.lineTo(6, -44);
      ctx.stroke();
    } else if (op.headExtra === "heavy_helm") {
      ctx.strokeRect(-6, -48, 12, 12);
    } else if (op.headExtra === "goggles") {
      ctx.fillRect(2, -44, 4, 3);
    } else if (op.headExtra === "cap") {
      ctx.beginPath();
      ctx.moveTo(-6, -48);
      ctx.lineTo(8, -48);
      ctx.stroke();
    }

    // Body accessories
    if (op.bodyExtra === "cloak") {
      ctx.globalAlpha = 0.4;
      ctx.beginPath();
      ctx.moveTo(-3, -32);
      ctx.lineTo(-12, -14);
      ctx.lineTo(-2, -16);
      ctx.closePath();
      ctx.fill();
    } else if (op.bodyExtra === "heavy_plates") {
      ctx.strokeRect(-5, -30, 10, 12);
    }
    ctx.restore();
  }
}

/** Draw hovering automated companion drone near operative */
export function drawCompanionDrone(ctx: CanvasRenderingContext2D, cam: Cam, p: Player, droneDef: CompanionDef | undefined, t: number) {
  if (!droneDef) return;
  const px = p.x + p.w / 2 - cam.x;
  const py = p.y + p.h - cam.y;
  const hoverX = px - p.facing * 22 + Math.sin(t * 3) * 3;
  const hoverY = py - 46 + Math.cos(t * 2.5) * 4;

  ctx.save();
  ctx.strokeStyle = droneDef.silhouette?.lightColor || "#00f5d4";
  ctx.fillStyle = "rgba(20,24,35,0.85)";
  ctx.lineWidth = 1.6;

  // Drone Chassis
  ctx.beginPath();
  ctx.arc(hoverX, hoverY, 6, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Rotor / Antenna wings
  ctx.beginPath();
  ctx.moveTo(hoverX - 9, hoverY - 4);
  ctx.lineTo(hoverX + 9, hoverY - 4);
  ctx.stroke();

  // Active glowing scanner / lens
  ctx.fillStyle = droneDef.silhouette?.lightColor || "#00f5d4";
  ctx.beginPath();
  ctx.arc(hoverX + (p.facing >= 0 ? 3 : -3), hoverY, 2, 0, Math.PI * 2);
  ctx.fill();

  // Laser target pointer if combat/hunter
  if (droneDef.role === "combat" || droneDef.role === "hunter") {
    ctx.strokeStyle = "rgba(255, 0, 84, 0.25)";
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(hoverX, hoverY);
    ctx.lineTo(hoverX + p.facing * 120, hoverY);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.restore();
}

/** Render Boss attack telegraph warning zones and laser sightlines */
export function drawBossTelegraph(ctx: CanvasRenderingContext2D, cam: Cam, telegraph: { name: string; timer: number; maxTimer: number }, bossPos: { x: number; y: number; w: number; h: number }) {
  if (!telegraph) return;
  const bx = bossPos.x + bossPos.w / 2 - cam.x;
  const by = bossPos.y + bossPos.h / 2 - cam.y;
  const ratio = Math.max(0, Math.min(1, telegraph.timer / telegraph.maxTimer));

  ctx.save();
  // Danger zone radius expand/pulse
  ctx.strokeStyle = "rgba(255, 50, 70, 0.75)";
  ctx.fillStyle = "rgba(255, 50, 70, 0.15)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(bx, by, 70 * (1 - ratio * 0.5), 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Attack name warning tag
  ctx.font = "600 11px Outfit, sans-serif";
  ctx.fillStyle = "#ff4d6d";
  ctx.textAlign = "center";
  ctx.fillText(`WARNING: ${telegraph.name.toUpperCase()}`, bx, by - 40);
  ctx.restore();
}

function drawDrone(ctx: CanvasRenderingContext2D, cam: Cam, e: Enemy) {
  const x = e.x + e.w / 2 - cam.x;
  const y = e.y + e.h / 2 - cam.y;
  ctx.save();
  if (e.flash > 0) ctx.globalAlpha = 0.45 + Math.sin(e.flash * 40) * 0.35;
  ctx.strokeStyle = COLORS.drone;
  ctx.fillStyle = COLORS.drone;
  ctx.lineWidth = 2.2;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(x, y, 8, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x - 16, y - 10);
  ctx.lineTo(x - 4, y - 8);
  ctx.moveTo(x + 16, y - 10);
  ctx.lineTo(x + 4, y - 8);
  ctx.stroke();
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(x - 18, y - 10);
  ctx.lineTo(x - 8, y - 10);
  ctx.moveTo(x + 8, y - 10);
  ctx.lineTo(x + 18, y - 10);
  ctx.stroke();
  const ang = e.facing >= 0 ? 0 : Math.PI;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + Math.cos(ang) * 12, y + 2);
  ctx.stroke();
  ctx.restore();
}

function drawTurret(ctx: CanvasRenderingContext2D, cam: Cam, e: Enemy) {
  const x = e.x + e.w / 2 - cam.x;
  const y = e.y + e.h - cam.y;
  ctx.save();
  if (e.flash > 0) ctx.globalAlpha = 0.45 + Math.sin(e.flash * 40) * 0.35;
  ctx.fillStyle = COLORS.turret;
  ctx.strokeStyle = COLORS.turret;
  ctx.lineWidth = 2.4;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x - 12, y);
  ctx.lineTo(x + 12, y);
  ctx.lineTo(x + 8, y - 14);
  ctx.lineTo(x - 8, y - 14);
  ctx.closePath();
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y - 18, 6, 0, Math.PI * 2);
  ctx.stroke();
  const ang = e.facing >= 0 ? 0 : Math.PI;
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.moveTo(x, y - 18);
  ctx.lineTo(x + Math.cos(ang) * 16, y - 18);
  ctx.stroke();
  ctx.restore();
}

/** Shield trooper: plate-first walking wall. Front shots clink. */
function drawShield(ctx: CanvasRenderingContext2D, cam: Cam, e: Enemy) {
  drawStick(ctx, cam, {
    x: e.x + e.w / 2,
    y: e.y + e.h,
    facing: e.facing,
    color: COLORS.shield,
    walk: e.walk,
    grounded: e.grounded,
    vy: e.vy,
    aim: e.facing >= 0 ? 0 : Math.PI,
    recoil: 0,
    squash: e.squash,
    flash: e.flash,
    gun: false,
    thick: 2.6,
    scale: 1,
  });
  const x = e.x + e.w / 2 - cam.x;
  const y = e.y + e.h - cam.y;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(e.facing >= 0 ? 1 : -1, 1);
  ctx.globalAlpha = e.flash > 0 ? 0.6 + Math.sin(e.flash * 40) * 0.3 : 1;
  ctx.fillStyle = "rgba(159,182,192,0.34)";
  ctx.strokeStyle = COLORS.shield;
  ctx.lineWidth = 2.2;
  ctx.lineJoin = "round";
  // Riot plate rides just under the head on the facing side.
  ctx.beginPath();
  ctx.moveTo(6, -40);
  ctx.lineTo(24, -36);
  ctx.lineTo(24, -4);
  ctx.lineTo(6, 0);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  // Plate rivets + grip bar.
  ctx.fillStyle = COLORS.shield;
  ctx.beginPath();
  ctx.arc(14, -30, 1.6, 0, Math.PI * 2);
  ctx.arc(14, -18, 1.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(14, -14);
  ctx.lineTo(-2, -6);
  ctx.stroke();
  ctx.restore();
}

/** Gunner: planted heavy with a tri-barrel cannon. */
function drawGunner(ctx: CanvasRenderingContext2D, cam: Cam, e: Enemy) {
  drawStick(ctx, cam, {
    x: e.x + e.w / 2,
    y: e.y + e.h,
    facing: e.facing,
    color: COLORS.gunner,
    walk: e.walk,
    grounded: e.grounded,
    vy: e.vy,
    aim: e.facing >= 0 ? 0 : Math.PI,
    recoil: 0,
    squash: e.squash,
    flash: e.flash,
    gun: true,
    thick: 3,
    scale: 1.15,
  });
  const x = e.x + e.w / 2 - cam.x;
  const y = e.y + e.h - cam.y;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(e.facing >= 0 ? 1 : -1, 1);
  ctx.globalAlpha = e.flash > 0 ? 0.6 + Math.sin(e.flash * 40) * 0.3 : 1;
  // Backpack canister on the off side.
  ctx.fillStyle = "#6e4a3c";
  ctx.strokeStyle = COLORS.gunner;
  ctx.lineWidth = 2;
  roundRect(ctx, -16, -34, 12, 18, 4);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/** Boss: a two-storey mech frame with a cockpit weak spot and barrier bubble. */
function drawMech(ctx: CanvasRenderingContext2D, cam: Cam, e: Enemy, t: number) {
  const x = e.x + e.w / 2 - cam.x;
  const y = e.y + e.h - cam.y;
  const f = e.facing >= 0 ? 1 : -1;
  ctx.save();
  ctx.translate(x, y);
  if (e.flash > 0) ctx.globalAlpha = 0.5 + Math.sin(e.flash * 40) * 0.3;
  const body = e.phase === 3 ? "#e0705a" : e.phase === 2 ? "#d08a5a" : COLORS.brute;
  ctx.strokeStyle = body;
  ctx.fillStyle = body;
  ctx.lineWidth = 3.4;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  // Legs and hip yoke.
  ctx.beginPath();
  ctx.moveTo(-14, -36);
  ctx.lineTo(-22, -14);
  ctx.lineTo(-28, 0);
  ctx.moveTo(14, -36);
  ctx.lineTo(22, -14);
  ctx.lineTo(28, 0);
  ctx.moveTo(-14, -36);
  ctx.lineTo(14, -36);
  ctx.stroke();
  // Chassis.
  roundRect(ctx, -34, -82, 68, 48, 8);
  ctx.globalAlpha *= 0.9;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.stroke();
  // Shoulder missile pods.
  ctx.beginPath();
  ctx.moveTo(-34, -74);
  ctx.lineTo(-48, -70);
  ctx.lineTo(-46, -50);
  ctx.lineTo(-32, -52);
  ctx.moveTo(34, -74);
  ctx.lineTo(48, -70);
  ctx.lineTo(46, -50);
  ctx.lineTo(32, -52);
  ctx.stroke();
  // Cockpit weak spot.
  ctx.fillStyle = "#0d0f14";
  ctx.beginPath();
  ctx.arc(f * 8, -62, 10, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = e.phase === 3 ? "#ffd9a0" : "#8fd8ff";
  ctx.globalAlpha = 0.55 + Math.sin(t * 6) * 0.25;
  ctx.beginPath();
  ctx.arc(f * 8, -62, 6, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;
  // Gun arm.
  ctx.strokeStyle = body;
  ctx.lineWidth = 4.5;
  ctx.beginPath();
  ctx.moveTo(f * 26, -60);
  ctx.lineTo(f * 56, -54);
  ctx.stroke();
  if (e.shieldUp) {
    ctx.strokeStyle = "#8fd8ff";
    ctx.globalAlpha = 0.45 + Math.sin(t * 5) * 0.15;
    ctx.lineWidth = 2;
    ctx.setLineDash([7, 7]);
    ctx.beginPath();
    ctx.ellipse(0, -46, 60, 58, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 0.08;
    ctx.fillStyle = "#8fd8ff";
    ctx.fill();
  }
  ctx.restore();
}

/** Shield generator pylon: hex housing, pulsing core, tether up to the mech. */
function drawGen(ctx: CanvasRenderingContext2D, cam: Cam, e: Enemy, t: number) {
  const x = e.x + e.w / 2 - cam.x;
  const y = e.y + e.h / 2 - cam.y;
  ctx.save();
  if (e.flash > 0) ctx.globalAlpha = 0.5 + Math.sin(e.flash * 40) * 0.3;
  ctx.strokeStyle = "#8fd8ff";
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(x - 10, y - 16);
  ctx.lineTo(x + 10, y - 16);
  ctx.lineTo(x + 13, y + 14);
  ctx.lineTo(x - 13, y + 14);
  ctx.closePath();
  ctx.stroke();
  ctx.globalAlpha = 0.2 + Math.sin(t * 4 + e.id) * 0.12;
  ctx.strokeStyle = "#8fd8ff";
  ctx.setLineDash([5, 8]);
  ctx.beginPath();
  ctx.moveTo(x, y - 18);
  ctx.lineTo(x, y - 120);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalAlpha = 0.55 + Math.sin(t * 4 + e.id) * 0.25;
  ctx.fillStyle = "#8fd8ff";
  ctx.beginPath();
  ctx.arc(x, y, 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** Sniper aim beam: faint while tracking, solid red once the shot is locked. */
function drawSniperLaser(ctx: CanvasRenderingContext2D, cam: Cam, e: Enemy, t: number) {
  if (e.aimT <= 0.12) return;
  const locked = e.aimT >= SNIPER_AIM;
  const x = e.x + e.w / 2 + e.facing * 14 - cam.x;
  const y = e.y + 14 - cam.y;
  const tx = e.lx - cam.x;
  const ty = e.ly - cam.y;
  ctx.save();
  ctx.strokeStyle = locked ? "#e05a52" : COLORS.sniper;
  ctx.globalAlpha = locked ? 0.9 : Math.min(0.5, e.aimT * 0.6);
  ctx.lineWidth = locked ? 1.8 : 1;
  if (locked) {
    ctx.setLineDash([]);
    // Pulsing dot on the locked point.
    ctx.beginPath();
    ctx.arc(tx, ty, 3 + Math.sin(t * 30) * 1.2, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    ctx.setLineDash([6, 6]);
  }
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(tx, ty);
  ctx.stroke();
  ctx.restore();
}

export function drawEnemy(ctx: CanvasRenderingContext2D, cam: Cam, e: Enemy, t: number) {
  if (e.isTarget) {
    const x = e.x + e.w / 2 - cam.x;
    const y = e.y + e.h / 2 - cam.y;
    ctx.save();
    ctx.strokeStyle = COLORS.paper;
    ctx.globalAlpha = 0.35 + Math.sin(t * 4) * 0.15;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(x, y, Math.max(e.w, e.h) * 0.85, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
  if (e.kind === "mech") {
    drawMech(ctx, cam, e, t);
    return;
  }
  if (e.kind === "gen") {
    drawGen(ctx, cam, e, t);
    return;
  }
  if (e.kind === "drone") {
    drawDrone(ctx, cam, e);
    return;
  }
  if (e.kind === "turret") {
    drawTurret(ctx, cam, e);
    return;
  }
  if (e.kind === "shield") {
    drawShield(ctx, cam, e);
    return;
  }
  if (e.kind === "gunner") {
    drawGunner(ctx, cam, e);
    return;
  }
  if (e.kind === "sniper") {
    drawSniperLaser(ctx, cam, e, t);
    drawStick(ctx, cam, {
      x: e.x + e.w / 2,
      y: e.y + e.h,
      facing: e.facing,
      color: COLORS.sniper,
      walk: e.walk,
      grounded: e.grounded,
      vy: e.vy,
      aim: e.facing >= 0 ? 0 : Math.PI,
      recoil: 0,
      squash: e.squash,
      flash: e.flash,
      gun: true,
      thick: 2.3,
      scale: 1,
    });
    return;
  }
  const color =
    e.kind === "brute" ? COLORS.brute : e.kind === "shooter" ? COLORS.shooter : e.kind === "jumper" ? COLORS.jumper : COLORS.enemy;
  const scale = e.kind === "brute" ? 1.35 : e.kind === "jumper" ? 0.88 : 1;
  drawStick(ctx, cam, {
    x: e.x + e.w / 2,
    y: e.y + e.h,
    facing: e.facing,
    color,
    walk: e.walk,
    grounded: e.grounded,
    vy: e.vy,
    aim: e.facing >= 0 ? 0 : Math.PI,
    recoil: 0,
    squash: e.squash,
    flash: e.flash,
    gun: e.kind === "shooter" || e.kind === "brute",
    thick: e.kind === "brute" ? 3.2 : 2.3,
    scale,
  });
}

export function drawBullets(ctx: CanvasRenderingContext2D, cam: Cam, bullets: Bullet[]) {
  for (const b of bullets) {
    if (!b.alive) continue;
    if (b.x < cam.x - 32 || b.x > cam.x + cam.w + 32 || b.y < cam.y - 32 || b.y > cam.y + cam.h + 32) continue;
    const x = b.x - cam.x;
    const y = b.y - cam.y;
    // Rail: a full-strength beam from last frame's position to this one.
    if (b.kind === "rail") {
      ctx.save();
      ctx.strokeStyle = "#9fd8ff";
      ctx.globalAlpha = 0.3;
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(b.px - cam.x, b.py - cam.y);
      ctx.lineTo(x, y);
      ctx.stroke();
      ctx.globalAlpha = 0.95;
      ctx.lineWidth = 2.4;
      ctx.stroke();
      ctx.fillStyle = "#eaf8ff";
      ctx.beginPath();
      ctx.arc(x, y, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      continue;
    }
    // Grenades and missiles: a fat round with a fuse blink and a motion ghost.
    if (b.kind === "grenade" || b.kind === "missile") {
      const blink = b.fuse > 0 ? 0.45 + Math.abs(Math.sin(b.fuse * 12)) * 0.55 : 1;
      ctx.save();
      ctx.fillStyle = b.kind === "missile" ? "#c08a72" : "#8a8f7a";
      ctx.beginPath();
      ctx.arc(x, y, b.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = blink * 0.9;
      ctx.fillStyle = "#ff7a4d";
      ctx.beginPath();
      ctx.arc(x, y, b.r * 0.55, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 0.4;
      ctx.fillStyle = "#c9a44a";
      ctx.beginPath();
      ctx.arc(x - b.vx * 0.012, y - b.vy * 0.012, b.r * 0.85, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      continue;
    }
    // Tracer streak: three alpha-stepped segments tail→head stand in for a
    // per-bullet gradient — the same look at speed with zero allocation.
    const spd = Math.hypot(b.vx, b.vy) || 1;
    const len = Math.min(26, spd * 0.022);
    const tx = x - (b.vx / spd) * len;
    const ty = y - (b.vy / spd) * len;
    ctx.strokeStyle = b.fromPlayer ? COLORS.bullet : COLORS.enemyBullet;
    ctx.lineWidth = b.r * 0.9;
    for (let s = 0; s < 3; s++) {
      ctx.globalAlpha = ((s + 1) / 3) * 0.9;
      ctx.beginPath();
      ctx.moveTo(tx + (x - tx) * (s / 3), ty + (y - ty) * (s / 3));
      ctx.lineTo(tx + (x - tx) * ((s + 1) / 3), ty + (y - ty) * ((s + 1) / 3));
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = b.fromPlayer ? COLORS.bullet : COLORS.enemyBullet;
    ctx.beginPath();
    ctx.arc(x, y, b.r, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.35;
    ctx.beginPath();
    ctx.arc(x - b.vx * 0.012, y - b.vy * 0.012, b.r * 0.7, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
}

/** Lingering ink blots on world geometry; drawn between platforms and props. */
export function drawDecals(ctx: CanvasRenderingContext2D, cam: Cam, decals: Decal[]) {
  for (const d of decals) {
    if (!d.alive) continue;
    const a = d.life / d.max;
    if (a >= 1 || d.x < cam.x - 60 || d.x > cam.x + cam.w + 60 || d.y < cam.y - 60 || d.y > cam.y + cam.h + 60) continue;
    const x = d.x - cam.x;
    const y = d.y - cam.y;
    ctx.globalAlpha = Math.min(0.62, a * 0.6 + 0.12);
    ctx.fillStyle = "#3a3d46";
    ctx.beginPath();
    ctx.arc(x, y, d.r * (1 - a * 0.25), 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha *= 0.6;
    ctx.beginPath();
    ctx.arc(x - d.r * 0.35, y + d.r * 0.4, d.r * 0.45, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
}

export function drawParticles(ctx: CanvasRenderingContext2D, cam: Cam, parts: Particle[]) {
  for (const p of parts) {
    if (!p.alive) continue;
    if (p.x < cam.x - 56 || p.x > cam.x + cam.w + 56 || p.y < cam.y - 56 || p.y > cam.y + cam.h + 56) continue;
    const a = Math.max(0, p.life / p.max);
    const x = p.x - cam.x;
    const y = p.y - cam.y;
    ctx.globalAlpha = a;
    if (p.kind === "text") {
      // Floating text (score pops, HEADSHOT, streak banners): pop-in scale on
      // birth + dark outline so it reads over any background.
      ctx.fillStyle = p.color;
      const ageFrac = 1 - a;
      const pop = ageFrac < 0.15 ? 1 + 0.3 * (1 - ageFrac / 0.15) : 1;
      const s = Math.max(1, p.size) * pop;
      ctx.font = `800 ${Math.round(12 * s)}px Figtree, sans-serif`;
      ctx.textAlign = "center";
      ctx.strokeStyle = `rgba(0,0,0,${0.75 * a})`;
      ctx.lineWidth = 3;
      ctx.strokeText(p.text ?? "", x, y);
      ctx.fillText(p.text ?? "", x, y);
      ctx.textAlign = "left";
    } else if (p.kind === "flash") {
      // Muzzle flash: bright core with a soft halo.
      ctx.globalAlpha = a * 0.35;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(x, y, p.size * 3.6 * (1.4 - a), 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = a;
      ctx.beginPath();
      ctx.arc(x, y, p.size * 1.3, 0, Math.PI * 2);
      ctx.fill();
    } else if (p.kind === "muzzle") {
      // Directional cone down the barrel axis.
      const ang = p.ang ?? 0;
      const len = p.size * 5 * (1.15 - a * 0.4);
      ctx.globalAlpha = a * 0.95;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(ang - 0.34) * len, y + Math.sin(ang - 0.34) * len);
      ctx.lineTo(x + Math.cos(ang) * len * 1.35, y + Math.sin(ang) * len * 1.35);
      ctx.lineTo(x + Math.cos(ang + 0.34) * len, y + Math.sin(ang + 0.34) * len);
      ctx.closePath();
      ctx.fill();
    } else if (p.kind === "shell") {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(p.ang ?? 0);
      ctx.fillStyle = p.color;
      ctx.globalAlpha = a;
      ctx.fillRect(-2, -0.9, 4, 1.8);
      ctx.restore();
    } else if (p.kind === "ring") {
      ctx.globalAlpha = a * 0.6;
      ctx.strokeStyle = p.color;
      ctx.lineWidth = 2 + (1 - a) * 3;
      ctx.beginPath();
      ctx.arc(x, y, p.size * 6 * (1.25 - a), 0, Math.PI * 2);
      ctx.stroke();
    } else {
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(x, y, p.size * (p.kind === "ink" ? 1 + (1 - a) * 0.6 : 1), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
}

export function drawReticle(ctx: CanvasRenderingContext2D, x: number, y: number, spread: number, charge = 0) {
  const r = 3 + Math.max(0, spread) * 9;
  ctx.save();
  if (charge > 0) {
    ctx.strokeStyle = charge >= 0.999 ? "#9fd8ff" : "rgba(159,216,255,0.4)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, r + 6, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, charge));
    ctx.stroke();
  }
  ctx.strokeStyle = "rgba(236,236,232,0.85)";
  ctx.fillStyle = "rgba(236,236,232,0.9)";
  ctx.lineWidth = 1.4;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y, 1.4, 0, Math.PI * 2);
  ctx.fill();
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(a) * (r + 3), y + Math.sin(a) * (r + 3));
    ctx.lineTo(x + Math.cos(a) * (r + 7), y + Math.sin(a) * (r + 7));
    ctx.stroke();
  }
  ctx.restore();
}

/** Co-op pressure plates and the shutter gates they hold closed. */
export function drawPlates(
  ctx: CanvasRenderingContext2D,
  cam: Cam,
  plates: (Plate & { pressed: boolean })[],
  gates: Platform[],
  open: boolean[],
  t: number,
) {
  for (const pl of plates) {
    const x = pl.x - cam.x;
    const y = pl.y - cam.y;
    if (x < -80 || x > cam.w + 80 || y < -80 || y > cam.h + 80) continue;
    const h = Math.max(4, pl.h);
    ctx.save();
    ctx.fillStyle = pl.pressed ? "#80ceff" : "#3a3e4a";
    ctx.globalAlpha = pl.pressed ? 0.9 : 0.85;
    ctx.fillRect(x, y, pl.w, h);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = pl.pressed ? "#bdeaff" : "rgba(197,204,214,0.35)";
    ctx.lineWidth = 1.4;
    ctx.strokeRect(x + 0.5, y + 0.5, pl.w - 1, h - 1);
    if (!pl.pressed) {
      ctx.globalAlpha = 0.35 + Math.sin(t * 3 + pl.x) * 0.15;
      ctx.strokeStyle = "#80ceff";
      ctx.beginPath();
      ctx.arc(x + pl.w / 2, y + h / 2, 3.5, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }
  for (const g of gates) {
    if (g.gateGroup === undefined || open[g.gateGroup]) continue;
    const x = g.x - cam.x;
    const y = g.y - cam.y;
    if (x < -160 || x > cam.w + 160) continue;
    ctx.save();
    ctx.fillStyle = "#262a34";
    ctx.fillRect(x, y, g.w, g.h);
    ctx.strokeStyle = "rgba(128,206,255,0.5)";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x + 0.5, y + 0.5, g.w - 1, g.h - 1);
    ctx.globalAlpha = 0.3;
    ctx.fillStyle = "#80ceff";
    for (let i = 0; i < g.h - 4; i += 14) ctx.fillRect(x + 3, y + i + 3, Math.max(2, g.w - 6), 3);
    ctx.restore();
  }
}

/** Defend objective: a reactor with a health ring. */
export function drawCore(ctx: CanvasRenderingContext2D, cam: Cam, c: Core, t: number) {
  const x = c.x + c.w / 2 - cam.x;
  const y = c.y + c.h - cam.y;
  const orbY = y - c.h * 0.6;
  ctx.save();
  ctx.strokeStyle = "#7f8b96";
  ctx.lineWidth = 2.4;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x - c.w * 0.5, y);
  ctx.lineTo(x + c.w * 0.5, y);
  ctx.moveTo(x - c.w * 0.34, y);
  ctx.lineTo(x - c.w * 0.2, orbY);
  ctx.moveTo(x + c.w * 0.34, y);
  ctx.lineTo(x + c.w * 0.2, orbY);
  ctx.stroke();
  ctx.globalAlpha = c.flash > 0 ? 0.9 : 0.6 + Math.sin(t * 3) * 0.2;
  ctx.fillStyle = c.flash > 0 ? "#ff8a6a" : "#80ceff";
  ctx.beginPath();
  ctx.arc(x, orbY, c.w * 0.26, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 0.2;
  ctx.beginPath();
  ctx.arc(x, orbY, c.w * 0.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;
  const frac = Math.max(0, Math.min(1, c.hp / c.maxHp));
  ctx.strokeStyle = "rgba(0,0,0,0.45)";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(x, orbY, c.w * 0.5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = frac > 0.5 ? "#80ceff" : "#e05a52";
  ctx.beginPath();
  ctx.arc(x, orbY, c.w * 0.5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac);
  ctx.stroke();
  ctx.restore();
}

/** Escort target: a stick with their hands up until you reach them. */
export function drawHostage(ctx: CanvasRenderingContext2D, cam: Cam, h: Hostage, t: number) {
  drawStick(ctx, cam, {
    x: h.x + h.w / 2,
    y: h.y + h.h,
    facing: h.facing,
    color: h.freed ? "#80ceff" : "#7d8b96",
    walk: h.walk,
    grounded: h.grounded,
    vy: h.vy,
    aim: 0,
    recoil: 0,
    squash: 1,
    flash: 0,
    gun: false,
    thick: 2.1,
  });
  const x = h.x + h.w / 2 - cam.x;
  const y = h.y + h.h - cam.y;
  ctx.save();
  ctx.strokeStyle = "#80ceff";
  ctx.lineWidth = 1.3;
  if (!h.freed) {
    ctx.globalAlpha = 0.45 + Math.sin(t * 3 + h.bob) * 0.2;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(x - 18, y - 52, 36, 52);
  } else {
    ctx.globalAlpha = 0.7;
    ctx.beginPath();
    ctx.arc(x, y - 60, 4 + Math.sin(t * 4 + h.bob) * 1.2, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

export type HudInfo = {
  weapon: WeaponId;
  charge: number;
  chargeNeed: boolean;
  flash: number;
  dashReady: boolean;
  hasBoss: boolean;
  bossName: string;
  bossHp: number;
  bossMax: number;
  bossPhase: number;
  bossShield: boolean;
  hasCore: boolean;
  coreHp: number;
  coreMax: number;
  slowmo: number;
  coop: boolean;
  /** Total sticks in the online session (host included); 2..4 when coop. */
  coopPlayers?: number;
  /** Active sector hazard for the banner (Wave 0.2; absent = no hazard). */
  hazardName?: string;
  /** True during the 0.5 s burst telegraph (arc surge). */
  hazardTelegraph?: boolean;
  /** True while the player is slowed by the hazard. */
  hazardSlowed?: boolean;
};

/** Screen-space layer drawn after the world: hotbar, boss/core bars, slow-mo. */
export function drawHud(ctx: CanvasRenderingContext2D, w: number, h: number, info: HudInfo) {
  ctx.save();
  ctx.textAlign = "left";
  ctx.font = "700 10px Outfit, sans-serif";

  if (info.slowmo > 0) {
    const a = Math.min(1, info.slowmo / 0.3);
    slowmoVignette = cachedVignette(ctx, w, h, 0.18, 0.72, "10,30,46", 0.5 * a, slowmoVignette);
    ctx.fillStyle = slowmoVignette.g;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = `rgba(159,216,255,${0.6 * a})`;
    ctx.fillText("BULLET TIME", 18, h - 66);
  }

  // Feel overlays (kill flash, hurt vignette, streak banners): driven by the
  // FeelDirector singleton, fed by EventBus kills + engine->audio hurt/kill.
  drawFeelOverlays(ctx, w, h);

  const barW = Math.min(440, w - 80);
  const barX = (w - barW) / 2;
  if (info.hazardName) {
    // Hazard banner: always visible while a hazard is active in the room.
    const label = info.hazardTelegraph
      ? `${info.hazardName.toUpperCase()} — SURGE INCOMING`
      : info.hazardSlowed
        ? `${info.hazardName.toUpperCase()} — SLOWED`
        : `HAZARD: ${info.hazardName.toUpperCase()}`;
    const tw = label.length * 6.6 + 20;
    const bx = (w - tw) / 2;
    const by = info.hasBoss || info.hasCore ? 58 : 14;
    ctx.fillStyle = info.hazardTelegraph ? "rgba(120, 200, 255, 0.85)" : "rgba(0,0,0,0.55)";
    ctx.fillRect(bx, by, tw, 18);
    ctx.fillStyle = info.hazardTelegraph ? "#0a141c" : "#e8f6ff";
    ctx.textAlign = "center";
    ctx.fillText(label, w / 2, by + 13);
    ctx.textAlign = "left";
  }
  if (info.hasBoss) {
    ctx.fillStyle = "rgba(236,236,232,0.7)";
    ctx.fillText(info.bossName, barX, 24);
    ctx.fillStyle = "rgba(0,0,0,0.5)";
    ctx.fillRect(barX, 30, barW, 8);
    const frac = Math.max(0, Math.min(1, info.bossHp / info.bossMax));
    ctx.fillStyle = info.bossShield ? "#8fd8ff" : "#e0705a";
    ctx.fillRect(barX, 30, barW * frac, 8);
    ctx.fillStyle = "rgba(236,236,232,0.3)";
    ctx.fillRect(barX + barW * 0.33, 28, 1, 12);
    ctx.fillRect(barX + barW * 0.66, 28, 1, 12);
    ctx.fillStyle = info.bossShield ? "#8fd8ff" : "rgba(236,236,232,0.45)";
    ctx.fillText(info.bossShield ? `PHASE ${info.bossPhase} · SHIELDED` : `PHASE ${info.bossPhase}`, barX, 52);
  } else if (info.hasCore) {
    ctx.fillStyle = "rgba(236,236,232,0.7)";
    ctx.fillText("POWER CORE", barX, 24);
    ctx.fillStyle = "rgba(0,0,0,0.5)";
    ctx.fillRect(barX, 30, barW, 8);
    const frac = Math.max(0, Math.min(1, info.coreHp / info.coreMax));
    ctx.fillStyle = frac > 0.5 ? "#80ceff" : "#e05a52";
    ctx.fillRect(barX, 30, barW * frac, 8);
    ctx.fillStyle = "rgba(236,236,232,0.45)";
    ctx.fillText(`${Math.max(0, info.coreHp)} / ${info.coreMax}`, barX + barW + 8, 38);
  }

  // Weapon hotbar.
  const rowY = h - 40;
  let x = 18;
  for (const id of WEAPON_ORDER) {
    const def = WEAPONS[id];
    const active = id === info.weapon;
    const tw = def.short.length * 6.6 + 16;
    if (active) {
      ctx.fillStyle = "rgba(236,236,232,0.16)";
      ctx.fillRect(x, rowY - 12, tw, 18);
      ctx.fillStyle = "#ecece8";
    } else {
      ctx.fillStyle = "rgba(236,236,232,0.3)";
    }
    ctx.fillText(def.short, x + 8, rowY + 1);
    x += tw + 6;
  }
  const def = WEAPONS[info.weapon];
  ctx.fillStyle = info.flash > 0 ? "#f3c760" : "rgba(236,236,232,0.42)";
  ctx.fillText(`${def.name.toLowerCase()} · ${def.note}`, 18, h - 25);
  if (info.chargeNeed) {
    ctx.fillStyle = "rgba(0,0,0,0.5)";
    ctx.fillRect(18, h - 20, 130, 3);
    ctx.fillStyle = info.charge >= 0.999 ? "#9fd8ff" : "rgba(159,216,255,0.55)";
    ctx.fillRect(18, h - 20, 130 * info.charge, 3);
  }
  if (!info.dashReady) {
    ctx.fillStyle = "rgba(236,236,232,0.28)";
    ctx.fillText("dash recharging", 18, h - 9);
  }
  if (info.coop) {
    ctx.textAlign = "right";
    ctx.fillStyle = "#80ceff";
    const n = info.coopPlayers ?? 2;
    ctx.fillText(n > 2 ? `${n} PLAYERS ONLINE` : "P2 ONLINE", w - 18, h - 25);
  }
  ctx.restore();
}

/** Banner tier -> color (noir paper -> gold -> orange -> red). */
function bannerColor(tier: number): string {
  if (tier >= 6) return "#f0c070";
  if (tier >= 5) return "#e05a52";
  if (tier >= 4) return "#f0a05a";
  if (tier >= 3) return "#f3c760";
  return "#ecece8";
}

/**
 * Screen-space feel overlays, read from the FeelDirector singleton every
 * frame (called from drawHud, so it is live with zero engine changes):
 * kill flash, hurt vignette, streak banner, streak chip. Reduced motion
 * kills the flash; banners and the (softened) hurt vignette stay — they are
 * information, not shake.
 */
export function drawFeelOverlays(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.save();
  const hurt = feelDirector.getHurtAlpha();
  if (hurt > 0) {
    hurtVignette = cachedVignette(ctx, w, h, 0.3, 0.75, "160,40,30", hurt, hurtVignette);
    ctx.fillStyle = hurtVignette.g;
    ctx.fillRect(0, 0, w, h);
  }
  const flash = feelDirector.getKillFlashAlpha();
  if (flash > 0) {
    ctx.fillStyle = `rgba(243,199,96,${flash})`;
    ctx.fillRect(0, 0, w, h);
  }
  const banner = feelDirector.getBanner();
  if (banner) {
    const age = feelDirector.now() - banner.startedAt;
    const pop = age < 0.12 ? 1 + 0.35 * (1 - age / 0.12) : 1;
    const fade = age > banner.ttl - 0.3 ? Math.max(0, (banner.ttl - age) / 0.3) : 1;
    const size = Math.round((banner.tier >= 6 ? 44 : banner.tier >= 4 ? 36 : banner.tier >= 3 ? 30 : 22) * pop);
    const y = h * 0.3;
    ctx.textAlign = "center";
    ctx.globalAlpha = fade;
    ctx.font = `800 ${size}px Figtree, sans-serif`;
    ctx.strokeStyle = "rgba(0,0,0,0.8)";
    ctx.lineWidth = 4;
    ctx.strokeText(banner.text, w / 2, y);
    ctx.fillStyle = bannerColor(banner.tier);
    ctx.fillText(banner.text, w / 2, y);
    if (banner.sub) {
      ctx.font = "700 12px Outfit, sans-serif";
      ctx.fillStyle = "rgba(236,236,232,0.85)";
      ctx.strokeText(banner.sub, w / 2, y + 22);
      ctx.fillText(banner.sub, w / 2, y + 22);
    }
    ctx.globalAlpha = 1;
    ctx.textAlign = "left";
  }
  const chip = feelDirector.getStreakChip();
  if (chip && !banner) {
    ctx.textAlign = "right";
    ctx.font = "800 13px Figtree, sans-serif";
    ctx.fillStyle = "#f3c760";
    ctx.fillText(`STREAK x${chip.streak}`, w - 18, 24);
    ctx.fillStyle = "rgba(0,0,0,0.5)";
    ctx.fillRect(w - 118, 30, 100, 3);
    ctx.fillStyle = "#f3c760";
    ctx.fillRect(w - 118, 30, 100 * chip.frac, 3);
    ctx.textAlign = "left";
  }
  ctx.restore();
}

/**
 * World-space floating damage numbers (DamageNumberPool). Wired live:
 * engine.damageEnemy() emits 'enemy:damage', FeelDirector feeds its pool,
 * and engine.render() draws it right after drawParticles.
 */
export function drawDamageNumbers(ctx: CanvasRenderingContext2D, cam: Cam, numbers: DamageNumber[]) {
  for (const n of numbers) {
    const x = n.x - cam.x;
    const y = n.y - cam.y;
    if (x < -60 || x > cam.w + 60 || y < -60 || y > cam.h + 60) continue;
    ctx.save();
    ctx.font = `800 ${Math.round(12 * n.size)}px Figtree, sans-serif`;
    ctx.textAlign = "center";
    ctx.strokeStyle = "rgba(0,0,0,0.8)";
    ctx.lineWidth = 3;
    const label = n.heal ? `+${n.amount}` : `${n.amount}`;
    ctx.strokeText(label, x, y);
    ctx.fillStyle = n.color;
    ctx.fillText(label, x, y);
    ctx.restore();
  }
  ctx.textAlign = "left";
}


