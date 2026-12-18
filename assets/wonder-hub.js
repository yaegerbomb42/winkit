/* WonderHub v1 — the connected-tissue layer for the Wonderments hub (index.html).
 *
 * Loads after the hub bundle and adds the shared platform capabilities without
 * touching the React app code:
 *
 *  - Cross-app search palette (Ctrl/Cmd+K or the ✨ button): searches the app
 *    registry instantly, and when signed in also the server-side index
 *    (/api/wonder/search: apps + users + your achievements).
 *  - Deep links: ?app=<slug> opens that pod inside the hub (card auto-clicked,
 *    direct /apps/<slug>/ URL as fallback).
 *  - Recently opened apps + favorites, stored locally and (when signed in)
 *    synced to your WonderID account so they follow you across devices.
 *  - Profile pill top-right: sign in / register (WonderID), avatar, sign out.
 *  - Friend-activity toasts when signed in (WonderID activity feed).
 *
 * Dependencies: wonder-id.js (optional — everything except sign-in works without it).
 */
(function (global) {
  "use strict";

  if (!global.document) return;
  var d = global.document;

  var LS_FAVS = "wonder:favs";
  var LS_PAUSED = "wonder:pauseRecents";
  var LS_RECENTS = "wonder:recents";
  var LS_LAST_SEEN = "wonder:lastSeenActivity";

  /* ------------------------------- utilities ------------------------------- */

  function lsGet(k, fallback) {
    try {
      var raw = global.localStorage.getItem(k);
      return raw === null ? fallback : JSON.parse(raw);
    } catch (e) { return fallback; }
  }
  function lsSet(k, v) {
    try { global.localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; }
  }

  var REGISTRY = null;
  var REGISTRY_PROMISE = null;

  function loadRegistry() {
    if (REGISTRY) return Promise.resolve(REGISTRY);
    if (REGISTRY_PROMISE) return REGISTRY_PROMISE;
    REGISTRY_PROMISE = fetchRegistry();
    return REGISTRY_PROMISE;
  }

  function fetchRegistry() {
    var local = "assets/apps-registry.json";
    return global.fetch(local).then(function (res) {
      if (!res.ok) throw new Error("registry " + res.status);
      return res.json();
    }).then(function (data) {
      REGISTRY = (data && data.apps) || [];
      return REGISTRY;
    }).catch(function () {
      // Server copy as fallback, then empty.
      if (global.WonderID && global.WonderID.platformApps) {
        return global.WonderID.platformApps().then(function (apps) {
          REGISTRY = (apps || []).map(function (a) {
            return Object.assign({}, a, { direct: "/apps/" + a.slug + "/index.html" });
          });
          return REGISTRY;
        });
      }
      REGISTRY = [];
      return REGISTRY;
    });
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  /* ----------------------------- favorites/recents ------------------------- */

  function getFavs() { return lsGet(LS_FAVS, []); }
  function toggleFav(slug) {
    var favs = getFavs();
    var i = favs.indexOf(slug);
    if (i === -1) favs.unshift(slug); else favs.splice(i, 1);
    lsSet(LS_FAVS, favs.slice(0, 20));
    syncFavsToAccount(favs);
    return favs;
  }
  function syncFavsToAccount(favs) {
    if (!(global.WonderID && global.WonderID.isLoggedIn())) return;
    global.WonderID.saveSettings({ favorites: favs }, "_global").catch(function () {});
  }
  function pullFavsFromAccount() {
    var wid = global.WonderID;
    if (!(wid && wid.isLoggedIn())) return Promise.resolve(getFavs());
    return wid.settings("_global").then(function (s) {
      if (s && Array.isArray(s.favorites) && s.favorites.length && !getFavs().length) {
        lsSet(LS_FAVS, s.favorites.slice(0, 20));
      }
      return getFavs();
    }).catch(function () { return getFavs(); });
  }

  function readHistory() {
    var saved = lsGet(LS_RECENTS, []);
    var entries = new Map();
    if (Array.isArray(saved)) {
      for (var item of saved) {
        // Legacy records were bare slugs. Keep their order without inventing dates.
        var slug = typeof item === "string" ? item : item?.slug;
        if (typeof slug !== "string" || !/^[a-z0-9-]{1,32}$/.test(slug) || entries.has(slug)) continue;
        var at = item.at;
        entries.set(slug, Number.isSafeInteger(at) && at > 0 && at <= Date.now() ? at : null);
        if (entries.size === 8) break;
      }
    }
    return entries;
  }
  function getRecents() { return Array.from(readHistory().keys()); }
  function pushRecent(slug) {
    if (!slug || lsGet(LS_PAUSED, false)) return;
    var entries = readHistory();
    entries.delete(slug);
    var next = [{ slug: slug, at: Date.now() }];
    entries.forEach(function (at, key) { next.push({ slug: key, at: at }); });
    lsSet(LS_RECENTS, next.slice(0, 8));
  }
  function lastOpened(at) {
    if (!at) return "recent";
    var minutes = Math.floor((Date.now() - at) / 60000);
    if (minutes < 1) return "just now";
    if (minutes < 60) return minutes + " min ago";
    if (minutes < 1440) return Math.floor(minutes / 60) + " hr ago";
    return new Date(at).toLocaleDateString();
  }

  /* ---------------------------- pod open detection ------------------------- */

  var currentPodSlug = null;

  function observePods() {
    var check = function () {
      var frame = d.querySelector('iframe[src*="/apps/"], iframe[src*="./apps/"]');
      if (!frame) { currentPodSlug = null; return; }
      var m = (frame.getAttribute("src") || "").match(/apps\/([a-z0-9-]+)\//i);
      if (m && m[1] !== currentPodSlug) {
        currentPodSlug = m[1];
        pushRecent(currentPodSlug);
        var wid = global.WonderID;
        if (wid && wid.isLoggedIn()) {
          wid.postActivity("Opened " + currentPodSlug, { type: "open", appId: currentPodSlug, public: false });
        }
      }
    };
    if (global.MutationObserver) {
      new global.MutationObserver(check).observe(d.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
    }
    check();
  }

  var launchId = 0;
  function activatePod(slug) {
    var id = ++launchId;
    return loadRegistry().then(function (apps) {
      if (!apps.some(function (app) { return app.slug === slug; }) || !/^[a-z0-9-]+$/.test(slug)) {
        toast("!", "App unavailable. Choose another from search.");
        return "unavailable";
      }
      var path = "./apps/" + slug + "/";
      var clicked = false;
      var deadline = Date.now() + 3500;
      return new Promise(function (resolve) {
        function attempt() {
          if (id !== launchId) return resolve("cancelled");
          if (d.querySelector('iframe[src*="apps/' + slug + '/"]')) return resolve("in-hub");
          // The React card groups Play and the standalone link by slug, not display name.
          var link = d.querySelector('a[href="' + path + '"]');
          var play = link && link.parentElement.querySelector('button[aria-label^="Play "]');
          if (!clicked && play) {
            clicked = true;
            play.click();
          } else if (Date.now() >= deadline) {
            pushRecent(slug);
            global.location.assign(path);
            return resolve("direct");
          }
          global.setTimeout(attempt, 100);
        }
        attempt();
      });
    });
  }

  async function sharePod(slug) {
    // Share only the selected app, never session parameters or the current hash.
    var link = new URL(global.location.pathname, global.location.origin);
    link.searchParams.set("app", slug);
    try {
      await global.navigator.clipboard.writeText(link.href);
      toast("✓", "App link copied");
    } catch (_) {
      global.prompt("Copy this app link", link.href);
    }
  }

  /* ------------------------------- search UI ------------------------------- */

  var palette = null;
  var paletteInput = null;
  var paletteList = null;
  var selIndex = 0;
  var rows = [];
  var serverSearchSeq = 0;
  var searchTimer;
  var filter = "all";

  function buildPalette() {
    if (palette) return;
    var css = d.createElement("style");
    css.textContent = "" +
      "#wonderhub-palette{position:fixed;inset:0;z-index:2147483002;background:rgba(0,0,0,.65);display:flex;align-items:flex-start;justify-content:center;padding-top:12vh;font:14px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}" +
      "#wonderhub-palette .wh-box{background:#0d1017;color:#e8ecf3;border:1px solid rgba(255,255,255,.16);border-radius:14px;width:min(94vw,560px);overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,.6)}" +
      "#wonderhub-palette input{width:100%;box-sizing:border-box;padding:14px 16px;border:0;border-bottom:1px solid rgba(255,255,255,.12);background:transparent;color:#fff;font-size:16px;outline:none}" +
      "#wonderhub-palette .wh-filters{display:flex;overflow:auto;gap:6px;padding:10px 12px}" +
      "#wonderhub-palette .wh-filters button{white-space:nowrap;cursor:pointer;border:0;border-radius:18px;background:#202734;color:#cbd5e1;padding:8px 12px}" +
      "#wonderhub-palette .wh-filters button[aria-pressed=true]{background:#bfdbfe;color:#101827}" +
      "#wonderhub-palette .wh-list{max-height:52vh;overflow:auto}" +
      "#wonderhub-palette .wh-row{display:flex;gap:10px;align-items:center;padding:10px 14px;cursor:pointer;border-bottom:1px solid rgba(255,255,255,.05)}" +
      "#wonderhub-palette .wh-row.sel{background:rgba(255,255,255,.09)}" +
      "#wonderhub-palette .wh-row .wh-emoji{font-size:18px;width:26px;text-align:center}" +
      "#wonderhub-palette .wh-row .wh-meta{color:#94a3b8;font-size:12px}" +
      "#wonderhub-palette .wh-row button{flex:none;display:grid;place-items:center;width:36px;height:38px;background:none;border:0;color:#facc15;cursor:pointer;font-size:18px}#wonderhub-palette .wh-row .wh-share{margin-left:auto;color:#bfdbfe}#wonderhub-palette .wh-row button:hover{background:#293448;border-radius:10px}" +
      "#wonderhub-palette .wh-row .wh-go{margin-left:auto;background:#fff;color:#000;border:0;border-radius:6px;padding:2px 8px;font-size:11px;font-weight:700}" +
      "#wonderhub-palette .wh-room{width:100%;justify-content:space-between;text-align:left;color:inherit;background:none;border:0;font:inherit;overflow-wrap:anywhere}" +
      "#wonderhub-palette .wh-room strong{color:#bfdbfe;white-space:nowrap}" +
      "#wonderhub-palette .wh-empty{padding:16px;color:#94a3b8;font-size:13px}" +
      "#wonderhub-palette .wh-history:not([hidden]){display:flex;align-items:center;gap:8px;padding:4px 12px 10px;color:#94a3b8;font-size:12px}" +
      "#wonderhub-palette .wh-history button{background:#202734;color:#bfdbfe;border:0;border-radius:8px;padding:8px;cursor:pointer}" +
      "#wonderhub-palette .wh-history span{margin-right:auto}" +
      "#wonderhub-palette .wh-foot{padding:8px 14px;color:#64748b;font-size:11px;display:flex;justify-content:space-between}";
    d.head.appendChild(css);

    palette = d.createElement("div");
    palette.id = "wonderhub-palette";
    palette.style.display = "none";
    palette.innerHTML =
      '<div class="wh-box">' +
      '<input id="wh-input" aria-label="Search Wonderments" type="text" placeholder="Search apps, players, achievements…  (Esc to close)"/>' +
      '<div class="wh-filters" role="group" aria-label="Filter apps"></div>' +
      '<div class="wh-history" hidden><span>On this device</span><button data-pause></button><button data-clear>Clear all</button></div>' +
      '<div class="wh-history" data-rooms hidden><span>StickShot co-op · opens in this tab</span><button data-refresh>Refresh</button></div>' +
      '<div class="wh-list" id="wh-list"></div>' +
      '<div class="wh-foot"><span>↵ open · ★ favorite</span><span>Wonderments search</span></div>' +
      "</div>";
    d.body.appendChild(palette);
    paletteInput = palette.querySelector("#wh-input");
    paletteList = palette.querySelector("#wh-list");

    palette.querySelector("[data-refresh]").addEventListener("click", refreshRooms);
    palette.querySelector("[data-pause]").addEventListener("click", function () {
      if (!lsSet(LS_PAUSED, !lsGet(LS_PAUSED, false))) toast("!", "Device storage unavailable");
      renderRows(paletteInput.value);
    });
    palette.querySelector("[data-clear]").addEventListener("click", function () {
      if (!global.confirm("Clear all recently opened apps on this device? Favorites and account activity will stay unchanged.")) return;
      if (!lsSet(LS_RECENTS, [])) toast("!", "Could not clear history");
      renderRows(paletteInput.value);
      paletteInput.focus();
    });
    global.addEventListener("storage", function (ev) {
      if (palette.style.display === "flex" && [null, LS_RECENTS, LS_PAUSED, LS_FAVS].includes(ev.key)) {
        renderRows(paletteInput.value);
      }
    });
    paletteList.addEventListener("click", function (ev) {
      var share = ev.target.closest("[data-share]");
      if (share) return sharePod(share.dataset.share);
      var star = ev.target.closest("[data-star]");
      if (star) {
        toggleFav(star.dataset.star);
        renderRows(paletteInput.value);
        paletteInput.focus();
        return;
      }
      var item = ev.target.closest("[data-idx]");
      if (item) pickRow(rows[item.dataset.idx]);
    });
    palette.addEventListener("mousedown", function (ev) {
      if (ev.target === palette) closePalette();
    });
    palette.querySelector(".wh-filters").addEventListener("click", function (ev) {
      if (!ev.target.dataset.filter) return;
      filter = ev.target.dataset.filter;
      stopRoomRequest();
      if (filter === "rooms") refreshRooms();
      else renderRows(paletteInput.value);
      paletteInput.focus();
    });
    paletteInput.addEventListener("input", function () { renderRows(paletteInput.value); });
    palette.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape") { closePalette(); }
      else if (ev.target !== paletteInput) return;
      else if (ev.key === "ArrowDown") { ev.preventDefault(); moveSel(1); }
      else if (ev.key === "ArrowUp") { ev.preventDefault(); moveSel(-1); }
      else if (ev.key === "Enter") { ev.preventDefault(); pickRow(rows[selIndex]); }
    });
  }

  function matchApp(app, q) {
    if (!q) return true;
    var hay = (app.name + " " + app.slug + " " + app.cat + " " + app.tagline).toLowerCase();
    return q.split(/\s+/).every(function (word) { return hay.includes(word); });
  }

  // Only StickShot currently accepts a shared /mp code in its standalone URL.
  var roomRequest = null;
  var openRooms = [];
  var roomMessage = "";

  function stopRoomRequest() {
    if (roomRequest) roomRequest.abort();
    roomRequest = null;
  }

  async function refreshRooms() {
    stopRoomRequest();
    var request = roomRequest = new AbortController();
    var timeout = global.setTimeout(function () { request.abort(); }, 6000);
    openRooms = [];
    roomMessage = "Looking for StickShot partners…";
    renderRows(paletteInput.value);
    try {
      var origin = global.WONDER_MP_ORIGIN || global.WonderID.ORIGIN;
      var response = await global.fetch(origin + "/api/mp/rooms?game=stickshot&limit=100", {
        signal: request.signal, cache: "no-store", credentials: "omit"
      });
      if (!response.ok) throw new Error("Room list unavailable");
      var data = await response.json();
      if (roomRequest !== request) return;
      if (!Array.isArray(data.rooms)) throw new Error("Invalid room list");
      openRooms = data.rooms.slice(0, 100).filter(function (room) {
        return room?.game === "stickshot" && room.status === "open" &&
          typeof room.code === "string" && /^[A-Z0-9]{4,8}$/.test(room.code) &&
          room.maxPlayers === 2 && Array.isArray(room.players) && room.players.length === 1;
      });
      roomMessage = openRooms.length ? "" : "No open StickShot rooms. Open StickShot to create one.";
    } catch (_) {
      if (roomRequest !== request) return;
      roomMessage = "Can’t load rooms. Refresh to try again or browse apps offline.";
    } finally {
      global.clearTimeout(timeout);
      if (roomRequest === request) {
        roomRequest = null;
        renderRows(paletteInput.value);
      }
    }
  }

  function renderRooms(q) {
    var html = "";
    openRooms.forEach(function (room) {
      var host = String(room.players[0]?.name || "Player").slice(0, 32);
      if (!("stickshot " + room.code + " " + host).toLowerCase().includes(q)) return;
      var idx = rows.push({ kind: "room", code: room.code }) - 1;
      html += '<button class="wh-row wh-room" data-idx="' + idx + '"><span>StickShot · ' + esc(room.code) +
        '<br><span class="wh-meta">' + esc(host) + ' · 1/2 players</span></span><strong>Join ↗</strong></button>';
    });
    paletteList.innerHTML = html || '<div class="wh-empty" role="status">' + esc(roomMessage || "No matching rooms") + '</div>';
    selIndex = 0;
    paintSel();
  }

  function renderRows(q) {
    q = String(q || "").trim().toLowerCase();
    var favs = getFavs();
    rows = [];
    var html = "";

    function appRow(app, label) {
      var isFav = favs.indexOf(app.slug) !== -1;
      rows.push({ kind: "app", slug: app.slug, href: app.href, direct: app.direct, name: app.name });
      return '<div class="wh-row" data-idx="' + (rows.length - 1) + '">' +
        '<span class="wh-emoji">' + esc(app.emoji || "🎮") + "</span>" +
        '<span><div>' + esc(app.name) + (label ? ' <span class="wh-meta">· ' + esc(label) + "</span>" : "") + "</div>" +
        '<div class="wh-meta">' + esc(app.tagline || app.cat) + "</div></span>" +
        '<button class="wh-share" data-share="' + esc(app.slug) + '" title="Copy app link" aria-label="Copy link to ' + esc(app.name) + '">' +
        '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7 0l4-4a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-4 4a5 5 0 0 0 7 7l2-2"/></svg></button>' +
        '<button class="wh-star" data-star="' + esc(app.slug) + '" aria-pressed="' + isFav + '" aria-label="Favorite ' + esc(app.name) + '">' + (isFav ? "★" : "☆") + "</button>" +
        "</div>";
    }

    var registry = REGISTRY || [];
    var filters = palette.querySelector(".wh-filters");
    var categories = new Set(registry.map(function (app) { return app.cat; }).filter(Boolean));
    if (filters.childElementCount !== categories.size + 4) {
      filters.textContent = "";
      function addFilter(key, label) {
        var button = d.createElement("button");
        button.dataset.filter = key;
        button.textContent = label;
        filters.appendChild(button);
      }
      addFilter("all", "All");
      addFilter("rooms", "Rooms");
      addFilter("recent", "Recent");
      addFilter("favorites", "★ Favorites");
      categories.forEach(function (cat) { addFilter(cat, cat.toUpperCase()); });
    }
    filters.querySelectorAll("button").forEach(function (btn) {
      btn.setAttribute("aria-pressed", btn.dataset.filter === filter);
    });
    var seq = ++serverSearchSeq;
    global.clearTimeout(searchTimer);
    palette.querySelector("[data-rooms]").hidden = filter !== "rooms";
    palette.querySelector("[data-refresh]").disabled = Boolean(roomRequest);
    paletteInput.placeholder = filter === "rooms" ? "Search by room code or host…" : "Search apps, players, achievements…";
    palette.querySelector(".wh-history").hidden = filter !== "recent";
    if (filter === "rooms") return renderRooms(q);
    var recent = readHistory();
    var paused = lsGet(LS_PAUSED, false);
    palette.querySelector("[data-pause]").textContent = paused ? "Resume history" : "Pause history";
    palette.querySelector("[data-clear]").disabled = !recent.size;
    var pending = new Map(registry.map(function (app) { return [app.slug, app]; }));
    function show(slug, label) {
      var app = pending.get(slug);
      if (!app || !matchApp(app, q)) return;
      if (filter === "favorites" && !favs.includes(slug)) return;
      if (!["all", "recent", "favorites"].includes(filter) && app.cat !== filter) return;
      html += appRow(app, label || app.cat);
      pending.delete(slug);
    }
    if (!q || filter === "recent") {
      recent.forEach(function (at, slug) { show(slug, lastOpened(at)); });
    }
    if (!q && filter !== "recent") {
      favs.forEach(function (slug) { show(slug, "favorite"); });
    }
    if (filter !== "recent") registry.forEach(function (app) { show(app.slug); });


    var wid = global.WonderID;
    if (filter === "all" && q && wid && wid.isLoggedIn()) {
      searchTimer = global.setTimeout(function () {
        wid.search(q).then(function (res) {
          if (!res || seq !== serverSearchSeq || !palette || palette.style.display === "none") return;
          var extra = "";
          (res.users || []).slice(0, 4).forEach(function (u) {
            rows.push({ kind: "user", user: u });
            extra += '<div class="wh-row" data-idx="' + (rows.length - 1) + '">' +
              '<span class="wh-emoji">' + esc((u.avatar && u.avatar.emoji) || "🙂") + "</span>" +
              '<span><div>' + esc(u.name || u.handle) + '</div><div class="wh-meta">@' + esc(u.handle) + " · player</div></span></div>";
          });
          (res.achievements || []).slice(0, 4).forEach(function (a) {
            rows.push({ kind: "achievement", ach: a });
            extra += '<div class="wh-row" data-idx="' + (rows.length - 1) + '">' +
              '<span class="wh-emoji">🏆</span>' +
              '<span><div>' + esc(a.title || a.id) + '</div><div class="wh-meta">' + esc(a.appId || "") + " · your achievement</div></span></div>";
          });
          (res.apps || []).forEach(function (a) {
            var exists = rows.some(function (r) { return r.kind === "app" && r.slug === a.slug; });
            if (exists) return;
            rows.push({ kind: "app", slug: a.slug, href: a.href, direct: a.direct, name: a.name });
            extra += '<div class="wh-row" data-idx="' + (rows.length - 1) + '">' +
              '<span class="wh-emoji">🎮</span><span><div>' + esc(a.name) + '</div><div class="wh-meta">' + esc(a.tagline || "") + "</div></span></div>";
          });
          if (extra) {
            paletteList.querySelector(".wh-empty")?.remove();
            paletteList.insertAdjacentHTML("beforeend", extra);
            paintSel();
          }
        }).catch(function () { /* Local search stays available offline. */ });
      }, 200);
    }

    if (!rows.length) {
      html = '<div class="wh-empty">No matches' + (q ? ' for “' + esc(q) + "”" : "") + "</div>";
      if (filter === "recent" && !recent.size) {
        html = '<div class="wh-empty">' + (paused ? "Local history is paused." : "Open an app to see it here. Your last eight apps appear on this device.") + "</div>";
      }
      rows = [];
    }
    paletteList.innerHTML = html;
    selIndex = 0;
    paintSel();
    paletteList.scrollTop = 0;
  }

  function paintSel() {
    var rowEls = paletteList.querySelectorAll(".wh-row");
    for (var i = 0; i < rowEls.length; i++) {
      var idx = parseInt(rowEls[i].getAttribute("data-idx"), 10);
      rowEls[i].classList.toggle("sel", idx === selIndex);
    }
  }

  function moveSel(delta) {
    if (!rows.length) return;
    selIndex = (selIndex + delta + rows.length) % rows.length;
    paintSel();
    var sel = paletteList.querySelector(".wh-row.sel");
    if (sel) sel.scrollIntoView({ block: "nearest" });
  }

  function pickRow(row) {
    if (!row) return;
    closePalette();
    if (row.kind === "room") {
      pushRecent("stickshot-orig");
      global.location.assign("./apps/stickshot-orig/index.html?room=" + encodeURIComponent(row.code));
    } else if (row.kind === "app") {
      activatePod(row.slug);
    } else if (row.kind === "user") {
      // Player discovery: for now, show their name in a toast; profiles get a
      // dedicated page in a future wave. No private data is exposed.
      toast((row.user.avatar && row.user.avatar.emoji) || "🙂", (row.user.name || row.user.handle) + " (@" + row.user.handle + ")");
    } else if (row.kind === "achievement") {
      if (row.ach.appId) activatePod(row.ach.appId);
    }
  }

  function openPalette() {
    stopRoomRequest();
    buildPalette();
    palette.style.display = "flex";
    filter = "all";
    paletteInput.value = "";
    renderRows("");
    global.setTimeout(function () { paletteInput.focus(); }, 0);
  }
  function closePalette() {
    stopRoomRequest();
    ++serverSearchSeq;
    global.clearTimeout(searchTimer);
    if (palette) palette.style.display = "none";
  }

  /* --------------------------------- toasts -------------------------------- */

  var toastBox = null;
  function toast(emoji, text) {
    if (!toastBox) {
      toastBox = d.createElement("div");
      toastBox.style.cssText = "position:fixed;left:50%;transform:translateX(-50%);bottom:24px;z-index:2147483003;display:flex;flex-direction:column;gap:8px;align-items:center;font:13px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif";
      d.body.appendChild(toastBox);
    }
    var el = d.createElement("div");
    el.style.cssText = "background:rgba(13,16,23,.94);color:#e8ecf3;border:1px solid rgba(255,255,255,.16);border-radius:999px;padding:8px 16px;box-shadow:0 8px 30px rgba(0,0,0,.5)";
    el.textContent = emoji + "  " + text;
    toastBox.appendChild(el);
    global.setTimeout(function () { el.remove(); }, 4200);
  }

  function pollActivity() {
    var wid = global.WonderID;
    if (!(wid && wid.isLoggedIn())) return;
    wid.activity("friends").then(function (items) {
      if (!items || !items.length) return;
      var lastSeen = lsGet(LS_LAST_SEEN, null);
      var newest = items[0];
      if (lastSeen && newest.at && newest.at > lastSeen) {
        var fresh = items.filter(function (i) { return i.at > lastSeen; });
        fresh.slice(0, 3).forEach(function (i) {
          var who = (i.actor && i.actor.name) || "A friend";
          toast((i.actor && i.actor.avatar && i.actor.avatar.emoji) || "✨", who + " " + (i.text || ""));
        });
      }
      if (newest.at) lsSet(LS_LAST_SEEN, newest.at);
    });
  }

  /* --------------------------------- boot ---------------------------------- */

  function buildPill() {
    var wid = global.WonderID;
    var pill = d.createElement("div");
    pill.id = "wonderhub-pill";
    pill.style.cssText = "position:fixed;top:12px;right:12px;z-index:2147483000;display:flex;gap:8px;align-items:center;" +
      "background:rgba(10,12,16,.9);color:#e8ecf3;border:1px solid rgba(255,255,255,.16);border-radius:999px;" +
      "padding:6px 10px;font:12px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;backdrop-filter:blur(8px)";
    d.body.appendChild(pill);

    function render(user) {
      if (user) {
        var a = user.avatar || {};
        pill.innerHTML =
          '<button data-search title="Search (Ctrl+K)" style="background:none;border:0;color:#e8ecf3;cursor:pointer;font-size:14px">🔍</button>' +
          '<span style="display:inline-flex;width:22px;height:22px;border-radius:50%;align-items:center;justify-content:center;background:' + esc(a.color || "#334") + '">' + esc(a.emoji || "🙂") + "</span>" +
          "<span>" + esc(user.name || user.handle || "Player") + "</span>" +
          '<button data-out style="background:#fff;color:#000;border:0;border-radius:999px;padding:4px 10px;cursor:pointer;font-weight:600">Sign out</button>';
        pill.querySelector("[data-out]").addEventListener("click", function () { wid.logout(); });
      } else {
        pill.innerHTML =
          '<button data-search title="Search (Ctrl+K)" style="background:none;border:0;color:#e8ecf3;cursor:pointer;font-size:14px">🔍</button>' +
          "<span>Wonderments</span>" +
          '<button data-in style="background:#fff;color:#000;border:0;border-radius:999px;padding:4px 10px;cursor:pointer;font-weight:600">Sign in</button>';
        pill.querySelector("[data-in]").addEventListener("click", function () { wid.openAuthModal(); });
      }
    }

    if (wid) {
      wid.onAuth(function (user) {
        render(user);
        closePalette();
        if (user) { pullFavsFromAccount(); pollActivity(); }
      });
      render(wid.user);
      global.setInterval(pollActivity, 90000);
    } else {
      render(null);
    }
    pill.addEventListener("click", function (ev) {
      if (ev.target.closest("[data-search]")) openPalette();
    });
  }

  function boot() {
    if (!d.body) { global.setTimeout(boot, 100); return; }
    loadRegistry().then(function () {
      // pull account favorites (signed-in) before first palette render
      if (palette && palette.style.display === "flex") renderRows(paletteInput.value);
      pullFavsFromAccount();
      // deep link ?app=slug
      var params = new global.URLSearchParams(global.location.search);
      var appParam = params.get("app");
      if (appParam && /^[a-z0-9-]{1,32}$/.test(appParam)) {
        activatePod(appParam);
      }
    });
    buildPill();
    observePods();
    d.addEventListener("keydown", function (ev) {
      if ((ev.ctrlKey || ev.metaKey) && (ev.key === "k" || ev.key === "K")) {
        ev.preventDefault();
        openPalette();
      }
    });
  }

  if (d.readyState === "loading") d.addEventListener("DOMContentLoaded", boot);
  else boot();

  global.WonderHub = {
    openPalette: openPalette,
    activatePod: activatePod,
    registry: function () { return REGISTRY; },
    recents: getRecents,
    favorites: getFavs,
    toggleFavorite: toggleFav,
  };
})(typeof window !== "undefined" ? window : this);
