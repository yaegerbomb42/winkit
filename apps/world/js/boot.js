/* Infinite Worlds · plus layer
 * boot.js — builds the overlay UI, wires shortcuts, runs the enhancement loop.
 */
(function () {
  "use strict";
  var IW = window.IW;
  if (!IW) return;

  var engine = null;
  var panel = null;
  var welcome = null;
  var activeTab = null;
  var lastSeed = null;
  var fps = 60;
  var lastFrame = 0;
  var lastSeedCheck = 0;
  var lastFpsUpdate = 0;

  IW.perf = { fps: 60 };

  function appHudVisible() {
    return !!document.querySelector('button[title="Generate a new world"]');
  }

  /* ================= UI skeleton ================= */

  function buildUI() {
    if (document.getElementById("iw-ui")) return;
    var dockBtn = function (kind, icon, label, extra) {
      return (
        '<button type="button" class="iw-dock-btn" data-iw-' + (kind === "tab" ? 'tab="' + icon.key + '"' : 'act="' + icon.key + '"') +
        ' title="' + IW.escape(icon.title) + '" aria-label="' + IW.escape(icon.title) + '">' +
        '<span class="iw-dock-ico">' + IW.icon(icon.icon) + "</span>" +
        '<span class="iw-dock-label">' + label + "</span>" +
        (extra || "") +
        "</button>"
      );
    };
    var ui = IW.el("div", { id: "iw-ui" });
    ui.innerHTML =
      '<div id="iw-presence" class="iw-presence" aria-hidden="true"></div>' +
      '<div id="iw-toasts" class="iw-toasts" aria-live="polite"></div>' +
      '<div id="iw-dock" class="iw-dock" role="toolbar" aria-label="World tools">' +
      dockBtn("tab", { key: "journal", icon: "journal", title: "Field journal (J)" }, "Journal", '<i class="iw-badge" data-jbadge hidden>0</i>') +
      dockBtn("tab", { key: "together", icon: "users", title: "Explore together (T)" }, "Together", '<i class="iw-live-dot" data-mpdot hidden></i>') +
      dockBtn("act", { key: "ping", icon: "ping", title: "Ping ahead (Q)" }, "Ping") +
      dockBtn("act", { key: "photo", icon: "camera", title: "Photo mode (P)" }, "Photo") +
      dockBtn("act", { key: "survive", icon: "gamepad", title: "Dweeb survival (K)" }, "Survive") +
      dockBtn("tab", { key: "menu", icon: "menu", title: "Settings & help (?)" }, "Menu") +
      "</div>" +
      '<aside id="iw-panel" class="iw-panel" aria-label="World panel" hidden>' +
      '<div class="iw-panel-top">' +
      '<div class="iw-tabs" role="tablist">' +
      '<button type="button" role="tab" data-iw-tab="journal">Journal</button>' +
      '<button type="button" role="tab" data-iw-tab="together">Together</button>' +
      '<button type="button" role="tab" data-iw-tab="menu">Menu</button>' +
      "</div>" +
      '<button type="button" class="iw-icon-btn" data-iw-close aria-label="Close panel">' + IW.icon("close") + "</button>" +
      "</div>" +
      '<div class="iw-panel-body">' +
      '<section class="iw-pane" data-iw-pane="journal"></section>' +
      '<section class="iw-pane" data-iw-pane="together" hidden></section>' +
      '<section class="iw-pane" data-iw-pane="menu" hidden></section>' +
      "</div>" +
      "</aside>" +
      '<div id="iw-welcome" class="iw-welcome" hidden></div>';
    document.body.appendChild(ui);

    panel = document.getElementById("iw-panel");
    welcome = document.getElementById("iw-welcome");

    ui.addEventListener("click", function (e) {
      var tabBtn = e.target.closest("[data-iw-tab]");
      if (tabBtn) {
        toggleTab(tabBtn.getAttribute("data-iw-tab"));
        return;
      }
      var actBtn = e.target.closest("[data-iw-act]");
      if (actBtn) {
        var act = actBtn.getAttribute("data-iw-act");
        if (act === "ping") IW.mp.placePing();
        else if (act === "survive" && IW.survival) IW.survival.toggle();
        else if (act === "photo") IW.photo.toggle();
        return;
      }
      if (e.target.closest("[data-iw-close]")) closePanel();
    });
  }

  /* ================= panel ================= */

  function openTab(tab) {
    if (!panel) return;
    activeTab = tab;
    panel.hidden = false;
    panel.classList.add("is-open");
    IW.$$("[data-iw-pane]", panel).forEach(function (pane) {
      pane.hidden = pane.getAttribute("data-iw-pane") !== tab;
    });
    IW.$$("[data-iw-tab]", panel).forEach(function (btn) {
      var on = btn.getAttribute("data-iw-tab") === tab;
      btn.classList.toggle("is-on", on);
      btn.setAttribute("aria-selected", on ? "true" : "false");
    });
    IW.$$("#iw-dock [data-iw-tab]").forEach(function (btn) {
      btn.classList.toggle("is-active", btn.getAttribute("data-iw-tab") === tab);
    });
    renderActive();
  }
  function closePanel() {
    if (!panel) return;
    activeTab = null;
    panel.classList.remove("is-open");
    panel.hidden = true;
    IW.$$("#iw-dock [data-iw-tab]").forEach(function (btn) {
      btn.classList.remove("is-active");
    });
  }
  function toggleTab(tab) {
    if (activeTab === tab && panel && !panel.hidden) closePanel();
    else openTab(tab);
  }
  function renderActive() {
    if (!activeTab || !panel) return;
    var pane = panel.querySelector('[data-iw-pane="' + activeTab + '"]');
    if (!pane) return;
    if (activeTab === "journal") IW.journal.render(pane);
    else if (activeTab === "together") IW.mp.render(pane);
    else if (activeTab === "menu") IW.settingsUI.render(pane);
  }

  /* ================= welcome ================= */

  function maybeShowWelcome() {
    var seen = IW.store.get("iw:welcome:v1", null);
    if (seen && seen.seen) {
      IW.mp.maybeAutoJoin();
      return;
    }
    window.setTimeout(showWelcome, 1100);
  }

  function showWelcome() {
    if (!welcome || !engine || !engine.profile) return;
    var p = engine.profile;
    var room = IW.roomFromUrl();
    var touch = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
    welcome.innerHTML =
      '<div class="iw-welcome-card" role="dialog" aria-modal="true" aria-label="Welcome">' +
      '<button type="button" class="iw-welcome-close" data-welcome="close" aria-label="Close">' + IW.icon("close") + "</button>" +
      '<p class="iw-kicker">Infinite Worlds · Field Guide</p>' +
      "<h1>You arrived somewhere no one has been.</h1>" +
      '<p class="iw-welcome-world">' + IW.escape(p.name) + ' <span>·</span> <code>' + IW.escape(p.seed) + "</code></p>" +
      '<div class="iw-welcome-grid">' +
      "<div><b>Walk</b><span>" + (touch ? "Left pad moves" : "WASD or arrow keys") + "</span></div>" +
      "<div><b>Look</b><span>" + (touch ? "Drag the right side" : "Mouse · click to capture") + "</span></div>" +
      "<div><b>Run & jump</b><span>" + (touch ? "Jump / Sprint buttons" : "Shift to run · Space to jump") + "</span></div>" +
      "<div><b>Keep</b><span>J journal · Q ping · P photo</span></div>" +
      "</div>" +
      '<div class="iw-welcome-actions">' +
      '<button type="button" class="iw-big iw-welcome-go" data-welcome="explore">' + IW.icon("compass") + "<span>Start exploring</span><em>G hide interface · M sound</em></button>" +
      '<button type="button" class="iw-btn iw-welcome-mp" data-welcome="together">' + IW.icon("users") +
      (room ? " Join friends · " + IW.escape(room) : " Explore with friends") + "</button>" +
      "</div>" +
      '<p class="iw-welcome-foot">Every world is generated from its seed. Share the link to bring someone into this exact one.</p>' +
      "</div>";
    welcome.hidden = false;
    document.body.classList.add("iw-welcome-open");
    welcome.querySelectorAll("[data-welcome]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        dismissWelcome(btn.getAttribute("data-welcome"));
      });
    });
  }

  function dismissWelcome(action) {
    if (!welcome || welcome.hidden) return;
    welcome.hidden = true;
    document.body.classList.remove("iw-welcome-open");
    IW.store.set("iw:welcome:v1", { seen: true, at: Date.now() });
    if (action === "together") openTab("together");
    IW.mp.maybeAutoJoin();
  }

  /* ================= hud sync / badges ================= */

  function syncHud() {
    document.body.classList.toggle("iw-app-hud", appHudVisible());
  }
  function updateJournalBadge() {
    var badge = document.querySelector("[data-jbadge]");
    if (!badge) return;
    var n = IW.journal ? IW.journal.count() : 0;
    badge.textContent = n > 99 ? "99+" : String(n);
    badge.hidden = n === 0;
  }
  function updateMpDot() {
    var dot = document.querySelector("[data-mpdot]");
    if (!dot) return;
    dot.hidden = !IW.mp || !IW.mp.isOnline();
  }

  /* ================= keyboard ================= */

  function onKey(e) {
    if (!e.isTrusted) return; // ignore synthetic presses (photo mode drives G itself)
    if (IW.survival && IW.survival.active && IW.survival.onKey(e)) return;
    if (e.key === "Escape") {
      if (IW.photo.isActive()) {
        IW.photo.exit();
        e.preventDefault();
        return;
      }
      if (panel && !panel.hidden) {
        closePanel();
        e.preventDefault();
        return;
      }
      if (welcome && !welcome.hidden) {
        dismissWelcome("close");
        return;
      }
      return;
    }
    if (IW.isTyping(e.target)) return;
    var code = IW.keyCode(e);
    if (welcome && !welcome.hidden) return;
    if (IW.photo.isActive()) {
      if (code === "KeyP") {
        IW.photo.exit();
        e.preventDefault();
      }
      return;
    }
    if (code === "KeyJ") { toggleTab("journal"); e.preventDefault(); }
    else if (code === "KeyT") { toggleTab("together"); e.preventDefault(); }
    else if (code === "KeyP") { IW.photo.toggle(); e.preventDefault(); }
    else if (code === "KeyQ") { IW.mp.placePing(); e.preventDefault(); }
    else if (code === "KeyK" && IW.survival) { IW.survival.toggle(); e.preventDefault(); }
    else if (e.key === "?" || (code === "Slash" && e.shiftKey)) { toggleTab("menu"); e.preventDefault(); }
  }

  /* ================= init ================= */

  function start(eng) {
    if (engine) return;
    engine = eng;
    document.body.classList.add("iw-ready");
    IW.journal.init(engine);
    IW.settingsUI.init(engine);
    IW.photo.init(engine);
    IW.gamepad.init(engine);
    IW.mp.init(engine);
    lastSeed = IW.seed();
    updateJournalBadge();
    syncHud();
    maybeShowWelcome();
    requestAnimationFrame(loop);
  }

  function loop(now) {
    requestAnimationFrame(loop);
    var dt = lastFrame ? now - lastFrame : 16;
    lastFrame = now;
    if (dt > 0 && dt < 1000) fps = fps * 0.92 + (1000 / dt) * 0.08;
    if (now - lastFpsUpdate > 500) {
      lastFpsUpdate = now;
      IW.perf.fps = fps;
    }
    if (!engine) return;
    IW.gamepad.tick(now);
    IW.mp.tick(now);
    if (IW.survival) IW.survival.tick(now);
    IW.journal.scan();
    if (now - lastSeedCheck > 1000) {
      lastSeedCheck = now;
      var s = IW.seed();
      if (s && s !== lastSeed) {
        lastSeed = s;
        updateJournalBadge();
        if (activeTab) renderActive();
      }
    }
  }

  function init() {
    buildUI();
    new MutationObserver(syncHud).observe(document.body, { childList: true, subtree: true });
    window.addEventListener("keydown", onKey);
    IW.on("iw:refresh", function () {
      if (activeTab) renderActive();
      updateMpDot();
    });
    IW.on("mp:change", function () {
      updateMpDot();
    });
    IW.on("journal:change", function () {
      updateJournalBadge();
    });
    IW.on("iw:open-tab", function (tab) {
      openTab(tab);
    });
    IW.on("discovery", function (entry) {
      if (IW.mp) IW.mp.shareDiscovery(entry);
    });
    // Wait for the host app to expose its engine (found via the React tree
    // in util.js). Bounded: after 20 s the layer stays a no-op and logs once.
    IW.waitFor(function () { return IW.ready() ? IW.engine() : null; }, start, { interval: 120, timeout: 20000, label: "world engine" });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
