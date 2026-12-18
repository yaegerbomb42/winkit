/* WonderDweebsMP v1 - additive multiplayer join layer for DWEEBS.
 *
 * Complements the staged bundle; it never patches or imports it:
 *   - loads /assets/wonder-mp.js (shared /mp contract, see wonder-mp.js)
 *   - ?room=CODE in the URL auto-joins that room (share-a-link play)
 *   - no ?room=: a small "Multiplayer" pill quick-joins on click
 *   - lobby/presence: room code, player list (host/ready/you/offline),
 *     ready toggle, copy-invite, leave, tiny chat
 *   - state relay surface for game code that opts in later:
 *       in:  window "dweebs:mp-state"     detail {state, from}
 *            window "dweebs:mp-msg"       detail {event, data, from, fromName}
 *       out: window "dweebs:mp-state-out" detail {state}
 *            window "dweebs:mp-send"      detail {event, data}
 *       api: window.DweebsMP.{online,room,send,setState,inviteUrl}
 *
 * Offline is sacred: if wonder-mp.js is missing or the VPS is unreachable we
 * show a Solo status and do nothing else. The game always boots and plays.
 */
(function () {
  "use strict";

  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.__wonderDweebsMp) return;
  window.__wonderDweebsMp = true;

  var WonderMP = window.WonderMP;
  if (!WonderMP) {
    try { console.info("[DweebsMP] wonder-mp.js not loaded; multiplayer layer disabled (solo play unaffected)"); } catch (e) {}
    return;
  }

  var GAME = "dweebs";
  var MAX_PLAYERS = 8;
  var NAME_KEY = "wondermp_name";
  var urlRoom = "";
  try { urlRoom = (new URLSearchParams(location.search).get("room") || "").trim().toUpperCase(); } catch (e) {}

  var client = null;
  var joining = false;
  var panelOpen = false;
  var chat = [];
  var stateCount = 0;
  var ui = null;

  function storedName() {
    try { return localStorage.getItem(NAME_KEY) || ""; } catch (e) { return ""; }
  }
  function saveName(name) {
    try { if (name) localStorage.setItem(NAME_KEY, name); } catch (e) {}
  }
  function txt(node, value) { if (node) node.textContent = String(value == null ? "" : value); }
  function on(node, event, fn) { if (node) node.addEventListener(event, fn); }

  function dispatch(name, detail) {
    try { window.dispatchEvent(new CustomEvent(name, { detail: detail })); } catch (e) {}
  }

  /* ---------- UI (scoped styles, pointer-events only on real controls) ---------- */

  function buildUi() {
    var style = document.createElement("style");
    style.id = "wonder-dweebs-mp-style";
    style.textContent = [
      "#wonder-dweebs-mp{position:fixed;left:12px;top:12px;z-index:2147483000;pointer-events:none;",
      "font:12px/1.45 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#eef2f8;max-width:min(280px,86vw)}",
      "#wonder-dweebs-mp *{box-sizing:border-box}",
      "#wonder-dweebs-mp .wd-pill{pointer-events:auto;display:flex;align-items:center;gap:6px;cursor:pointer;",
      "background:rgba(10,12,16,.88);color:#e8ecf3;border:1px solid rgba(255,255,255,.16);border-radius:999px;",
      "padding:6px 11px;font:12px/1.3 inherit;backdrop-filter:blur(8px);max-width:100%}",
      "#wonder-dweebs-mp .wd-pill span:last-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
      "#wonder-dweebs-mp .wd-panel{pointer-events:auto;margin-top:8px;background:rgba(10,12,16,.94);",
      "border:1px solid rgba(255,255,255,.16);border-radius:14px;padding:10px;backdrop-filter:blur(10px);",
      "box-shadow:0 12px 30px rgba(0,0,0,.35)}",
      "#wonder-dweebs-mp [hidden]{display:none!important}",
      "#wonder-dweebs-mp .wd-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px}",
      "#wonder-dweebs-mp .wd-head strong{font-size:12px;letter-spacing:.04em;text-transform:uppercase}",
      "#wonder-dweebs-mp .wd-x{background:none;border:0;color:#aeb8c6;font-size:16px;line-height:1;cursor:pointer;padding:2px 4px}",
      "#wonder-dweebs-mp .wd-status{color:#aeb8c6;margin-bottom:6px;word-break:break-word}",
      "#wonder-dweebs-mp .wd-room{display:flex;align-items:center;gap:6px;margin-bottom:6px}",
      "#wonder-dweebs-mp .wd-room code{flex:1;background:rgba(255,255,255,.08);border-radius:6px;padding:3px 7px;",
      "font:600 13px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.14em;text-align:center}",
      "#wonder-dweebs-mp .wd-players{display:flex;flex-direction:column;gap:2px;margin:6px 0;max-height:110px;overflow:auto}",
      "#wonder-dweebs-mp .wd-player{padding:2px 4px;border-radius:5px;background:rgba(255,255,255,.04)}",
      "#wonder-dweebs-mp .wd-player[data-you='1']{background:rgba(255,210,63,.16)}",
      "#wonder-dweebs-mp .wd-name{display:flex;align-items:center;gap:6px;margin:6px 0}",
      "#wonder-dweebs-mp .wd-name input{flex:1;min-width:0;background:rgba(255,255,255,.08);color:inherit;",
      "border:1px solid rgba(255,255,255,.14);border-radius:6px;padding:3px 7px;font:inherit}",
      "#wonder-dweebs-mp .wd-actions{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0}",
      "#wonder-dweebs-mp button.wd-btn{background:#ffd23f;color:#1b1030;border:0;border-radius:7px;",
      "padding:4px 9px;font:600 12px/1.4 inherit;cursor:pointer}",
      "#wonder-dweebs-mp button.wd-btn.wd-ghost{background:rgba(255,255,255,.12);color:#eef2f8}",
      "#wonder-dweebs-mp button.wd-btn:disabled{opacity:.5;cursor:default}",
      "#wonder-dweebs-mp .wd-chat{border-top:1px solid rgba(255,255,255,.1);margin-top:7px;padding-top:6px}",
      "#wonder-dweebs-mp .wd-log{max-height:64px;overflow:auto;color:#c6cfdb;margin-bottom:4px;word-break:break-word}",
      "#wonder-dweebs-mp .wd-form{display:flex;gap:5px}",
      "#wonder-dweebs-mp .wd-form input{flex:1;min-width:0;background:rgba(255,255,255,.08);color:inherit;",
      "border:1px solid rgba(255,255,255,.14);border-radius:6px;padding:3px 7px;font:inherit}",
      "#wonder-dweebs-mp .wd-form button{background:rgba(255,255,255,.12);color:#eef2f8;border:0;border-radius:6px;",
      "padding:3px 8px;font:600 12px/1.4 inherit;cursor:pointer}",
    ].join("");

    var root = document.createElement("div");
    root.id = "wonder-dweebs-mp";
    root.innerHTML = [
      '<button type="button" class="wd-pill" data-wd-toggle aria-expanded="false">',
      '<span data-wd-dot aria-hidden="true">\u2b1c</span><span data-wd-label>Multiplayer</span></button>',
      '<div class="wd-panel" data-wd-panel hidden>',
      '<div class="wd-head"><strong>DWEEBS Multiplayer</strong>',
      '<button type="button" class="wd-x" data-wd-close aria-label="Close multiplayer panel">\u00d7</button></div>',
      '<div class="wd-status" data-wd-status>Not connected</div>',
      '<div class="wd-room"><code data-wd-code>----</code>',
      '<button type="button" class="wd-btn wd-ghost" data-wd-copy>Copy invite</button></div>',
      '<div class="wd-players" data-wd-players></div>',
      '<label class="wd-name">Name <input data-wd-name maxlength="20" autocomplete="nickname" /></label>',
      '<div class="wd-actions">',
      '<button type="button" class="wd-btn" data-wd-join>Quick join</button>',
      '<button type="button" class="wd-btn" data-wd-ready hidden>Ready</button>',
      '<button type="button" class="wd-btn wd-ghost" data-wd-leave hidden>Leave</button>',
      '<a class="wd-btn" style="text-decoration:none" href="./world/">\uD83C\uDF0D Dweebs World builder</a>',
      "</div>",
      '<div class="wd-chat"><div class="wd-log" data-wd-log></div>',
      '<form class="wd-form" data-wd-form><input data-wd-msg maxlength="120" placeholder="Say hi\u2026" />',
      '<button type="submit">Send</button></form></div>',
      "</div>",
    ].join("");

    (document.head || document.documentElement).appendChild(style);
    document.body.appendChild(root);

    ui = {
      root: root,
      pill: root.querySelector("[data-wd-toggle]"),
      dot: root.querySelector("[data-wd-dot]"),
      label: root.querySelector("[data-wd-label]"),
      panel: root.querySelector("[data-wd-panel]"),
      close: root.querySelector("[data-wd-close]"),
      status: root.querySelector("[data-wd-status]"),
      code: root.querySelector("[data-wd-code]"),
      copy: root.querySelector("[data-wd-copy]"),
      players: root.querySelector("[data-wd-players]"),
      name: root.querySelector("[data-wd-name]"),
      join: root.querySelector("[data-wd-join]"),
      ready: root.querySelector("[data-wd-ready]"),
      leave: root.querySelector("[data-wd-leave]"),
      log: root.querySelector("[data-wd-log]"),
      form: root.querySelector("[data-wd-form]"),
      msg: root.querySelector("[data-wd-msg]"),
    };
    ui.name.value = storedName();

    on(ui.pill, "click", function () {
      if (!client && !joining) { openPanel(); join(); return; }
      panelOpen ? closePanel() : openPanel();
    });
    on(ui.close, "click", closePanel);
    on(ui.join, "click", join);
    on(ui.copy, "click", copyInvite);
    on(ui.ready, "click", toggleReady);
    on(ui.leave, "click", leaveRoom);
    on(ui.form, "submit", function (e) {
      e.preventDefault();
      var text = (ui.msg.value || "").trim();
      if (!text || !client) return;
      if (client.send("chat", { text: text.slice(0, 120) })) {
        pushChat(client.name + ": " + text);
        ui.msg.value = "";
      }
    });
  }

  function openPanel() {
    if (!ui) return;
    panelOpen = true;
    ui.panel.hidden = false;
    ui.pill.setAttribute("aria-expanded", "true");
  }
  function closePanel() {
    if (!ui) return;
    panelOpen = false;
    ui.panel.hidden = true;
    ui.pill.setAttribute("aria-expanded", "false");
  }

  function pushChat(line) {
    chat.push(String(line).slice(0, 160));
    if (chat.length > 8) chat.shift();
    renderLog();
  }
  function renderLog() {
    if (!ui) return;
    ui.log.textContent = "";
    for (var i = 0; i < chat.length; i++) {
      var row = document.createElement("div");
      row.textContent = chat[i];
      ui.log.appendChild(row);
    }
    ui.log.scrollTop = ui.log.scrollHeight;
  }

  /* ---------- multiplayer lifecycle ---------- */

  function join() {
    if (joining || client) return;
    joining = true;
    render();
    var name = (ui && ui.name.value || "").trim().slice(0, 20) || storedName() || "Player";
    saveName(name);
    WonderMP.join({
      game: GAME,
      name: name,
      maxPlayers: MAX_PLAYERS,
      onRoom: function () { render(); },
      onMsg: handleMsg,
      onState: handleState,
      onStatus: function () { render(); },
    }).then(function (c) {
      client = c || null;
      joining = false;
      render();
    }).catch(function (err) {
      joining = false;
      setStatus("Multiplayer error: " + ((err && err.message) || err || "unknown"));
      render();
    });
  }

  function setStatus(text) {
    if (ui) txt(ui.status, text);
  }

  function leaveRoom() {
    if (!client) return;
    var code = client.code;
    try { client.leave(); } catch (e) {}
    client = null;
    chat = [];
    stateCount = 0;
    renderLog();
    try {
      if (code && (new URLSearchParams(location.search).get("room") || "").toUpperCase() === code) {
        var u = new URL(location.href);
        u.searchParams.delete("room");
        history.replaceState(null, "", u.toString());
      }
    } catch (e) {}
    render();
  }

  function toggleReady() {
    if (!client || !client.online) return;
    var me = myPlayer();
    client.setReady(!(me && me.ready));
  }

  function myPlayer() {
    if (!client || !client.room || !client.room.players) return null;
    for (var i = 0; i < client.room.players.length; i++) {
      if (client.room.players[i] && client.room.players[i].id === client.playerId) return client.room.players[i];
    }
    return null;
  }

  function copyInvite() {
    var url = client ? client.inviteUrl() : location.href;
    function done() {
      if (!ui) return;
      ui.copy.textContent = "Copied \u2713";
      setTimeout(function () { if (ui) ui.copy.textContent = "Copy invite"; }, 1600);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(done, done);
    } else {
      done();
    }
  }

  function handleMsg(m) {
    if (!m) return;
    if (m.event === "chat" && m.data && m.data.text) {
      pushChat((m.fromName || "Player") + ": " + String(m.data.text).slice(0, 120));
    }
    dispatch("dweebs:mp-msg", { event: m.event, data: m.data, from: m.from, fromName: m.fromName });
  }

  function handleState(state, from) {
    stateCount++;
    dispatch("dweebs:mp-state", { state: state, from: from });
    if (ui && panelOpen) render();
  }

  /* ---------- render ---------- */

  function render() {
    if (!ui) return;
    var online = Boolean(client && client.online);
    var room = client && client.room;
    var players = (room && room.players) || [];
    var connected = players.filter(function (p) { return p && p.connected !== false; }).length;

    txt(ui.dot, online ? "\ud83d\udfe2" : (client && client.reconnecting ? "\ud83d\udfe1" : "\u2b1c"));
    txt(ui.label, online
      ? "Room " + client.code + " \u00b7 \ud83d\udc65 " + connected
      : (client && client.reconnecting ? "Reconnecting\u2026" : (client ? "Solo (offline)" : "Multiplayer")));

    txt(ui.code, client && client.code ? client.code : "----");

    if (joining) setStatus("Connecting\u2026");
    else if (online) {
      var host = room && players.some(function (p) { return p && p.id === room.hostId && p.id === client.playerId; });
      setStatus("Online \u00b7 " + (host ? "you are host" : "host: " + (hostName(room) || "\u2014")) + " \u00b7 relay " + stateCount);
    } else if (client) {
      setStatus("Solo mode \u2014 VPS unreachable. Single-player still works.");
    } else {
      setStatus(urlRoom ? "Room " + urlRoom + " not joined yet" : "Not connected");
    }

    ui.players.textContent = "";
    for (var i = 0; i < players.length; i++) {
      var p = players[i];
      if (!p) continue;
      var row = document.createElement("div");
      row.className = "wd-player";
      row.dataset.you = p.id === (client && client.playerId) ? "1" : "0";
      var badges = [];
      if (p.host) badges.push("\ud83d\udc51");
      if (p.ready) badges.push("\u2713");
      if (p.connected === false) badges.push("\u26a0");
      txt(row, (badges.length ? badges.join(" ") + " " : "") + (p.name || "Player") +
        (p.id === (client && client.playerId) ? " (you)" : ""));
      ui.players.appendChild(row);
    }
    if (!players.length) {
      var empty = document.createElement("div");
      empty.className = "wd-player";
      txt(empty, online ? "Waiting for players\u2026" : "No lobby yet");
      ui.players.appendChild(empty);
    }

    ui.name.disabled = Boolean(client);
    ui.join.hidden = Boolean(client) || joining;
    ui.ready.hidden = !online;
    ui.leave.hidden = !client;
    var me = myPlayer();
    txt(ui.ready, me && me.ready ? "Not ready" : "Ready");
    ui.ready.disabled = !online;
    ui.msg.disabled = !online;
    ui.form.querySelector("button").disabled = !online;
  }

  function hostName(room) {
    if (!room || !room.players) return "";
    for (var i = 0; i < room.players.length; i++) {
      if (room.players[i] && room.players[i].id === room.hostId) return room.players[i].name || "";
    }
    return "";
  }

  /* ---------- opt-in relay surface (game code can use this later) ---------- */

  window.DweebsMP = {
    version: 1,
    online: function () { return Boolean(client && client.online); },
    room: function () { return (client && client.room) || null; },
    send: function (event, data) { return client ? client.send(event, data) : false; },
    setState: function (state) { return client ? client.setState(state) : false; },
    inviteUrl: function () { return client ? client.inviteUrl() : location.href; },
  };
  window.addEventListener("dweebs:mp-send", function (e) {
    if (client && e.detail && e.detail.event) client.send(e.detail.event, e.detail.data);
  });
  window.addEventListener("dweebs:mp-state-out", function (e) {
    if (client && e.detail && e.detail.state !== undefined) client.setState(e.detail.state);
  });

  /* ---------- boot ---------- */

  buildUi();
  render();
  if (urlRoom) join(); // ?room=CODE auto-join; game still boots either way
})();
