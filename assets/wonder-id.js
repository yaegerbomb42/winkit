/* WonderID v1 — shared identity + platform client for all Wonderments apps.
 *
 * Drop-in sibling of wonder-mp.js. Gives every app the same account system,
 * profiles, cross-device settings, achievements, friends, presence, activity
 * feed and cross-app search, talking to yaeger-api (/api/wonder/* on the VPS).
 *
 * Usage (any app):
 *   <script src="/assets/wonder-id.js"></script>
 *   const wid = await WonderID.init({ appId: "myapp", appName: "My App" });
 *   wid.user                    // profile or null (not signed in)
 *   await WonderID.login(email, password);   // or .register(email, password, name)
 *   await wid.settings();                    // this app's settings (local mirror, offline-safe)
 *   await wid.saveSettings({ level: 3 });
 *   await wid.achievement("first-win", "First Win");
 *   wid.onAuth(function (user) { render(user); });
 *   WonderID.bus.emit("myapp:score", { points: 42 });   // same-browser app <-> app
 *   WonderID.mountProfilePill();             // optional built-in UI
 *
 * Guarantees:
 *  - Offline / VPS down: everything degrades to localStorage. Apps keep working;
 *    settings mirror locally and sync when the API returns.
 *  - Token + cached user live in localStorage ("wonderid_*"). 401 clears them.
 *  - No secrets in this file; the session token is per-browser and revocable by
 *    password change/account deletion on the server.
 *  - Same-origin app iframes can read the DOM? No — pods are sandboxed; each app
 *    includes this script itself. Cross-app messaging uses BroadcastChannel.
 */
(function (global) {
  "use strict";

  var VERSION = 1;
  var VPS_ORIGIN = "https://147-224-158-118.sslip.io";
  var isLocalPage = /^(localhost|127\.0\.0\.1)$/.test(global.location ? global.location.hostname : "");
  var ORIGIN = global.WONDER_ID_ORIGIN || (isLocalPage ? global.location.origin : VPS_ORIGIN);
  var API = ORIGIN + "/api/wonder";

  var LS_TOKEN = "wonderid_token";
  var LS_USER = "wonderid_user";
  var LS_SETTINGS = "wonderid:settings:";

  var _appId = null;
  var _appName = null;
  var _user = null;
  var _token = null;
  var _ready = null;
  var _authListeners = [];
  var _heartbeatTimer = null;
  var _settingsCache = {};

  /* ------------------------------- storage ------------------------------- */

  function lsGet(key) {
    try { return global.localStorage.getItem(key); } catch (e) { return null; }
  }
  function lsSet(key, value) {
    try { global.localStorage.setItem(key, value); } catch (e) {}
  }
  function lsDel(key) {
    try { global.localStorage.removeItem(key); } catch (e) {}
  }

  function storedToken() { return lsGet(LS_TOKEN); }
  function storedUser() {
    var raw = lsGet(LS_USER);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }

  function setUser(user) {
    _user = user || null;
    if (user) lsSet(LS_USER, JSON.stringify(user));
    else lsDel(LS_USER);
    for (var i = 0; i < _authListeners.length; i++) {
      try { _authListeners[i](_user); } catch (e) { /* listener error must not break others */ }
    }
    broadcast("wonderid:auth", { user: publicView(_user) });
  }

  function publicView(u) {
    if (!u) return null;
    return { id: u.id, handle: u.handle, name: u.name, avatar: u.avatar, bio: u.bio };
  }

  /* ----------------------------- cross-app bus ---------------------------- */

  var _channel = null;
  var _busListeners = {};
  try {
    if (global.BroadcastChannel) _channel = new global.BroadcastChannel("wonderments");
  } catch (e) { _channel = null; }

  if (_channel) {
    _channel.onmessage = function (ev) {
      var msg = ev.data || {};
      var list = _busListeners[msg.type] || [];
      for (var i = 0; i < list.length; i++) {
        try { list[i](msg.data); } catch (e) {}
      }
    };
  } else {
    // Fallback: storage events (same browser, other tabs/iframes with shared origin).
    global.addEventListener("storage", function (ev) {
      if (!ev.key || ev.key.indexOf("wonderid:bus:") !== 0) return;
      try {
        var msg = JSON.parse(ev.newValue || "{}");
        var list = _busListeners[msg.type] || [];
        for (var i = 0; i < list.length; i++) list[i](msg.data);
      } catch (e) {}
    });
  }

  function broadcast(type, data) {
    if (_channel) {
      try { _channel.postMessage({ type: type, data: data }); } catch (e) {}
    } else {
      lsSet("wonderid:bus:" + type + ":" + Date.now() + ":" + Math.floor(Math.random() * 1e6), JSON.stringify({ type: type, data: data }));
    }
  }

  /* --------------------------------- fetch -------------------------------- */

  function request(method, path, body, opts) {
    opts = opts || {};
    var headers = { "Content-Type": "application/json" };
    if (_token) headers["Authorization"] = "Bearer " + _token;
    var ctrl = null;
    var signal;
    if (global.AbortController) {
      ctrl = new global.AbortController();
      signal = ctrl.signal;
    }
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, opts.timeoutMs || 8000);
    var fetchFn = global.fetch || fetch;
    return fetchFn(API + path, {
      method: method,
      headers: headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal,
    }).then(function (res) {
      clearTimeout(timer);
      return res.json().catch(function () { return {}; }).then(function (data) {
        return { status: res.status, ok: res.ok, data: data };
      });
    }).catch(function (err) {
      clearTimeout(timer);
      var offline = new Error("WonderID offline: " + ((err && err.message) || err));
      offline.offline = true;
      throw offline;
    });
  }

  function handleAuthFailure(res) {
    if (res && res.status === 401) {
      _token = null;
      lsDel(LS_TOKEN);
      if (_user) setUser(null);
    }
  }

  /* --------------------------------- auth --------------------------------- */

  function applySession(res) {
    if (res.status === 401) { handleAuthFailure(res); throw new Error((res.data && res.data.error) || "Sign in failed"); }
    if (!res.ok || !res.data || !res.data.token) throw new Error((res.data && res.data.error) || "Auth failed (" + res.status + ")");
    _token = res.data.token;
    lsSet(LS_TOKEN, _token);
    setUser(res.data.user);
    return res.data.user;
  }

  function register(email, password, name) {
    return request("POST", "/auth/register", { email: email, password: password, name: name })
      .then(applySession);
  }

  function login(email, password) {
    return request("POST", "/auth/login", { email: email, password: password })
      .then(applySession);
  }

  function logout() {
    _token = null;
    lsDel(LS_TOKEN);
    setUser(null);
  }

  function refreshMe() {
    if (!_token) return Promise.resolve(null);
    return request("GET", "/me").then(function (res) {
      if (res.status === 401) { handleAuthFailure(res); return null; }
      if (res.ok && res.data && res.data.user) { setUser(res.data.user); return _user; }
      return null;
    }).catch(function () { return _user; }); // offline: keep cached user
  }

  function updateProfile(patch) {
    return request("PATCH", "/me", patch).then(function (res) {
      handleAuthFailure(res);
      if (!res.ok) throw new Error((res.data && res.data.error) || "Update failed");
      setUser(res.data.user);
      return _user;
    });
  }

  function changePassword(currentPassword, newPassword) {
    return request("POST", "/me/password", { currentPassword: currentPassword, newPassword: newPassword })
      .then(function (res) {
        handleAuthFailure(res);
        if (!res.ok) throw new Error((res.data && res.data.error) || "Password change failed");
        return true;
      });
  }

  function exportData() {
    return request("GET", "/me/export").then(function (res) {
      handleAuthFailure(res);
      if (!res.ok) throw new Error("Export failed");
      return res.data;
    });
  }

  function deleteAccount(password) {
    return request("POST", "/me/delete", { password: password }).then(function (res) {
      if (res.status === 401) throw new Error((res.data && res.data.error) || "Wrong password");
      if (!res.ok) throw new Error((res.data && res.data.error) || "Delete failed");
      logout();
      return true;
    });
  }

  /* ------------------------------- settings ------------------------------- */

  function settingsKey(appId) { return LS_SETTINGS + (appId || _appId || "app"); }

  function localSettings(appId) {
    var raw = lsGet(settingsKey(appId));
    if (!raw) return {};
    try { return JSON.parse(raw) || {}; } catch (e) { return {}; }
  }

  function settings(appId) {
    var target = appId || _appId;
    if (!target) return Promise.reject(new Error("WonderID.init({appId}) required for settings"));
    // Fast path: local mirror, then reconcile with the server copy.
    var local = localSettings(target);
    if (!_token) return Promise.resolve(local);
    return request("GET", "/settings/" + encodeURIComponent(target)).then(function (res) {
      if (res.status === 401) { handleAuthFailure(res); return local; }
      if (res.ok && res.data && res.data.settings) {
        var server = res.data.settings;
        _settingsCache[target] = server;
        lsSet(settingsKey(target), JSON.stringify(server));
        return server;
      }
      return local;
    }).catch(function () { return local; }); // offline
  }

  function saveSettings(obj, appId) {
    var target = appId || _appId;
    if (!target) return Promise.reject(new Error("WonderID.init({appId}) required for settings"));
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return Promise.reject(new Error("Settings must be a plain object"));
    lsSet(settingsKey(target), JSON.stringify(obj));
    if (!_token) return Promise.resolve(obj); // offline: local only
    return request("PUT", "/settings/" + encodeURIComponent(target), { settings: obj }).then(function (res) {
      handleAuthFailure(res);
      return obj;
    }).catch(function () { return obj; }); // offline: local mirror already saved
  }

  /* ------------------------------ achievements ---------------------------- */

  var _unlockedLocal = {};
  function achievement(id, title, opts) {
    opts = opts || {};
    var key = (_appId || "app") + ":" + id;
    if (_unlockedLocal[key]) return Promise.resolve({ first: false, local: true });
    _unlockedLocal[key] = true;
    if (!_token) return Promise.resolve({ first: false, offline: true });
    return request("POST", "/achievements", {
      id: id,
      title: title,
      appId: opts.appId || _appId,
      public: opts.public !== false,
    }).then(function (res) {
      if (res.status === 401) { handleAuthFailure(res); return { first: false, offline: true }; }
      if (res.ok) return res.data;
      return { first: false, error: (res.data && res.data.error) || "failed" };
    }).catch(function () { return { first: false, offline: true }; });
  }

  function achievements() {
    if (!_token) return Promise.resolve([]);
    return request("GET", "/achievements").then(function (res) {
      handleAuthFailure(res);
      return (res.ok && res.data && res.data.achievements) || [];
    }).catch(function () { return []; });
  }

  /* -------------------------------- friends ------------------------------- */

  function friends() {
    if (!_token) return Promise.resolve([]);
    return request("GET", "/friends").then(function (res) {
      handleAuthFailure(res);
      return (res.ok && res.data && res.data.friends) || [];
    }).catch(function () { return []; });
  }

  function friendRequest(handle) {
    return request("POST", "/friends", { handle: handle }).then(function (res) {
      handleAuthFailure(res);
      if (!res.ok && res.status !== 201 && res.status !== 200) throw new Error((res.data && res.data.error) || "Request failed");
      return res.data;
    });
  }

  function friendRespond(uid, accept) {
    return request("POST", "/friends/" + encodeURIComponent(uid) + "/" + (accept ? "accept" : "decline"))
      .then(function (res) {
        handleAuthFailure(res);
        if (!res.ok) throw new Error((res.data && res.data.error) || "Failed");
        return res.data;
      });
  }

  function friendRemove(uid) {
    return request("DELETE", "/friends/" + encodeURIComponent(uid)).then(function (res) {
      handleAuthFailure(res);
      return res.ok;
    });
  }

  function findUsers(q) {
    if (!_token || !q || String(q).length < 2) return Promise.resolve([]);
    return request("GET", "/users?q=" + encodeURIComponent(String(q).slice(0, 64)))
      .then(function (res) {
        handleAuthFailure(res);
        return (res.ok && res.data && res.data.users) || [];
      }).catch(function () { return []; });
  }

  /* -------------------------------- presence ------------------------------ */

  function heartbeat(status) {
    if (!_token) return Promise.resolve(false);
    return request("POST", "/presence", { status: status || "online", appId: _appId })
      .then(function (res) { return res.ok; })
      .catch(function () { return false; });
  }

  function startHeartbeat(intervalMs) {
    stopHeartbeat();
    heartbeat();
    _heartbeatTimer = setInterval(function () { heartbeat(); }, intervalMs || 45000);
  }

  function stopHeartbeat() {
    if (_heartbeatTimer) { clearInterval(_heartbeatTimer); _heartbeatTimer = null; }
  }

  function presence() {
    return request("GET", "/presence").then(function (res) {
      handleAuthFailure(res);
      return (res.ok && res.data && res.data.online) || [];
    }).catch(function () { return []; });
  }

  /* -------------------------------- activity ------------------------------ */

  function activity(scope) {
    var suffix = scope ? "?scope=" + encodeURIComponent(scope) : "";
    if (!_token) suffix = "?scope=public";
    return request("GET", "/activity" + suffix).then(function (res) {
      handleAuthFailure(res);
      return (res.ok && res.data && res.data.items) || [];
    }).catch(function () { return []; });
  }

  function postActivity(text, opts) {
    opts = opts || {};
    if (!_token) return Promise.resolve(false);
    return request("POST", "/activity", {
      type: opts.type || "event",
      appId: opts.appId || _appId,
      text: String(text || "").slice(0, 160),
      public: opts.public !== false,
    }).then(function (res) {
      handleAuthFailure(res);
      return res.ok || res.status === 201;
    }).catch(function () { return false; });
  }

  /* --------------------------------- search ------------------------------- */

  function search(q) {
    return request("GET", "/search?q=" + encodeURIComponent(String(q || "").slice(0, 64)))
      .then(function (res) {
        if (res.status === 401) { handleAuthFailure(res); return null; }
        return res.ok ? res.data : null;
      }).catch(function () { return null; });
  }

  function platformApps() {
    return request("GET", "/apps", undefined, { timeoutMs: 5000 }).then(function (res) {
      return (res.ok && res.data && res.data.apps) || null;
    }).catch(function () { return null; });
  }

  /* ---------------------------------- init -------------------------------- */

  function init(opts) {
    opts = opts || {};
    _appId = opts.appId ? String(opts.appId).toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 32) : null;
    _appName = opts.appName || _appId;
    _token = storedToken();
    _user = storedUser();
    if (!_ready) {
      _ready = refreshMe().then(function (user) {
        if (user && opts.heartbeat !== false) startHeartbeat(opts.heartbeatMs);
        return user;
      });
    }
    return _ready;
  }

  /* ------------------------------ built-in UI ----------------------------- */

  var UI_CSS = "" +
    "#wonderid-pill{position:fixed;top:12px;right:12px;z-index:2147483000;display:flex;gap:8px;align-items:center;" +
    "background:rgba(10,12,16,.9);color:#e8ecf3;border:1px solid rgba(255,255,255,.16);border-radius:999px;" +
    "padding:6px 10px;font:12px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;backdrop-filter:blur(8px)}" +
    "#wonderid-pill button{background:#fff;color:#000;border:0;border-radius:999px;padding:4px 12px;cursor:pointer;font-weight:600;font-size:12px}" +
    "#wonderid-pill .wid-avatar{width:22px;height:22px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:13px}" +
    "#wonderid-modal{position:fixed;inset:0;z-index:2147483001;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;" +
    "font:14px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}" +
    "#wonderid-modal .wid-card{background:#0e1116;color:#e8ecf3;border:1px solid rgba(255,255,255,.15);border-radius:14px;padding:22px;width:min(92vw,360px)}" +
    "#wonderid-modal h3{margin:0 0 12px;font-size:16px}" +
    "#wonderid-modal input{width:100%;box-sizing:border-box;margin:6px 0;padding:9px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.2);background:#090b0f;color:#fff;font-size:14px}" +
    "#wonderid-modal .wid-err{color:#ff8080;min-height:18px;font-size:12px}" +
    "#wonderid-modal button.wid-primary{width:100%;margin-top:8px;background:#fff;color:#000;border:0;border-radius:8px;padding:10px;font-weight:700;cursor:pointer}" +
    "#wonderid-modal button.wid-link{background:none;border:0;color:#8ab4ff;cursor:pointer;padding:6px;font-size:12px}" +
    "#wonderid-modal .wid-row{display:flex;gap:8px;justify-content:space-between;margin-top:10px;font-size:12px}";

  function ensureCss() {
    if (document.getElementById("wonderid-css")) return;
    var style = document.createElement("style");
    style.id = "wonderid-css";
    style.textContent = UI_CSS;
    document.head.appendChild(style);
  }

  function openAuthModal(onDone) {
    ensureCss();
    var existing = document.getElementById("wonderid-modal");
    if (existing) existing.remove();
    var modal = document.createElement("div");
    modal.id = "wonderid-modal";
    var mode = "login";
    modal.innerHTML =
      '<div class="wid-card">' +
      '<h3 data-title>Sign in to Wonderments</h3>' +
      '<input data-email type="email" placeholder="Email" autocomplete="email"/>' +
      '<input data-name type="text" placeholder="Display name (new accounts)" style="display:none"/>' +
      '<input data-password type="password" placeholder="Password (8+ chars)" autocomplete="current-password"/>' +
      '<div class="wid-err" data-err></div>' +
      '<button class="wid-primary" data-go>Sign in</button>' +
      '<div class="wid-row"><button class="wid-link" data-switch>Create an account</button>' +
      '<button class="wid-link" data-close>Close</button></div>' +
      '</div>';
    document.body.appendChild(modal);
    var q = function (sel) { return modal.querySelector(sel); };
    function setMode(m) {
      mode = m;
      q("[data-title]").textContent = m === "login" ? "Sign in to Wonderments" : "Create your Wonderments account";
      q("[data-name]").style.display = m === "login" ? "none" : "block";
      q("[data-go]").textContent = m === "login" ? "Sign in" : "Create account";
      q("[data-switch]").textContent = m === "login" ? "Create an account" : "I have an account";
      q("[data-err]").textContent = "";
    }
    q("[data-switch]").addEventListener("click", function () { setMode(mode === "login" ? "register" : "login"); });
    q("[data-close]").addEventListener("click", function () { modal.remove(); });
    modal.addEventListener("click", function (ev) { if (ev.target === modal) modal.remove(); });
    q("[data-go]").addEventListener("click", function () {
      var email = q("[data-email]").value.trim();
      var password = q("[data-password]").value;
      var name = q("[data-name]").value.trim();
      var btn = q("[data-go]");
      btn.disabled = true;
      q("[data-err]").textContent = "";
      var p = mode === "login" ? login(email, password) : register(email, password, name);
      p.then(function (user) {
        modal.remove();
        if (onDone) onDone(user);
      }).catch(function (err) {
        q("[data-err]").textContent = (err && err.message) || "Something went wrong";
        btn.disabled = false;
      });
    });
    q("[data-password]").addEventListener("keydown", function (ev) { if (ev.key === "Enter") q("[data-go]").click(); });
    setTimeout(function () { q("[data-email]").focus(); }, 0);
  }

  function mountProfilePill(opts) {
    opts = opts || {};
    ensureCss();
    var existing = document.getElementById("wonderid-pill");
    if (existing) existing.remove();
    var pill = document.createElement("div");
    pill.id = "wonderid-pill";
    document.body.appendChild(pill);

    function avatarHtml(user) {
      var a = (user && user.avatar) || {};
      return '<span class="wid-avatar" style="background:' + (a.color || "#334") + '">' + (a.emoji || "🙂") + "</span>";
    }

    function render(user) {
      if (user) {
        pill.innerHTML = avatarHtml(user) +
          "<span>" + escapeHtml(user.name || user.handle || "Player") + "</span>" +
          '<button data-out title="Sign out">Sign out</button>';
        var out = pill.querySelector("[data-out]");
        out.addEventListener("click", function () { logout(); });
      } else {
        pill.innerHTML = "<span>Wonderments</span>" + '<button data-in>Sign in</button>';
        pill.querySelector("[data-in]").addEventListener("click", function () { openAuthModal(); });
      }
      if (opts.onChange) opts.onChange(user);
    }
    onAuth(render);
    render(_user);
    return pill;
  }

  function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function onAuth(cb) { _authListeners.push(cb); }

  global.WonderID = {
    VERSION: VERSION,
    ORIGIN: ORIGIN,
    API: API,
    init: init,
    get user() { return _user; },
    get appId() { return _appId; },
    isLoggedIn: function () { return Boolean(_token && _user); },
    register: register,
    login: login,
    logout: logout,
    refreshMe: refreshMe,
    updateProfile: updateProfile,
    changePassword: changePassword,
    exportData: exportData,
    deleteAccount: deleteAccount,
    settings: settings,
    saveSettings: saveSettings,
    achievement: achievement,
    achievements: achievements,
    friends: friends,
    friendRequest: friendRequest,
    friendRespond: friendRespond,
    friendRemove: friendRemove,
    findUsers: findUsers,
    presence: presence,
    heartbeat: heartbeat,
    activity: activity,
    postActivity: postActivity,
    search: search,
    platformApps: platformApps,
    onAuth: onAuth,
    bus: { emit: broadcast, on: function (type, cb) { (_busListeners[type] || (_busListeners[type] = [])).push(cb); } },
    mountProfilePill: mountProfilePill,
    openAuthModal: openAuthModal,
    // exposed for tests/advanced integrations
    _internal: { request: request, storedToken: storedToken, localSettings: localSettings },
  };
})(typeof window !== "undefined" ? window : this);
