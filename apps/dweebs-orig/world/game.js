/* Dweebs World — renderer + player + building + dweebs + WonderMP sync.
 * World state lives in worldgen.js (pure, headless-tested). This file is
 * the only DOM/Three.js layer. Offline/CDN-fail: shows a clear message,
 * single-player never depends on the VPS. */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var statusEl = $("status"), toastEl = $("toast");
  function toast(msg) {
    toastEl.textContent = msg; toastEl.style.opacity = 1;
    clearTimeout(toast._t); toast._t = setTimeout(function () { toastEl.style.opacity = 0; }, 2400);
  }
  if (!window.THREE || !window.DweebsWorld) {
    statusEl.textContent = "Could not load the 3D engine (CDN offline?). Legacy brawler still works ↑";
    $("ovStatus").textContent = "3D engine failed to load — check connection and reload.";
    return;
  }
  var W = window.DweebsWorld, BLOCKS = W.BLOCKS, HOTBAR = W.HOTBAR;
  var params = new URLSearchParams(location.search);
  var SAVE_PREFIX = "dweebs-world:v1:";
  var seed = (params.get("seed") || localStorage.getItem(SAVE_PREFIX + "last-seed") || "dweebs").slice(0, 40);
  var world = null, mode = "creative", inventory = {}, sel = 0, fly = true;
  HOTBAR.forEach(function (t) { inventory[t] = 0; });

  // ---------- three setup ----------
  var renderer = new THREE.WebGLRenderer({ canvas: $("c"), antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  var scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x9fd0ee, 55, 130);
  var camera = new THREE.PerspectiveCamera(74, 1, 0.1, 300);
  var sun = new THREE.DirectionalLight(0xfff2d8, 1.05);
  var amb = new THREE.AmbientLight(0xcfe4ff, 0.55);
  scene.add(sun); scene.add(amb); scene.add(sun.target);
  function resize() {
    renderer.setSize(innerWidth, innerHeight);
    camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  }
  addEventListener("resize", resize); resize();

  var boxGeo = new THREE.BoxGeometry(1, 1, 1);
  var mats = {};
  Object.keys(BLOCKS).forEach(function (t) {
    mats[t] = new THREE.MeshLambertMaterial({
      color: BLOCKS[t].color,
      transparent: t === "water" || t === "glass",
      opacity: t === "water" ? 0.65 : t === "glass" ? 0.55 : 1,
    });
  });
  var chunkGroup = null;
  function rebuildMesh() {
    if (chunkGroup) { scene.remove(chunkGroup); chunkGroup.children.forEach(function (m) { m.dispose && m.dispose(); }); }
    chunkGroup = new THREE.Group();
    var byType = {};
    world.blocks.forEach(function (t, k) {
      var p = W.parseKey(k), x = p[0], y = p[1], z = p[2];
      // only surface blocks: any neighbour empty or water
      var exposed =
        !world.isSolid(x + 1, y, z) || !world.isSolid(x - 1, y, z) ||
        !world.isSolid(x, y + 1, z) || !world.isSolid(x, y - 1, z) ||
        !world.isSolid(x, y, z + 1) || !world.isSolid(x, y, z - 1);
      if (!exposed && t !== "water") return;
      if (t === "water" && world.get(x, y + 1, z) === "water") return;
      (byType[t] = byType[t] || []).push(p);
    });
    var m4 = new THREE.Matrix4();
    Object.keys(byType).forEach(function (t) {
      var list = byType[t];
      var inst = new THREE.InstancedMesh(boxGeo, mats[t], list.length);
      list.forEach(function (p, i) {
        m4.makeTranslation(p[0] + 0.5, p[1] + 0.5, p[2] + 0.5);
        inst.setMatrixAt(i, m4);
      });
      inst.instanceMatrix.needsUpdate = true;
      chunkGroup.add(inst);
    });
    scene.add(chunkGroup);
  }
  var highlight = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(1.002, 1.002, 1.002)),
    new THREE.LineBasicMaterial({ color: 0xffffff }));
  highlight.visible = false; scene.add(highlight);

  // ---------- player ----------
  var player = { pos: new THREE.Vector3(32.5, 20, 32.5), vel: new THREE.Vector3(), yaw: 0.6, pitch: -0.25, onGround: false };
  var keys = {};
  function solidAt(x, y, z) { return world.isSolid(Math.floor(x), Math.floor(y), Math.floor(z)); }
  function collides(pos) {
    var r = 0.32;
    for (var x = Math.floor(pos.x - r); x <= Math.floor(pos.x + r); x++)
      for (var y = Math.floor(pos.y); y <= Math.floor(pos.y + 1.79); y++)
        for (var z = Math.floor(pos.z - r); z <= Math.floor(pos.z + r); z++)
          if (world.isSolid(x, y, z)) return true;
    return false;
  }
  function moveAxis(axis, amount) {
    if (!amount) return;
    player.pos[axis] += amount;
    if (collides(player.pos)) {
      // step back to the voxel boundary
      var r = 0.32, p = player.pos;
      if (axis === "y") {
        p.y = amount < 0 ? Math.floor(p.y) + 1 : Math.floor(p.y + 1.8) - 1.8 - 0.001;
        if (amount < 0) player.onGround = true;
      } else if (axis === "x") p.x = amount > 0 ? Math.floor(p.x + r) - r - 0.001 : Math.floor(p.x - r) + 1 + r + 0.001;
      else p.z = amount > 0 ? Math.floor(p.z + r) - r - 0.001 : Math.floor(p.z - r) + 1 + r + 0.001;
      player.vel[axis] = 0;
    }
  }
  function spawn() {
    var cx = world.size >> 1, cz = world.size >> 1;
    player.pos.set(cx + 0.5, world.groundY(cx, cz) + 1.01, cz + 0.5);
    player.vel.set(0, 0, 0);
  }

  // ---------- dweebs (condensed brawl buddies) ----------
  var dweebs = [];
  var DWEEB_COLORS = [0x7ed957, 0xffd93d, 0xff8fab, 0x6bcbef, 0xc39bff, 0xffa94d];
  function makeDweebs() {
    dweebs.forEach(function (d) { scene.remove(d.mesh); });
    dweebs = [];
    var rngState = W.hashSeed(world.seed + ":dweebs");
    function rnd() { rngState = (Math.imul(rngState, 1664525) + 1013904223) >>> 0; return rngState / 4294967296; }
    for (var i = 0; i < 8; i++) {
      var g = new THREE.Group();
      var body = new THREE.Mesh(new THREE.SphereGeometry(0.42, 20, 16),
        new THREE.MeshLambertMaterial({ color: DWEEB_COLORS[i % DWEEB_COLORS.length] }));
      body.scale.y = 0.88; g.add(body);
      [-0.15, 0.15].forEach(function (ox) {
        var eye = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8),
          new THREE.MeshBasicMaterial({ color: 0x1a1a1a }));
        eye.position.set(ox, 0.14, 0.36); g.add(eye);
      });
      var x = 8 + rnd() * (world.size - 16), z = 8 + rnd() * (world.size - 16);
      g.position.set(x, world.groundY(Math.floor(x), Math.floor(z)) + 1.4, z);
      scene.add(g);
      dweebs.push({ mesh: g, vel: new THREE.Vector3(), dir: rnd() * 6.28, t: rnd() * 3, squash: 0 });
    }
  }
  function updateDweebs(dt, now) {
    dweebs.forEach(function (d) {
      d.t -= dt;
      if (d.t <= 0) { d.t = 1.5 + Math.random() * 3; d.dir = Math.random() * 6.283; }
      var p = d.mesh.position;
      d.vel.y -= 22 * dt;
      p.x += (Math.sin(d.dir) * 1.1 + d.vel.x) * dt;
      p.z += (Math.cos(d.dir) * 1.1 + d.vel.z) * dt;
      p.y += d.vel.y * dt;
      d.vel.x *= Math.pow(0.12, dt); d.vel.z *= Math.pow(0.12, dt);
      var gy = world.groundY(Math.floor(p.x), Math.floor(p.z)) + 1.38;
      if (p.y < gy) { p.y = gy; d.vel.y = Math.abs(d.vel.y) > 3 ? -d.vel.y * 0.45 : 0; }
      p.x = Math.max(1, Math.min(world.size - 1, p.x));
      p.z = Math.max(1, Math.min(world.size - 1, p.z));
      d.squash = Math.max(0, d.squash - dt * 3);
      var sq = 1 - Math.sin(Math.min(1, d.squash) * Math.PI) * 0.35;
      d.mesh.scale.set(2 - sq > 1.35 ? 1.35 : 1 / sq, sq, 1 / sq);
      d.mesh.rotation.y = d.dir;
      p.y += Math.abs(Math.sin(now * 0.006 + d.dir * 7)) * 0.05; // idle bob
    });
  }

  // ---------- voxel raycast (DDA) ----------
  function raycastVoxel(maxDist) {
    var dir = new THREE.Vector3();
    camera.getWorldDirection(dir);
    var o = camera.position;
    var x = Math.floor(o.x), y = Math.floor(o.y), z = Math.floor(o.z);
    var stepX = dir.x > 0 ? 1 : -1, stepY = dir.y > 0 ? 1 : -1, stepZ = dir.z > 0 ? 1 : -1;
    var tdx = Math.abs(1 / (dir.x || 1e-9)), tdy = Math.abs(1 / (dir.y || 1e-9)), tdz = Math.abs(1 / (dir.z || 1e-9));
    var tmx = ((dir.x > 0 ? x + 1 - o.x : o.x - x)) * tdx;
    var tmy = ((dir.y > 0 ? y + 1 - o.y : o.y - y)) * tdy;
    var tmz = ((dir.z > 0 ? z + 1 - o.z : o.z - z)) * tdz;
    var nx = 0, ny = 0, nz = 0, t = 0;
    for (var i = 0; i < 128; i++) {
      var type = world.get(x, y, z);
      if (type && BLOCKS[type].solid && t > 0) return { x: x, y: y, z: z, nx: nx, ny: ny, nz: nz, type: type, dist: t };
      if (tmx < tmy && tmx < tmz) { x += stepX; t = tmx; tmx += tdx; nx = -stepX; ny = 0; nz = 0; }
      else if (tmy < tmz) { y += stepY; t = tmy; tmy += tdy; ny = -stepY; nx = 0; nz = 0; }
      else { z += stepZ; t = tmz; tmz += tdz; nz = -stepZ; nx = 0; ny = 0; }
      if (t > maxDist) return null;
    }
    return null;
  }

  // ---------- save / load ----------
  var saveTimer = null;
  function save() {
    try {
      localStorage.setItem(SAVE_PREFIX + world.seed, world.serialize({
        mode: mode, inventory: inventory,
        player: { x: player.pos.x, y: player.pos.y, z: player.pos.z, yaw: player.yaw, pitch: player.pitch },
      }));
      localStorage.setItem(SAVE_PREFIX + "last-seed", world.seed);
    } catch (e) { /* storage full/blocked: play on */ }
  }
  function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(save, 600); }

  // ---------- export / import JSON (beyond localStorage) ----------
  function exportWorld() {
    var payload = world.serialize({
      mode: mode, inventory: inventory,
      player: { x: player.pos.x, y: player.pos.y, z: player.pos.z, yaw: player.yaw, pitch: player.pitch },
    });
    var blob = new Blob([payload], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = "dweebs-world-" + world.seed + ".json";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    toast("Exported world JSON · seed " + world.seed);
  }
  function importFromText(text) {
    var o = W.parseSave(text);
    if (!o) { toast("Invalid world file — not loaded"); return; }
    seed = o.seed;
    world = W.createWorld(seed, o.size || 64);
    world.applyEdits(o.edits || {});
    if (o.mode) setMode(o.mode, true);
    if (o.inventory) HOTBAR.forEach(function (t) { inventory[t] = o.inventory[t] | 0; });
    rebuildMesh(); makeDweebs(); spawn();
    renderHotbar(); updateStatus();
    if (o.player) {
      player.pos.set(o.player.x, o.player.y, o.player.z);
      player.yaw = o.player.yaw || 0; player.pitch = o.player.pitch || 0;
      if (collides(player.pos)) spawn();
    }
    var url = new URL(location.href); url.searchParams.set("seed", seed);
    history.replaceState(null, "", url);
    save(); toast("Imported world · seed " + seed);
  }
  $("exportBtn").onclick = exportWorld;
  $("importBtn").onclick = function () { $("importFile").click(); };
  $("importFile").onchange = function () {
    var f = $("importFile").files && $("importFile").files[0];
    if (!f) return;
    var rd = new FileReader();
    rd.onload = function () { importFromText(String(rd.result || "")); };
    rd.onerror = function () { toast("Could not read file"); };
    rd.readAsText(f);
    $("importFile").value = "";
  };

  function loadWorld(newSeed, editsOverride) {
    seed = newSeed;
    world = W.createWorld(seed, 64);
    var saved = editsOverride ? null : W.parseSave(localStorage.getItem(SAVE_PREFIX + seed) || "");
    if (editsOverride) world.applyEdits(editsOverride);
    else if (saved) {
      world.applyEdits(saved.edits);
      if (saved.mode) setMode(saved.mode, true);
      if (saved.inventory) HOTBAR.forEach(function (t) { inventory[t] = saved.inventory[t] | 0; });
    }
    rebuildMesh(); makeDweebs();
    if (saved && saved.player) {
      player.pos.set(saved.player.x, saved.player.y, saved.player.z);
      player.yaw = saved.player.yaw || 0; player.pitch = saved.player.pitch || 0;
      if (collides(player.pos)) spawn();
    } else spawn();
    renderHotbar(); updateStatus();
    var url = new URL(location.href); url.searchParams.set("seed", seed);
    history.replaceState(null, "", url);
  }
  function updateStatus(extra) {
    var biome = world.biomeAt(Math.floor(player.pos.x), Math.floor(player.pos.z));
    statusEl.textContent = "seed “" + world.seed + "” · " + biome + " · " + mode + (fly && mode === "creative" ? " · flying" : "") + (extra ? " · " + extra : "");
  }

  // ---------- hotbar / mode ----------
  function renderHotbar() {
    var bar = $("hotbar"); bar.innerHTML = "";
    HOTBAR.forEach(function (t, i) {
      var d = document.createElement("div");
      d.className = "slot" + (i === sel ? " sel" : "");
      d.title = BLOCKS[t].label;
      d.innerHTML = '<div class="sw" style="background:#' + BLOCKS[t].color.toString(16).padStart(6, "0") +
        '"></div><div class="n">' + (mode === "creative" ? "∞" : inventory[t]) + "</div>";
      d.onclick = function () { sel = i; renderHotbar(); };
      bar.appendChild(d);
    });
  }
  function setMode(m, quiet) {
    mode = m === "survival" ? "survival" : "creative";
    if (mode === "survival") fly = false; else fly = true;
    $("modeBtn").textContent = mode === "creative" ? "🎨 Creative" : "⛏ Survival";
    renderHotbar(); if (world) updateStatus();
    if (!quiet) toast(mode === "creative" ? "Creative: fly + infinite blocks" : "Survival: mine blocks to build with them");
  }
  $("modeBtn").onclick = function () { setMode(mode === "creative" ? "survival" : "creative"); saveSoon(); };
  $("newBtn").onclick = function () {
    var s = Math.random().toString(36).slice(2, 9);
    loadWorld(s); save(); toast("New world · seed " + s);
    if (mp && mp.online) mp.setState(hostState());
  };
  $("seedBtn").onclick = function () {
    var url = location.origin + location.pathname + "?seed=" + encodeURIComponent(world.seed);
    if (navigator.clipboard) navigator.clipboard.writeText(url).then(function () { toast("Seed link copied: " + world.seed); });
    else toast(url);
  };

  // ---------- building ----------
  function applyEdit(x, y, z, type, remote) {
    if (!world.set(x, y, z, type)) return false;
    rebuildMesh(); saveSoon();
    if (!remote && mp && mp.online) mp.send("edit", { x: x, y: y, z: z, t: type });
    return true;
  }
  function mine() {
    // punch a dweeb first if one is in reach and closer than the block
    var hit = raycastVoxel(7);
    var dir = new THREE.Vector3(); camera.getWorldDirection(dir);
    var best = null, bestD = hit ? hit.dist : 7;
    dweebs.forEach(function (d) {
      var to = d.mesh.position.clone().sub(camera.position);
      var along = to.dot(dir);
      if (along > 0 && along < bestD && to.clone().sub(dir.clone().multiplyScalar(along)).length() < 0.75) { best = d; bestD = along; }
    });
    if (best) {
      best.vel.x += dir.x * 9; best.vel.z += dir.z * 9; best.vel.y = 6.5; best.squash = 1;
      toast("💥 Dweeb bonked!");
      return;
    }
    if (!hit) return;
    if (applyEdit(hit.x, hit.y, hit.z, null)) {
      if (mode === "survival" && inventory[hit.type] != null) { inventory[hit.type]++; renderHotbar(); }
    }
  }
  function place() {
    var hit = raycastVoxel(7); if (!hit) return;
    var type = HOTBAR[sel];
    if (mode === "survival" && inventory[type] <= 0) { toast("No " + BLOCKS[type].label + " — mine some first ⛏"); return; }
    var x = hit.x + hit.nx, y = hit.y + hit.ny, z = hit.z + hit.nz;
    // don't place inside the player
    var p = player.pos;
    if (x === Math.floor(p.x) && z === Math.floor(p.z) && (y === Math.floor(p.y) || y === Math.floor(p.y + 1))) return;
    if (applyEdit(x, y, z, type) && mode === "survival") { inventory[type]--; renderHotbar(); }
  }

  // ---------- input ----------
  var locked = false;
  $("overlay").addEventListener("click", function () {
    $("overlay").style.display = "none";
    if (!document.body.classList.contains("touch")) renderer.domElement.requestPointerLock();
  });
  document.addEventListener("pointerlockchange", function () {
    locked = document.pointerLockElement === renderer.domElement;
    if (!locked && !document.body.classList.contains("touch")) $("overlay").style.display = "flex";
  });
  document.addEventListener("mousemove", function (e) {
    if (!locked) return;
    player.yaw -= e.movementX * 0.0024;
    player.pitch = Math.max(-1.45, Math.min(1.45, player.pitch - e.movementY * 0.0024));
  });
  document.addEventListener("mousedown", function (e) {
    if (!locked) return;
    if (e.button === 0) mine(); else if (e.button === 2) place();
  });
  document.addEventListener("contextmenu", function (e) { e.preventDefault(); });
  document.addEventListener("wheel", function (e) {
    sel = (sel + (e.deltaY > 0 ? 1 : HOTBAR.length - 1)) % HOTBAR.length; renderHotbar();
  });
  addEventListener("keydown", function (e) {
    keys[e.code] = true;
    if (e.code.startsWith("Digit")) { var n = +e.code.slice(5); if (n >= 1 && n <= HOTBAR.length) { sel = n - 1; renderHotbar(); } }
    if (e.code === "KeyF" && mode === "creative") { fly = !fly; player.vel.y = 0; updateStatus(); toast(fly ? "Flying" : "Walking"); }
    if (e.code === "KeyM") $("modeBtn").click();
    if (e.code === "KeyN") $("newBtn").click();
    if (e.code === "Space") e.preventDefault();
  });
  addEventListener("keyup", function (e) { keys[e.code] = false; });

  // touch: joystick + drag-look + buttons
  var joyVec = { x: 0, y: 0 };
  if ("ontouchstart" in window) {
    document.body.classList.add("touch");
    var joy = $("joy"), knob = $("joyKnob"), joyId = null, lookId = null, lx = 0, ly = 0;
    joy.addEventListener("touchstart", function (e) { joyId = e.changedTouches[0].identifier; }, { passive: true });
    addEventListener("touchmove", function (e) {
      for (var i = 0; i < e.changedTouches.length; i++) {
        var t = e.changedTouches[i];
        if (t.identifier === joyId) {
          var r = joy.getBoundingClientRect();
          var dx = (t.clientX - r.left - 55) / 45, dy = (t.clientY - r.top - 55) / 45;
          var m = Math.min(1, Math.hypot(dx, dy)), a = Math.atan2(dy, dx);
          joyVec.x = Math.cos(a) * m; joyVec.y = Math.sin(a) * m;
          knob.style.left = 35 + joyVec.x * 32 + "px"; knob.style.top = 35 + joyVec.y * 32 + "px";
        } else if (t.identifier === lookId) {
          player.yaw -= (t.clientX - lx) * 0.005;
          player.pitch = Math.max(-1.45, Math.min(1.45, player.pitch - (t.clientY - ly) * 0.005));
          lx = t.clientX; ly = t.clientY;
        }
      }
    }, { passive: true });
    addEventListener("touchend", function (e) {
      for (var i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === joyId) { joyId = null; joyVec.x = joyVec.y = 0; knob.style.left = knob.style.top = "35px"; }
        if (e.changedTouches[i].identifier === lookId) lookId = null;
      }
    });
    renderer.domElement.addEventListener("touchstart", function (e) {
      var t = e.changedTouches[0]; lookId = t.identifier; lx = t.clientX; ly = t.clientY;
    }, { passive: true });
    $("tJump").addEventListener("touchstart", function (e) { e.preventDefault(); keys.Space = true; });
    $("tJump").addEventListener("touchend", function () { keys.Space = false; });
    $("tMine").addEventListener("touchstart", function (e) { e.preventDefault(); mine(); });
    $("tPlace").addEventListener("touchstart", function (e) { e.preventDefault(); place(); });
  }

  // ---------- WonderMP: presence + build sync (offline = solo) ----------
  var mp = null, remotes = {};
  function hostState() {
    var edits = world.edits();
    var s = { seed: world.seed };
    if (JSON.stringify(edits).length < 26000) s.edits = edits; // state cap 32KB
    return s;
  }
  function remoteAvatar(id) {
    if (remotes[id]) return remotes[id];
    var g = new THREE.Group();
    var body = new THREE.Mesh(new THREE.SphereGeometry(0.45, 18, 14),
      new THREE.MeshLambertMaterial({ color: 0xffd93d }));
    body.position.y = 0.9; g.add(body);
    scene.add(g);
    remotes[id] = { mesh: g, target: new THREE.Vector3(), seen: Date.now() };
    return remotes[id];
  }
  $("mpBtn").onclick = async function () {
    if (mp && mp.online) {
      var url = mp.inviteUrl ? mp.inviteUrl() : location.href;
      url += (url.includes("?") ? "&" : "?") + "seed=" + encodeURIComponent(world.seed);
      if (navigator.clipboard) await navigator.clipboard.writeText(url).catch(function () {});
      toast("Invite link copied — friends join this world 🌱");
      return;
    }
    if (!window.WonderMP) { toast("Multiplayer unavailable offline — solo building works"); return; }
    toast("Connecting…");
    try {
      mp = await WonderMP.join({
        game: "dweebs-world", maxPlayers: 8,
        onRoom: function (room) {
          var n = room && room.players ? room.players.length : 1;
          updateStatus("👥 " + n + " in room " + (room && room.code ? room.code : ""));
          if (room && room.isHost) mp.setState(hostState());
        },
        onMsg: function (m) {
          if (!m || !m.data) return;
          if (m.event === "edit") applyEdit(m.data.x | 0, m.data.y | 0, m.data.z | 0, m.data.t || null, true);
          else if (m.event === "pos") {
            var r = remoteAvatar(m.from);
            r.target.set(m.data.x, m.data.y, m.data.z); r.seen = Date.now();
            if (r.mesh.position.lengthSq() === 0) r.mesh.position.copy(r.target);
          }
        },
        onState: function (state) {
          if (state && state.seed && state.seed !== world.seed) {
            loadWorld(state.seed, state.edits || {});
            toast("Joined host world · seed " + state.seed);
          } else if (state && state.edits) { world.applyEdits(state.edits); rebuildMesh(); }
        },
      });
      if (mp.online) { toast("👥 Multiplayer on — tap again for invite link"); mp.setState(hostState()); }
      else toast("Multiplayer unreachable — solo mode (building still saves)");
    } catch (e) { toast("Multiplayer unavailable — solo mode"); }
  };
  if (params.get("room")) setTimeout(function () { $("mpBtn").click(); }, 600);

  // ---------- main loop ----------
  loadWorld(seed);
  setMode(mode, true);
  var last = performance.now(), dayT = 0.32, posTimer = 0, statusTimer = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.05, (now - last) / 1000); last = now;
    // movement
    var speed = (keys.ShiftLeft || keys.ShiftRight) && !fly ? 8.5 : 5.2;
    var fwd = (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0) - joyVec.y;
    var str = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0) + joyVec.x;
    var sin = Math.sin(player.yaw), cos = Math.cos(player.yaw);
    var vx = (-sin * fwd + cos * str), vz = (-cos * fwd - sin * str);
    var len = Math.hypot(vx, vz) || 1;
    if (Math.hypot(vx, vz) > 1) { vx /= len; vz /= len; }
    var flySpeed = (keys.ShiftLeft || keys.ShiftRight) ? 14 : 9;
    moveAxis("x", vx * (fly ? flySpeed : speed) * dt);
    moveAxis("z", vz * (fly ? flySpeed : speed) * dt);
    if (fly && mode === "creative") {
      var vy = (keys.Space ? 1 : 0) - ((keys.ShiftLeft || keys.ShiftRight) ? 1 : 0);
      moveAxis("y", vy * 8 * dt);
      player.vel.y = 0;
    } else {
      player.vel.y -= 26 * dt;
      if (keys.Space && player.onGround) { player.vel.y = 9; player.onGround = false; }
      player.onGround = false;
      moveAxis("y", player.vel.y * dt);
      if (player.pos.y < 1) spawn(); // fell out somehow
    }
    player.pos.x = Math.max(0.4, Math.min(world.size - 0.4, player.pos.x));
    player.pos.z = Math.max(0.4, Math.min(world.size - 0.4, player.pos.z));
    camera.position.set(player.pos.x, player.pos.y + 1.62, player.pos.z);
    camera.rotation.order = "YXZ";
    camera.rotation.y = player.yaw; camera.rotation.x = player.pitch;
    // highlight
    var hit = raycastVoxel(7);
    highlight.visible = !!hit;
    if (hit) highlight.position.set(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5);
    updateDweebs(dt, now);
    // remote avatars: interpolate + expire
    Object.keys(remotes).forEach(function (id) {
      var r = remotes[id];
      r.mesh.position.lerp(r.target, Math.min(1, dt * 8));
      if (Date.now() - r.seen > 12000) { scene.remove(r.mesh); delete remotes[id]; }
    });
    // day cycle (absorbed from Infinite Worlds: time flows)
    dayT = (dayT + dt / 240) % 1;
    var ang = dayT * Math.PI * 2;
    var daylight = Math.max(0.18, Math.min(1, Math.sin(ang) * 1.6 + 0.35));
    sun.intensity = 1.05 * daylight; amb.intensity = 0.22 + 0.4 * daylight;
    sun.position.set(player.pos.x + Math.cos(ang) * 60, Math.max(8, Math.sin(ang) * 70), player.pos.z + 30);
    sun.target.position.copy(player.pos);
    var sky = new THREE.Color(0x87bfe8).lerp(new THREE.Color(0x16233d), 1 - daylight);
    scene.background = sky; scene.fog.color.copy(sky);
    // presence broadcast 10Hz
    posTimer += dt; statusTimer += dt;
    if (mp && mp.online && posTimer > 0.1) {
      posTimer = 0;
      mp.send("pos", { x: +player.pos.x.toFixed(2), y: +player.pos.y.toFixed(2), z: +player.pos.z.toFixed(2) });
    }
    if (statusTimer > 2) { statusTimer = 0; updateStatus(mp && mp.online ? "👥 online" : ""); saveSoon(); }
    renderer.render(scene, camera);
  }
  requestAnimationFrame(frame);
  addEventListener("beforeunload", save);
})();
