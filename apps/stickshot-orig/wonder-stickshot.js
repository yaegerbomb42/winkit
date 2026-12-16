/* WonderStickShot v1 - one-click co-op invites on top of the shipped engine.
 *
 * The engine already pairs two waiting players through the legacy
 * stickshot:find_match relay (#coop-btn). What was missing: a way to get the
 * second player into the same moment. This companion script uses the shared
 * WonderMP lobby (/mp namespace, assets/wonder-mp.js) for presence + room codes
 * and clicks the engine's own Find Co-Op button exactly once when a partner is
 * present. It never touches the bundle, and every failure path leaves the
 * engine's solo campaign running untouched.
 */
(function () {
  "use strict";

  var NAME_KEY = "stickshot_name";
  var AUTO_PAIR_DELAY_MS = 1200;
  var pairedRoom = null; // room code we already auto-clicked in

  function el(tag, attrs, text) {
    var n = document.createElement(tag);
    if (attrs) for (var k in attrs) n.setAttribute(k, attrs[k]);
    if (text != null) n.textContent = text;
    return n;
  }

  function findCoopButton() {
    return document.querySelector("#coop-btn") || document.querySelector("#coop-panel button");
  }

  function setStatus(panelStatus, text, tone) {
    panelStatus.textContent = text;
    panelStatus.style.color = tone === "ok" ? "#39ff14" : tone === "warn" ? "#ffd166" : "#00dcff";
  }

  function mount() {
    var coopPanel = document.querySelector("#coop-panel");
    if (!coopPanel || document.getElementById("wmp-panel")) return;
    if (!window.WonderMP) return; // lib failed to load: engine stays exactly as shipped

    var panel = el("div", { id: "wmp-panel" });
    panel.style.cssText = "display:flex;flex-direction:column;align-items:flex-end;gap:6px;font:11px/1.4 ui-monospace,Menlo,monospace;";
    var row = el("div");
    row.style.cssText = "display:flex;gap:6px;align-items:center;";
    var nameInput = el("input");
    nameInput.placeholder = "your name";
    nameInput.maxLength = 20;
    nameInput.value = (function () { try { return localStorage.getItem(NAME_KEY) || ""; } catch (e) { return ""; } })();
    nameInput.style.cssText = "width:90px;padding:6px 8px;border-radius:14px;border:1px solid rgba(0,220,255,.35);background:rgba(0,0,0,.55);color:#dff;font:inherit;";
    var quickBtn = el("button", { id: "wmp-quick", type: "button" }, "🎮 Quick Play");
    var createBtn = el("button", { id: "wmp-create", type: "button" }, "＋ Room");
    for (var b of [quickBtn, createBtn]) {
      b.style.cssText = "padding:6px 10px;border-radius:14px;border:1px solid rgba(0,220,255,.35);background:rgba(0,220,255,.12);color:#00dcff;font:inherit;font-weight:700;cursor:pointer;";
    }
    var status = el("div", { id: "wmp-status" }, "Co-op lobby idle");
    status.style.cssText = "max-width:260px;text-align:right;opacity:.9;";
    row.appendChild(nameInput);
    row.appendChild(quickBtn);
    row.appendChild(createBtn);
    panel.appendChild(row);
    panel.appendChild(status);
    coopPanel.insertBefore(panel, coopPanel.firstChild);

    var client = null;

    function name() {
      var n = (nameInput.value || "").trim().slice(0, 20) || "Player";
      try { localStorage.setItem(NAME_KEY, n); } catch (e) {}
      return n;
    }

    function maybeAutoPair(room) {
      if (!room || !room.code || room.players.length < 2) { if (room && room.players.length < 2) pairedRoom = null; return; }
      if (pairedRoom === room.code) return;
      pairedRoom = room.code;
      setStatus(status, "Partner found in " + room.code + " - starting co-op…", "ok");
      setTimeout(function () {
        var btn = findCoopButton();
        if (!btn) return setStatus(status, "Partner found, but the co-op button is missing.", "warn");
        btn.click(); // engine's own legacy pairing; it handles the rest
        setStatus(status, "Co-op requested (room " + room.code + ").", "ok");
      }, AUTO_PAIR_DELAY_MS);
    }

    function start(opts) {
      if (client) { try { client.leave(); } catch (e) {} client = null; pairedRoom = null; }
      setStatus(status, "Connecting…");
      window.WonderMP.join({
        game: "stickshot",
        name: name(),
        maxPlayers: 2,
        create: Boolean(opts.create),
        code: opts.code,
        onRoom: function (room) {
          var n = room.players ? room.players.filter(function (p) { return p.connected !== false; }).length : 1;
          if (room.code) {
            setStatus(status, "Room " + room.code + " · 👥 " + n + "/2" + (n < 2 ? " · share your invite link" : ""), n < 2 ? undefined : "ok");
          }
          maybeAutoPair(room);
        },
        onStatus: function (s) {
          if (s && s.closed) setStatus(status, "Room closed.", "warn");
          if (s && s.online === false) setStatus(status, "Solo (offline) - the Find button still works if the server is up.", "warn");
        },
      }).then(function (mp) {
        client = mp;
        if (mp.online) {
          window.WonderMP.mountPill(mp, { label: "StickShot" });
        }
      }).catch(function () {
        setStatus(status, "Solo (offline) - engine unaffected.", "warn");
      });
    }

    quickBtn.addEventListener("click", function () { start({}); });
    createBtn.addEventListener("click", function () { start({ create: true }); });

    // Invite link deep link (?room=CODE): WonderMP auto-joins, so just start a
    // join session so onRoom/maybeAutoPair run when the host is present.
    try {
      var code = new URLSearchParams(location.search).get("room");
      if (code) start({ code: code });
    } catch (e) {}
  }

  // Defer so the engine bundle (module) is fully booted first; never throw into it.
  try {
    if (document.readyState === "complete") setTimeout(mount, 1500);
    else window.addEventListener("load", function () { setTimeout(mount, 1500); });
  } catch (e) {}
})();
