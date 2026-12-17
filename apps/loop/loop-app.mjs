import { applyAction, createRoom, currentItem, embedFor, FALLBACK, filterCatalog, MAIN_CATS, mergeRemote } from "./loop-core.mjs";

const API = "https://147-224-158-118.sslip.io";
const liveOk = /(^|\.)github\.io$|(^|\.)sslip\.io$/.test(location.hostname);
const $ = (id) => document.getElementById(id);
const inWatchDir = /\/watch\/?$/.test(location.pathname);

let room = createRoom([]);
let mode = "discover";
let category = "All";
let query = "";
let loading = false;
let mp = null;
let applyingRemote = false;

function mount() {
  if (document.getElementById("grid")) return;
  const root = document.createElement("div");
  root.innerHTML = `
<header>
  <div class="hrow">
    <button class="logo" id="logo" type="button">Loop</button>
    <form class="search" id="searchForm" role="search">
      <label class="sr-only" for="q">Search videos</label>
      <input id="q" type="search" placeholder="Search videos…" autocomplete="off">
      <button type="submit">Search</button>
    </form>
    <button class="ghost" id="roomBtn" type="button">Share room</button>
    <span class="room" id="roomLabel">Solo</span>
  </div>
  <div class="chips" id="chips"></div>
</header>
<div class="banner" id="banner" hidden><div class="inner"><span id="bannerText"></span><button class="solid" id="bannerRetry" type="button">Retry</button></div></div>
<div id="homeView"><main><div class="grid" id="grid"></div><div class="empty" id="empty" hidden><h2>Nothing in the loop yet</h2><p>Try another search. Offline picks appear if the feed is down.</p></div></main></div>
<div id="watchView" hidden>
  <div class="watchbar">
    <button class="ghost" id="backBtn" type="button">← Back</button>
    <div style="flex:1;min-width:0"><h1 id="watchTitle"></h1><p class="room" id="now"></p></div>
    <button class="ghost" id="prevBtn" type="button" aria-label="Previous">‹</button>
    <button class="solid" id="play" type="button">Play</button>
    <button class="ghost" id="nextBtn" type="button" aria-label="Next">›</button>
  </div>
  <div class="playerwrap"><div class="player" id="player"></div></div>
</div>
<footer>Loop embeds from their hosts. Shared play uses a room code; solo still works offline.</footer>
<p id="live" class="sr-only" aria-live="polite"></p>`;
  document.body.prepend(root);
}
mount();

function announce(msg) { $("live").textContent = msg; }

async function fetchDiscover() {
  const p = new URLSearchParams({ type: "short", quality: "high" });
  if (query) p.set("q", query);
  else if (category !== "All") p.set("cat", category);
  const r = await fetch(`${API}/api/explore?${p}`);
  if (!r.ok) throw new Error("explore " + r.status);
  const d = await r.json();
  return Array.isArray(d.videos) ? d.videos : [];
}

function localQueue() {
  const filtered = filterCatalog(FALLBACK, { category, query });
  return filtered.length ? filtered : FALLBACK.slice(0, 4);
}

async function loadQueue() {
  if (loading) return;
  loading = true;
  $("banner").hidden = true;
  try {
    const batch = mode === "discover" && liveOk ? await fetchDiscover() : [];
    const fresh = batch.filter((v) => v && v.id);
    room = applyAction(createRoom(fresh.length ? fresh : localQueue()), { type: "queue", queue: fresh.length ? fresh : localQueue() }, Date.now());
    if (!fresh.length) showBanner(liveOk ? "Live explore is quiet — playing the offline catalog." : "Offline catalog. Live explore is enabled on the public site.");
  } catch (e) {
    room = applyAction(room, { type: "queue", queue: localQueue() }, Date.now());
    showBanner("Couldn't reach the feed. Offline catalog is on. " + (e?.message || ""));
  } finally {
    loading = false;
    render();
    publish();
  }
}

function showBanner(msg) { $("bannerText").textContent = msg; $("banner").hidden = false; }

function thumb(v) {
  if (!v?.thumb) return "";
  try {
    const host = new URL(v.thumb).hostname;
    if (/(^|\.)phncdn\.com$/.test(host) || /(^|\.)xnxx-cdn\.com$/.test(host)) {
      return API + "/api/thumb?u=" + encodeURIComponent(v.thumb);
    }
  } catch { /* keep raw */ }
  return v.thumb;
}

function card(v) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "card";
  b.innerHTML = `<div class="thumbwrap">${v.thumb ? `<img alt="" loading="lazy">` : `<div class="empty-thumb">▶</div>`}<span class="badge src ${v.source === "YouTube" ? "YouTube" : ""}">${(v.source || "Video").slice(0, 12)}</span>${v.duration ? `<span class="badge dur"></span>` : ""}</div><div class="meta"><h3></h3><div class="sub"></div></div>`;
  const img = b.querySelector("img");
  if (img) { img.src = thumb(v); img.onerror = () => img.remove(); }
  b.querySelector("h3").textContent = v.title || "Untitled";
  if (v.duration) b.querySelector(".dur").textContent = v.duration;
  b.querySelector(".sub").textContent = [v.uploader, v.category].filter(Boolean).join(" · ");
  b.addEventListener("click", () => {
    const idx = room.queue.findIndex((x) => x.id === v.id);
    commit(idx >= 0 ? { type: "index", index: idx } : { type: "enqueue", item: v });
    if (idx < 0) commit({ type: "index", index: room.queue.length - 1 });
    openPlayer();
  });
  return b;
}

function render() {
  const grid = $("grid");
  grid.replaceChildren();
  const frag = document.createDocumentFragment();
  for (const v of room.queue) frag.append(card(v));
  grid.append(frag);
  $("empty").hidden = room.queue.length > 0;
  const cur = currentItem(room);
  $("roomLabel").textContent = mp?.online && mp.code ? `Room ${mp.code}${mp.isHost ? " · host" : ""}` : "Solo";
  $("play").textContent = room.playing ? "Pause" : "Play";
  $("now").textContent = cur ? cur.title : "Nothing queued";
  document.querySelectorAll(".chip").forEach((n) => n.setAttribute("aria-pressed", String(n.dataset.cat === category)));
  if (!$("watchView").hidden) paintPlayer();
}

function paintPlayer() {
  const v = currentItem(room);
  const player = $("player");
  if (!v) { player.replaceChildren(); return; }
  $("watchTitle").textContent = v.title || v.id;
  const src = embedFor(v);
  const existing = player.querySelector("iframe,video");
  if (existing && existing.dataset.src === src) return;
  player.replaceChildren();
  if (v.contentType === "mp4" && v.embed) {
    const vid = document.createElement("video");
    vid.controls = true; vid.playsInline = true; vid.autoplay = room.playing; vid.src = v.embed; vid.dataset.src = src;
    player.append(vid);
  } else {
    const fr = document.createElement("iframe");
    fr.dataset.src = src;
    fr.src = src;
    fr.allow = "autoplay; fullscreen; picture-in-picture";
    fr.allowFullscreen = true;
    fr.title = v.title || "video";
    player.append(fr);
  }
}

function openPlayer() {
  $("homeView").hidden = true;
  $("watchView").hidden = false;
  const id = currentItem(room)?.id;
  const base = inWatchDir ? "./" : "watch/";
  if (id) history.replaceState(null, "", `${base}?v=${encodeURIComponent(id)}${mp?.code ? `&room=${mp.code}` : ""}`);
  paintPlayer();
  announce("Now playing " + ($("watchTitle").textContent || ""));
}

function closePlayer() {
  $("watchView").hidden = true;
  $("homeView").hidden = false;
  $("player").replaceChildren();
  history.replaceState(null, "", inWatchDir ? "../" : "./");
}

function commit(action) {
  room = applyAction(room, action, Date.now());
  render();
  publish();
}

function publish() {
  if (applyingRemote || !mp?.online) return;
  mp.setState({ ...room });
}

function chips() {
  const wrap = $("chips");
  wrap.replaceChildren();
  for (const c of MAIN_CATS) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "chip"; b.dataset.cat = c; b.textContent = c;
    b.addEventListener("click", () => { category = c; query = ""; $("q").value = ""; void loadQueue(); });
    wrap.append(b);
  }
}

async function connect(force) {
  const WonderMP = window.WonderMP;
  if (!WonderMP) { $("roomLabel").textContent = "Solo"; return; }
  mp = await WonderMP.join({
    game: "loop",
    name: "Watcher",
    maxPlayers: 8,
    onState: (state) => {
      applyingRemote = true;
      const prev = currentItem(room)?.id;
      room = mergeRemote(room, state);
      render();
      applyingRemote = false;
      if (currentItem(room)?.id !== prev && !$("watchView").hidden) paintPlayer();
    },
    onRoom: () => render(),
  });
  render();
  if (force && mp.online) {
    await navigator.clipboard.writeText(mp.inviteUrl()).catch(() => {});
    announce("Room invite copied");
  }
}

$("searchForm").addEventListener("submit", (e) => {
  e.preventDefault();
  query = $("q").value.trim();
  closePlayer();
  void loadQueue();
});
$("play").addEventListener("click", () => commit({ type: room.playing ? "pause" : "play" }));
$("prevBtn").addEventListener("click", () => commit({ type: "index", index: Math.max(0, room.index - 1) }));
$("nextBtn").addEventListener("click", () => commit({ type: "index", index: Math.min(room.queue.length - 1, room.index + 1) }));
$("backBtn").addEventListener("click", closePlayer);
$("roomBtn").addEventListener("click", () => void connect(true));
$("bannerRetry").addEventListener("click", () => void loadQueue());
$("logo").addEventListener("click", () => { closePlayer(); window.scrollTo({ top: 0 }); });
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("watchView").hidden) closePlayer();
  if (e.key === "/" && document.activeElement !== $("q")) { e.preventDefault(); $("q").focus(); }
});

chips();
const boot = new URLSearchParams(location.search);
if (boot.get("room")) void connect(false);
void loadQueue().then(() => {
  const id = boot.get("v");
  if (!id && !inWatchDir) return;
  if (id) {
    const idx = room.queue.findIndex((v) => v.id === id);
    if (idx >= 0) room = applyAction(room, { type: "index", index: idx }, Date.now());
  }
  if (inWatchDir || id) openPlayer();
});
