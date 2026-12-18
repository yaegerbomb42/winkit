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
  var REJOIN_TIMEOUT_MS = 7000; // bounded wait for the mp:join ack after a reconnect
  var handlers = {};
  var mp = null;
  var snap = null;          // host: last snapshot sent; guest: last snapshot applied
  var lastRemoteSeq = -1;
  var wasInRoom = false;
  var wiredSocket = null;
  var wiredHandlers = null;
  var rejoinTimer = null;
  var roomHostId = null;    // host id from the last mp:room, used to reject guest-sent state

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
  function unwireReconnect() {
    if (wiredSocket && wiredHandlers) {
      var remove = typeof wiredSocket.off === "function"
        ? wiredSocket.off.bind(wiredSocket)
        : (typeof wiredSocket.removeListener === "function" ? wiredSocket.removeListener.bind(wiredSocket) : null);
      if (remove) {
        remove("disconnect", wiredHandlers.disconnect);
        remove("connect", wiredHandlers.connect);
      }
    }
    wiredSocket = null;
    wiredHandlers = null;
  }

  function wireReconnect() {
    var client = mp;
    var sock = client && client._socket;
    if (!sock || sock === wiredSocket) return;
    unwireReconnect();
    wiredSocket = sock;
    function onDisconnect(reason) {
      if (mp !== client || client.mode !== "online") return;
      emit("onStatus", { kind: "reconnecting", reason: reason });
    }
    function onConnect() {
      if (mp !== client || client.mode !== "online" || !wasInRoom || !client.code) return;
      var token = savedToken();
      if (!token || !client.playerId) return;
      emit("onStatus", { kind: "rejoining" });
      var settled = false;
      rejoinTimer = setTimeout(function () {
        if (settled) return;
        settled = true;
        rejoinTimer = null;
        wasInRoom = false;
        // Fall back to watching alone instead of hanging on "Rejoining…".
        client.mode = "local";
        client.online = false;
        emit("onStatus", {
          online: false,
          kind: "rejoin-timeout",
          reason: "The server didn't answer while rejoining. Watching solo.",
        });
      }, REJOIN_TIMEOUT_MS);
      sock.emit("mp:join", {
        game: GAME, name: client.name, code: client.code,
        token: token, playerId: client.playerId, maxPlayers: MAX_PLAYERS,
      }, function (res) {
        if (settled) return;
        settled = true;
        if (rejoinTimer) { clearTimeout(rejoinTimer); rejoinTimer = null; }
        if (res && res.ok) {
          if (res.room && typeof client._applyRoom === "function") client._applyRoom(res.room);
          if (res.room && res.room.hostId) roomHostId = res.room.hostId;
          if (res.state != null) handleState(res.state, res.room && res.room.hostId);
          emit("onStatus", { kind: "reconnected" });
        } else {
          wasInRoom = false;
          emit("onStatus", { kind: "lost", message: (res && res.message) || "The room has ended." });
        }
      });
    }
    wiredHandlers = { disconnect: onDisconnect, connect: onConnect };
    sock.on("disconnect", onDisconnect);
    sock.on("connect", onConnect);
  }

  function handleState(state, from) {
    if (!state || typeof state !== "object" || state.t !== "loop") return;
    var seq = state.seq;
    if (typeof seq !== "number" || !isFinite(seq) || seq < 0) return;
    if (!state.video || typeof state.video !== "object") return;
    if (from) {
      if (mp && from === mp.playerId) return;  // our own snapshot echoed back by the room
      var hostId = roomHostId || (mp && mp.room && mp.room.hostId);
      if (hostId && from !== hostId) return;   // guests may not drive the snapshot
    }
    if (seq <= lastRemoteSeq) return;
    lastRemoteSeq = seq;
    snap = state;
    emit("onSync", state);
  }

  function joinOptions(name) {
    return {
      game: GAME,
      name: name || "Guest",
      maxPlayers: MAX_PLAYERS,
      meta: { app: "loop" },
      onRoom: function (room) {
        roomHostId = (room && room.hostId) || null;
        emit("onRoom", room);
      },
      onMsg: function (m) {
        if (!m) return;
        if (m.event === "chat") emit("onChat", { text: String((m.data && m.data.text) || "").slice(0, 300), from: m.from, fromName: m.fromName });
        else emit("onGameMsg", m);
      },
      onState: function (state, from) { handleState(state, from); },
      onStatus: function (s) {
        if (s && s.hostLeft) {
          roomHostId = s.newHostId || roomHostId;
          if (mp) {
            mp.isHost = Boolean(s.newHostId && s.newHostId === mp.playerId);
            if (mp.room && s.newHostId) mp.room.hostId = s.newHostId;
          }
        }
        emit("onStatus", s);
      },
    };
  }

  /* open({code?, name?, create?}) -> Promise<WonderMP client> (online or local) */
  function open(opts) {
    opts = opts || {};
    if (mp) leave();
    lastRemoteSeq = -1;
    snap = null;
    roomHostId = null;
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
    if (rejoinTimer) { clearTimeout(rejoinTimer); rejoinTimer = null; }
    unwireReconnect();
    if (mp) { try { mp.leave(); } catch (e) {} }
    mp = null;
    snap = null;
    lastRemoteSeq = -1;
    roomHostId = null;
    emit("onSession", { online: false, code: null, mode: "local", isHost: false });
  }

  /* The transport can be down while the client still holds a joined session,
   * so "online" also requires a live socket (WonderMP keeps mp.online true). */
  function socketUp() {
    if (!mp || !mp._socket) return false;
    return mp._socket.connected !== false;
  }
  function online() { return Boolean(mp && mp.online && socketUp()); }
  function isHost() { return Boolean(online() && mp.isHost); }
  function room() { return mp ? mp.room : null; }
  function code() { return mp ? mp.code : null; }
  function name() { return mp ? mp.name : ""; }
  function inviteUrl() { return mp ? mp.inviteUrl() : location.href.split("?")[0]; }
  function playerId() { return mp ? mp.playerId : null; }

  function setReady(ready) { if (online()) mp.setReady(Boolean(ready)); }
  function setStatus(status) { if (online()) mp.setStatus(status); }
  function sendChat(text) {
    text = String(text || "").trim().slice(0, 300);
    if (!text || !online()) return false;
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
    if (!online()) return false;
    var prevSeq = snap && typeof snap.seq === "number" && isFinite(snap.seq) ? snap.seq : 0;
    snap = Object.assign({}, snap || {}, partial || {}, {
      t: "loop",
      seq: prevSeq + 1,
      at: Date.now(),
      by: mp.name,
    });
    return mp.setState(snap);
  }

  function hostVideo(video, extra) {
    if (!isHost() || !video || !video.id) return false;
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
