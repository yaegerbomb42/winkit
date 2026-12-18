/* Dweeb survival — local overlay on Infinite Worlds.
   Hostile blobs chase you across the current world seed. Hunger and night
   get worse the longer you last. K or the Survive dock button toggles it.
   Does not touch the minified world bundle. */
(function () {
  "use strict";
  var IW = window.IW;
  if (!IW) return;

  var active = false;
  var root = null;
  var canvas = null;
  var ctx = null;
  var keys = {};
  var state = null;
  var last = 0;

  function hash(s) {
    var h = 2166136261;
    var str = String(s || "world");
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  function rnd(seed) {
    var x = seed || 1;
    return function () {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
      return x / 4294967296;
    };
  }

  function fresh() {
    var rand = rnd(hash(IW.seed && IW.seed()));
    var berries = [];
    for (var i = 0; i < 8; i++) berries.push({ x: 40 + rand() * 720, y: 40 + rand() * 400, got: false });
    return {
      x: 400, y: 240, hp: 100, hunger: 100, t: 0, score: 0, dead: false, msg: "",
      berries: berries,
      foes: [
        { x: 80, y: 80, r: 16 },
        { x: 700, y: 80, r: 18 },
        { x: 120, y: 400, r: 14 },
      ],
      rand: rand,
    };
  }

  function ensure() {
    if (root) return;
    root = document.createElement("div");
    root.id = "iw-survive";
    root.hidden = true;
    root.innerHTML =
      '<style>#iw-survive{position:fixed;inset:0;z-index:80;background:#07080c;display:flex;flex-direction:column;align-items:center;justify-content:center;color:#e8e4d8;font:14px/1.4 system-ui,sans-serif}' +
      '#iw-survive[hidden]{display:none}#iw-survive canvas{background:#12151c;border:1px solid #3a3428;touch-action:none}' +
      '#iw-survive .bar{width:800px;max-width:96vw;display:flex;justify-content:space-between;margin-bottom:6px}</style>' +
      '<div class="bar"><span id="iw-sv-hud"></span><span>WASD move · Space punch · K close</span></div>' +
      '<canvas id="iw-sv-cv" width="800" height="480"></canvas>';
    document.body.appendChild(root);
    canvas = root.querySelector("canvas");
    ctx = canvas.getContext("2d");
    window.addEventListener("keyup", function (e) { keys[e.code] = false; });
  }

  function punch() {
    if (!state || state.dead) return;
    state.foes.forEach(function (f) {
      var dx = f.x - state.x, dy = f.y - state.y;
      if (dx * dx + dy * dy < 46 * 46) {
        f.hp = (f.hp || 3) - 1;
        f.x += dx * 0.4;
        f.y += dy * 0.4;
        if (f.hp <= 0) {
          state.score += 10;
          f.x = 40 + state.rand() * 720;
          f.y = 40 + state.rand() * 400;
          f.hp = 3;
          f.r = 14 + state.rand() * 8;
        }
      }
    });
  }

  function step(dt) {
    var s = state;
    if (!s || s.dead) return;
    var sp = 160 * dt;
    if (keys.KeyA || keys.ArrowLeft) s.x -= sp;
    if (keys.KeyD || keys.ArrowRight) s.x += sp;
    if (keys.KeyW || keys.ArrowUp) s.y -= sp;
    if (keys.KeyS || keys.ArrowDown) s.y += sp;
    s.x = Math.max(16, Math.min(784, s.x));
    s.y = Math.max(16, Math.min(464, s.y));
    s.t += dt;
    s.hunger = Math.max(0, s.hunger - dt * 2.2);
    if (s.hunger <= 0) s.hp -= dt * 8;
    var night = Math.floor(s.t / 25) % 2 === 1;
    var chase = night ? 78 : 48;
    s.foes.forEach(function (f) {
      var dx = s.x - f.x, dy = s.y - f.y;
      var d = Math.hypot(dx, dy) || 1;
      f.x += (dx / d) * chase * dt;
      f.y += (dy / d) * chase * dt;
      if (d < (f.r || 16) + 10) s.hp -= dt * (night ? 22 : 12);
    });
    s.berries.forEach(function (b) {
      if (b.got) return;
      if (Math.hypot(b.x - s.x, b.y - s.y) < 18) {
        b.got = true;
        s.hunger = Math.min(100, s.hunger + 28);
        s.hp = Math.min(100, s.hp + 8);
        s.score += 5;
      }
    });
    if (s.t > 20 && s.foes.length < 7 && Math.floor(s.t) % 15 === 0 && s.rand() < dt * 2) {
      s.foes.push({ x: s.rand() * 800, y: s.rand() * 480, r: 14, hp: 3 });
    }
    if (s.hp <= 0) {
      s.dead = true;
      s.msg = "The dweebs got you. " + Math.floor(s.t) + "s · score " + s.score + ". Space to retry.";
    }
  }

  function draw() {
    if (!ctx || !state) return;
    var s = state;
    var night = Math.floor(s.t / 25) % 2 === 1;
    ctx.fillStyle = night ? "#0c1018" : "#1a2218";
    ctx.fillRect(0, 0, 800, 480);
    s.berries.forEach(function (b) {
      if (b.got) return;
      ctx.fillStyle = "#c44b4b";
      ctx.beginPath();
      ctx.arc(b.x, b.y, 6, 0, 7);
      ctx.fill();
    });
    s.foes.forEach(function (f) {
      ctx.fillStyle = night ? "#6dff9a" : "#3ddc6a";
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r || 16, 0, 7);
      ctx.fill();
    });
    ctx.fillStyle = "#f2efe4";
    ctx.beginPath();
    ctx.arc(s.x, s.y, 10, 0, 7);
    ctx.fill();
    var hud = document.getElementById("iw-sv-hud");
    if (hud) {
      hud.textContent = s.dead
        ? s.msg
        : "HP " + Math.ceil(s.hp) + "  Hunger " + Math.ceil(s.hunger) + "  " + (night ? "Night" : "Day") + "  " + Math.floor(s.t) + "s  score " + s.score + (IW.seed ? "  seed " + IW.seed() : "");
    }
  }

  IW.survival = {
    get active() { return active; },
    toggle: function () {
      ensure();
      active = !active;
      root.hidden = !active;
      if (active) {
        state = fresh();
        last = 0;
        keys = {};
      }
    },
    onKey: function (e) {
      if (!active) return false;
      if (e.code === "KeyK") return false;
      keys[e.code] = true;
      if (e.code === "Space") {
        if (state && state.dead) state = fresh();
        else punch();
      }
      e.preventDefault();
      return true;
    },
    tick: function (now) {
      if (!active || !state) return;
      var dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
      last = now;
      if (dt) step(dt);
      draw();
    },
  };
})();
