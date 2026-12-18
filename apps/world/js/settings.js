/* Infinite Worlds · plus layer
 * settings.js — view / controls / performance / data / help panel + live settings.
 */
(function () {
  "use strict";
  var IW = window.IW;
  if (!IW) return;

  var engine = null;
  var fpsTimer = null;
  var fpsEl = null;

  function watchFps(container) {
    // One interval only: every render replaces the panel DOM, so clear the
    // previous timer before watching the new [data-fps] element.
    if (fpsTimer) {
      window.clearInterval(fpsTimer);
      fpsTimer = null;
    }
    fpsEl = container.querySelector("[data-fps]");
    if (!fpsEl) return;
    fpsTimer = window.setInterval(function () {
      if (!fpsEl || !document.body.contains(fpsEl)) {
        window.clearInterval(fpsTimer);
        fpsTimer = null;
        fpsEl = null;
        return;
      }
      fpsEl.textContent = Math.round(IW.perf ? IW.perf.fps : 0) || "--";
    }, 500);
  }

  function applyFov() {
    if (!engine || !engine.camera) return;
    var fov = Number(IW.settings.fov) || 66;
    if (Math.abs(engine.camera.fov - fov) > 0.01) {
      engine.camera.fov = fov;
      engine.camera.updateProjectionMatrix();
    }
  }

  function installLook() {
    if (!engine || !engine.controller) return;
    var c = engine.controller;
    if (c.__iwLookWrapped) return;
    var orig = c.look.bind(c);
    c.look = function (dx, dy) {
      return orig(dx, IW.settings.invertY ? -dy : dy);
    };
    c.__iwLookWrapped = true;
  }

  function applyAll() {
    applyFov();
    installLook();
  }

  function toggle(label, on, attr) {
    return (
      '<button type="button" class="iw-toggle' + (on ? " is-on" : "") + '" ' + attr + ' role="switch" aria-checked="' + (on ? "true" : "false") + '">' +
      "<span>" + label + "</span><i></i></button>"
    );
  }

  function section(title, inner) {
    return '<section class="iw-sec"><h3>' + title + "</h3>" + inner + "</section>";
  }

  function render(container) {
    if (!container) return;
    var s = IW.settings;
    var quality = engine ? engine.quality : "high";
    var auto = engine ? !!engine.autoQuality : true;
    var seed = IW.seed() || "";
    var jAll = (IW.journal && IW.journal.__all) || {};
    var worlds = Object.keys(jAll).length;
    var found = Object.keys(jAll).reduce(function (n, k) {
      return n + ((jAll[k].entries || []).length);
    }, 0);

    container.innerHTML =
      '<div class="iw-pane-head"><div><h2>Settings</h2><p class="iw-sub">Everything is stored on this device.</p></div></div>' +
      section(
        "View",
        '<label class="iw-field"><span>Field of view <b data-fov-out>' + s.fov + "°</b></span>" +
          '<input type="range" min="55" max="100" step="1" value="' + s.fov + '" data-set="fov" /></label>' +
          toggle("Invert look", s.invertY, 'data-toggle="invertY"')
      ) +
      section(
        "Controls",
        toggle("Gamepad support", s.gamepad, 'data-toggle="gamepad"') +
          '<label class="iw-field"><span>Gamepad look speed</span>' +
          '<input type="range" min="0.5" max="4" step="0.1" value="' + s.gamepadLook + '" data-set="gamepadLook" /></label>' +
          '<p class="iw-note">Keyboard and mouse always work. On touch screens: left pad moves, right side looks.</p>'
      ) +
      section(
        "Performance",
        '<div class="iw-seg iw-quality">' +
          ["low", "medium", "high"]
            .map(function (q) {
              return '<button type="button" data-quality="' + q + '" class="' + (quality === q && !auto ? "is-on" : "") + '">' + q + "</button>";
            })
            .join("") +
          "</div>" +
          toggle("Adaptive quality", auto, 'data-toggle="adaptive"') +
          '<p class="iw-note"><span data-fps>--</span> fps · quality adjusts itself when the frame rate drops.</p>'
      ) +
      section(
        "This world",
        '<div class="iw-kv"><span>Seed</span><code>' + IW.escape(seed) + "</code></div>" +
          '<div class="iw-row iw-wrap">' +
          '<button type="button" class="iw-btn" data-act="copy-seed">' + IW.icon("seed") + " Copy seed</button>" +
          '<button type="button" class="iw-btn" data-act="copy-link">' + IW.icon("compass") + " Copy world link</button>" +
          "</div>"
      ) +
      section(
        "Local data",
        '<div class="iw-kv"><span>Journal</span><span>' + found + " discoveries · " + worlds + " worlds</span></div>" +
          '<div class="iw-row iw-wrap">' +
          '<button type="button" class="iw-btn" data-act="reset-welcome">Show welcome again</button>' +
          '<button type="button" class="iw-btn iw-danger" data-act="wipe">Clear all local data</button>' +
          "</div>"
      ) +
      section(
        "Help",
        '<dl class="iw-keys">' +
          "<dt>Move</dt><dd>WASD / arrows · left stick</dd>" +
          "<dt>Look</dt><dd>Mouse · drag right side · right stick</dd>" +
          "<dt>Sprint / jump</dt><dd>Shift, Space · B, A</dd>" +
          "<dt>Journal / together</dt><dd>J · T</dd>" +
          "<dt>Ping / photo</dt><dd>Q · P</dd>" +
          "<dt>Interface / sound</dt><dd>G · M</dd>" +
          "<dt>This menu</dt><dd>? · Esc closes</dd>" +
          "</dl>" +
          '<p class="iw-note">Infinite Worlds ' + IW.version + " · multiplayer by WonderMP.</p>"
      );

    container.querySelectorAll("[data-set]").forEach(function (input) {
      input.addEventListener("input", function () {
        var key = input.getAttribute("data-set");
        var val = Number(input.value);
        IW.setSetting(key, val);
        if (key === "fov") {
          applyFov();
          var out = container.querySelector("[data-fov-out]");
          if (out) out.textContent = Math.round(val) + "°";
        }
      });
    });
    container.querySelectorAll("[data-toggle]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var key = btn.getAttribute("data-toggle");
        if (key === "adaptive") {
          if (engine) engine.setQuality(engine.quality, !engine.autoQuality);
          render(container);
          return;
        }
        var value = key === "invertY" ? !IW.settings.invertY ? true : false : !IW.settings[key];
        IW.setSetting(key, value);
        if (key === "invertY") installLook();
        render(container);
      });
    });
    container.querySelectorAll("[data-quality]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var q = btn.getAttribute("data-quality");
        if (engine) engine.setQuality(q, false);
        render(container);
      });
    });
    container.querySelectorAll("[data-act]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var act = btn.getAttribute("data-act");
        if (act === "copy-seed") {
          IW.copyText(seed).then(function (ok) {
            IW.toast(ok ? "Seed copied" : "Copy blocked by the browser", { icon: "check" });
          });
        } else if (act === "copy-link") {
          IW.copyText(IW.worldUrl(seed)).then(function (ok) {
            IW.toast(ok ? "World link copied" : "Copy blocked by the browser", { icon: "check" });
          });
        } else if (act === "reset-welcome") {
          IW.store.remove("iw:welcome:v1");
          IW.toast("Welcome screen will show on the next visit");
        } else if (act === "wipe") {
          if (!btn.__armed) {
            btn.__armed = true;
            btn.textContent = "Tap again to erase everything";
            return;
          }
          ["iw:journal:v1", "iw:settings:v1", "iw:welcome:v1"].forEach(IW.store.remove);
          try {
            localStorage.removeItem("wondermp_name");
          } catch (e) {}
          IW.toast("Local data cleared");
          window.setTimeout(function () {
            location.reload();
          }, 600);
        }
      });
    });

    watchFps(container);
  }

  IW.settingsUI = {
    init: function (eng) {
      engine = eng;
      applyAll();
    },
    render: render,
    applyFov: applyFov,
  };
})();
