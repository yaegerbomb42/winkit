/* Infinite Worlds · plus layer
 * journal.js — discoveries journal (localStorage, per world seed) + landmark scanning.
 */
(function () {
  "use strict";
  var IW = window.IW;
  if (!IW) return;

  var KEY = "iw:journal:v1";
  var MAX_PER_SEED = 250;
  var KINDS = {
    settlement: { label: "Settlement", glyph: "⌂" },
    spire: { label: "Spire", glyph: "▲" },
    arch: { label: "Arch", glyph: "∩" },
    crater: { label: "Crater", glyph: "◯" },
    giantTree: { label: "Giant Tree", glyph: "♣" },
    floating: { label: "Floating Isle", glyph: "◈" },
  };
  var ADJ = [
    "Sunken", "Verdant", "Silent", "Hollow", "Amber", "Pale", "Ember", "Glass",
    "Moss-bound", "Wind-carved", "Obsidian", "Luminous", "Forgotten", "Starlit",
    "Broken", "Gilded", "Thornbound", "Sable", "Iron", "Violet", "Hushed", "Weeping",
    "Bone-white", "Tidal", "Cinder", "Quiet", "Ancient", "Distant",
  ];
  var NOUNS = {
    settlement: ["Outpost", "Sanctuary", "Bastion", "Enclave", "Refuge", "Watch"],
    spire: ["Spire", "Needle", "Pinnacle", "Tower", "Shard"],
    arch: ["Arch", "Gate", "Bridge", "Portal", "Crossing"],
    crater: ["Crater", "Caldera", "Basin", "Hollow", "Bowl"],
    giantTree: ["Elder Tree", "Greatwood", "Canopy", "World Tree"],
    floating: ["Floating Isle", "Sky Shard", "Hoverstone", "Air Garden"],
  };

  var all = IW.store.get(KEY, {}) || {};
  var announced = Object.create(null);
  var lastScanX = 1e9, lastScanZ = 1e9, lastScanAt = 0;
  var engine = null;

  function seedKey() {
    var p = engine && engine.profile ? engine.profile : IW.profile();
    return p && p.seed ? p.seed : "unknown";
  }
  function worldRecord(seed, create) {
    var rec = all[seed];
    if (!rec && create) {
      rec = all[seed] = { name: "", entries: [], updatedAt: Date.now() };
    }
    return rec || null;
  }
  function save() {
    try {
      // Keep storage bounded: only the 30 most recently touched worlds.
      var seeds = Object.keys(all);
      if (seeds.length > 30) {
        seeds
          .sort(function (a, b) {
            return (all[b].updatedAt || 0) - (all[a].updatedAt || 0);
          })
          .slice(30)
          .forEach(function (s) {
            delete all[s];
          });
      }
      IW.store.set(KEY, all);
    } catch (e) {}
  }

  function nameFor(lm) {
    var h = (lm.seed || IW.hash32(lm.kind + lm.cx + ":" + lm.cz)) >>> 0;
    var adj = ADJ[h % ADJ.length];
    var list = NOUNS[lm.kind] || NOUNS.spire;
    var noun = list[Math.floor(h / ADJ.length) % list.length];
    return adj + " " + noun;
  }

  function add(entry, opts) {
    opts = opts || {};
    if (!entry || !entry.key || !entry.name) return false;
    var seed = entry.seed || seedKey();
    var rec = worldRecord(seed, true);
    if (rec.entries.some(function (e) { return e.key === entry.key; })) return false;
    rec.name = rec.name || (engine && engine.profile ? engine.profile.name : "");
    rec.entries.unshift({
      key: String(entry.key),
      kind: String(entry.kind || "spire"),
      name: String(entry.name).slice(0, 80),
      x: Math.round(entry.x || 0),
      z: Math.round(entry.z || 0),
      at: entry.at || Date.now(),
      by: entry.by ? String(entry.by).slice(0, 20) : null,
    });
    if (rec.entries.length > MAX_PER_SEED) rec.entries.length = MAX_PER_SEED;
    rec.updatedAt = Date.now();
    save();
    IW.emit("journal:change", seed);
    return true;
  }

  function receive(entry, fromName) {
    if (!entry || !entry.key) return false;
    var added = add({
      key: entry.key, kind: entry.kind, name: entry.name,
      x: entry.x, z: entry.z, seed: entry.seed, at: Date.now(), by: fromName || "Explorer",
    });
    if (added) {
      IW.toast((fromName || "Another explorer") + " discovered " + entry.name, { icon: "users", kind: "share" });
    }
    return added;
  }

  function scan() {
    if (!engine || !engine.field || !engine.controller || !engine.profile) return;
    var now = Date.now();
    var c = engine.controller;
    if (now - lastScanAt < 1200) return;
    if (Math.hypot(c.x - lastScanX, c.z - lastScanZ) < 20 && now - lastScanAt < 5000) return;
    lastScanX = c.x; lastScanZ = c.z; lastScanAt = now;
    var landmarks;
    try {
      landmarks = engine.field.landmarksOverlapping(c.x - 820, c.z - 820, c.x + 820, c.z + 820, 0);
    } catch (e) {
      return;
    }
    for (var i = 0; i < landmarks.length; i++) {
      var lm = landmarks[i];
      if (!lm || !lm.kind) continue;
      var d = Math.hypot(lm.x - c.x, lm.z - c.z);
      var reach = IW.clamp((lm.radius || 20) * 0.72, 55, 110);
      if (d > reach) continue;
      var key = lm.kind + ":" + lm.cx + ":" + lm.cz;
      if (announced[key]) continue;
      announced[key] = true;
      var entry = {
        key: key, kind: lm.kind, name: nameFor(lm),
        x: lm.x, z: lm.z, seed: seedKey(),
      };
      if (add(entry)) {
        IW.toast("New discovery · " + entry.name, { icon: "pin", kind: "discovery" });
        IW.emit("discovery", entry);
      }
    }
  }

  function currentEntries() {
    var rec = worldRecord(seedKey(), false);
    return rec ? rec.entries : [];
  }
  function currentCount() {
    return currentEntries().length;
  }

  function render(container) {
    if (!container) return;
    var p = engine && engine.profile ? engine.profile : IW.profile();
    var seed = p ? p.seed : seedKey();
    var entries = currentEntries();
    var c = engine && engine.controller;
    var head =
      '<div class="iw-pane-head">' +
      '<div><h2>Field Journal</h2>' +
      '<p class="iw-sub">' + IW.escape(p ? p.name : "Unknown world") + " · <span class=\"iw-mono\">" + IW.escape(seed) + "</span></p></div>" +
      '<div class="iw-count"><b>' + entries.length + "</b><span>found</span></div>" +
      "</div>";
    var body;
    if (!entries.length) {
      body =
        '<div class="iw-empty">' +
        IW.icon("compass") +
        "<p>No landmarks discovered yet.</p>" +
        "<p class=\"iw-sub\">Walk toward the ruins, spires and settlements that rise on the horizon. Anything you get close to is recorded here automatically.</p>" +
        "</div>";
    } else {
      body =
        '<ul class="iw-jlist">' +
        entries
          .map(function (e) {
            var k = KINDS[e.kind] || KINDS.spire;
            var d = c ? Math.hypot(e.x - c.x, e.z - c.z) : null;
            return (
              '<li class="iw-jitem">' +
              '<span class="iw-jglyph">' + k.glyph + "</span>" +
              '<span class="iw-jmain"><b>' + IW.escape(e.name) + "</b>" +
              '<span class="iw-jmeta">' + k.label + (d != null ? " · " + IW.fmtDist(d) + " away" : "") +
              " · " + IW.fmtDate(e.at) +
              (e.by ? " · by " + IW.escape(e.by) : "") +
              "</span></span></li>"
            );
          })
          .join("") +
        "</ul>";
    }
    var foot =
      '<div class="iw-row iw-wrap">' +
      '<button type="button" class="iw-btn" data-j="copy-link">' + IW.icon("seed") + " Copy world link</button>" +
      '<button type="button" class="iw-btn" data-j="export">Export journal</button>' +
      (entries.length ? '<button type="button" class="iw-btn iw-danger" data-j="clear">Clear world journal</button>' : "") +
      "</div>";
    container.innerHTML = head + body + foot;

    var clearArmed = false;
    container.querySelectorAll("[data-j]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var act = btn.getAttribute("data-j");
        if (act === "copy-link") {
          IW.copyText(IW.worldUrl(seed)).then(function (ok) {
            IW.toast(ok ? "World link copied" : "Copy blocked by the browser", { icon: "check" });
          });
        } else if (act === "export") {
          var rec = worldRecord(seed, true);
          var blob = new Blob([JSON.stringify({ seed: seed, world: p ? p.name : "", entries: rec.entries }, null, 2)], { type: "application/json" });
          IW.download(blob, "infinite-worlds-journal-" + String(seed).toLowerCase() + ".json");
          IW.toast("Journal exported", { icon: "check" });
        } else if (act === "clear") {
          if (!clearArmed) {
            clearArmed = true;
            btn.textContent = "Tap again to clear";
            return;
          }
          var rec2 = worldRecord(seed, false);
          if (rec2) {
            rec2.entries = [];
            rec2.updatedAt = Date.now();
            save();
          }
          IW.emit("journal:change", seed);
          IW.toast("World journal cleared");
          render(container);
        }
      });
    });
  }

  IW.journal = {
    init: function (eng) {
      engine = eng;
    },
    scan: scan,
    add: add,
    receive: receive,
    render: render,
    count: currentCount,
    entries: currentEntries,
    nameFor: nameFor,
    kinds: KINDS,
    __all: all,
  };
})();
