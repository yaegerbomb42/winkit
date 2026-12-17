/* Loop watch-together transport on top of WonderMP (/mp on the Wonderments VPS).
 *
 * Host-authoritative snapshots:
 *   { t:"loop", seq, at, video, playing, pos, goAt, by }
 * - Host sends a full snapshot on every change and a heartbeat while playing.
 * - Guests apply snapshots (seq-guarded) and correct drift locally.
 * - Adult embeds that expose no playback API still sync video selection plus a
 *   "ready, go" countdown (goAt).
 *
 * The shared client lib (assets/wonder-mp.js) handles join/create, the room URL
 * (?room=CODE), guest names, server snapshots for late joiners and the offline
 * fallback. This file adds Loop's snapshot protocol and socket reconnect.
 */
(function (global) {
  "use strict";

  var GAME = "loop";
  var MAX_PLAYERS = 8;
  var handlers = {};
  var mp = null;
  var snap = null;          // host: last snapshot sent; guest: last snapshot applied
  var lastRemoteSeq = -1;
  var wasInRoom = false;
  var wiredSocket = null;

  function emit(name, arg) {
    try { if (handlers[name]) handlers[name](arg); }
    catch (e) { console.error("[LoopParty] " + name, e); }
  }

  function configure(h) {
    if (h && typeof h === "object") {
      for (var k in h) if (Object.prototype.hasOwnProperty.call(h, k)) handlers[k] = h[k];
    }
  }

  function savedToken() {
    try { return sessionStorage.getItem("wondermp:" + GAME + ":token") || ""; } catch (e) { return ""; }
  }

  /* socket.io auto-reconnects the transport, but the server only knows us by
   * socket id. Reclaim our slot with the token WonderMP saved after joining. */
  function wireReconnect() {
    var sock = mp && mp._socket;
    if (!sock || sock === wiredSocket) return;
    wiredSocket = sock;
    sock.on("disconnect", function (reason) {
      if (!mp || mp.mode !== "online") return;
      emit("onStatus", { kind: "reconnecting", reason: reason });
    });
    sock.on("connect", function () {
      if (!mp || mp.mode !== "online" || !wasInRoom || !mp.code) return;
      var token = savedToken();
      if (!token || !mp.playerId) return;
      emit("onStatus", { kind: "rejoining" });
      sock.emit("mp:join", {
        game: GAME, name: mp.name, code: mp.code,
        token: token, playerId: mp.playerId, maxPlayers: MAX_PLAYERS,
      }, function (res) {
        if (res && res.ok) {
          if (res.state != null) handleState(res.state, res.room && res.room.hostId);
          emit("onStatus", { kind: "reconnected" });
        } else {
          wasInRoom = false;
          emit("onStatus", { kind: "lost", message: (res && res.message) || "The room has ended." });
        }
      });
    });
  }

  function handleState(state, from) {
    if (!state || state.t !== "loop") return;
    if (typeof state.seq === "number" && state.seq <= lastRemoteSeq) return;
    lastRemoteSeq = typeof state.seq === "number" ? state.seq : lastRemoteSeq + 1;
    snap = state;
    emit("onSync", state);
  }

  function joinOptions(name) {
    return {
      game: GAME,
      name: name || "Guest",
      maxPlayers: MAX_PLAYERS,
      meta: { app: "loop" },
      onRoom: function (room) { emit("onRoom", room); },
      onMsg: function (m) {
        if (!m) return;
        if (m.event === "chat") emit("onChat", { text: String((m.data && m.data.text) || "").slice(0, 300), from: m.from, fromName: m.fromName });
        else emit("onGameMsg", m);
      },
      onState: function (state, from) { handleState(state, from); },
      onStatus: function (s) { emit("onStatus", s); },
    };
  }

  /* open({code?, name?, create?}) -> Promise<WonderMP client> (online or local) */
  function open(opts) {
    opts = opts || {};
    if (mp) leave();
    lastRemoteSeq = -1;
    snap = null;
    var o = joinOptions(opts.name);
    var p = opts.create ? global.WonderMP.create(o) : global.WonderMP.join(o);
    return p.then(function (client) {
      mp = client;
      wasInRoom = client.mode === "online";
      wireReconnect();
      emit("onSession", { online: client.online, code: client.code, mode: client.mode, isHost: client.isHost, name: client.name });
      return client;
    });
  }

  function leave() {
    wasInRoom = false;
    wiredSocket = null;
    if (mp) { try { mp.leave(); } catch (e) {} }
    mp = null;
    snap = null;
    lastRemoteSeq = -1;
    emit("onSession", { online: false, code: null, mode: "local", isHost: false });
  }

  function online() { return Boolean(mp && mp.online); }
  function isHost() { return Boolean(mp && mp.online && mp.isHost); }
  function room() { return mp ? mp.room : null; }
  function code() { return mp ? mp.code : null; }
  function name() { return mp ? mp.name : ""; }
  function inviteUrl() { return mp ? mp.inviteUrl() : location.href.split("?")[0]; }
  function playerId() { return mp ? mp.playerId : null; }

  function setReady(ready) { if (mp && mp.online) mp.setReady(Boolean(ready)); }
  function setStatus(status) { if (mp && mp.online) mp.setStatus(status); }
  function sendChat(text) {
    text = String(text || "").trim().slice(0, 300);
    if (!text || !mp || !mp.online) return false;
    return mp.send("chat", { text: text });
  }

  /* -------- host snapshots -------- */
  function slimVideo(v) {
    if (!v) return null;
    return {
      id: v.id, sourceId: v.sourceId || "", title: String(v.title || "").slice(0, 220),
      source: v.source || "", embed: v.embed || "", thumb: v.thumb || "",
      duration: v.duration || "", uploader: v.uploader || "", views: v.views || "",
      quality: v.quality || "", category: v.category || "", contentType: v.contentType || "short",
    };
  }

  function push(partial) {
    if (!mp || !mp.online) return false;
    snap = Object.assign({ t: "loop", seq: (snap && snap.seq) || 0, at: Date.now(), by: mp.name }, snap || {}, partial || {});
    snap.seq += 1;
    snap.at = Date.now();
    return mp.setState(snap);
  }

  function hostVideo(video, extra) {
    if (!isHost()) return false;
    lastRemoteSeq = snap && snap.seq != null ? snap.seq : lastRemoteSeq;
    return push(Object.assign({ video: slimVideo(video) }, extra || {}));
  }

  function hostPlayback(info) {
    if (!isHost() || !snap || !snap.video) return false;
    return push({
      playing: Boolean(info && info.playing),
      pos: Number(info && info.pos) || 0,
      goAt: Number(info && info.goAt) || 0,
    });
  }

  function hostStart(goAt) {
    if (!isHost() || !snap || !snap.video) return false;
    return push({ playing: true, goAt: goAt || Date.now() + 3200, pos: 0 });
  }

  function snapshot() { return snap; }

  global.LoopParty = {
    configure: configure,
    open: open,
    leave: leave,
    online: online,
    isHost: isHost,
    room: room,
    code: code,
    name: name,
    inviteUrl: inviteUrl,
    playerId: playerId,
    setReady: setReady,
    setStatus: setStatus,
    sendChat: sendChat,
    hostVideo: hostVideo,
    hostPlayback: hostPlayback,
    hostStart: hostStart,
    snapshot: snapshot,
  };
})(window);
