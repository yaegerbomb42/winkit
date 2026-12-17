/* Infinite Worlds — additive a11y/perf layer.
   The app itself is a minified React+Three.js bundle inline in index.html;
   this file never touches its internals. It only:
   - respects prefers-reduced-motion (kills CSS transitions/animations,
     exposes window.__IW_REDUCED_MOTION__ for future bundle use),
   - adds focus-visible styling + aria labels to icon/text buttons that
     lack an accessible name, labels the WebGL canvas,
   - registers the service worker (guarded; failure is silent),
   - notes long tasks in console.debug (generation budget visibility).
   Everything is wrapped so a failure here cannot break the pod. */
(function () {
  "use strict";
  try {
    var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)");
    window.__IW_REDUCED_MOTION__ = !!(reduced && reduced.matches);

    var style = document.createElement("style");
    style.textContent = [
      ":focus-visible{outline:2px solid #d8c9a8!important;outline-offset:2px!important}",
      "@media (prefers-reduced-motion: reduce){*,*::before,*::after{animation-duration:0.01ms!important;animation-iteration-count:1!important;transition-duration:0.01ms!important;scroll-behavior:auto!important}}",
      ".iw-sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}"
    ].join("\n");
    document.head.appendChild(style);

    function labelControls(root) {
      var els = (root || document).querySelectorAll("button, input, select, textarea, canvas");
      els.forEach(function (el) {
        if (el.tagName === "CANVAS") {
          if (!el.getAttribute("aria-label")) {
            el.setAttribute("role", "img");
            el.setAttribute("aria-label",
              "Procedurally generated 3D world. Use W A S D to move, mouse to look, Shift to sprint, Space to jump, G for interface, M for sound.");
          }
          return;
        }
        if (!el.getAttribute("aria-label") && !el.getAttribute("aria-labelledby")) {
          var name = (el.getAttribute("title") || el.textContent || el.placeholder || "").trim();
          if (name) el.setAttribute("aria-label", name);
        }
      });
    }
    labelControls(document);
    if (window.MutationObserver) {
      var pending = false;
      new MutationObserver(function () {
        if (pending) return;
        pending = true;
        requestAnimationFrame(function () { pending = false; labelControls(document); });
      }).observe(document.getElementById("root") || document.body, { childList: true, subtree: true });
    }

    // Screen-reader-only controls summary (visual HUD already shows these).
    var sr = document.createElement("p");
    sr.className = "iw-sr-only";
    sr.textContent = "Infinite Worlds controls: W A S D move, mouse look (click canvas first), Shift sprint, Space jump, G toggle interface, M toggle ambient sound. Buttons for New World, Settings and Sound are in the corners.";
    document.body.appendChild(sr);

    // Generation-budget visibility: surface long tasks without affecting play.
    if (window.PerformanceObserver) {
      try {
        new PerformanceObserver(function (list) {
          list.getEntries().forEach(function (e) {
            if (e.duration > 200) console.debug("[infinite-worlds] long task " + Math.round(e.duration) + "ms (world generation/render)");
          });
        }).observe({ entryTypes: ["longtask"] });
      } catch (e) { /* longtask unsupported — fine */ }
    }

    if ("serviceWorker" in navigator && location.protocol.indexOf("http") === 0) {
      window.addEventListener("load", function () {
        navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(function () { /* offline shell optional */ });
      });
    }
  } catch (e) { /* enhancement layer must never break the pod */ }
})();
