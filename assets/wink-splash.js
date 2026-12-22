/* Winkit wink startup — faithful vanilla port of the original
   apps/winkit/src/components/LoadingScreen.tsx (Dec 14): full-screen
   ASCII shader canvas, glyph-ramp SDF face (ring, ellipse eyes, arc
   mouth), amber #ffc43d on #0a0a09, 5Hz jitter shimmer, scale-in 1.0s,
   wink at t=1.0s for 1.25s (eye squash, head tilt, smirk, sparkle),
   2.6s + fade. Enhanced: once per session, click/Esc/typing skips,
   deep links skip, reduced-motion static frame, system monospace
   (no webfont tracker), DPR cap, visibility pause, resize-safe. */
(() => {
  "use strict";
  try {
    if (sessionStorage.getItem("winkit.winked")) return;
    if (location.hash && location.hash !== "#") return;
    sessionStorage.setItem("winkit.winked", "1");
  } catch { /* private mode: still show once */ }

  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const DURATION = reduce ? 600 : 2600;

  const el = document.createElement("div");
  el.id = "wink-splash";
  el.setAttribute("aria-hidden", "true");
  el.style.cssText = "position:fixed;inset:0;z-index:9999;background:#0a0a09;cursor:pointer;transition:opacity .5s ease";
  el.innerHTML =
    '<div style="position:absolute;inset:0;pointer-events:none;background:radial-gradient(circle at 50% 50%,rgba(255,196,61,.09),transparent 48%),radial-gradient(circle at 50% 50%,transparent 55%,rgba(0,0,0,.55) 100%)"></div>' +
    '<canvas id="winkit-loading-canvas" style="position:absolute;inset:0;width:100%;height:100%;pointer-events:none"></canvas>';

  let done = false, cancelled = false, rafId = 0;
  function finish() {
    if (done) return; done = true; cancelled = true;
    cancelAnimationFrame(rafId);
    el.style.opacity = "0"; el.style.pointerEvents = "none";
    setTimeout(() => el.remove(), 520);
    removeEventListener("keydown", finish);
  }
  el.addEventListener("click", finish);
  addEventListener("keydown", finish);
  setTimeout(finish, DURATION);

  const RAMP = " .'`^\",:;Il!i><~+_-?][}{1)(|/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$";
  const N = RAMP.length, LV = 12, STYLES = [];
  const mk = (rgb, a0, a1) => { for (let i = 0; i < LV; i++) STYLES.push(`rgba(${rgb},${(a0 + ((a1 - a0) * i) / (LV - 1)).toFixed(3)})`); };
  mk("150,170,145", 0.16, 0.62); // background ripples
  mk("255,196,61", 0.3, 1.0);    // face (amber)
  mk("255,244,214", 0.45, 1.0);  // wink + sparkle (cream)

  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
  const easeOut = (x) => 1 - Math.pow(1 - x, 3);
  function hash(x, y, z) {
    let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }

  function start() {
    const canvas = el.querySelector("#winkit-loading-canvas");
    const ctx = canvas && canvas.getContext("2d");
    if (!ctx) return;
    let W = 0, H = 0, fs = 14, cw = 8, chh = 17, cols = 0, rows = 0;
    let offX = 0, offY = 0, fx = 0, fy = 0, R = 100, aa = 0.05, ready = false;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = window.innerWidth; H = window.innerHeight;
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      fs = clamp(Math.round(Math.min(W, H) / 40), 11, 17);
      ctx.font = `500 ${fs}px ui-monospace, Menlo, Consolas, monospace`;
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      cw = ctx.measureText("M").width; chh = Math.round(fs * 1.2);
      cols = Math.ceil(W / cw); rows = Math.ceil(H / chh);
      offX = (W - cols * cw) / 2; offY = (H - rows * chh) / 2;
      fx = W / 2; fy = H / 2;
      R = Math.min(W * 0.42, H * 0.38);
      aa = ((cw + chh) * 0.5) / R;
    };
    const cov = (d) => clamp(0.5 - d / aa, 0, 1);
    const ellipse = (u, v, cx, cy, rx, ry) => cov((Math.hypot((u - cx) / rx, (v - cy) / ry) - 1) * Math.min(rx, ry));
    const arc = (u, v, cx, cy, rad, A, hw, up) => {
      const a = clamp(up ? Math.atan2(u - cx, -(v - cy)) : Math.atan2(u - cx, v - cy), -A, A);
      return cov(Math.hypot(u - (cx + rad * Math.sin(a)), v - (cy + (up ? -1 : 1) * rad * Math.cos(a))) - hw);
    };

    const WINK_DUR = 1.25;
    let winkStart = -1, nextWink = 1.0, wv = 0;
    const step = (t) => {
      if (winkStart < 0 && t >= nextWink) winkStart = t;
      wv = 0;
      if (winkStart >= 0) {
        const wp = (t - winkStart) / WINK_DUR;
        if (wp >= 1) { winkStart = -1; nextWink = t + 1.0 + Math.random() * 0.8; }
        else wv = smooth(0, 0.14, wp) * (1 - smooth(0.62, 0.86, wp));
      }
    };

    const render = (t) => {
      ctx.clearRect(0, 0, W, H);
      const ft = reduce ? 0 : t;
      const appearR = easeOut(clamp(t / 1.0, 0, 1)) * 1.7;
      const bgIn = clamp((t - 0.2) / 0.8, 0, 1);
      const rot = 0.035 * Math.sin(t * 0.9) + 0.07 * wv;
      const cs = Math.cos(rot), sn = Math.sin(rot);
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
          const u0 = (px - fx) / R, v0 = (py - fy) / R - bob;
          const r = Math.hypot(u0, v0);
          const u = u0 * cs - v0 * sn, v = u0 * sn + v0 * cs;
          const am = clamp((appearR - r) / 0.35, 0, 1);
          let body = 0;
          if (r < 1 && am > 0) {
            const nz = Math.sqrt(1 - r * r);
            const lit = Math.max(0, -0.45 * u0 - 0.55 * v0 + 0.7 * nz);
            body = Math.max(0, (0.07 + 0.3 * lit + 0.06 * Math.sin(u0 * 10 + ft * 1.4) * Math.sin(v0 * 9 - ft * 1.1)) * am);
          }
          let f = 0, ac = 0;
          if (am > 0) {
            if (r > 0.8 && r < 1.2) f = cov(Math.abs(r - 0.985) - hwRing);
            if (v > -0.5 && v < 0.75 && u > -0.75 && u < 0.75) {
              if (u < 0) f = Math.max(f, ellipse(u, v, -0.36, -0.2, 0.11, 0.17));
              else if (u > 0.15 && v < 0.1) {
                let rc = 0;
                if (ellMul > 0) rc = ellipse(u, v, 0.36, -0.2, 0.11, 0.03 + 0.14 * sq) * ellMul;
                if (arcMul > 0) rc = Math.max(rc, arc(u, v, 0.36, -0.05, 0.15, 1.15, hwEye, true) * arcMul);
                f = Math.max(f, rc * (1 - wk)); ac = Math.max(ac, rc * wk);
              }
              if (v > 0.05 && v < 0.75) f = Math.max(f, arc(u, v + smirk * u, 0, -0.12, 0.62, 1.1, hwMouth, false));
            }
          }
          if (wv > 0.03) {
            const a = Math.abs((u0 - 0.93) / sparkSz), b = Math.abs((v0 + 0.8) / sparkSz);
            if (a < 1.3 && b < 1.3) {
              const th = Math.max((aa / sparkSz) * 0.6, 0.12);
              const arm1 = Math.max(0, 1 - a) * Math.exp(-(b / th) * (b / th));
              const arm2 = Math.max(0, 1 - b) * Math.exp(-(a / th) * (a / th));
              const gl = Math.exp(-(a * a + b * b) * 6);
              ac = Math.max(ac, Math.max(arm1, arm2, gl) * smooth(0, 0.5, wv));
            }
          }
          f *= am;
          let kind, val;
          const ink = Math.max(body, f);
          if (ac > 0.03 && ac >= f * 0.9) { kind = 2; val = ac; }
          else if (ink > 0.02) { kind = 1; val = ink; }
          else {
            const wave = 0.5 + 0.5 * Math.sin(r * 6.5 - ft * 2.0);
            const bg = 0.22 * wave * wave * wave * smooth(2.8, 1.1, r) * bgIn;
            if (bg < 0.012) continue;
            kind = 0; val = bg;
          }
          const hc = hash(cx, cy, 0);
          const kk = reduce ? 0 : Math.floor(t * 5 + hc * 5);
          const jit = (hash(cx, cy, kk + 1) - 0.5) * (kind === 0 ? 4 : 3 + 10 * smooth(0.7, 1, val));
          let idx = kind === 0
            ? Math.floor((val / 0.22) * 12 + jit * 0.5 + 0.5)
            : Math.floor(val * (N - 1) + jit + 0.5);
          if (idx <= 0) continue;
          if (idx > N - 1) idx = N - 1;
          const lv = Math.min(LV - 1, Math.floor((kind === 0 ? val / 0.22 : val) * LV));
          const sid = kind * LV + lv;
          if (sid !== lastSid) { ctx.fillStyle = STYLES[sid]; lastSid = sid; }
          ctx.fillText(RAMP[idx], px, py);
        }
      }
    };

    resize(); ready = true;
    if (reduce) { step(1.45); render(1.45); return; } // static wink frame
    let t0 = performance.now(), pausedAt = 0;
    const frame = (now) => {
      if (cancelled) return;
      rafId = requestAnimationFrame(frame);
      const t = Math.max(0, (now - t0) / 1000);
      step(t); render(t);
    };
    rafId = requestAnimationFrame(frame);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) { pausedAt = performance.now(); cancelAnimationFrame(rafId); }
      else if (!cancelled) { t0 += performance.now() - pausedAt; rafId = requestAnimationFrame(frame); }
    });
    let resizeQueued = false;
    addEventListener("resize", () => {
      if (!ready || resizeQueued) return;
      resizeQueued = true;
      requestAnimationFrame(() => { resizeQueued = false; resize(); });
    });
  }

  const mount = () => { document.body.appendChild(el); start(); };
  if (document.body) mount(); else addEventListener("DOMContentLoaded", mount);

  // Micro-interaction hook: wink on demand (Start / verified delivery).
  window.winkitWink = () => {
    const n = document.createElement("div");
    n.textContent = ";)"; n.setAttribute("aria-hidden", "true");
    n.style.cssText = "position:fixed;right:22px;bottom:22px;z-index:9998;color:#ffc43d;font:700 34px ui-monospace,monospace;pointer-events:none;transition:opacity .6s,transform .6s";
    document.body.appendChild(n);
    requestAnimationFrame(() => { n.style.opacity = "0"; n.style.transform = "translateY(-14px) scale(1.25)"; });
    setTimeout(() => n.remove(), 700);
  };
})();
