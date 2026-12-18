/* Infinite Worlds · plus layer
 * multiplayer.js — "Explore together" over the shared WonderMP /mp protocol.
 *
 * Flow: one click creates a room → invite link carries ?room=CODE&seed=SEED →
 * everyone explores the same generated world. Each client broadcasts its own
 * position/heading at 10 Hz; others interpolate and render as avatars.
 * Discoveries and pings are relayed through mp:msg. Offline = solo, no blocking.
 */
(function () {
  "use strict";
  var IW = window.IW;
  if (!IW) return;

  var GAME = "world";
  var NAME_KEY = "wondermp_name";
  var SEND_HZ_MS = 100;
  var REMOTE_TTL = 12000;

  var engine = null;
  var client = null;
  var state = "idle"; // idle | connecting | joined | reconnecting | offline | error | lost | closed
  var message = "";
  var room = null;
  var joinCode = null;
  var hostSeed = null;
  var hostSeedNotified = false;
  var remotes = new Map();
  var pings = [];
  var lastSend = 0;
  var lastTick = 0;
  var autoJoinDone = false;
  var connLost = false;
  var presenceRoot = null;
  var lastHostSnapshot = null;

  function explorerName() {
    var n = IW.settings.name;
    if (!n) {
      try { n = localStorage.getItem(NAME_KEY) || ""; } catch (e) {}
    }
    return String(n || "Explorer").trim().slice(0, 20) || "Explorer";
  }
  function saveName(n) {
    n = String(n || "").trim().slice(0, 20);
    IW.setSetting("name", n);
    try { if (n) localStorage.setItem(NAME_KEY, n); } catch (e) {}
  }
  function seed() {
    return IW.seed();
  }
  function refresh() {
    IW.emit("mp:change", state, room);
    IW.emit("iw:refresh");
  }
  function isOnline() {
    return !!(client && client.online && (state === "joined" || state === "reconnecting"));
  }

  /* ================= join / leave ================= */

  function join(opts) {
    opts = opts || {};
    if (client || state === "connecting") return;
    if (!window.WonderMP) {
      state = "error";
      message = "The multiplayer library could not load.";
      refresh();
      return;
    }
    state = "connecting";
    message = "";
    hostSeed = null;
    hostSeedNotified = false;
    joinCode = (opts.code || IW.roomFromUrl() || "").toUpperCase() || null;
    refresh();

    window.WonderMP
      .join({
        game: GAME,
        name: explorerName(),
        maxPlayers: 8,
        code: joinCode || undefined,
        create: !!opts.create,
        meta: { seed: seed() },
        onRoom: onRoom,
        onMsg: onMsg,
        onState: onState,
        onStatus: onStatus,
      })
      .then(function (mp) {
        if (!mp || mp.mode === "local" || !mp.online) {
          if (mp && mp.leave) mp.leave();
          state = "offline";
          message = "The Oracle VPS is unreachable right now.";
          refresh();
          IW.toast("Multiplayer unavailable · exploring solo", { kind: "warn" });
          return;
        }
        client = mp;
        room = mp.room || room;
        joinCode = mp.code || joinCode;
        state = "joined";
        hookSocket();
        sendHello();
        if (client.isHost) sendHostSnapshot(true);
        refresh();
        if (opts.auto) {
          IW.toast("Joined room " + joinCode, {
            icon: "users",
            actionLabel: "View",
            onAction: function () {
              IW.emit("iw:open-tab", "together");
            },
          });
        } else {
          IW.toast("Room " + joinCode + " · share the invite link", { icon: "users" });
        }
      })
      .catch(function (err) {
        client = null;
        state = "error";
        message = (err && err.message) || "Could not join multiplayer.";
        refresh();
      });
  }

  function leave(silent) {
    var c = client;
    client = null;
    if (c) {
      try {
        if (c.online) c.send("bye", {});
      } catch (e) {}
      try { c.leave(); } catch (e) {}
    }
    room = null;
    hostSeed = null;
    hostSeedNotified = false;
    connLost = false;
    clearRemotes();
    state = "idle";
    message = "";
    refresh();
    if (!silent) IW.toast("Left the expedition", { icon: "users" });
  }

  function maybeAutoJoin() {
    if (autoJoinDone) return;
    autoJoinDone = true;
    var code = IW.roomFromUrl();
    if (code) join({ code: code, auto: true });
  }

  /* ================= WonderMP callbacks ================= */

  function onRoom(r) {
    if (!r) return;
    room = r;
    if (r.code) joinCode = r.code;
    if (client && r.hostId) {
      client.isHost = client.playerId === r.hostId;
      // The room was created in the host's world: compare its seed right away.
      var metaSeed = r.meta && r.meta.seed;
      if (metaSeed && metaSeed !== seed() && !client.isHost) {
        hostSeed = metaSeed;
        if (!hostSeedNotified) {
          hostSeedNotified = true;
          IW.toast("The host is in a different world", { kind: "warn", icon: "seed" });
        }
      }
    }
    // Drop avatars for players who left the room.
    var ids = {};
    (r.players || []).forEach(function (p) { ids[p.id] = true; });
    remotes.forEach(function (v, id) {
      if (!ids[id] && (!client || id !== client.playerId)) removeRemote(id);
    });
    refresh();
  }

  function onMsg(m) {
    if (!m || !client || m.from === client.playerId) return;
    var data = m.data;
    switch (m.event) {
      case "pos":
        updateRemote(m.from, m.fromName, data);
        break;
      case "hello":
        if (data && data.seed && data.seed !== seed() && room && m.from === room.hostId) {
          hostSeed = data.seed;
          if (!hostSeedNotified) {
            hostSeedNotified = true;
            IW.toast("The host is in a different world", { kind: "warn", icon: "seed" });
          }
          refresh();
        }
        break;
      case "discover":
        IW.journal.receive(data, m.fromName);
        break;
      case "ping":
        if (data && isFinite(data.x) && isFinite(data.z)) {
          addPing({ x: data.x, z: data.z, from: m.from, fromName: m.fromName, at: performance.now() });
        }
        break;
      case "chat":
        if (data && typeof data.text === "string" && data.text.trim()) {
          IW.toast(String(m.fromName || "Explorer").slice(0, 20) + ": " + data.text.trim().slice(0, 140), { icon: "users" });
        }
        break;
      case "emote":
        if (data && EMOTES[data.emote]) {
          IW.toast(String(m.fromName || "Explorer").slice(0, 20) + " " + EMOTES[data.emote], { icon: "spark" });
        }
        break;
      case "bye":
        removeRemote(m.from);
        break;
      default:
        break;
    }
  }

  function onState(s, from) {
    if (!s || !s.seed || s.seed === seed()) return;
    if (!room || from !== room.hostId) return;
    hostSeed = s.seed;
    if (!hostSeedNotified) {
      hostSeedNotified = true;
      IW.toast("The host is in a different world", { kind: "warn", icon: "seed" });
    }
    refresh();
  }

  function onStatus(s) {
    if (!s) return;
    if (s.closed) {
      var c = client;
      client = null;
      if (c) {
        try { c.leave(); } catch (e) {}
      }
      room = null;
      clearRemotes();
      state = "closed";
      message = "The room was closed.";
      refresh();
      IW.toast("The room was closed", { kind: "warn", icon: "users" });
      return;
    }
    if (s.hostLeft) {
      IW.toast("The host left · a new host took over", { icon: "crown" });
      refresh();
    }
  }

  /* ================= reconnect ================= */

  function hookSocket() {
    var sock = client && client._socket;
    if (!sock || sock.__iwHooked) return;
    sock.__iwHooked = true;
    sock.on("disconnect", function () {
      if (!client) return;
      connLost = true;
      state = "reconnecting";
      refresh();
    });
    sock.on("connect", function () {
      if (!client || !connLost) return;
      connLost = false;
      rejoin();
    });
  }

  function rejoin() {
    if (!client || !joinCode) return;
    var sock = client._socket;
    if (!sock || !sock.connected) return;
    var token = null, pid = null;
    try {
      token = sessionStorage.getItem("wondermp:" + GAME + ":token");
      pid = sessionStorage.getItem("wondermp:" + GAME + ":playerId");
    } catch (e) {}
    sock.emit("mp:join", { game: GAME, name: explorerName(), code: joinCode, token: token || undefined, playerId: pid || undefined }, function (res) {
      if (!client) return;
      if (res && res.ok) {
        client.playerId = res.playerId;
        client.code = res.code;
        client.online = true;
        try {
          sessionStorage.setItem("wondermp:" + GAME + ":token", res.token || "");
          sessionStorage.setItem("wondermp:" + GAME + ":playerId", res.playerId || "");
        } catch (e) {}
        if (res.room) client._applyRoom(res.room);
        state = "joined";
        sendHello();
        if (client.isHost) sendHostSnapshot(true);
        refresh();
        IW.toast("Reconnected to room " + res.code, { icon: "users" });
      } else {
        state = "lost";
        message = "The room could not be rejoined.";
        refresh();
      }
    });
  }

  /* ================= chat + emotes (additive) =================
   * Ported from the grok47/drive-world shared-hills pod: keys 1-3 emote
   * (wave / sit / jump), chat from the Together panel. Relayed as mp:msg
   * events and shown as toasts; solo/offline simply does not send. */
  var EMOTES = { wave: "waves", sit: "sits down", jump: "jumps" };

  function sendChat(text) {
    var clean = String(text || "").trim().slice(0, 140);
    if (!clean) return false;
    if (client && client.online) client.send("chat", { text: clean });
    IW.toast(explorerName() + ": " + clean, { icon: "users" });
    return true;
  }

  function sendEmote(emote) {
    if (!EMOTES[emote]) return false;
    if (client && client.online) client.send("emote", { emote: emote });
    IW.toast(explorerName() + " " + EMOTES[emote], { icon: "spark" });
    return true;
  }

  /* ================= presence ================= */

  function ensurePresenceRoot() {
    if (presenceRoot && document.body.contains(presenceRoot)) return presenceRoot;
    presenceRoot = document.getElementById("iw-presence");
    if (!presenceRoot) {
      presenceRoot = IW.el("div", { id: "iw-presence", class: "iw-presence" });
      var ui = document.getElementById("iw-ui") || document.body;
      ui.appendChild(presenceRoot);
    }
    return presenceRoot;
  }

  function updateRemote(id, name, data) {
    if (!id || !data) return;
    var x = Number(data.x), y = Number(data.y), z = Number(data.z), w = Number(data.w);
    if (!isFinite(x) || !isFinite(z)) return;
    if (Math.abs(x) > 1e6 || Math.abs(z) > 1e6) return;
    var r = remotes.get(id);
    var now = performance.now();
    if (!r) {
      r = {
        id: id,
        name: String(name || "Explorer").slice(0, 20),
        cur: { x: x, y: isFinite(y) ? y : 0, z: z, yaw: isFinite(w) ? w : 0 },
        target: { x: x, y: isFinite(y) ? y : 0, z: z, yaw: isFinite(w) ? w : 0 },
        at: now,
        lastText: 0,
        el: null,
        dotEl: null,
        nameEl: null,
        distEl: null,
        arrowEl: null,
      };
      remotes.set(id, r);
      createRemoteEl(r);
    } else {
      r.target.x = x;
      r.target.z = z;
      r.target.y = isFinite(y) ? y : r.target.y;
      if (isFinite(w)) r.target.yaw = w;
      if (name) r.name = String(name).slice(0, 20);
      r.at = now;
    }
  }

  function createRemoteEl(r) {
    var root = ensurePresenceRoot();
    var el = IW.el("div", { class: "iw-avatar", "data-pid": r.id });
    el.style.setProperty("--c", "hsl(" + IW.hue(r.id) + " 68% 62%)");
    el.innerHTML =
      '<span class="iw-avatar-arrow">' + IW.icon("arrow") + "</span>" +
      '<span class="iw-avatar-dot">' + IW.escape(IW.initials(r.name)) + "</span>" +
      '<span class="iw-avatar-tag"><b>' + IW.escape(r.name) + '</b><i class="iw-avatar-dist"></i></span>';
    root.appendChild(el);
    r.el = el;
    r.dotEl = el.querySelector(".iw-avatar-dot");
    r.nameEl = el.querySelector(".iw-avatar-tag b");
    r.distEl = el.querySelector(".iw-avatar-dist");
    r.arrowEl = el.querySelector(".iw-avatar-arrow");
  }

  function removeRemote(id) {
    var r = remotes.get(id);
    if (!r) return;
    if (r.el) r.el.remove();
    remotes.delete(id);
  }
  function clearRemotes() {
    remotes.forEach(function (r) {
      if (r.el) r.el.remove();
    });
    remotes.clear();
  }

  function addPing(p) {
    var key = (p.from || "me") + ":" + Math.round(p.x) + ":" + Math.round(p.z) + ":" + Math.floor((p.at || 0) / 4000);
    if (pings.some(function (q) { return q.key === key; })) return;
    var y = Number(p.y);
    if (!isFinite(y)) {
      y = 0;
      try { y = engine && engine.field ? engine.field.sample(p.x, p.z).h : 0; } catch (e) {}
    }
    var ping = { key: key, x: p.x, z: p.z, y: y, from: p.from, fromName: p.fromName || explorerName(), at: p.at || performance.now(), el: null };
    pings.push(ping);
    if (pings.length > 12) {
      var old = pings.shift();
      if (old.el) old.el.remove();
    }
    var root = ensurePresenceRoot();
    var el = IW.el("div", { class: "iw-ping" });
    el.style.setProperty("--c", "hsl(" + IW.hue(ping.from || "me") + " 68% 62%)");
    el.innerHTML =
      '<span class="iw-ping-mark">' + IW.icon("pin") + "</span>" +
      '<span class="iw-ping-tag"><b>' + IW.escape(ping.fromName) + "</b><i></i></span>";
    root.appendChild(el);
    ping.el = el;
    ping.distEl = el.querySelector(".iw-ping-tag i");
  }

  function placePing() {
    if (!engine || !engine.controller) return;
    var c = engine.controller;
    var x = c.x + c.forwardX * 40;
    var z = c.z + c.forwardZ * 40;
    addPing({ x: x, z: z, from: client ? client.playerId : "me", fromName: explorerName(), at: performance.now() });
    if (client && client.online) client.send("ping", { x: IW.round(x, 1), z: IW.round(z, 1) });
    IW.toast("Ping placed 40 m ahead", { icon: "ping", timeout: 1800 });
  }

  /* ================= per-frame ================= */

  function tick(now) {
    if (!engine) return;
    var dt = lastTick ? Math.min(0.1, (now - lastTick) / 1000) : 0.016;
    lastTick = now;

    if (client && client.online && state === "joined" && engine.controller) {
      if (now - lastSend >= SEND_HZ_MS) {
        lastSend = now;
        var c = engine.controller;
        client.send("pos", {
          x: IW.round(c.x, 1),
          y: IW.round(c.y, 1),
          z: IW.round(c.z, 1),
          w: IW.round(c.yaw, 2),
          b: engine.biomeLabel || "",
        });
        if (client.isHost) sendHostSnapshot(false);
      }
    }
    updatePresence(now, dt);
    updatePings(now);
  }

  function sendHostSnapshot(force) {
    if (!client || !client.isHost || !client.online) return;
    var s = seed();
    if (!s) return;
    if (!force && lastHostSnapshot === s) return;
    lastHostSnapshot = s;
    client.setState({ seed: s, name: explorerName(), at: Date.now() });
  }

  function sendHello() {
    if (!client || !client.online) return;
    client.send("hello", { seed: seed(), name: explorerName() });
  }

  function project(v, x, y, z) {
    v.set(x, y, z).project(engine.camera);
    return v;
  }

  function updatePresence(now, dt) {
    if (!engine || !engine.camera || !engine.controller) return;
    var cam = engine.camera;
    var c = engine.controller;
    var V3 = cam.position.constructor;
    var v = updatePresence._v || (updatePresence._v = new V3());
    var k = 1 - Math.exp(-dt * 7);
    var w = window.innerWidth, h = window.innerHeight;
    var textDue = now - (updatePresence._textAt || 0) > 250;
    if (textDue) updatePresence._textAt = now;

    remotes.forEach(function (r, id) {
      var age = now - r.at;
      if (age > REMOTE_TTL) {
        removeRemote(id);
        return;
      }
      r.cur.x += (r.target.x - r.cur.x) * k;
      r.cur.y += (r.target.y - r.cur.y) * k;
      r.cur.z += (r.target.z - r.cur.z) * k;
      r.cur.yaw = IW.lerpAngle(r.cur.yaw, r.target.yaw, k);
      if (!r.el) return;
      var dist = Math.hypot(r.cur.x - c.x, r.cur.z - c.z);
      project(v, r.cur.x, r.cur.y + 1.7, r.cur.z);
      var visible = v.z < 1 && v.z > -1 && Math.abs(v.x) < 1.15 && Math.abs(v.y) < 1.15 && dist < 600 && age < 9000;
      r.el.classList.toggle("is-hidden", !visible);
      if (!visible) return;
      var sx = (v.x * 0.5 + 0.5) * w;
      var sy = (-v.y * 0.5 + 0.5) * h;
      var scale = IW.clamp(1 - dist / 900, 0.55, 1);
      r.el.style.transform = "translate3d(" + sx.toFixed(1) + "px," + sy.toFixed(1) + "px,0) scale(" + scale.toFixed(2) + ")";
      r.el.style.opacity = age > 5000 ? String(IW.clamp(1 - (age - 5000) / 4000, 0, 1)) : "1";
      var rel = -(r.target.yaw - c.yaw) * (180 / Math.PI);
      if (r.arrowEl) r.arrowEl.style.transform = "rotate(" + rel.toFixed(0) + "deg)";
      if (textDue) {
        if (r.nameEl && r.nameEl.textContent !== r.name) r.nameEl.textContent = r.name;
        if (r.distEl) r.distEl.textContent = IW.fmtDist(dist);
        if (r.dotEl) {
          var ini = IW.initials(r.name);
          if (r.dotEl.textContent !== ini) r.dotEl.textContent = ini;
        }
      }
    });
  }

  function updatePings(now) {
    if (!engine || !engine.camera) return;
    var cam = engine.camera;
    var c = engine.controller;
    var V3 = cam.position.constructor;
    var v = updatePings._v || (updatePings._v = new V3());
    var w = window.innerWidth, h = window.innerHeight;
    for (var i = pings.length - 1; i >= 0; i--) {
      var p = pings[i];
      var age = now - p.at;
      if (age > 60000) {
        if (p.el) p.el.remove();
        pings.splice(i, 1);
        continue;
      }
      if (!p.el) continue;
      project(v, p.x, p.y + 2.4, p.z);
      var dist = c ? Math.hypot(p.x - c.x, p.z - c.z) : 0;
      var visible = v.z < 1 && v.z > -1 && Math.abs(v.x) < 1.2 && Math.abs(v.y) < 1.2;
      p.el.classList.toggle("is-hidden", !visible);
      if (!visible) continue;
      p.el.style.transform = "translate3d(" + ((v.x * 0.5 + 0.5) * w).toFixed(1) + "px," + ((-v.y * 0.5 + 0.5) * h).toFixed(1) + "px,0)";
      p.el.style.opacity = age > 45000 ? String(IW.clamp(1 - (age - 45000) / 15000, 0, 1)) : "1";
      if (p.distEl) p.distEl.textContent = IW.fmtDist(dist);
    }
  }

  /* ================= together panel ================= */

  function playerRow(p) {
    var me = client && p.id === client.playerId;
    var isHost = room && p.host;
    var hue = IW.hue(p.id);
    return (
      '<li class="iw-player' + (p.connected === false ? " is-away" : "") + '">' +
      '<span class="iw-pdot" style="--c:hsl(' + hue + ' 68% 62%)">' + IW.escape(IW.initials(p.name)) + "</span>" +
      '<span class="iw-pname"><b>' + IW.escape(p.name) + "</b>" + (me ? ' <em class="iw-you">you</em>' : "") +
      (p.connected === false ? ' <em class="iw-away">away</em>' : "") + "</span>" +
      (isHost ? '<span class="iw-crown" title="Host">' + IW.icon("crown") + "</span>" : "") +
      '<span class="iw-ready' + (p.ready ? " is-ready" : "") + '">' + (p.ready ? "ready" : "exploring") + "</span>" +
      "</li>"
    );
  }

  function render(container) {
    if (!container) return;
    var head =
      '<div class="iw-pane-head"><div><h2>Explore together</h2>' +
      '<p class="iw-sub">Same world, same seed, no account needed.</p></div>' +
      (state === "joined" ? '<span class="iw-live-dot" title="Online"></span>' : "") +
      "</div>";

    var html = head;

    if (!engine || !engine.profile) {
      html += '<div class="iw-empty">' + IW.icon("compass") + "<p>The world is still forming.</p><p class=\"iw-sub\">Multiplayer will be available as soon as it finishes loading.</p></div>";
      container.innerHTML = html;
      return;
    }

    if (state === "joined" || state === "reconnecting") {
      var players = (room && room.players) || [];
      var me = players.filter(function (p) { return client && p.id === client.playerId; })[0];
      var maxP = (room && room.maxPlayers) || 8;
      html +=
        '<div class="iw-room">' +
        '<span class="iw-label">Room code</span>' +
        '<div class="iw-room-code">' + IW.escape(joinCode || "····") + "</div>" +
        '<div class="iw-row iw-wrap">' +
        '<button type="button" class="iw-btn iw-primary" data-mp="copy">' + IW.icon("users") + " Copy invite link</button>" +
        '<button type="button" class="iw-btn" data-mp="ping">' + IW.icon("ping") + " Ping ahead</button>" +
        "</div>" +
        '<p class="iw-note">The invite carries this world\'s seed. Friends land exactly here.</p>' +
        "</div>" +
        (state === "reconnecting"
          ? '<div class="iw-notice iw-warn">Connection lost · reconnecting…</div>'
          : "") +
        '<ul class="iw-players">' + players.map(playerRow).join("") + "</ul>" +
        '<div class="iw-kv"><span>Explorers</span><span>' + players.filter(function (p) { return p.connected !== false; }).length + " / " + maxP + "</span></div>" +
        (hostSeed && hostSeed !== seed()
          ? '<div class="iw-notice iw-warn">The host is exploring a different world · <code>' + IW.escape(hostSeed) + "</code>" +
            '<button type="button" class="iw-btn iw-small" data-mp="load-host">Load their world</button></div>'
          : "") +
        '<div class="iw-row iw-wrap">' +
        '<button type="button" class="iw-btn' + (me && me.ready ? " iw-primary" : "") + '" data-mp="ready">' +
        (me && me.ready ? IW.icon("check") + " Ready" : "I'm ready") + "</button>" +
        '<button type="button" class="iw-btn iw-danger" data-mp="leave">Leave</button>' +
        "</div>" +
        '<div class="iw-row">' +
        '<input type="text" data-mp="chat" maxlength="140" placeholder="Say something…" autocomplete="off" />' +
        '<button type="button" class="iw-btn" data-mp="send-chat">Send</button>' +
        "</div>" +
        '<p class="iw-note">Tip: press <kbd>Q</kbd> anywhere to drop a ping for everyone. Keys <kbd>1</kbd>–<kbd>3</kbd> emote (wave / sit / jump).</p>';
    } else if (state === "connecting") {
      html += '<div class="iw-empty"><span class="iw-spinner"></span><p>Reaching the Oracle VPS…</p><p class="iw-sub">If it cannot be reached you keep exploring solo.</p></div>';
    } else {
      var code = joinCode || IW.roomFromUrl() || "";
      html +=
        '<label class="iw-field"><span>Your explorer name</span>' +
        '<input type="text" data-mp="name" maxlength="20" value="' + IW.escape(explorerName()) + '" autocomplete="off" /></label>' +
        '<button type="button" class="iw-big" data-mp="create">' + IW.icon("users") + "<span>Play with friends</span><em>One click creates a room</em></button>" +
        '<div class="iw-or"><span>or join with a code</span></div>' +
        '<div class="iw-row">' +
        '<input type="text" class="iw-code-input" data-mp="code" maxlength="8" placeholder="ROOM CODE" value="' + IW.escape(code) + '" autocomplete="off" />' +
        '<button type="button" class="iw-btn" data-mp="join">Join</button>' +
        "</div>" +
        (code ? '<div class="iw-notice">Invite detected · <b>' + IW.escape(code) + '</b> <button type="button" class="iw-btn iw-small" data-mp="join">Join now</button></div>' : "") +
        (state === "offline" || state === "error"
          ? '<div class="iw-notice iw-warn">' + IW.escape(message || "Multiplayer is offline right now.") +
            " You can keep exploring solo - everything still works. " +
            '<button type="button" class="iw-btn iw-small" data-mp="create">Retry</button></div>'
          : "") +
        (state === "lost" || state === "closed"
          ? '<div class="iw-notice iw-warn">' + IW.escape(message || "The room is no longer available.") +
            ' <button type="button" class="iw-btn iw-small" data-mp="create">Create a new room</button></div>'
          : "") +
        '<p class="iw-note">' + IW.icon("eye") + " Other explorers appear as avatars with name tags. Press <kbd>Q</kbd> to ping.</p>";
    }

    container.innerHTML = html;

    container.querySelectorAll("[data-mp]").forEach(function (el) {
      var act = el.getAttribute("data-mp");
      if (act === "name") {
        el.addEventListener("input", function () { saveName(el.value); });
        return;
      }
      if (act === "code") return;
      if (act === "chat") {
        el.addEventListener("keydown", function (e) {
          if (e.key === "Enter" && sendChat(el.value)) el.value = "";
          e.stopPropagation();
        });
        return;
      }
      el.addEventListener("click", function () {
        if (act === "create") {
          join({ create: true });
        } else if (act === "join") {
          var input = container.querySelector('[data-mp="code"]');
          var c = (input && input.value ? input.value : joinCode || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
          if (!c) {
            IW.toast("Enter a room code first", { kind: "warn" });
            if (input) input.focus();
            return;
          }
          join({ code: c });
        } else if (act === "copy") {
          IW.copyText(IW.inviteUrl(joinCode)).then(function (ok) {
            IW.toast(ok ? "Invite link copied" : "Copy blocked by the browser", { icon: "check" });
          });
        } else if (act === "ready" && client) {
          var mine = ((room && room.players) || []).filter(function (p) { return p.id === client.playerId; })[0];
          client.setReady(!(mine && mine.ready));
        } else if (act === "send-chat") {
          var chatInput = container.querySelector('[data-mp="chat"]');
          if (chatInput && sendChat(chatInput.value)) chatInput.value = "";
        } else if (act === "ping") {
          placePing();
        } else if (act === "leave") {
          leave();
        } else if (act === "load-host") {
          var u = new URL(location.href);
          u.searchParams.set("seed", hostSeed);
          if (joinCode) u.searchParams.set("room", joinCode);
          location.href = u.toString();
        }
      });
    });
  }

  /* ================= init ================= */

  IW.mp = {
    init: function (eng) {
      engine = eng;
      ensurePresenceRoot();
      document.addEventListener("keydown", function (e) {
        if (IW.isTyping && IW.isTyping(e.target)) return;
        var emote = { Digit1: "wave", Digit2: "sit", Digit3: "jump" }[e.code];
        if (emote) sendEmote(emote);
      });
    },
    tick: tick,
    render: render,
    join: join,
    leave: leave,
    maybeAutoJoin: maybeAutoJoin,
    placePing: placePing,
    sendChat: sendChat,
    sendEmote: sendEmote,
    shareDiscovery: function (entry) {
      if (client && client.online && entry) {
        client.send("discover", { key: entry.key, kind: entry.kind, name: entry.name, x: Math.round(entry.x), z: Math.round(entry.z), seed: entry.seed || seed() });
      }
    },
    state: function () { return state; },
    isOnline: isOnline,
    roomCode: function () { return joinCode; },
  };
})();
