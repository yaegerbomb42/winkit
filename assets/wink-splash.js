/* Winkit wink startup — restored from the original (Dec 14 LoadingScreen /
   winkit-icon.html): ASCII face, amber #ffc43d on #0a0a09, wink ~1s.
   Enhanced: once per session, click/Esc/typing skips, deep links skip,
   reduced-motion static, hard cap 1.8s, system monospace, no trackers. */
(() => {
  "use strict";
  try {
    if (sessionStorage.getItem("winkit.winked")) return;
    if (location.hash && location.hash !== "#") return;
    sessionStorage.setItem("winkit.winked", "1");
  } catch { /* private mode: still show once */ }
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const el = document.createElement("div");
  el.id = "wink-splash"; el.setAttribute("aria-hidden", "true");
  el.style.cssText = "position:fixed;inset:0;z-index:9999;background:#0a0a09;display:grid;place-items:center;transition:opacity .35s;cursor:pointer";
  el.innerHTML = '<pre id="wink-face" style="color:#ffc43d;font:700 clamp(28px,9vw,84px)/1.1 ui-monospace,Menlo,Consolas,monospace;margin:0;text-shadow:0 0 32px rgba(255,196,61,.45)">( o   o )\n   \\___/</pre>' +
    '<div style="position:absolute;bottom:12vh;color:#f5eeda;font:600 15px system-ui;letter-spacing:.14em">WINKIT</div>';
  const mount = () => { document.body.appendChild(el); animate(); };
  if (document.body) mount(); else addEventListener("DOMContentLoaded", mount);
  let done = false;
  function finish() {
    if (done) return; done = true;
    el.style.opacity = "0"; setTimeout(() => el.remove(), 380);
    removeEventListener("keydown", finish);
  }
  el.addEventListener("click", finish);
  addEventListener("keydown", finish);
  setTimeout(finish, reduce ? 500 : 1800);
  function animate() {
    const face = el.querySelector("#wink-face");
    if (!face || reduce) { if (face) face.textContent = "( -   o )\n   \\___/  ;)"; return; }
    const frames = [
      [0, "( o   o )\n   \\___/"], [650, "( o   o )\n   \\___/"],
      [1000, "( -   o )\n   \\___/  ;)"], [1450, "( -   o )\n   \\___/  ;)"],
      [1600, "( o   o )\n   \\___/"],
    ];
    for (const [t, f] of frames) setTimeout(() => { if (!done) face.textContent = f; }, t);
  }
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
