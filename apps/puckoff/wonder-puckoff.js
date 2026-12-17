/* WonderPuckOFF v1 - additive multiplayer lobby for the shipped puckOFF bundle.
 *
 * The bundle is a closed CRA/react-three-fiber export, so this companion never
 * edits or patches it. It layers the shared WonderMP client (/mp namespace,
 * assets/wonder-mp.js) on top of the page:
 *   - create / quick-play / join-by-code room UI, ?room=CODE deep links
 *   - live presence list (host, ready, connected) from the server's mp:room
 *   - invite-link copy
 *   - a small in-room message relay (mp:msg) and host state relay (mp:state)
 *   - window.WonderPuckoffMP, a relay API other scripts can drive
 *
 * Offline is a first-class path: if wonder-mp.js is missing nothing mounts; if
 * the VPS is unreachable WonderMP resolves in local mode and the panel says so.
 * The solo arena always keeps running.
 */
(function () {
  "use strict";

  var GAME = "puckoff";
  var NAME_KEY = "puckoff_name";
  var COLLAPSE_KEY = "puckoff_mp_collapsed";
  var PANEL_ID = "wmp-puckoff-panel";
  var MAX_PLAYERS = 4;
  var STATE_THROTTLE_MS = 1500;
  var LOG_LIMIT = 8;
  var FONT = "12px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif";
  var CYAN = "#00d4ff";
  var GREEN = "#39ff14";
  var AMBER = "#ffd166";
  var MUTED = "#8a93a6";

  var client = null;
  var lastRoom = null;
  var lastState = null;
  var lastOfflineReason = "";
  var connecting = false;
  var collapsed = false;
  var stateTimer = null;
  var lastStateSentAt = 0;
  var stateListeners = [];
  var msgListeners = [];
  var relayLog = [];
  var ui = null;
  var api = null;

  function el(tag, attrs, text) {
    var node = document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        if (!Object.prototype.hasOwnProperty.call(attrs, k)) continue;
        if (k === "style") node.style.cssText = attrs[k];
        else if (k === "text") node.textContent = attrs[k];
        else node.setAttribute(k, attrs[k]);
      }
    }
    if (text != null) node.textContent = text;
    return node;
  }

  function storedName() {
    try { return localStorage.getItem(NAME_KEY) || localStorage.getItem("wondermp_name") || ""; } catch (e) { return ""; }
  }
  function saveName(name) {
    try { if (name) localStorage.setItem(NAME_KEY, name); } catch (e) {}
  }
  function playerName() {
    var name = (ui && ui.name.value ? ui.name.value : storedName()).replace(/\s+/g, " ").trim().slice(0, 20);
    name = name || "Player";
    saveName(name);
    return name;
  }
  function countPlayers() {
    if (!lastRoom || !lastRoom.players) return client && client.online ? 1 : 0;
    var n = 0;
    for (var i = 0; i < lastRoom.players.length; i++) {
      if (lastRoom.players[i].connected !== false) n++;
    }
    return n;
  }
  function myReady() {
    if (!client || !client.room || !client.room.players) return false;
    for (var i = 0; i < client.room.players.length; i++) {
      if (client.room.players[i].id === client.playerId) return Boolean(client.room.players[i].ready);
    }
    return false;
  }
  function dispatch(list, a, b) {
    for (var i = 0; i < list.length; i++) {
      try { list[i](a, b); } catch (e) { console.error("[WonderPuckOFF] relay listener", e); }
    }
  }
  function pushLog(line) {
    relayLog.push(line);
    while (relayLog.length > LOG_LIMIT) relayLog.shift();
    if (ui) ui.log.textContent = relayLog.join("\n");
  }
  function renderState(label, snapshot) {
    if (!ui) return;
    if (!snapshot) { ui.stateLine.textContent = "State relay: idle"; return; }
    var n = snapshot.players && snapshot.players.length;
    var when = snapshot.at ? new Date(snapshot.at).toLocaleTimeString() : "";
    ui.stateLine.textContent = "State relay: " + label +
      (n != null ? " · " + n + " player" + (n === 1 ? "" : "s") : "") +
      (when ? " · " + when : "");
  }

  /* Host-authoritative lobby snapshot over mp:state (latest wins). The game
   * bundle exposes no gameplay state, so this relays what is observable here;
   * window.WonderPuckoffMP.relayState(state) is the hook for richer state. */
  function publishState() {
    if (!client || !client.online || !client.isHost) return;
    lastStateSentAt = Date.now();
    var snapshot = {
      game: GAME,
      code: client.code,
      at: lastStateSentAt,
      hostId: client.playerId,
      players: (lastRoom && lastRoom.players ? lastRoom.players : []).map(function (p) {
        return { id: p.id, name: p.name, host: Boolean(p.host), ready: Boolean(p.ready), connected: p.connected !== false };
      }),
    };
    try { client.setState(snapshot); } catch (e) {}
    renderState("host snapshot sent", snapshot);
  }
  function scheduleState() {
    if (!client || !client.online || !client.isHost) return;
    var wait = STATE_THROTTLE_MS - (Date.now() - lastStateSentAt);
    if (wait <= 0) { publishState(); return; }
    if (stateTimer) return;
    stateTimer = setTimeout(function () { stateTimer = null; publishState(); }, wait);
  }

  function handleRoom(room) {
    lastRoom = room || null;
    if (api) api.room = lastRoom;
    render();
    scheduleState();
  }
  function handleStatus(s) {
    s = s || {};
    if (s.closed) {
      lastRoom = null;
      if (api) api.room = null;
      pushLog("Room closed.");
    }
    if (s.hostLeft) pushLog("Host left - a new host takes over.");
    if (s.error) pushLog("Server: " + s.error);
    if (s.online === false && s.reason && !s.reconnecting) lastOfflineReason = String(s.reason);
    if (s.online === true) lastOfflineReason = "";
    render();
  }
  function handleMsg(m) {
    if (!m) return;
    if (m.event === "chat") {
      var text = m.data && m.data.text != null ? String(m.data.text).slice(0, 240) : "";
      if (text) pushLog((m.fromName || "Player") + ": " + text);
    } else {
      pushLog("event " + String(m.event || "?"));
    }
    dispatch(msgListeners, m);
  }
  function handleState(state, from) {
    lastState = state == null ? null : state;
    if (api) api.state = lastState;
    renderState("host snapshot", lastState);
    dispatch(stateListeners, lastState, from);
  }

  function start(opts) {
    opts = opts || {};
    if (!window.WonderMP) return;
    if (client) { try { client.leave(); } catch (e) {} client = null; }
    lastRoom = null;
    lastState = null;
    lastOfflineReason = "";
    connecting = true;
    render();
    window.WonderMP.join({
      game: GAME,
      name: playerName(),
      maxPlayers: MAX_PLAYERS,
      create: Boolean(opts.create),
      code: opts.code,
      onRoom: handleRoom,
      onMsg: handleMsg,
      onState: handleState,
      onStatus: handleStatus,
    }).then(function (mp) {
      connecting = false;
      client = mp;
      if (api) api.client = mp;
      render();
      if (mp.room) handleRoom(mp.room);
      if (mp.online) pushLog("Joined room " + mp.code + ".");
    }).catch(function (err) {
      connecting = false;
      lastOfflineReason = String((err && err.message) || "join failed");
      render();
      pushLog("Multiplayer unavailable: " + lastOfflineReason);
    });
  }

  function leave() {
    if (client) { try { client.leave(); } catch (e) {} }
    client = null;
    lastRoom = null;
    lastState = null;
    connecting = false;
    if (stateTimer) { clearTimeout(stateTimer); stateTimer = null; }
    if (api) { api.client = null; api.room = null; api.state = null; }
    renderState(null, null);
    render();
  }

  function copyText(text, done) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, done);
      return;
    }
    var area = el("textarea");
    area.value = text;
    area.style.cssText = "position:fixed;left:-9999px;top:0;";
    document.body.appendChild(area);
    area.select();
    try { document.execCommand("copy"); } catch (e) {}
    document.body.removeChild(area);
    done();
  }

  /* The panel uses inline `display`, which beats the UA [hidden] rule, so
   * toggle both the attribute (semantics/a11y) and the inline display. */
  function show(node, visible, display) {
    node.hidden = !visible;
    node.style.display = visible ? (display || "flex") : "none";
  }

  function badge(label, color) {
    return el("span", {
      style: "border:1px solid " + color + ";color:" + color + ";border-radius:999px;padding:0 6px;font-size:10px;line-height:16px;text-transform:uppercase;letter-spacing:.04em;",
    }, label);
  }

  function renderPlayers() {
    if (!ui) return;
    ui.players.textContent = "";
    var players = (lastRoom && lastRoom.players) || [];
    if (!players.length) {
      ui.players.appendChild(el("div", { style: "opacity:.65;" }, client && client.online ? "Waiting for the room list…" : "No room yet."));
      return;
    }
    players.slice().sort(function (a, b) { return (a.slot || 0) - (b.slot || 0); }).forEach(function (p) {
      var row = el("div", { style: "display:flex;align-items:center;gap:6px;padding:1px 0;" });
      row.appendChild(el("span", { style: "color:" + (p.connected === false ? MUTED : GREEN) + ";" }, "●"));
      row.appendChild(el("span", {
        style: "flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;",
      }, p.name || "Player"));
      if (client && p.id === client.playerId) row.appendChild(badge("you", AMBER));
      if (p.host) row.appendChild(badge("host", CYAN));
      if (p.ready) row.appendChild(badge("ready", GREEN));
      ui.players.appendChild(row);
    });
  }

  function render() {
    if (!ui) return;
    var online = Boolean(client && client.online);
    var busy = connecting || Boolean(client && client.reconnecting);
    ui.dot.style.color = online ? GREEN : busy ? AMBER : MUTED;
    var status;
    if (connecting) status = "Connecting…";
    else if (online) status = "Online · Room " + client.code + " · " + countPlayers() + "/" + MAX_PLAYERS + (client.isHost ? " · host" : "");
    else if (client && client.reconnecting) status = "Reconnecting…";
    else if (client && client.mode === "local") status = "Solo (offline) - multiplayer server unreachable. The arena still plays.";
    else if (lastOfflineReason) status = "Offline - " + lastOfflineReason + ". Solo play unaffected.";
    else status = "Solo - create or join a room to play with friends.";
    ui.status.textContent = status;
    ui.status.style.color = online ? "#9fe8ff" : busy ? AMBER : MUTED;

    show(ui.connect, !online && !connecting, "flex");
    show(ui.lobby, online, "flex");
    show(ui.body, !collapsed, "flex");
    ui.mini.textContent = online ? client.code : "";
    ui.toggle.textContent = collapsed ? "+" : "–";
    ui.toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
    ui.name.value = ui.name.value || storedName();
    renderPlayers();
    if (online) {
      ui.invite.value = client.inviteUrl();
      show(ui.inviteRow, true, "flex");
      ui.ready.textContent = myReady() ? "Ready ✓" : "Ready";
      ui.ready.style.borderColor = myReady() ? GREEN : "rgba(0,212,255,.5)";
      ui.chat.disabled = false;
      ui.send.disabled = false;
    } else {
      ui.invite.value = "";
      show(ui.inviteRow, false, "flex");
      ui.chat.disabled = true;
      ui.send.disabled = true;
    }
  }

  function buildPanel() {
    var panel = el("div", {
      id: PANEL_ID,
      role: "region",
      "aria-label": "puckOFF multiplayer lobby",
      style: "position:fixed;left:12px;bottom:12px;z-index:2147483000;width:302px;max-width:calc(100vw - 24px);" +
        "background:rgba(8,10,20,.92);color:#e8ecf3;border:1px solid rgba(0,212,255,.35);border-radius:12px;" +
        "font:" + FONT + ";box-shadow:0 8px 28px rgba(0,0,0,.45);backdrop-filter:blur(8px);",
    });

    var head = el("div", { style: "display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid rgba(255,255,255,.08);" });
    var dot = el("span", { style: "color:" + MUTED + ";" }, "●");
    var title = el("strong", { style: "font-size:12px;letter-spacing:.06em;text-transform:uppercase;" }, "Multiplayer");
    var mini = el("span", { style: "color:" + CYAN + ";font-weight:700;margin-left:auto;" }, "");
    var toggle = el("button", {
      type: "button", "aria-expanded": "true", "aria-label": "Collapse multiplayer lobby",
      style: "background:transparent;border:1px solid rgba(255,255,255,.2);color:#e8ecf3;border-radius:8px;width:24px;height:22px;cursor:pointer;font:inherit;line-height:1;",
    }, "–");
    head.appendChild(dot); head.appendChild(title); head.appendChild(mini); head.appendChild(toggle);

    var body = el("div", { style: "padding:10px;display:flex;flex-direction:column;gap:8px;" });
    var status = el("div", { style: "color:" + MUTED + ";min-height:34px;" }, "Starting…");

    var connect = el("div", { style: "display:flex;flex-direction:column;gap:8px;" });
    var name = el("input", {
      type: "text", maxlength: "20", placeholder: "your name", "aria-label": "Player name",
      style: "width:100%;box-sizing:border-box;padding:7px 9px;border-radius:8px;border:1px solid rgba(0,212,255,.3);background:rgba(0,0,0,.45);color:#dff;font:inherit;",
    });
    name.value = storedName();
    var codeRow = el("div", { style: "display:flex;gap:6px;" });
    var code = el("input", {
      type: "text", maxlength: "8", placeholder: "room code", "aria-label": "Room code", autocapitalize: "characters",
      style: "flex:1;min-width:0;box-sizing:border-box;padding:7px 9px;border-radius:8px;border:1px solid rgba(0,212,255,.3);background:rgba(0,0,0,.45);color:#dff;font:inherit;text-transform:uppercase;",
    });
    var join = el("button", {
      type: "button",
      style: "padding:7px 10px;border-radius:8px;border:1px solid rgba(0,212,255,.5);background:rgba(0,212,255,.12);color:" + CYAN + ";font:inherit;font-weight:700;cursor:pointer;",
    }, "Join");
    codeRow.appendChild(code); codeRow.appendChild(join);
    var actionRow = el("div", { style: "display:flex;gap:6px;" });
    var create = el("button", {
      type: "button",
      style: "flex:1;padding:8px 10px;border-radius:8px;border:1px solid rgba(0,212,255,.5);background:rgba(0,212,255,.16);color:" + CYAN + ";font:inherit;font-weight:700;cursor:pointer;",
    }, "Create room");
    var quick = el("button", {
      type: "button",
      style: "flex:1;padding:8px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.22);background:rgba(255,255,255,.06);color:#e8ecf3;font:inherit;font-weight:700;cursor:pointer;",
    }, "Quick play");
    actionRow.appendChild(create); actionRow.appendChild(quick);
    connect.appendChild(name); connect.appendChild(codeRow); connect.appendChild(actionRow);

    var lobby = el("div", { hidden: "", style: "display:none;flex-direction:column;gap:8px;" });
    var players = el("div", {
      "aria-label": "Players in room",
      style: "display:flex;flex-direction:column;gap:2px;max-height:112px;overflow:auto;border:1px solid rgba(255,255,255,.08);border-radius:8px;padding:6px 8px;",
    });
    var lobbyActions = el("div", { style: "display:flex;gap:6px;" });
    var ready = el("button", {
      type: "button",
      style: "flex:1;padding:7px 10px;border-radius:8px;border:1px solid rgba(0,212,255,.5);background:rgba(0,212,255,.12);color:" + CYAN + ";font:inherit;font-weight:700;cursor:pointer;",
    }, "Ready");
    var leaveBtn = el("button", {
      type: "button",
      style: "flex:1;padding:7px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.22);background:rgba(255,255,255,.06);color:#e8ecf3;font:inherit;font-weight:700;cursor:pointer;",
    }, "Leave");
    lobbyActions.appendChild(ready); lobbyActions.appendChild(leaveBtn);

    var inviteRow = el("div", { hidden: "", style: "display:none;gap:6px;" });
    var invite = el("input", {
      type: "text", readonly: "readonly", "aria-label": "Invite link",
      style: "flex:1;min-width:0;box-sizing:border-box;padding:6px 8px;border-radius:8px;border:1px solid rgba(255,255,255,.14);background:rgba(0,0,0,.45);color:#9fe8ff;font:inherit;",
    });
    var copy = el("button", {
      type: "button",
      style: "padding:6px 9px;border-radius:8px;border:1px solid rgba(0,212,255,.5);background:rgba(0,212,255,.12);color:" + CYAN + ";font:inherit;font-weight:700;cursor:pointer;",
    }, "Copy");
    inviteRow.appendChild(invite); inviteRow.appendChild(copy);

    var relay = el("div", { style: "display:flex;flex-direction:column;gap:5px;" });
    var log = el("div", {
      "aria-live": "polite",
      style: "white-space:pre-wrap;word-break:break-word;max-height:72px;overflow:auto;color:#b9c4d6;border:1px solid rgba(255,255,255,.08);border-radius:8px;padding:5px 7px;min-height:18px;font-size:11px;",
    });
    var chatRow = el("div", { style: "display:flex;gap:6px;" });
    var chat = el("input", {
      type: "text", maxlength: "240", placeholder: "message room", "aria-label": "Message room",
      style: "flex:1;min-width:0;box-sizing:border-box;padding:6px 8px;border-radius:8px;border:1px solid rgba(255,255,255,.14);background:rgba(0,0,0,.45);color:#dff;font:inherit;",
    });
    var send = el("button", {
      type: "button",
      style: "padding:6px 9px;border-radius:8px;border:1px solid rgba(0,212,255,.5);background:rgba(0,212,255,.12);color:" + CYAN + ";font:inherit;font-weight:700;cursor:pointer;",
    }, "Send");
    chatRow.appendChild(chat); chatRow.appendChild(send);
    relay.appendChild(log); relay.appendChild(chatRow);

    var stateLine = el("div", { style: "color:" + MUTED + ";font-size:11px;" }, "State relay: idle");

    lobby.appendChild(players);
    lobby.appendChild(lobbyActions);
    lobby.appendChild(inviteRow);
    lobby.appendChild(relay);
    lobby.appendChild(stateLine);
    body.appendChild(status);
    body.appendChild(connect);
    body.appendChild(lobby);
    panel.appendChild(head);
    panel.appendChild(body);
    document.body.appendChild(panel);

    ui = {
      panel: panel, dot: dot, mini: mini, toggle: toggle, body: body, status: status,
      connect: connect, name: name, code: code, join: join, create: create, quick: quick,
      lobby: lobby, players: players, ready: ready, leave: leaveBtn,
      inviteRow: inviteRow, invite: invite, copy: copy,
      log: log, chat: chat, send: send, stateLine: stateLine,
    };

    /* Keep game controls (window key/click listeners) from firing while the
     * player types or clicks in the lobby. */
    var swallow = ["keydown", "keyup", "keypress", "click", "mousedown", "pointerdown", "wheel", "touchstart"];
    for (var i = 0; i < swallow.length; i++) {
      panel.addEventListener(swallow[i], function (e) { e.stopPropagation(); }, false);
    }

    toggle.addEventListener("click", function () {
      collapsed = !collapsed;
      try { localStorage.setItem(COLLAPSE_KEY, collapsed ? "1" : "0"); } catch (e) {}
      render();
    });
    name.addEventListener("input", function () { saveName(name.value); });
    code.addEventListener("input", function () { code.value = code.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8); });
    code.addEventListener("keydown", function (e) { if (e.key === "Enter") join.click(); });
    join.addEventListener("click", function () { start({ code: code.value || undefined }); });
    create.addEventListener("click", function () { start({ create: true }); });
    quick.addEventListener("click", function () { start({}); });
    leaveBtn.addEventListener("click", leave);
    ready.addEventListener("click", function () { if (client) client.setReady(!myReady()); });
    copy.addEventListener("click", function () {
      if (!invite.value) return;
      copyText(invite.value, function () { copy.textContent = "Copied ✓"; setTimeout(function () { copy.textContent = "Copy"; }, 1600); });
    });
    send.addEventListener("click", function () {
      var text = chat.value.trim().slice(0, 240);
      if (!text || !client || !client.online) return;
      if (client.send("chat", { text: text })) { chat.value = ""; }
    });
    chat.addEventListener("keydown", function (e) { if (e.key === "Enter") send.click(); });

    try {
      var saved = localStorage.getItem(COLLAPSE_KEY);
      collapsed = saved === "1" || (saved == null && window.innerWidth < 720);
    } catch (e) { collapsed = false; }
  }

  function mount() {
    if (document.getElementById(PANEL_ID)) return;
    if (!window.WonderMP) return; // library unavailable: leave the game exactly as shipped
    buildPanel();
    api = window.WonderPuckoffMP = {
      version: 1,
      game: GAME,
      client: null,
      room: null,
      state: null,
      send: function (event, data) { return client && client.online ? client.send(event, data) : false; },
      relayState: function (state) { return client && client.online && client.isHost ? client.setState(state) : false; },
      onState: function (fn) { if (typeof fn === "function") stateListeners.push(fn); },
      onMsg: function (fn) { if (typeof fn === "function") msgListeners.push(fn); },
      open: function () { collapsed = false; render(); },
    };
    render();
    var deepCode = "";
    try { deepCode = (new URLSearchParams(location.search).get("room") || "").toUpperCase(); } catch (e) {}
    if (deepCode) {
      ui.code.value = deepCode;
      start({ code: deepCode });
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
  else mount();
})();
