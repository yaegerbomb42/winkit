/* Infinite Worlds · plus layer
 * util.js — tiny shared helpers (no build step, no dependencies).
 * Loaded as a classic script before the other iw-*.js files.
 */
(function () {
  "use strict";

  var IW = (window.IW = window.IW || {});
  IW.version = "2.0";

  /* ---------- DOM ---------- */
  IW.$ = function (sel, root) {
    return (root || document).querySelector(sel);
  };
  IW.$$ = function (sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  };
  IW.el = function (tag, attrs, html) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === "class") node.className = attrs[k];
        else if (k === "text") node.textContent = attrs[k];
        else if (k.indexOf("on") === 0 && typeof attrs[k] === "function") node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] != null) node.setAttribute(k, attrs[k]);
      });
    }
    if (html != null) node.innerHTML = html;
    return node;
  };
  IW.escape = function (s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  };

  /* ---------- storage ---------- */
  IW.store = {
    get: function (key, fallback) {
      try {
        var raw = localStorage.getItem(key);
        return raw == null ? fallback : JSON.parse(raw);
      } catch (e) {
        return fallback;
      }
    },
    set: function (key, value) {
      try {
        localStorage.setItem(key, JSON.stringify(value));
        return true;
      } catch (e) {
        return false;
      }
    },
    remove: function (key) {
      try {
        localStorage.removeItem(key);
      } catch (e) {}
    },
  };

  var SETTINGS_KEY = "iw:settings:v1";
  var defaults = {
    fov: 66,
    invertY: false,
    gamepad: true,
    gamepadLook: 1.6,
    name: "",
    hints: true,
  };
  var saved = IW.store.get(SETTINGS_KEY, {}) || {};
  IW.settings = Object.assign({}, defaults, saved);
  IW.saveSettings = function () {
    IW.store.set(SETTINGS_KEY, IW.settings);
  };
  IW.setSetting = function (key, value) {
    IW.settings[key] = value;
    IW.saveSettings();
    IW.emit("settings", key, value);
  };

  /* ---------- event bus ---------- */
  var listeners = {};
  IW.on = function (event, fn) {
    (listeners[event] || (listeners[event] = [])).push(fn);
    return function off() {
      IW.off(event, fn);
    };
  };
  IW.off = function (event, fn) {
    var list = listeners[event];
    if (!list) return;
    var i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  };
  IW.emit = function (event) {
    var args = Array.prototype.slice.call(arguments, 1);
    (listeners[event] || []).slice().forEach(function (fn) {
      try {
        fn.apply(null, args);
      } catch (e) {
        console.error("[IW] listener " + event, e);
      }
    });
  };

  /* ---------- small math ---------- */
  IW.clamp = function (v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  };
  IW.lerp = function (a, b, t) {
    return a + (b - a) * t;
  };
  IW.lerpAngle = function (a, b, t) {
    var d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
    if (d < -Math.PI) d += Math.PI * 2;
    return a + d * t;
  };
  IW.round = function (v, places) {
    var p = Math.pow(10, places || 0);
    return Math.round(v * p) / p;
  };
  IW.hash32 = function (str) {
    var h = 2166136261;
    str = String(str);
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  };
  IW.hue = function (str) {
    return IW.hash32(str) % 360;
  };
  IW.initials = function (name) {
    var parts = String(name || "?").trim().split(/\s+/);
    return ((parts[0] || "?")[0] + (parts.length > 1 ? parts[1][0] : "")).toUpperCase();
  };

  /* ---------- format ---------- */
  IW.fmtDist = function (m) {
    if (!isFinite(m)) return "—";
    return m < 1000 ? Math.round(m) + " m" : (m / 1000).toFixed(m < 10000 ? 1 : 0) + " km";
  };
  IW.fmtDate = function (ts) {
    try {
      return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    } catch (e) {
      return "";
    }
  };
  IW.fmtTime = function (ts) {
    try {
      return new Date(ts).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    } catch (e) {
      return "";
    }
  };
  IW.fmtHour = function (h) {
    if (!isFinite(h)) return "";
    var hh = Math.floor(((h % 24) + 24) % 24);
    var mm = Math.floor((h - Math.floor(h)) * 60);
    return String(hh).padStart(2, "0") + ":" + String(mm).padStart(2, "0");
  };

  /* ---------- clipboard / download ---------- */
  IW.copyText = function (text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(
        function () {
          return true;
        },
        function () {
          return legacyCopy(text);
        }
      );
    }
    return Promise.resolve(legacyCopy(text));
  };
  function legacyCopy(text) {
    try {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch (e) {
      return false;
    }
  }
  IW.download = function (blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 4000);
  };
  IW.copyImage = function (blob) {
    if (!navigator.clipboard || !window.ClipboardItem) return Promise.resolve(false);
    try {
      return navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]).then(
        function () {
          return true;
        },
        function () {
          return false;
        }
      );
    } catch (e) {
      return Promise.resolve(false);
    }
  };

  /* ---------- toast ---------- */
  IW.toast = function (text, opts) {
    opts = opts || {};
    var root = document.getElementById("iw-toasts");
    if (!root) {
      root = IW.el("div", { id: "iw-toasts", class: "iw-toasts" });
      document.body.appendChild(root);
    }
    while (root.children.length >= 4) root.removeChild(root.firstChild);
    var node = IW.el(
      "div",
      { class: "iw-toast" + (opts.kind ? " iw-toast-" + opts.kind : "") },
      '<span class="iw-toast-ico">' + IW.icon(opts.icon || "spark") + "</span>" +
        '<span class="iw-toast-text">' + IW.escape(text) + "</span>"
    );
    if (opts.actionLabel && typeof opts.onAction === "function") {
      var btn = IW.el("button", { type: "button", class: "iw-toast-action", text: opts.actionLabel });
      btn.addEventListener("click", function () {
        try {
          opts.onAction();
        } finally {
          dismiss();
        }
      });
      node.appendChild(btn);
    }
    root.appendChild(node);
    var timer = null;
    function dismiss() {
      if (!node.parentNode) return;
      window.clearTimeout(timer);
      node.classList.add("iw-toast-out");
      window.setTimeout(function () {
        node.remove();
      }, 260);
    }
    node.addEventListener("click", function (e) {
      if (e.target.closest(".iw-toast-action")) return;
      dismiss();
    });
    timer = window.setTimeout(dismiss, opts.timeout || 3600);
    return dismiss;
  };

  /* ---------- keyboard ---------- */
  IW.isTyping = function (target) {
    var t = target || (document.activeElement);
    if (!t) return false;
    var tag = (t.tagName || "").toLowerCase();
    return tag === "input" || tag === "textarea" || tag === "select" || t.isContentEditable;
  };
  IW.keyCode = function (e) {
    return e.code || e.key;
  };

  /* ---------- engine ---------- */
  // The host bundle keeps its engine instance in a React ref and never puts it
  // on window. Walk React's fiber tree (root container -> fibers -> hooks) and
  // pick the object that looks like the engine. Purely additive: neither the
  // bundle nor React is modified. Cached until the engine is disposed.
  var engineCache = null;
  function looksLikeEngine(v) {
    return !!(v && typeof v === "object" && v.profile && v.field && v.controller && v.renderer && v.camera);
  }
  function engineFromReact() {
    if (engineCache && !engineCache.disposed) return engineCache;
    engineCache = null;
    var root = document.getElementById("root");
    if (!root) return null;
    var key = null;
    Object.keys(root).some(function (k) {
      if (k.indexOf("__reactContainer$") === 0) {
        key = k;
        return true;
      }
      return false;
    });
    if (!key || !root[key]) return null;
    var seen = new Set();
    var stack = [root[key]];
    while (stack.length) {
      var fiber = stack.pop();
      if (!fiber || seen.has(fiber)) continue;
      seen.add(fiber);
      // Function components keep hooks in a linked list on memoizedState.
      var hook = fiber.memoizedState;
      for (var i = 0; hook && typeof hook === "object" && i < 100; i++) {
        var state = hook.memoizedState;
        if (state && typeof state === "object") {
          var candidate = state.current || state;
          if (looksLikeEngine(candidate)) {
            engineCache = candidate;
            return candidate;
          }
        }
        hook = hook.next;
      }
      if (fiber.child) stack.push(fiber.child);
      if (fiber.sibling) stack.push(fiber.sibling);
    }
    return null;
  }
  IW.engine = function () {
    var e = window.__IW_ENGINE__;
    if (e && !e.disposed) return e;
    e = engineFromReact();
    if (e) window.__IW_ENGINE__ = e;
    return e;
  };
  IW.ready = function () {
    var e = IW.engine();
    return !!(e && e.profile && e.field && e.controller);
  };
  IW.seed = function () {
    var e = IW.engine();
    return e && e.profile ? e.profile.seed : null;
  };
  IW.profile = function () {
    var e = IW.engine();
    return e && e.profile ? e.profile : null;
  };
  // Polls `test` until it returns something truthy, then calls `cb(value)`.
  // Bounded by default: after `timeout` ms (20 s unless overridden, 0 = wait
  // forever) it logs one warning and stops, so a missing engine leaves the
  // plus layer as a graceful no-op instead of an endless timer chain.
  IW.waitFor = function (test, cb, opts) {
    opts = opts || {};
    var interval = opts.interval || 120;
    var timeout = opts.timeout == null ? 20000 : opts.timeout;
    var label = opts.label || "condition";
    var start = Date.now();
    (function poll() {
      var value = null;
      try {
        value = test();
      } catch (e) {}
      if (value) return cb(value);
      if (timeout && Date.now() - start >= timeout) {
        console.warn("[IW] waitFor timed out after " + timeout + "ms: " + label);
        return;
      }
      window.setTimeout(poll, interval);
    })();
  };

  /* ---------- world URL ---------- */
  IW.worldUrl = function (seed) {
    var u = new URL(location.href);
    u.search = "";
    u.hash = "";
    u.searchParams.set("seed", seed || IW.seed() || "");
    return u.toString();
  };
  IW.inviteUrl = function (code) {
    var u = new URL(location.href);
    u.hash = "";
    u.searchParams.set("seed", IW.seed() || "");
    if (code) u.searchParams.set("room", String(code).toUpperCase());
    return u.toString();
  };
  IW.roomFromUrl = function () {
    try {
      return (new URLSearchParams(location.search).get("room") || "").toUpperCase() || null;
    } catch (e) {
      return null;
    }
  };

  /* ---------- inline SVG icons (16px, stroke-based) ---------- */
  var ICONS = {
    journal: '<path d="M3 2.5h7.5A2.5 2.5 0 0 1 13 5v8.5H5.5A2.5 2.5 0 0 1 3 11V2.5Z"/><path d="M3 11a2.5 2.5 0 0 1 2.5-2.5H13"/><path d="M6 5.5h4"/>',
    users: '<circle cx="6" cy="5.5" r="2.2"/><path d="M2.2 13c.3-2.4 1.9-3.7 3.8-3.7s3.5 1.3 3.8 3.7"/><path d="M10.5 4.1a2.2 2.2 0 0 1 0 4.2"/><path d="M11.8 9.6c1.5.4 2.4 1.6 2.6 3.4"/>',
    ping: '<circle cx="8" cy="8" r="2"/><circle cx="8" cy="8" r="5"/><path d="M8 1v2M8 13v2M1 8h2M13 8h2"/>',
    camera: '<path d="M2.5 5.5h2l1-1.8h5l1 1.8h2v7h-11v-7Z"/><circle cx="8" cy="9" r="2.6"/>',
    menu: '<path d="M2.5 5h11M2.5 8h11M2.5 11h11"/><circle cx="5.5" cy="5" r="1.3" fill="currentColor" stroke="none"/><circle cx="10.5" cy="8" r="1.3" fill="currentColor" stroke="none"/><circle cx="6.5" cy="11" r="1.3" fill="currentColor" stroke="none"/>',
    spark: '<path d="M8 1.5 9.6 6.4 14.5 8 9.6 9.6 8 14.5 6.4 9.6 1.5 8 6.4 6.4 8 1.5Z"/>',
    check: '<path d="m2.5 8.5 3.5 3.5 7-7.5"/>',
    pin: '<path d="M8 14.5s5-4.6 5-8.5a5 5 0 0 0-10 0c0 3.9 5 8.5 5 8.5Z"/><circle cx="8" cy="6" r="1.8"/>',
    crown: '<path d="M2.5 5.5 5 8l3-5 3 5 2.5-2.5-1 7h-9l-1-7Z"/>',
    close: '<path d="m3.5 3.5 9 9M12.5 3.5l-9 9"/>',
    arrow: '<path d="M8 2.5 12 9H4l4-6.5Z"/>',
    gamepad: '<path d="M4.7 5.5h6.6a4 4 0 0 1 3.7 5.4l-.4 1a1.8 1.8 0 0 1-3 .5L10 11H6l-1.6 1.4a1.8 1.8 0 0 1-3-.5l-.4-1a4 4 0 0 1 3.7-5.4Z"/><path d="M5.5 8v2M4.5 9h2M10.5 8.6h.01M11.7 9.8h.01"/>',
    compass: '<circle cx="8" cy="8" r="6.2"/><path d="m10.8 5.2-1.6 4-4 1.6 1.6-4 4-1.6Z"/>',
    seed: '<path d="M8 14c3.5-2.4 5-5 4.5-8.5C10 5.2 8.4 5 8 2.5 7.6 5 6 5.2 3.5 5.5 3 9 4.5 11.6 8 14Z"/><path d="M8 6.5V14"/>',
    eye: '<path d="M1.5 8S4 3.8 8 3.8 14.5 8 14.5 8 12 12.2 8 12.2 1.5 8 1.5 8Z"/><circle cx="8" cy="8" r="2.4"/>',
  };
  IW.icon = function (name, cls) {
    var body = ICONS[name] || ICONS.spark;
    return (
      '<svg class="iw-ico' + (cls ? " " + cls : "") + '" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round">' +
      body +
      "</svg>"
    );
  };
})();
