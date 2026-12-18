/* WonderMP v1 — shared multiplayer client for all Wonderments games.
 *
 * One-click multiplayer for every game, talking to the always-on Oracle VPS
 * (yaeger-api socket.io namespace /mp). Protocol: COORDINATION-VNEXT.md.
 *
 * Usage (game code):
 *   <script src="/assets/wonder-mp.js"></script>
 *   const mp = await WonderMP.join({
 *     game: "dweebs",            // lobby key
 *     name: localStorage.getItem("name") || "Player",
 *     maxPlayers: 4,
 *     onRoom: (room) => renderLobby(room),       // {code,players,hostId,status...}
 *     onMsg:  ({event,data,from,fromName}) => handleGameEvent(event,data),
 *     onState:(state, from) => applySnapshot(state),
 *   });
 *   mp.send("move", {x,y});        // per-game event relay
 *   mp.setState(snapshotObj);      // host-authoritative latest-wins snapshot
 *   mp.setReady(true);
 *   mp.inviteUrl();                // shareable ?room=CODE link
 *   mp.leave();
 *
 * Guarantees:
 * - ?room=CODE in the page URL auto-joins that room (share-a-link play).
 * - No code = quick join (first open room for the game, else a fresh room).
 * - Offline / VPS unreachable: resolves with mode "local" so the game ALWAYS
 *   runs single-player (bots/hot-seat are the game's job). mp.online === false.
 * - Name + reconnect token persist per game (localStorage/sessionStorage).
 * - Transport drops auto-rejoin the same room/player for 30s (server grace);
 *   mp.reconnecting is true while the socket is trying to come back.
 */
(function (global) {
  "use strict";

  var VPS_ORIGIN = "https://147-224-158-118.sslip.io";
  // Local dev: if the page is served from localhost, talk to a local yaeger-api.
  var isLocalPage = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  var ORIGIN = global.WONDER_MP_ORIGIN || (isLocalPage ? location.origin : VPS_ORIGIN);
  var SOCKET_IO_URL = ORIGIN + "/socket.io/socket.io.js";
  var ACK_TIMEOUT_MS = 7000;
  var CONNECT_TIMEOUT_MS = 6000;
  var SCRIPT_TIMEOUT_MS = 8000;
  var PILL_ID = "wondermp-pill";
  // Mirror the server caps (mp.mjs MP_LIMITS) so an oversized payload is
  // dropped locally instead of round-tripping to be dropped there.
  var MSG_MAX_BYTES = 8 * 1024;
  var STATE_MAX_BYTES = 32 * 1024;
  var STATE_MIN_INTERVAL_MS = 100; // setState coalesces to 10 Hz latest-wins

  function jsonBytes(v) {
    try {
      var text = JSON.stringify(v);
      return text == null ? 0 : text.length;
    } catch (e) {
      return Infinity;
    }
  }

  function cleanName(value, fallback) {
    var clean = String(value == null ? "" : value)
      .replace(/[\u0000-\u001f\u007f<>&"'`]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 20);
    return clean || fallback || "Player";
  }

  function storedName() {
    try { return localStorage.getItem("wondermp_name") || ""; } catch (e) { return ""; }
  }
  function saveName(n) {
    try { if (n) localStorage.setItem("wondermp_name", n); } catch (e) {}
  }
  function sessionKey(game, k) { return "wondermp:" + game + ":" + k; }

  function loadSocketIo() {
    return new Promise(function (resolve, reject) {
      if (global.io) return resolve(global.io);
      var done = false;
      var timer = setTimeout(function () {
        if (!done) { done = true; reject(new Error("socket.io script timed out: " + SOCKET_IO_URL)); }
      }, SCRIPT_TIMEOUT_MS);
      var s = document.createElement("script");
      s.src = SOCKET_IO_URL;
      s.async = true;
      s.onload = function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        global.io ? resolve(global.io) : reject(new Error("socket.io failed to load"));
      };
      s.onerror = function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(new Error("socket.io script unreachable: " + SOCKET_IO_URL));
      };
      document.head.appendChild(s);
    });
  }

  function ack(promiseLike, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var t = setTimeout(function () {
        if (!done) { done = true; reject(new Error("VPS multiplayer timed out")); }
      }, timeoutMs || ACK_TIMEOUT_MS);
      Promise.resolve(promiseLike).then(
        function (v) { if (!done) { done = true; clearTimeout(t); resolve(v); } },
        function (e) { if (!done) { done = true; clearTimeout(t); reject(e); } }
      );
    });
  }

  function emitAck(socket, event, payload) {
    return ack(new Promise(function (resolve, reject) {
      socket.emit(event, payload, function (res) {
        if (res && res.ok === false) {
          var err = new Error(res.message || res.error || "join failed");
          err.code = res.error || "error";
          reject(err);
        } else resolve(res);
      });
    }));
  }

  /* Initial join with graceful recovery:
   * - stale reconnect token -> retry as a plain player in the same room
   * - expired invite code -> retry a quick join so play never dead-ends
   * - full/closed/busy -> surface the error (game falls back to local mode) */
  function joinWithFallback(socket, payload) {
    return emitAck(socket, "mp:join", payload).catch(function (err) {
      var code = err && err.code;
      if (code !== "not_found" && code !== "bad_code") throw err;
      var retry = {};
      for (var k in payload) if (Object.prototype.hasOwnProperty.call(payload, k)) retry[k] = payload[k];
      delete retry.token;
      delete retry.playerId;
      if (code === "not_found") delete retry.code;
      return emitAck(socket, "mp:join", retry);
    });
  }

  function WonderMPClient(opts) {
    this.game = String(opts.game || "game").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 32) || "game";
    this.name = cleanName(opts.name || storedName(), "Player");
    this.maxPlayers = Math.min(8, Math.max(2, Number(opts.maxPlayers) || 4));
    this.meta = opts.meta || null;
    this.onRoom = opts.onRoom || function () {};
    this.onMsg = opts.onMsg || function () {};
    this.onState = opts.onState || function () {};
    this.onStatus = opts.onStatus || function () {};
    this.online = false;
    this.reconnecting = false;
    this.mode = "local"; // "online" | "local"
    this.code = null;
    this.playerId = null;
    this.isHost = false;
    this.players = [];
    this.room = null;
    this._socket = null;
    this._token = "";
    this._joined = false;
    this._left = false; // intentional leave(): never auto-rejoin afterwards
    this._rejoining = false;
    this._stateTimer = null;
    this._statePending = null;
    this._stateLastSent = 0;
    this._connectPromise = null;
    // PR #14 aliases: token/_reconnecting mirror _token/reconnecting.
    var self = this;
    Object.defineProperty(this, "token", {
      get: function () { return self._token || null; },
      set: function (v) { self._token = v || ""; },
    });
    Object.defineProperty(this, "_reconnecting", {
      get: function () { return self.reconnecting; },
      set: function (v) { self.reconnecting = Boolean(v); },
    });
    saveName(this.name);
  }

  WonderMPClient.prototype.inviteUrl = function () {
    if (!this.code) return location.href.split("?")[0];
    var u = new URL(location.href);
    u.searchParams.set("room", this.code);
    return u.toString();
  };

  WonderMPClient.prototype._applyRoom = function (room) {
    if (!room) return;
    this.room = room;
    this.code = room.code;
    this.players = room.players || [];
    this.isHost = Boolean(this.playerId && room.hostId === this.playerId);
    try { this.onRoom(room); } catch (e) { console.error("[WonderMP] onRoom", e); }
  };

  WonderMPClient.prototype.send = function (event, data) {
    if (!this.online || !this._socket) return false;
    var payload = data == null ? null : data;
    if (jsonBytes(payload) > MSG_MAX_BYTES) {
      console.warn("[WonderMP] send dropped: payload exceeds " + MSG_MAX_BYTES + " bytes");
      return false;
    }
    var evt = String(event || "msg").replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 64) || "msg";
    this._socket.emit("mp:msg", { event: evt, data: payload });
    return true;
  };

  WonderMPClient.prototype.setState = function (state) {
    if (!this.online || !this._socket) return false;
    if (!this.isHost) return false; // server enforces host-authoritative state
    if (jsonBytes(state) > STATE_MAX_BYTES) {
      console.warn("[WonderMP] setState dropped: snapshot exceeds " + STATE_MAX_BYTES + " bytes");
      return false;
    }
    // Latest-wins coalescing: a game calling setState every frame (60 Hz)
    // would flood the server and every peer. Flush at most every 100 ms,
    // always with the newest snapshot.
    var self = this;
    var now = Date.now();
    var wait = STATE_MIN_INTERVAL_MS - (now - this._stateLastSent);
    if (wait <= 0) {
      this._stateLastSent = now;
      this._socket.emit("mp:state", { state: state });
      return true;
    }
    this._statePending = state;
    if (!this._stateTimer) {
      this._stateTimer = setTimeout(function () {
        self._stateTimer = null;
        if (!self.online || !self._socket || self._statePending == null) return;
        self._stateLastSent = Date.now();
        self._socket.emit("mp:state", { state: self._statePending });
        self._statePending = null;
      }, wait);
    }
    return true;
  };

  WonderMPClient.prototype.setReady = function (ready) {
    if (this.online && this._socket) this._socket.emit("mp:ready", { ready: Boolean(ready) });
  };

  WonderMPClient.prototype.setStatus = function (status) {
    if (this.online && this._socket) this._socket.emit("mp:status", { status: status });
  };

  WonderMPClient.prototype.ping = function () {
    var self = this;
    if (!this.online || !this._socket) return Promise.reject(new Error("offline"));
    return ack(new Promise(function (resolve) { self._socket.emit("mp:ping", Date.now(), resolve); }), 4000);
  };

  WonderMPClient.prototype.leave = function () {
    this._left = true;
    if (this._stateTimer) { clearTimeout(this._stateTimer); this._stateTimer = null; }
    this._statePending = null;
    this._joined = false;
    this.online = false;
    this.reconnecting = false;
    try { if (this._socket) { this._socket.emit("mp:leave"); this._socket.disconnect(); } } catch (e) {}
    this._socket = null;
    this.room = null;
    this.code = null;
    this.playerId = null;
    this._token = "";
    this.isHost = false;
    this.players = [];
  };

  WonderMPClient.prototype._localFallback = function (reason) {
    this.online = false;
    this.reconnecting = false;
    this.mode = "local";
    this._applyRoom({
      code: null, game: this.game, maxPlayers: this.maxPlayers, status: "local",
      hostId: "local", players: [{ id: "local", slot: 0, name: this.name, host: true, ready: true, connected: true }],
    });
    this.onStatus({ online: false, reason: String((reason && reason.message) || reason || "offline") });
    return this;
  };

  WonderMPClient.prototype._rememberJoin = function (res) {
    this.online = true;
    this.reconnecting = false;
    this._joined = true;
    this.mode = "online";
    this.code = res.code;
    this.playerId = res.playerId;
    this._token = res.token || "";
    try {
      sessionStorage.setItem(sessionKey(this.game, "token"), res.token || "");
      sessionStorage.setItem(sessionKey(this.game, "playerId"), res.playerId || "");
    } catch (e) {}
    this._applyRoom(res.room || { code: res.code, hostId: null, players: [] });
    if (res.state != null) { try { this.onState(res.state, res.room && res.room.hostId); } catch (e) {} }
    // Reflect the room code in the URL so refresh/share keeps the room.
    try {
      var u = new URL(location.href);
      if (u.searchParams.get("room") !== this.code) {
        u.searchParams.set("room", this.code);
        history.replaceState(null, "", u.toString());
      }
    } catch (e) {}
    return this;
  };

  WonderMPClient.prototype._joinPayload = function (code, includeSavedToken) {
    var payload = { game: this.game, name: this.name, maxPlayers: this.maxPlayers, meta: this.meta };
    if (code) payload.code = code;
    var token = this._token;
    var playerId = this.playerId;
    if (includeSavedToken && code && (!token || !playerId)) {
      try {
        token = sessionStorage.getItem(sessionKey(this.game, "token")) || "";
        playerId = sessionStorage.getItem(sessionKey(this.game, "playerId")) || "";
      } catch (e) {}
    }
    if (token && playerId && code) {
      payload.token = token;
      payload.playerId = playerId;
    }
    return payload;
  };

  WonderMPClient.prototype._rejoin = function (socket) {
    var self = this;
    if (!this._joined || this._left || this._rejoining || !this.code) return;
    this._rejoining = true;
    emitAck(socket, "mp:join", this._joinPayload(this.code, false))
      .catch(function () {
        // Room expired while the transport was down: fall back to a quick join.
        return emitAck(socket, "mp:join", self._joinPayload(null, false));
      })
      .then(function (res) {
        self._rejoining = false;
        self._rememberJoin(res);
        self.onStatus({ online: true, reconnected: true, rejoined: true, code: self.code });
      })
      .catch(function (err) {
        self._rejoining = false;
        self.online = false;
        self.reconnecting = false;
        self.onStatus({ online: false, reason: String((err && err.message) || "reconnect failed") });
      });
  };

  WonderMPClient.prototype.connect = function () {
    if (this._connectPromise) return this._connectPromise;
    this._connectPromise = this._connect();
    return this._connectPromise;
  };

  WonderMPClient.prototype._connect = function () {
    var self = this;
    this._left = false; // a fresh connect clears any previous intentional leave
    var urlCode = new URLSearchParams(location.search).get("room");
    var rawCode = (this._optsCode || urlCode || "").toUpperCase();
    // Only a well-formed code is sent; a malformed ?room= link falls back to
    // quick-join instead of a hard error. (Server codes are 4-8 chars.)
    var code = /^[A-Z0-9]{4,8}$/.test(rawCode) ? rawCode : undefined;

    return loadSocketIo()
      .then(function (io) {
        return new Promise(function (resolve, reject) {
          var settled = false;
          var timer = setTimeout(function () {
            if (!settled) { settled = true; reject(new Error("VPS connection timed out")); }
          }, CONNECT_TIMEOUT_MS);
          // Fast reconnect schedule: the server holds our slot for the
          // reconnect grace (30s), so retries must fit inside that window.
          var socket = io(ORIGIN + "/mp", {
            transports: ["websocket", "polling"],
            reconnectionAttempts: 8,
            reconnectionDelay: 400,
            reconnectionDelayMax: 2000,
            randomizationFactor: 0.4,
            timeout: CONNECT_TIMEOUT_MS,
          });
          self._socket = socket;
          var firstConnect = true;
          socket.on("connect", function () {
            if (firstConnect) {
              firstConnect = false;
              settled = true;
              clearTimeout(timer);
              return resolve(socket);
            }
            self._rejoin(socket);
          });
          socket.on("disconnect", function (reason) {
            if (!self._joined || self._left) return;
            self.online = false;
            if (reason === "io server disconnect") {
              // Server-initiated kick: socket.io will NOT retry those, and we
              // must not fight the server by reconnecting on our own.
              self.reconnecting = false;
              self._joined = false;
              self.onStatus({ online: false, reconnecting: false, reason: "server_disconnect" });
              return;
            }
            self.reconnecting = true;
            self.onStatus({ online: false, reconnecting: true, reason: String(reason || "transport closed") });
          });
          socket.on("connect_error", function (e) {
            if (firstConnect && !settled) {
              settled = true;
              clearTimeout(timer);
              reject(e);
            } else if (!firstConnect) {
              self.online = false;
              self.reconnecting = true;
            }
          });
          if (socket.io && typeof socket.io.on === "function") {
            socket.io.on("reconnect_failed", function () {
              if (!self._joined) return;
              self.online = false;
              self.reconnecting = false;
              self.onStatus({ online: false, reason: "reconnect_failed" });
            });
          }
        });
      })
      .then(function (socket) {
        socket.on("mp:room", function (room) { self._applyRoom(room); });
        socket.on("mp:state", function (m) { try { self.onState(m.state, m.from); } catch (e) { console.error("[WonderMP] onState", e); } });
        socket.on("mp:msg", function (m) { try { self.onMsg(m); } catch (e) { console.error("[WonderMP] onMsg", e); } });
        socket.on("mp:host-left", function (m) {
          // Update host identity immediately; the mp:room that follows will
          // confirm it via _applyRoom, but the pill must not show a stale host.
          if (self.room && m && m.newHostId) {
            self.room.hostId = m.newHostId;
            self.isHost = self.playerId === m.newHostId;
          }
          try { self.onStatus({ hostLeft: true, newHostId: m && m.newHostId }); } catch (e) {}
        });
        socket.on("mp:error", function (m) { try { self.onStatus({ error: (m && m.code) || "error" }); } catch (e) {} });
        socket.on("mp:closed", function (m) {
          self.online = false;
          self.reconnecting = false;
          self._joined = false;
          self.isHost = false;
          self.room = null;
          try { self.onStatus({ closed: true, online: false, code: m && m.code }); } catch (e) {}
        });

        var payload = self._joinPayload(code, Boolean(code));
        var joinPromise;
        if (code) joinPromise = joinWithFallback(socket, payload);
        else if (self._wantCreate) joinPromise = emitAck(socket, "mp:create", payload);
        else joinPromise = emitAck(socket, "mp:join", payload);

        return joinPromise.then(function (res) {
          self._rememberJoin(res);
          self.onStatus({ online: true, code: self.code, playerId: self.playerId });
          return self;
        });
      })
      .catch(function (err) {
        console.warn("[WonderMP] falling back to local mode:", err && err.message);
        return self._localFallback(err);
      });
  };

  /* Tiny always-on status pill: ● Online · Room ABCD · Copy invite · 👥 n
   * Mount once per page: WonderMP.mountPill(mp, {label:"Dweebs"}).
   * Re-mounting replaces the previous pill instead of stacking copies. */
  function mountPill(client, opts) {
    opts = opts || {};
    var existing = document.getElementById(PILL_ID);
    if (existing && existing._wonderClient === client) return existing; // never stack duplicates
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    var pill = document.createElement("div");
    pill.id = PILL_ID;
    pill._wonderClient = client;
    pill.style.cssText = "position:fixed;right:12px;bottom:12px;z-index:99999;display:flex;gap:8px;align-items:center;" +
      "background:rgba(10,12,16,.88);color:#e8ecf3;border:1px solid rgba(255,255,255,.14);border-radius:999px;" +
      "padding:8px 12px;font:12px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;backdrop-filter:blur(8px)";
    pill.innerHTML = '<span data-dot>⬜</span><span data-label>Multiplayer…</span>' +
      '<button type="button" data-copy style="background:#fff;color:#000;border:0;border-radius:999px;padding:4px 10px;cursor:pointer;font-weight:600">Copy invite</button>';
    document.body.appendChild(pill);
    var dot = pill.querySelector("[data-dot]"), label = pill.querySelector("[data-label]"), btn = pill.querySelector("[data-copy]");
    var prevRoom = client.onRoom, prevStatus = client.onStatus;
    function render() {
      var n = (client.room && client.room.players ? client.room.players.filter(function (p) { return p.connected !== false; }).length : 1);
      if (client.online) {
        dot.textContent = "🟢";
        label.textContent = (opts.label || client.game) + " · Room " + client.code + " · 👥 " + n + (client.isHost ? " · host" : "");
      } else if (client.reconnecting) {
        dot.textContent = "🟡";
        label.textContent = (opts.label || client.game) + " · Reconnecting…";
      } else {
        dot.textContent = "⬜";
        label.textContent = (opts.label || client.game) + " · Solo (offline)";
      }
    }
    btn.addEventListener("click", function () {
      var url = client.inviteUrl();
      function done() { btn.textContent = "Copied ✓"; setTimeout(function () { btn.textContent = "Copy invite"; }, 1600); }
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, done);
      else done();
    });
    client.onRoom = function (room) { render(); if (prevRoom) prevRoom(room); };
    client.onStatus = function (s) { render(); if (prevStatus) prevStatus(s); };
    render();
    return pill;
  }

  global.WonderMP = {
    VERSION: 1,
    ORIGIN: ORIGIN,
    /* join({game,name?,maxPlayers?,code?,create?,onRoom,onMsg,onState,onStatus}) -> Promise<client> */
    join: function (opts) {
      opts = opts || {};
      var client = new WonderMPClient(opts);
      client._optsCode = opts.code;
      client._wantCreate = Boolean(opts.create);
      return client.connect();
    },
    create: function (opts) {
      opts = opts || {};
      opts.create = true;
      return WonderMP.join(opts);
    },
    mountPill: mountPill,
    client: WonderMPClient,
  };
})(window);
