/* Infinite Worlds · plus layer
 * photo.js — photo mode: hide the interface, frame a view, save or copy a shot.
 */
(function () {
  "use strict";
  var IW = window.IW;
  if (!IW) return;

  var engine = null;
  var active = false;
  var hidAppHud = false;
  var bar = null;

  function appHudVisible() {
    return !!document.querySelector('button[title="Generate a new world"]');
  }
  function pressG() {
    // The host app owns the interface visibility state; G is its public shortcut.
    ["keydown", "keyup"].forEach(function (type) {
      try {
        window.dispatchEvent(new KeyboardEvent(type, { code: "KeyG", key: "g", bubbles: true }));
      } catch (e) {}
    });
  }

  function ensureBar() {
    if (bar && document.body.contains(bar)) return bar;
    bar = IW.el(
      "div",
      { class: "iw-photobar", role: "toolbar", "aria-label": "Photo mode" },
      '<span class="iw-photobar-title">' + IW.icon("camera") + " Photo mode</span>" +
        '<button type="button" class="iw-btn iw-primary" data-photo="frame">Frame</button>' +
        '<button type="button" class="iw-btn" data-photo="postcard">Postcard</button>' +
        '<button type="button" class="iw-btn" data-photo="copy">Copy</button>' +
        '<button type="button" class="iw-btn iw-ghost" data-photo="exit">Exit <kbd>P</kbd></button>'
    );
    var ui = document.getElementById("iw-ui") || document.body;
    ui.appendChild(bar);
    bar.querySelectorAll("[data-photo]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var act = btn.getAttribute("data-photo");
        if (act === "exit") exit();
        else capture(act);
      });
    });
    return bar;
  }

  function enter() {
    if (active || !engine || !engine.profile) return;
    active = true;
    document.body.classList.add("iw-photo");
    ensureBar().classList.add("is-visible");
    // Hide the host HUD if it is showing, so the view is clean.
    hidAppHud = appHudVisible();
    if (hidAppHud) pressG();
    IW.toast("Photo mode · P to exit", { icon: "camera", timeout: 2200 });
  }

  function exit() {
    if (!active) return;
    active = false;
    document.body.classList.remove("iw-photo");
    if (bar) bar.classList.remove("is-visible");
    if (hidAppHud && !appHudVisible()) pressG();
    hidAppHud = false;
  }

  function toggle() {
    active ? exit() : enter();
  }

  function capture(kind) {
    if (!engine || !engine.profile || !engine.capture) return;
    var profile = engine.profile;
    var date = new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
    var type = kind === "postcard" ? "postcard" : "clean";
    engine
      .capture(type, { name: profile.name, seed: profile.seed, date: date })
      .then(function (blob) {
        if (kind === "copy") {
          IW.copyImage(blob).then(function (ok) {
            if (ok) IW.toast("Image copied", { icon: "check" });
            else {
              IW.toast("Copy not supported here · saving instead", { kind: "warn" });
              save(blob, profile);
            }
          });
          return;
        }
        save(blob, profile);
        IW.toast(type === "postcard" ? "Postcard saved" : "Frame saved", { icon: "check" });
      })
      .catch(function () {
        IW.toast("Capture failed in this browser", { kind: "warn" });
      });
  }

  function save(blob, profile) {
    var slug = String(profile.name || "infinite-worlds")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48);
    IW.download(blob, slug + "-" + profile.seed + ".png");
  }

  IW.photo = {
    init: function (eng) {
      engine = eng;
    },
    toggle: toggle,
    enter: enter,
    exit: exit,
    isActive: function () {
      return active;
    },
  };
})();
