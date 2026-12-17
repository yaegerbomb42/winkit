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
  // Mirror the server caps so an oversized payload is dropped locally with a
  // warning instead of round-tripping to be dropped (or worse, relayed).
  var MSG_MAX_BYTES = 16384;
  var STATE_MAX_BYTES = 32768;
  var STATE_MIN_INTERVAL_MS = 100; // setState coalesces to 10 Hz latest-wins

  function jsonBytes(v) {
    try {
      var s = JSON.stringify(v);
      return s == null ? 0 : s.length;
    } catch (e) {
      return Infinity;
    }
  }

  // Same sanitization as the server: no control chars, no HTML metachars.
  function cleanName(v, fallback) {
    var s = String(v == null ? fallback : v);
    s = s.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/[<>&"'`]/g, "").trim().replace(/\s+/g, " ").slice(0, 20);
    return s || "Player";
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
        if (res && res.ok === false) reject(new Error(res.message || res.error || "join failed"));
        else resolve(res);
      });
    }));
  }

  function WonderMPClient(opts) {
    this.game = String(opts.game || "game").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 32) || "game";
    this.name = cleanName(opts.name || storedName() || "Player", "Player");
    this.maxPlayers = Math.min(8, Math.max(2, Number(opts.maxPlayers) || 4));
    this.meta = opts.meta || null;
    this.onRoom = opts.onRoom || function () {};
    this.onMsg = opts.onMsg || function () {};
    this.onState = opts.onState || function () {};
    this.onStatus = opts.onStatus || function () {};
    this.online = false;
    this.mode = "local"; // "online" | "local"
    this.code = null;
    this.playerId = null;
    this.isHost = false;
    this.players = [];
    this.room = null;
    this._socket = null;
    this._stateTimer = null;
    this._statePending = null;
    this._stateLastSent = 0;
    this.token = null;         // rejoin credential (also mirrored to sessionStorage)
    this._left = false;        // set by leave(): never auto-rejoin after an intentional exit
    this._joined = false;      // initial join succeeded: reconnects must reclaim the slot
    this._reconnecting = false;
    this._rejoining = false;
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
    this.isHost = this.playerId && room.hostId === this.playerId;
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
    this._left = true; // intentional exit: suppress any pending auto-rejoin
    if (this._stateTimer) { clearTimeout(this._stateTimer); this._stateTimer = null; }
    this._statePending = null;
    try { if (this._socket) { this._socket.emit("mp:leave"); this._socket.disconnect(); } } catch (e) {}
    this.online = false;
    this._reconnecting = false;
    this._socket = null;
  };

  WonderMPClient.prototype._localFallback = function (reason) {
    this.online = false;
    this.mode = "local";
    this._applyRoom({
      code: null, game: this.game, maxPlayers: this.maxPlayers, status: "local",
      hostId: "local", players: [{ id: "local", slot: 0, name: this.name, host: true, ready: true, connected: true }],
    });
    this.onStatus({ online: false, reason: String((reason && reason.message) || reason || "offline") });
    return this;
  };

  WonderMPClient.prototype.connect = function () {
    var self = this;
    this._left = false; // a fresh connect() clears any previous intentional leave
    this._reconnecting = false;
    var urlCode = new URLSearchParams(location.search).get("room");
    var rawCode = (this._optsCode || urlCode || "").toUpperCase();
    // Only a well-formed 4-char code is sent; anything else is ignored so a
    // malformed ?room= link falls back to quick-join instead of a hard error.
    var code = /^[A-Z0-9]{4}$/.test(rawCode) ? rawCode : undefined;

    return loadSocketIo()
      .then(function (io) {
        return new Promise(function (resolve, reject) {
          var timer = setTimeout(function () { reject(new Error("VPS connection timed out")); }, CONNECT_TIMEOUT_MS);
          // Fast reconnect schedule: the server holds our slot for 20s, so the
          // whole retry budget must fit inside that window with room to rejoin.
          var socket = io(ORIGIN + "/mp", {
            transports: ["websocket", "polling"],
            reconnectionAttempts: 5,
            reconnectionDelay: 400,
            reconnectionDelayMax: 2000,
            randomizationFactor: 0.4,
            timeout: CONNECT_TIMEOUT_MS,
          });
          self._socket = socket;
          socket.on("connect", function () { clearTimeout(timer); resolve(socket); });
          socket.on("connect_error", function (e) { clearTimeout(timer); reject(e); });
        });
      })
      .then(function (socket) {
        // ── disconnect / auto-rejoin ─────────────────────────────────────────
        // The server holds our slot for the reconnect hold (20s) after a drop.
        // socket.io restores the transport by itself, but the namespace
        // membership is gone — without a token rejoin every later emit would
        // silently no-op (the slot would show us offline until the sweep).
        socket.on("disconnect", function (reason) {
          if (self._left || !self._joined) return;
          if (reason === "io server disconnect") {
            // Server-initiated kick: socket.io will NOT retry those, and we
            // must not fight the server by reconnecting on our own.
            self._reconnecting = false;
            self.online = false;
            self.onStatus({ online: false, reconnecting: false, reason: "server_disconnect" });
            return;
          }
          self.online = false;
          self._reconnecting = true;
          self.onStatus({ online: false, reconnecting: true, reason: String(reason || "transport close") });
        });
        socket.on("connect", function () {
          // Fires on the FIRST connect too (that one resolves the promise above
          // and has _joined === false) and on every automatic reconnect after.
          if (!self._joined || self._left) return;
          self._rejoin();
        });
        socket.io.on("reconnect_failed", function () {
          if (self._left || !self._joined) return;
          self._reconnecting = false;
          self.online = false;
          self.onStatus({ online: false, reconnecting: false, reason: "reconnect_failed" });
        });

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
          self.onStatus({ hostLeft: true, newHostId: m && m.newHostId });
        });
        socket.on("mp:closed", function () { self.onStatus({ closed: true }); });

        var saved = {};
        try {
          saved = {
            token: sessionStorage.getItem(sessionKey(self.game, "token")) || undefined,
            playerId: sessionStorage.getItem(sessionKey(self.game, "playerId")) || undefined,
          };
        } catch (e) {}

        var payload = { game: self.game, name: self.name, maxPlayers: self.maxPlayers, meta: self.meta };
        var joinPromise;
        if (code) payload.code = code;
        if (saved.token && saved.playerId && code) {
          payload.token = saved.token;
          payload.playerId = saved.playerId;
          joinPromise = emitAck(socket, "mp:join", payload).catch(function () {
            // Stale token (room expired): fall back to a plain join/quick-join.
            delete payload.token; delete payload.playerId;
            return emitAck(socket, "mp:join", payload);
          });
        } else if (self._wantCreate) {
          joinPromise = emitAck(socket, "mp:create", payload);
        } else {
          joinPromise = emitAck(socket, "mp:join", payload);
        }

        return joinPromise.then(function (res) {
          self.online = true;
          self.mode = "online";
          self.code = res.code;
          self.playerId = res.playerId;
          self.token = res.token || null;
          self._joined = true;
          try {
            sessionStorage.setItem(sessionKey(self.game, "token"), res.token || "");
            sessionStorage.setItem(sessionKey(self.game, "playerId"), res.playerId || "");
          } catch (e) {}
          self._applyRoom(res.room);
          if (res.state != null) { try { self.onState(res.state, res.room && res.room.hostId); } catch (e) {} }
          self.onStatus({ online: true, code: self.code, playerId: self.playerId });
          // Reflect the room code in the URL so refresh/share keeps the room.
          try {
            var u = new URL(location.href);
            if (u.searchParams.get("room") !== self.code) {
              u.searchParams.set("room", self.code);
              history.replaceState(null, "", u.toString());
            }
          } catch (e) {}
          return self;
        });
      })
      .catch(function (err) {
        console.warn("[WonderMP] falling back to local mode:", err && err.message);
        return self._localFallback(err);
      });
  };

  /**
   * Reclaim our held slot after an automatic reconnect. The server keeps the
   * slot for the reconnect hold (20s) keyed by token+playerId; if that window
   * is gone we try a plain code join (fresh slot in the same room), and if the
   * room itself is gone we report rejoin_failed and stay offline — the game
   * decides what happens next (never a silent ghost).
   */
  WonderMPClient.prototype._rejoin = function () {
    var self = this;
    if (this._rejoining || this._left || !this._joined) return;
    if (!this.code || !this.token || !this.playerId || !this._socket) return;
    this._rejoining = true;
    emitAck(this._socket, "mp:join", {
      game: this.game, name: this.name, code: this.code,
      token: this.token, playerId: this.playerId,
    })
      .catch(function () {
        // Hold expired or slot reused: a plain code join puts us back in the
        // room with a fresh slot as long as the room still exists.
        return emitAck(self._socket, "mp:join", { game: self.game, name: self.name, code: self.code });
      })
      .then(function (res) {
        self._rejoining = false;
        if (!res || res.ok === false) throw new Error((res && (res.message || res.error)) || "rejoin failed");
        self.online = true;
        self._reconnecting = false;
        self.code = res.code || self.code;
        self.playerId = res.playerId || self.playerId;
        self.token = res.token || self.token;
        try {
          sessionStorage.setItem(sessionKey(self.game, "token"), self.token || "");
          sessionStorage.setItem(sessionKey(self.game, "playerId"), self.playerId || "");
        } catch (e) {}
        self._applyRoom(res.room);
        if (res.state != null) { try { self.onState(res.state, res.room && res.room.hostId); } catch (e) {} }
        self.onStatus({ online: true, rejoined: true, code: self.code, playerId: self.playerId });
      })
      .catch(function (err) {
        self._rejoining = false;
        self.online = false;
        self._reconnecting = false;
        console.warn("[WonderMP] rejoin failed:", err && err.message);
        self.onStatus({ online: false, rejoined: false, reason: "rejoin_failed", error: String((err && err.message) || err) });
      });
  };

  /* Tiny always-on status pill: ● Online · Room ABCD · Copy invite · 👥 n
   * Mount once per page: WonderMP.mountPill(mp, {label:"Dweebs"}). */
  function mountPill(client, opts) {
    opts = opts || {};
    var existing = document.getElementById("wondermp-pill");
    if (existing) return existing; // never stack duplicate pills
    var pill = document.createElement("div");
    pill.id = "wondermp-pill";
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
      } else if (client._reconnecting) {
        // Mid-recovery: the room is still ours, we just lost the transport.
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
