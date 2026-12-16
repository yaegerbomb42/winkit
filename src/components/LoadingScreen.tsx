"use client";

import { useEffect, useState } from "react";

const RAMP = " .'`^\",:;Il!i><~+_-?][}{1)(|/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$";
const N = RAMP.length;
const LV = 12;

const STYLES: string[] = [];
function mk(rgb: string, a0: number, a1: number) {
  for (let i = 0; i < LV; i++) {
    STYLES.push(`rgba(${rgb},${(a0 + ((a1 - a0) * i) / (LV - 1)).toFixed(3)})`);
  }
}
mk("150,170,145", 0.16, 0.62); // background ripples
mk("255,196,61", 0.3, 1.0); // face (amber)
mk("255,244,214", 0.45, 1.0); // wink + sparkle (cream)

const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
const smooth = (e0: number, e1: number, x: number) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
const easeOut = (x: number) => 1 - Math.pow(1 - x, 3);

function hash(x: number, y: number, z: number) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * Full-screen ASCII-art shader-style winking loading screen ported from winkit-icon.html.
 * Plays on initial mount and fades out smoothly after the intro wink completes.
 */
export function LoadingScreen({ durationMs = 2600 }: { durationMs?: number }) {
  const [fading, setFading] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    const fadeTimer = window.setTimeout(() => setFading(true), durationMs);
    const doneTimer = window.setTimeout(() => setDone(true), durationMs + 500);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setFading(true);
        window.setTimeout(() => setDone(true), 300);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(doneTimer);
      window.removeEventListener("keydown", onKey);
    };
  }, [durationMs]);

  useEffect(() => {
    if (done) return;
    const canvas = document.getElementById("winkit-loading-canvas") as HTMLCanvasElement | null;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let W = 0;
    let H = 0;
    let dpr = 1;
    let fs = 14;
    let cw = 8;
    let chh = 17;
    let cols = 0;
    let rows = 0;
    let offX = 0;
    let offY = 0;
    let fx = 0;
    let fy = 0;
    let R = 100;
    let aa = 0.05;
    let ready = false;
    let cancelled = false;
    let rafId = 0;

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = window.innerWidth;
      H = window.innerHeight;
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      fs = clamp(Math.round(Math.min(W, H) / 40), 11, 17);
      ctx.font = `500 ${fs}px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      cw = ctx.measureText("M").width;
      chh = Math.round(fs * 1.2);
      cols = Math.ceil(W / cw);
      rows = Math.ceil(H / chh);
      offX = (W - cols * cw) / 2;
      offY = (H - rows * chh) / 2;
      fx = W / 2;
      fy = H / 2;
      R = Math.min(W * 0.36, H * 0.28);
      aa = ((cw + chh) * 0.5) / R;
    };

    const cov = (d: number) => clamp(0.5 - d / aa, 0, 1);

    const ellipse = (u: number, v: number, cx: number, cy: number, rx: number, ry: number) => {
      const qx = (u - cx) / rx;
      const qy = (v - cy) / ry;
      return cov((Math.hypot(qx, qy) - 1) * Math.min(rx, ry));
    };

    const arc = (u: number, v: number, cx: number, cy: number, rad: number, A: number, hw: number, up: boolean) => {
      const dx = u - cx;
      const dy = v - cy;
      let a = up ? Math.atan2(dx, -dy) : Math.atan2(dx, dy);
      a = clamp(a, -A, A);
      const nx = cx + rad * Math.sin(a);
      const ny = cy + (up ? -1 : 1) * rad * Math.cos(a);
      return cov(Math.hypot(u - nx, v - ny) - hw);
    };

    const WINK_DUR = 1.25;
    let t0 = 0;
    let winkStart = -1;
    let nextWink = 1.0;
    let wv = 0;

    const step = (t: number) => {
      if (winkStart < 0 && t >= nextWink) winkStart = t;
      wv = 0;
      if (winkStart >= 0) {
        const wp = (t - winkStart) / WINK_DUR;
        if (wp >= 1) {
          winkStart = -1;
          nextWink = t + 1.0 + Math.random() * 0.8;
        } else {
          wv = smooth(0, 0.14, wp) * (1 - smooth(0.62, 0.86, wp));
        }
      }
    };

    const render = (t: number) => {
      ctx.clearRect(0, 0, W, H);
      const ft = reduce ? 0 : t;
      const appearR = easeOut(clamp(t / 1.0, 0, 1)) * 1.7;
      const bgIn = clamp((t - 0.2) / 0.8, 0, 1);
      const rot = 0.035 * Math.sin(t * 0.9) + 0.07 * wv;
      const cs = Math.cos(rot);
      const sn = Math.sin(rot);
      const bob = 0.012 * Math.sin(t * 1.7);
      const hwRing = Math.max(0.035, aa * 0.75);
      const hwMouth = Math.max(0.045, aa * 0.75);
      const hwEye = Math.max(0.04, aa * 0.75);

      const sq = 1 - smooth(0, 0.7, wv);
      const ellMul = 1 - smooth(0.55, 0.9, wv);
      const arcMul = smooth(0.45, 0.9, wv);
      const wk = clamp(wv * 3, 0, 1);
      const smirk = 0.12 * wv;
      const sparkSz = 0.06 + 0.17 * wv;

      let lastSid = -1;
      for (let cy = 0; cy < rows; cy++) {
        const py = offY + (cy + 0.5) * chh;
        for (let cx = 0; cx < cols; cx++) {
          const px = offX + (cx + 0.5) * cw;
          const u0 = (px - fx) / R;
          const v0 = (py - fy) / R - bob;
          const r = Math.hypot(u0, v0);
          const u = u0 * cs - v0 * sn;
          const v = u0 * sn + v0 * cs;
          const am = clamp((appearR - r) / 0.35, 0, 1);

          let body = 0;
          if (r < 1 && am > 0) {
            const nz = Math.sqrt(1 - r * r);
            const lit = Math.max(0, -0.45 * u0 - 0.55 * v0 + 0.7 * nz);
            body = (0.07 + 0.3 * lit + 0.06 * Math.sin(u0 * 10 + ft * 1.4) * Math.sin(v0 * 9 - ft * 1.1)) * am;
            if (body < 0) body = 0;
          }

          let f = 0;
          let ac = 0;
          if (am > 0) {
            if (r > 0.8 && r < 1.2) f = cov(Math.abs(r - 0.985) - hwRing);

            if (v > -0.5 && v < 0.75 && u > -0.75 && u < 0.75) {
              if (u < 0) f = Math.max(f, ellipse(u, v, -0.36, -0.2, 0.11, 0.17));
              else if (u > 0.15 && v < 0.1) {
                let rc = 0;
                if (ellMul > 0) rc = ellipse(u, v, 0.36, -0.2, 0.11, 0.03 + 0.14 * sq) * ellMul;
                if (arcMul > 0) rc = Math.max(rc, arc(u, v, 0.36, -0.05, 0.15, 1.15, hwEye, true) * arcMul);
                f = Math.max(f, rc * (1 - wk));
                ac = Math.max(ac, rc * wk);
              }
              if (v > 0.05 && v < 0.75) {
                f = Math.max(f, arc(u, v + smirk * u, 0, -0.12, 0.62, 1.1, hwMouth, false));
              }
            }
          }

          if (wv > 0.03) {
            const a = Math.abs((u0 - 0.93) / sparkSz);
            const b = Math.abs((v0 + 0.8) / sparkSz);
            if (a < 1.3 && b < 1.3) {
              const th = Math.max((aa / sparkSz) * 0.6, 0.12);
              const arm1 = Math.max(0, 1 - a) * Math.exp(-(b / th) * (b / th));
              const arm2 = Math.max(0, 1 - b) * Math.exp(-(a / th) * (a / th));
              const gl = Math.exp(-(a * a + b * b) * 6);
              ac = Math.max(ac, Math.max(arm1, arm2, gl) * smooth(0, 0.5, wv));
            }
          }
          f *= am;

          let kind: number;
          let val: number;
          const ink = Math.max(body, f);
          if (ac > 0.03 && ac >= f * 0.9) {
            kind = 2;
            val = ac;
          } else if (ink > 0.02) {
            kind = 1;
            val = ink;
          } else {
            const wave = 0.5 + 0.5 * Math.sin(r * 6.5 - ft * 2.0);
            const bg = 0.22 * wave * wave * wave * smooth(2.8, 1.1, r) * bgIn;
            if (bg < 0.012) continue;
            kind = 0;
            val = bg;
          }

          const hc = hash(cx, cy, 0);
          const kk = reduce ? 0 : Math.floor(t * 5 + hc * 5);
          const hj = hash(cx, cy, kk + 1);
          const jit = (hj - 0.5) * (kind === 0 ? 4 : 3 + 10 * smooth(0.7, 1, val));
          let idx = Math.floor(val * (N - 1) + jit + 0.5);
          if (kind === 0) idx = Math.floor((val / 0.22) * 12 + jit * 0.5 + 0.5);
          if (idx <= 0) continue;
          if (idx > N - 1) idx = N - 1;

          const lv = Math.min(LV - 1, Math.floor((kind === 0 ? val / 0.22 : val) * LV));
          const sid = kind * LV + lv;
          if (sid !== lastSid) {
            ctx.fillStyle = STYLES[sid];
            lastSid = sid;
          }
          ctx.fillText(RAMP[idx], px, py);
        }
      }
    };

    const frame = (now: number) => {
      if (cancelled) return;
      rafId = requestAnimationFrame(frame);
      const t = Math.max(0, (now - t0) / 1000);
      step(t);
      render(t);
    };

    const fontP =
      document.fonts && document.fonts.load
        ? document.fonts.load('500 16px "JetBrains Mono"').catch(() => {})
        : Promise.resolve();

    Promise.race([fontP, new Promise<void>((res) => setTimeout(res, 1200))]).then(() => {
      if (cancelled) return;
      resize();
      ready = true;
      t0 = performance.now();
      rafId = requestAnimationFrame(frame);
    });

    let resizeQueued = false;
    const onResize = () => {
      if (!ready || resizeQueued) return;
      resizeQueued = true;
      requestAnimationFrame(() => {
        resizeQueued = false;
        resize();
      });
    };
    window.addEventListener("resize", onResize);

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", onResize);
    };
  }, [done]);

  if (done) return null;

  return (
    <div
      onClick={() => {
        setFading(true);
        window.setTimeout(() => setDone(true), 300);
      }}
      className={`fixed inset-0 z-50 cursor-pointer bg-[#0a0a09] transition-opacity duration-500 ${
        fading ? "pointer-events-none opacity-0" : "opacity-100"
      }`}
      aria-label="Winkit loading screen"
    >
      <div
        className="pointer-events-none fixed inset-0"
        style={{
          background:
            "radial-gradient(circle at 50% 50%, rgba(255, 196, 61, 0.09), transparent 48%), radial-gradient(circle at 50% 50%, transparent 55%, rgba(0, 0, 0, 0.55) 100%)",
        }}
      />
      <canvas id="winkit-loading-canvas" className="pointer-events-none fixed inset-0 h-full w-full" aria-hidden="true" />
    </div>
  );
}
