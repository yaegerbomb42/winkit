/* Loop — infinite video discovery.
 * Static, dependency-free front end for the Wonderments VPS video API.
 * Sections: helpers · API · state · cards · feed · watch/player · library ·
 * routing · watch-together · keyboard · boot.
 */
(function () {
  "use strict";

  /* ================= helpers ================= */
  const $ = (id) => document.getElementById(id);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function clear(node) { while (node && node.firstChild) node.removeChild(node.firstChild); }
  function announce(msg) { const live = $("live"); if (live) live.textContent = msg; }
  function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }

  const toastWrap = $("toasts");
  function toast(msg, ms) {
    if (!toastWrap) return;
    const t = el("div", "toast", msg);
    toastWrap.appendChild(t);
    setTimeout(() => { t.style.opacity = "0"; t.style.transition = "opacity .25s"; }, ms || 2200);
    setTimeout(() => t.remove(), (ms || 2200) + 300);
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { /* fall through */ }
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.cssText = "position:fixed;opacity:0;pointer-events:none";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  function debounce(fn, ms) {
    let t = null;
    return function () {
      const args = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(() => fn.apply(self, args), ms);
    };
  }

  /* ================= storage ================= */
  const LS = {
    favs: "loop_favs_v1",
    history: "loop_history_v1",
    age: "loop_age_ok",
    name: "loop_name",
    api: "loop_api",
  };
  function lsGet(key, fallback) {
    try { const v = localStorage.getItem(key); return v == null ? fallback : v; } catch (e) { return fallback; }
  }
  function lsSet(key, value) {
    try { if (value == null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch (e) {}
  }
  function lsJson(key, fallback) {
    try {
      const v = JSON.parse(localStorage.getItem(key));
      return Array.isArray(v) ? v : fallback;
    } catch (e) { return fallback; }
  }

  /* ================= API ================= */
  const bootParams = new URLSearchParams(location.search);
  const API_ORIGIN = String(
    bootParams.get("api") || lsGet(LS.api, "") || window.YAEGER_API_ORIGIN || "https://147-224-158-118.sslip.io"
  ).replace(/\/+$/, "");
  const API = API_ORIGIN + "/api";

  async function apiJson(path, opts) {
    opts = opts || {};
    const init = { method: opts.method || "GET", headers: { Accept: "application/json" } };
    if (opts.body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(opts.body);
    }
    let r;
    try {
      r = await fetch(API + path, init);
    } catch (e) {
      const err = new Error("Can't reach the video service. Check your connection and retry.");
      err.code = "network";
      throw err;
    }
    if (!r.ok) {
      const err = new Error("The video service answered HTTP " + r.status + ".");
      err.status = r.status;
      throw err;
    }
    try { return await r.json(); }
    catch (e) { throw new Error("The video service sent an unreadable answer."); }
  }

  const SFW_CATS = ["All", "AI", "Tech", "Code", "Music", "Culture", "Pets", "Satisfying", "Dance", "Gaming", "Comedy"];
  const ADULT_CATS = ["All", "Amateur", "MILF", "Anal", "POV", "JOI", "Lesbian", "Blowjob", "Audio", "Adriana"];
  const ADULT_PREFIXES = /^(ph_|xnxx_|yp_|pornhub_)/;

  /* ================= state ================= */
  const S = {
    mode: "sfw",              // "sfw" | "adult" (always starts SFW)
    native: false,            // adult native MP4 player
    category: "All",
    source: "all",            // "all" | "Pornhub" | "XNXX"
    query: "",
    view: "home",             // "home" | "watch" | "library"
    feed: {
      token: 0, items: [], seen: [], seenIds: new Set(), renderedIds: new Set(),
      loading: false, exhausted: false, pages: 0,
    },
    watch: null,
    homeScroll: 0,
    favorites: lsJson(LS.favs, []).map((v) => normalizeVideo(v)).filter(Boolean),
    history: lsJson(LS.history, []).map((v) => normalizeVideo(v)).filter(Boolean),
    libraryTab: "favorites",
    ageOk: lsGet(LS.age, "0") === "1",
    party: {
      active: false, online: false, code: null, isHost: false, name: "",
      players: [], chat: [], ready: false, hostId: null,
      snapshot: null, hostSnapshot: null, ended: false,
    },
  };
  let pendingAdultAction = null;

  /* ================= video helpers ================= */
  function normalizeVideo(v) {
    if (!v || !v.id) return null;
    const id = String(v.id);
    let source = v.source || "";
    if (!source) {
      if (id.startsWith("ph_")) source = "Pornhub";
      else if (id.startsWith("xnxx_")) source = "XNXX";
      else if (id.startsWith("yp_")) source = "YouPorn";
      else source = "YouTube";
    }
    return {
      id,
      sourceId: String(v.sourceId || id.replace(/^(yt_|ph_|xnxx_|yp_|pornhub_)/, "")),
      title: String(v.title || "Untitled").slice(0, 300),
      source,
      embed: v.embed || "",
      thumb: v.thumb || "",
      duration: v.duration || "",
      views: v.views || "",
      uploader: v.uploader || "",
      quality: v.quality || "",
      rating: v.rating || "",
      category: v.category || "",
      contentType: v.contentType === "mp4" ? "mp4" : (v.contentType || "short"),
    };
  }

  function isAdultVideo(v) {
    if (!v) return false;
    return ADULT_PREFIXES.test(v.id) || /^(Pornhub|XNXX|YouPorn|RedTube|xHamster)$/i.test(v.source || "");
  }

  function youtubeId(v) {
    if (!v) return "";
    if (v.source === "YouTube" || String(v.id).startsWith("yt_")) return v.sourceId || String(v.id).replace(/^yt_/, "");
    const m = String(v.embed || "").match(/(?:youtube\.com\/(?:embed|watch)\?v=|youtu\.be\/)([A-Za-z0-9_-]{6,})/);
    return m ? m[1] : "";
  }

  function embedFor(v) {
    if (v.embed) return v.embed;
    const id = v.sourceId || v.id;
    if (v.source === "Pornhub") return "https://www.pornhub.com/embed/" + id;
    if (v.source === "XNXX") return "https://www.xnxx.com/embedframe/" + id;
    if (v.source === "YouPorn") return "https://www.youporn.com/embed/" + id;
    return "https://www.youtube.com/embed/" + youtubeId(v) + "?autoplay=1&muted=1&rel=0";
  }

  function sourceUrl(v) {
    if (!v) return "";
    if (v.source === "YouTube") {
      const yt = youtubeId(v);
      return yt ? "https://www.youtube.com/watch?v=" + encodeURIComponent(yt) : "";
    }
    if (v.source === "Pornhub") return v.sourceId ? "https://www.pornhub.com/view_video.php?viewkey=" + encodeURIComponent(v.sourceId) : "";
    if (v.source === "XNXX") return v.sourceId ? "https://www.xnxx.com/video-" + encodeURIComponent(v.sourceId) : "";
    if (v.source === "YouPorn") return v.sourceId ? "https://www.youporn.com/watch/" + encodeURIComponent(v.sourceId) : "";
    return "";
  }

  function thumbUrl(v) {
    if (!v || !v.thumb) return "";
    let host = "";
    try { host = new URL(v.thumb).hostname; } catch (e) {}
    if (/(^|\.)phncdn\.com$/.test(host) || /(^|\.)xnxx-cdn\.com$/.test(host)) {
      return API + "/thumb?u=" + encodeURIComponent(v.thumb);
    }
    return v.thumb;
  }

  function sourceClass(src) {
    return src === "YouTube" ? "YouTube" : src === "Pornhub" ? "Pornhub" : src === "XNXX" ? "XNXX" : "Other";
  }

  function metaParts(v) {
    const parts = [];
    if (v.uploader) parts.push(v.uploader);
    if (v.views) parts.push(v.views);
    if (v.rating) parts.push(v.rating);
    if (v.duration) parts.push(v.duration);
    return parts;
  }

  function rangeText(v) {
    const parts = [];
    if (v.source) parts.push(v.source);
    if (v.quality) parts.push(v.quality);
    if (v.contentType === "mp4") parts.push("Native");
    return parts;
  }

  /* ================= cards ================= */
  function fallbackThumb(v) {
    const d = el("div", "fallback");
    d.textContent = (v.source || "VIDEO").toUpperCase().slice(0, 10);
    return d;
  }

  function cardFor(v, opts) {
    opts = opts || {};
    const card = el("article", "card");
    card.dataset.vid = v.id;

    const thumbBtn = el("button", "thumb");
    thumbBtn.type = "button";
    thumbBtn.setAttribute("aria-label", "Play " + v.title);
    thumbBtn.addEventListener("click", () => openWatch(v));

    const tu = thumbUrl(v);
    if (tu) {
      const img = document.createElement("img");
      img.alt = "";
      img.loading = "lazy";
      img.decoding = "async";
      img.dataset.loaded = "0";
      img.addEventListener("load", () => { img.dataset.loaded = "1"; });
      img.addEventListener("error", () => { img.remove(); thumbBtn.appendChild(fallbackThumb(v)); });
      img.src = tu;
      thumbBtn.appendChild(img);
    } else {
      thumbBtn.appendChild(fallbackThumb(v));
    }

    thumbBtn.appendChild(el("span", "badge src " + sourceClass(v.source), (v.source || "Video").toUpperCase().slice(0, 9)));
    if (v.quality) thumbBtn.appendChild(el("span", "badge qual", v.quality));
    if (v.duration) thumbBtn.appendChild(el("span", "badge dur", v.duration));
    const play = el("span", "play");
    play.appendChild(el("i", null, "▶"));
    thumbBtn.appendChild(play);
    card.appendChild(thumbBtn);

    const fav = el("button", "fav");
    fav.type = "button";
    fav.dataset.favId = v.id;
    fav.setAttribute("aria-pressed", String(isFav(v.id)));
    fav.setAttribute("aria-label", isFav(v.id) ? "Remove from favorites" : "Add to favorites");
    fav.textContent = isFav(v.id) ? "♥" : "♡";
    fav.addEventListener("click", (e) => { e.stopPropagation(); toggleFavorite(v); });
    card.appendChild(fav);

    const meta = el("div", "meta");
    const h3 = el("h3");
    const titleBtn = el("button", null, v.title);
    titleBtn.type = "button";
    titleBtn.addEventListener("click", () => openWatch(v));
    h3.appendChild(titleBtn);
    meta.appendChild(h3);

    const sub = el("div", "sub");
    const parts = metaParts(v);
    if (parts.length) {
      parts.forEach((part, i) => {
        if (i) sub.appendChild(el("span", "dot", "·"));
        sub.appendChild(el("span", v.uploader && i === 0 ? "up" : null, part));
      });
    } else {
      sub.appendChild(el("span", null, v.source || "Video"));
    }
    meta.appendChild(sub);
    card.appendChild(meta);

    if (opts.compact) card.classList.add("compact");
    return card;
  }

  function appendCards(list, container) {
    const frag = document.createDocumentFragment();
    list.forEach((v) => { const c = cardFor(v); if (c) frag.appendChild(c); });
    container.appendChild(frag);
  }

  /* ================= favorites + history ================= */
  function isFav(id) { return S.favorites.some((v) => v.id === id); }

  function persistFavs() { lsSet(LS.favs, JSON.stringify(S.favorites)); }
  function persistHistory() { lsSet(LS.history, JSON.stringify(S.history)); }

  function updateFavButtons() {
    $$("[data-fav-id]").forEach((b) => {
      const on = isFav(b.dataset.favId);
      b.setAttribute("aria-pressed", String(on));
      b.setAttribute("aria-label", on ? "Remove from favorites" : "Add to favorites");
      b.textContent = on ? "♥" : "♡";
    });
    const fav = $("favBtn");
    if (fav) {
      const on = S.watch && isFav(S.watch.id);
      fav.setAttribute("aria-pressed", String(Boolean(on)));
      const span = fav.querySelector("span");
      if (span) span.textContent = on ? "Favorited" : "Favorite";
    }
    updateFavBadge();
  }

  function updateFavBadge() {
    const badge = $("favCountBadge");
    if (!badge) return;
    const n = S.favorites.length;
    badge.hidden = n === 0;
    badge.textContent = n > 99 ? "99+" : String(n);
  }

  function toggleFavorite(v) {
    v = normalizeVideo(v);
    if (!v) return;
    const idx = S.favorites.findIndex((x) => x.id === v.id);
    if (idx >= 0) { S.favorites.splice(idx, 1); toast("Removed from favorites"); }
    else { S.favorites.unshift(v); toast("Added to favorites"); }
    persistFavs();
    updateFavButtons();
    if (S.view === "library") renderLibrary();
  }

  function addHistory(v) {
    v = normalizeVideo(v);
    if (!v) return;
    S.history = S.history.filter((x) => x.id !== v.id);
    S.history.unshift(v);
    if (S.history.length > 200) S.history.length = 200;
    persistHistory();
    if (S.view === "library") renderLibrary();
  }

  /* ================= feed ================= */
  function feedVisible() {
    return S.source === "all" ? S.feed.items : S.feed.items.filter((v) => v.source === S.source);
  }

  function updateHomeHead() {
    const f = S.feed;
    let title = S.mode === "sfw" ? "Discover" : "After dark";
    let sub = "";
    if (S.query) { title = "“" + S.query + "”"; sub = f.items.length + (f.exhausted ? "" : "+") + " results"; }
    else if (S.category !== "All") { title = S.category; sub = S.mode === "sfw" ? "YouTube" : "Adult tube engines"; }
    else sub = S.mode === "sfw" ? "Fresh finds from YouTube" : "Pornhub + XNXX · 18+";
    if (S.mode === "adult" && S.source !== "all") sub += " · " + S.source + " only";
    if (S.mode === "adult" && S.native) sub += " · native player";
    $("homeTitle").textContent = title;
    $("homeSub").textContent = sub;
    if (S.view === "home") document.title = title + " · Loop";
  }

  function chip(label, pressed, adult, onClick) {
    const b = el("button", "chip" + (adult ? " adult" : ""), label);
    b.type = "button";
    b.setAttribute("aria-pressed", String(Boolean(pressed)));
    b.addEventListener("click", onClick);
    return b;
  }

  function renderChips() {
    const wrap = $("chips");
    clear(wrap);
    if (S.query) {
      const qc = chip("Search: " + S.query + "  ×", true, S.mode === "adult", clearSearch);
      qc.title = "Clear search";
      wrap.appendChild(qc);
    }
    const cats = S.mode === "sfw" ? SFW_CATS : ADULT_CATS;
    cats.forEach((c) => {
      wrap.appendChild(chip(c, !S.query && S.category === c, S.mode === "adult", () => setCategory(c)));
    });
  }

  function renderSources() {
    const wrap = $("sourceFilter");
    clear(wrap);
    wrap.hidden = S.mode !== "adult";
    if (S.mode !== "adult") return;
    const opts = [
      { key: "all", label: "All sources", color: "" },
      { key: "Pornhub", label: "Pornhub", color: "var(--ph)" },
      { key: "XNXX", label: "XNXX", color: "var(--xn)" },
    ];
    opts.forEach((o) => {
      const b = el("button", "chip adult");
      b.type = "button";
      b.setAttribute("aria-pressed", String(S.source === o.key));
      if (o.color) {
        const dot = el("span", "dot");
        dot.style.background = o.color;
        b.appendChild(dot);
      }
      b.appendChild(document.createTextNode(o.label));
      b.addEventListener("click", () => {
        if (S.source === o.key) return;
        S.source = o.key;
        renderSources();
        rerenderGrid();
        updateHomeHead();
      });
      wrap.appendChild(b);
    });
    const native = chip("Native player", S.native, true, () => {
      S.native = !S.native;
      renderSources();
      resetFeed();
    });
    native.title = "Play direct MP4 when the source exposes one (Controls mode)";
    wrap.appendChild(native);
  }

  function updateModeButtons() {
    $$("#modeSwitch [data-mode]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === S.mode)));
  }

  function setCategory(cat) {
    S.category = cat;
    if (S.query) { S.query = ""; $("q").value = ""; toggleSearchClear(); }
    renderChips();
    updateHomeHead();
    resetFeed();
  }

  function clearSearch() {
    S.query = "";
    $("q").value = "";
    toggleSearchClear();
    renderChips();
    updateHomeHead();
    resetFeed();
  }

  function requestMode(mode) {
    if (mode === S.mode) return;
    if (mode === "adult") requireAdult(() => applyMode("adult"));
    else applyMode("sfw");
  }

  function applyMode(mode) {
    S.mode = mode;
    S.category = "All";
    S.source = "all";
    if (mode === "sfw") S.native = false;
    S.query = "";
    $("q").value = "";
    toggleSearchClear();
    updateModeButtons();
    renderChips();
    renderSources();
    updateHomeHead();
    resetFeed();
    announce(mode === "sfw" ? "Discover mode" : "After dark mode, adult sources");
  }

  async function fetchBatch() {
    const seen = S.feed.seen.slice(-400);
    if (S.mode === "sfw") {
      const body = { type: "short", quality: "high", seen };
      if (S.query) body.query = S.query;
      else if (S.category !== "All") body.category = S.category;
      const d = await apiJson("/explore", { method: "POST", body });
      return d.videos || [];
    }
    const body = {
      category: S.query ? "Search" : S.category,
      query: S.query || (S.category === "All" ? "amateur" : S.category),
      type: S.native ? "mp4" : "short",
      quality: S.native ? "highest" : "high",
      seen,
    };
    const d = await apiJson("/scrape", { method: "POST", body });
    return d.videos || [];
  }

  function showSkeletons() {
    const g = $("grid");
    if (g.children.length) return;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < 8; i++) {
      const s = el("div", "skel");
      s.dataset.skel = "1";
      s.appendChild(el("div", "th"));
      s.appendChild(el("div", "ln"));
      s.appendChild(el("div", "ln short"));
      frag.appendChild(s);
    }
    g.appendChild(frag);
  }
  function removeSkeletons() { $$("[data-skel]").forEach((n) => n.remove()); }

  function showBanner(msg) {
    $("bannerText").textContent = msg;
    $("banner").hidden = false;
  }
  function hideBanner() { $("banner").hidden = true; }

  function showEmpty(title, text) {
    $("empty").hidden = false;
    $("empty").querySelector("h2").textContent = title || "Nothing in the loop… yet";
    $("emptyText").textContent = text || "Try another search or category.";
  }
  function hideEmpty() { $("empty").hidden = true; }

  function showEndcap() {
    const cap = $("endcap");
    cap.hidden = false;
    $("endcapText").textContent = S.query
      ? "That's everything the loop could find for “" + S.query + "”."
      : "That's the end of this loop.";
    const actions = $("endcapActions");
    clear(actions);
    if (S.mode === "sfw") {
      const b = el("button", null, "Shuffle a category");
      b.type = "button";
      b.addEventListener("click", () => {
        const cats = SFW_CATS.slice(1);
        setCategory(cats[Math.floor(Math.random() * cats.length)]);
      });
      actions.appendChild(b);
    } else {
      const b = el("button", null, "Next category");
      b.type = "button";
      b.addEventListener("click", () => {
        const cats = ADULT_CATS;
        const i = Math.max(0, cats.indexOf(S.category));
        setCategory(cats[(i + 1) % cats.length]);
      });
      actions.appendChild(b);
      const n = el("button", null, S.native ? "Embedded player" : "Native player");
      n.type = "button";
      n.addEventListener("click", () => { S.native = !S.native; renderSources(); resetFeed(); });
      actions.appendChild(n);
    }
    const top = el("button", null, "Back to top");
    top.type = "button";
    top.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
    actions.appendChild(top);
  }
  function hideEndcap() { $("endcap").hidden = true; }

  function rerenderGrid() {
    const g = $("grid");
    clear(g);
    S.feed.renderedIds = new Set();
    appendToGrid(feedVisible());
    removeSkeletons();
  }

  function appendToGrid(list) {
    const frag = document.createDocumentFragment();
    list.forEach((v) => {
      if (S.feed.renderedIds.has(v.id)) return;
      S.feed.renderedIds.add(v.id);
      frag.appendChild(cardFor(v));
    });
    $("grid").appendChild(frag);
  }

  async function loadMore() {
    const f = S.feed;
    if (f.loading || f.exhausted) return;
    const token = f.token;
    f.loading = true;
    $("loadingRow").hidden = !f.items.length;
    hideEndcap();
    if (!f.items.length) showSkeletons();

    try {
      const batch = await fetchBatch();
      if (token !== f.token) return;
      f.pages += 1;
      let added = 0;
      for (const raw of batch) {
        const v = normalizeVideo(raw);
        if (!v) continue;
        f.seen.push(v.sourceId || v.id);
        if (f.seenIds.has(v.id)) continue;
        f.seenIds.add(v.id);
        f.items.push(v);
        added += 1;
      }
      removeSkeletons();
      appendToGrid(feedVisible());
      hideBanner();
      f.failedAt = 0;
      if (!added) f.exhausted = true;
      if (f.exhausted) {
        if (!feedVisible().length) {
          showEmpty(
            f.items.length ? "Nothing from this source yet" : "Nothing in the loop… yet",
            f.items.length ? "Videos loaded, but none from this source. Try All sources." : "Try another search or category. If the tube engines are down, Loop will say so instead of pretending."
          );
        }
        showEndcap();
      } else {
        hideEmpty();
      }
      updateHomeHead();
    } catch (e) {
      if (token !== f.token) return;
      removeSkeletons();
      const msg = e.message || "Something went wrong loading videos.";
      f.failedAt = Date.now();
      showBanner(msg);
      if (!f.items.length) showEmpty("Couldn't load videos", msg + " The rest of the app keeps working.");
    } finally {
      if (token === f.token) {
        f.loading = false;
        $("loadingRow").hidden = true;
        if (S.view === "watch") updateNavButtons();
        maybeAutoFill();
      }
    }
  }

  function maybeAutoFill() {
    if (S.view !== "home" || S.feed.exhausted || S.feed.loading) return;
    if (S.feed.failedAt && Date.now() - S.feed.failedAt < 8000) return;
    const r = $("sentinel").getBoundingClientRect();
    if (r.top < window.innerHeight + 800) setTimeout(loadMore, 60);
  }

  function resetFeed() {
    const f = S.feed;
    f.token += 1;
    f.items = [];
    f.seen = [];
    f.seenIds = new Set();
    f.renderedIds = new Set();
    f.loading = false;
    f.exhausted = false;
    f.pages = 0;
    clear($("grid"));
    hideEmpty();
    hideEndcap();
    hideBanner();
    $("loadingRow").hidden = true;
    loadMore();
  }

  function doSearch(q) {
    S.query = String(q || "").trim();
    S.category = "All";
    $("q").value = S.query;
    toggleSearchClear();
    renderChips();
    updateHomeHead();
    resetFeed();
    pushUrl({ q: S.query || null, id: null });
    if (S.view !== "home") showHome();
  }

  function toggleSearchClear() { $("searchClear").hidden = !$("q").value; }

  /* ================= watch + player ================= */
  let ytPlayer = null;
  let ytReady = false;
  let heartbeat = null;
  let currentVideoEl = null;
  let countdownTimer = null;

  function loadYT() {
    if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
    if (loadYT.promise) return loadYT.promise;
    loadYT.promise = new Promise((resolve, reject) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = function () {
        if (typeof prev === "function") prev();
        resolve(window.YT);
      };
      const s = document.createElement("script");
      s.src = "https://www.youtube.com/iframe_api";
      s.async = true;
      s.onerror = () => reject(new Error("YouTube player API failed to load"));
      document.head.appendChild(s);
    });
    return loadYT.promise;
  }

  function destroyPlayer() {
    if (heartbeat) { clearInterval(heartbeat); heartbeat = null; }
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
    if (ytPlayer && typeof ytPlayer.destroy === "function") {
      try { ytPlayer.destroy(); } catch (e) {}
    }
    ytPlayer = null;
    ytReady = false;
    currentVideoEl = null;
    const p = $("player");
    if (p) clear(p);
  }

  function mountPlayer(v, opts) {
    destroyPlayer();
    opts = opts || {};
    const party = Boolean(opts.party && S.party.active && S.party.online);
    if (party && youtubeId(v)) { mountYouTubeParty(v); return; }
    if (v.contentType === "mp4" && /^https?:\/\//.test(v.embed || "")) { mountNative(v, party); return; }
    mountIframe(v, party);
  }

  function mountIframe(v, party) {
    const p = $("player");
    const fr = document.createElement("iframe");
    let src = embedFor(v);
    if (v.source === "XNXX") src += (src.includes("?") ? "&" : "?") + "autostart=1";
    fr.src = src;
    fr.title = v.title;
    fr.allow = "autoplay; fullscreen; picture-in-picture; encrypted-media";
    fr.referrerPolicy = "strict-origin-when-cross-origin";
    p.appendChild(fr);
    if (party) addOverlayHost();
  }

  function mountNative(v, party) {
    const p = $("player");
    const vid = document.createElement("video");
    vid.src = v.embed;
    vid.controls = true;
    vid.autoplay = true;
    vid.playsInline = true;
    vid.preload = "metadata";
    vid.addEventListener("error", () => {
      clear(p);
      showPlayerFallback(v, "This direct video stream didn't load. The source may have expired.");
    });
    p.appendChild(vid);
    currentVideoEl = vid;

    if (party && S.party.isHost) {
      const send = (playing) => LoopParty.hostPlayback({ playing, pos: vid.currentTime || 0 });
      vid.addEventListener("play", () => send(true));
      vid.addEventListener("pause", () => send(false));
      vid.addEventListener("seeked", () => send(!vid.paused));
      heartbeat = setInterval(() => { if (!vid.paused) send(true); }, 3000);
    } else if (party) {
      applyNativeSnapshot(S.party.hostSnapshot);
    }
  }

  function mountYouTubeParty(v) {
    loadYT().then((YT) => {
      if (!S.watch || S.watch.id !== v.id) return;
      const holder = document.createElement("div");
      $("player").appendChild(holder);
      ytPlayer = new YT.Player(holder, {
        videoId: youtubeId(v),
        playerVars: { autoplay: 1, playsinline: 1, rel: 0, origin: location.origin },
        events: {
          onReady: function () {
            ytReady = true;
            if (S.party.isHost) LoopParty.hostVideo(S.watch, { playing: false, pos: 0, goAt: 0 });
            else if (S.party.hostSnapshot) applySnapshot(S.party.hostSnapshot);
            renderPartyControls();
          },
          onStateChange: function (e) {
            if (!S.party.isHost || !ytPlayer) return;
            const ps = YT.PlayerState;
            if (e.data === ps.PLAYING || e.data === ps.PAUSED) {
              LoopParty.hostPlayback({ playing: e.data === ps.PLAYING, pos: ytPlayer.getCurrentTime() });
            }
            if (S.party.active) updatePartyNow();
          },
        },
      });
      heartbeat = setInterval(() => {
        if (!S.party.isHost || !ytReady || !ytPlayer || !ytPlayer.getPlayerState) return;
        if (ytPlayer.getPlayerState() === 1) LoopParty.hostPlayback({ playing: true, pos: ytPlayer.getCurrentTime() });
      }, 3000);
    }).catch(() => {
      toast("Couldn't load the YouTube player API.");
      mountIframe(v, false);
    });
  }

  function addOverlayHost() {
    const p = $("player");
    if (!p.querySelector(".sync-overlay")) {
      const o = el("div", "sync-overlay");
      o.hidden = true;
      p.appendChild(o);
    }
  }

  function showSyncPill(text) {
    const p = $("player");
    if (!p) return;
    let pill = p.querySelector(".sync-pill");
    if (!pill) { pill = el("div", "sync-pill"); p.appendChild(pill); }
    pill.textContent = text;
    pill.hidden = false;
  }

  function startCountdown(goAt) {
    addOverlayHost();
    const overlay = $("player").querySelector(".sync-overlay");
    if (!overlay) return;
    if (countdownTimer) clearInterval(countdownTimer);
    const tick = () => {
      const left = Math.ceil((goAt - Date.now()) / 1000);
      if (left > 0) {
        overlay.hidden = false;
        overlay.textContent = String(left);
      } else {
        overlay.textContent = "Go ▶";
        setTimeout(() => { overlay.hidden = true; }, 1000);
        clearInterval(countdownTimer);
        countdownTimer = null;
      }
    };
    tick();
    countdownTimer = setInterval(tick, 250);
  }

  function applyNativeSnapshot(s) {
    if (!s || !currentVideoEl) return;
    const vid = currentVideoEl;
    const expected = Math.max(0, (Number(s.pos) || 0) + (s.playing ? (Date.now() - (s.at || Date.now())) / 1000 : 0));
    if (Math.abs(vid.currentTime - expected) > 2.5) vid.currentTime = expected;
    if (s.playing && vid.paused) vid.play().catch(() => showSyncPill("Press play to sync"));
    if (!s.playing && !vid.paused) vid.pause();
  }

  function applySnapshot(s) {
    if (!s || !s.video) return;
    const v = normalizeVideo(s.video);
    if (!v) return;
    if (isAdultVideo(v) && !S.ageOk) {
      setPartyStatus("The host picked adult content. Enable After dark to watch it.", true);
      return;
    }
    S.party.hostSnapshot = s;
    if (!S.watch || S.watch.id !== v.id) {
      openWatch(v, { remote: true, push: false, history: true });
      return;
    }
    if (ytReady && ytPlayer && s.playing !== undefined) {
      const expected = Math.max(0, (Number(s.pos) || 0) + (s.playing ? (Date.now() - (s.at || Date.now())) / 1000 : 0));
      const cur = ytPlayer.getCurrentTime ? ytPlayer.getCurrentTime() : 0;
      if (Math.abs(cur - expected) > 2.5) ytPlayer.seekTo(expected, true);
      try {
        if (s.playing && ytPlayer.getPlayerState() !== 1) ytPlayer.playVideo();
        if (!s.playing && ytPlayer.getPlayerState() === 1) ytPlayer.pauseVideo();
      } catch (e) {}
      showSyncPill(s.playing ? "Synced to host · playing" : "Synced to host · paused");
    } else if (currentVideoEl && s.playing !== undefined) {
      applyNativeSnapshot(s);
    } else if (s.goAt) {
      startCountdown(s.goAt);
    } else if (s.playing) {
      showSyncPill("Host is playing — press play in the video");
    }
    updatePartyNow(s);
  }

  function showPlayerFallback(v, msg) {
    const p = $("player");
    clear(p);
    const box = el("div", "player-fallback");
    box.appendChild(el("div", "big", "⚠"));
    box.appendChild(el("h2", null, "Couldn't play this one"));
    box.appendChild(el("p", null, msg || "The embed didn't load."));
    const link = el("a", null, "Open on " + (v.source || "source"));
    link.href = sourceUrl(v) || "#";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    box.appendChild(link);
    p.appendChild(box);
  }

  function renderWatchMeta(v) {
    const wrap = $("watchMeta");
    clear(wrap);
    const parts = rangeText(v).concat(metaParts(v));
    parts.forEach((part, i) => {
      if (i) wrap.appendChild(el("span", "dot", "·"));
      wrap.appendChild(el("span", null, part));
    });
  }

  function openWatch(video, opts) {
    opts = opts || {};
    const v = normalizeVideo(video);
    if (!v) return;
    if (isAdultVideo(v) && !S.ageOk) {
      requireAdult(() => openWatch(v, opts));
      return;
    }
    const wasWatch = S.view === "watch";
    if (!wasWatch) S.homeScroll = window.scrollY;
    S.watch = v;
    S.view = "watch";
    if (opts.history !== false) addHistory(v);
    $("homeView").hidden = true;
    $("libraryView").hidden = true;
    $("watchView").hidden = false;
    $("watchTitle").textContent = v.title;
    renderWatchMeta(v);
    updateFavButtons();
    const src = $("sourceLink");
    if (sourceUrl(v)) { src.href = sourceUrl(v); src.hidden = false; } else src.hidden = true;
    $("playerNote").textContent = isAdultVideo(v)
      ? "Embedded from " + (v.source || "the source") + ". If it doesn't play, open the source in a new tab."
      : "";
    mountPlayer(v, { party: S.party.active });
    renderRelated(v);
    updateNavButtons();
    document.title = v.title + " · Loop";
    if (opts.url !== false) {
      if (opts.push === false || opts.remote) replaceUrl({ id: v.id });
      else pushUrl({ id: v.id });
    }
    if (opts.scroll !== false) window.scrollTo({ top: 0 });
    announce("Now playing: " + v.title);
    if (S.party.active) {
      if (S.party.isHost && !opts.remote) LoopParty.hostVideo(v, { playing: false, pos: 0, goAt: 0 });
      updatePartyNow();
    }
  }

  function closeWatch(opts) {
    opts = opts || {};
    destroyWatchState();
    S.watch = null;
    $("watchView").hidden = true;
    if (S.view !== "library") S.view = "home";
    $("homeView").hidden = S.view !== "home";
    $("libraryView").hidden = S.view !== "library";
    if (opts.url !== false) replaceUrl({ id: null });
    document.title = "Loop";
    updateHomeHead();
    window.scrollTo({ top: S.homeScroll || 0 });
    updateNavButtons();
  }

  function destroyWatchState() {
    destroyPlayer();
    const p = $("player");
    if (p) clear(p);
  }

  function currentIndex() {
    if (!S.watch) return -1;
    return S.feed.items.findIndex((x) => x.id === S.watch.id);
  }

  function updateNavButtons() {
    const i = currentIndex();
    const prev = $("prevBtn"), next = $("nextBtn");
    if (!prev || !next) return;
    prev.disabled = i <= 0;
    next.disabled = i < 0 || (i >= S.feed.items.length - 1 && S.feed.exhausted);
  }

  async function stepWatch(dir) {
    if (!S.watch) return;
    let i = currentIndex();
    let list = S.feed.items;
    if (i < 0) {
      if (dir > 0 && list[0]) openWatch(list[0]);
      else toast("That was the first one");
      return;
    }
    let target = list[i + dir];
    if (!target && dir > 0 && !S.feed.exhausted) {
      $("loadingRow").hidden = false;
      await loadMore();
      list = S.feed.items;
      i = list.findIndex((x) => x.id === S.watch.id);
      target = list[i + 1];
    }
    if (target) openWatch(target);
    else toast(dir > 0 ? "No more videos in this loop" : "That was the first one");
  }

  function renderRelated(v) {
    const wrap = $("relatedGrid");
    clear(wrap);
    const seen = new Set([v.id]);
    const list = [];
    S.feed.items.forEach((x) => {
      if (seen.has(x.id) || list.length >= 12) return;
      if (!S.ageOk && isAdultVideo(x)) return;
      seen.add(x.id); list.push(x);
    });
    if (list.length < 6) {
      S.history.concat(S.favorites).forEach((x) => {
        if (seen.has(x.id) || list.length >= 12) return;
        if (!S.ageOk && isAdultVideo(x)) return;
        seen.add(x.id); list.push(x);
      });
    }
    if (!list.length) {
      wrap.appendChild(el("div", "player-note", "Nothing queued yet. Go back and pick something."));
      return;
    }
    appendCards(list, wrap);
  }

  /* ================= library ================= */
  function showHome() {
    if (S.view === "watch") { destroyWatchState(); S.watch = null; }
    S.view = "home";
    $("watchView").hidden = true;
    $("libraryView").hidden = true;
    $("homeView").hidden = false;
    replaceUrl({ id: null });
    updateHomeHead();
    window.scrollTo({ top: 0 });
  }

  function showLibrary() {
    if (S.view === "watch") { destroyWatchState(); S.watch = null; $("watchView").hidden = true; }
    S.view = "library";
    S.homeScroll = window.scrollY;
    $("homeView").hidden = true;
    $("libraryView").hidden = false;
    replaceUrl({ id: null });
    renderLibrary();
    document.title = "Library · Loop";
    window.scrollTo({ top: 0 });
  }

  function renderLibrary() {
    const fav = S.libraryTab === "favorites";
    $$(".lib-tabs [data-tab]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.tab === S.libraryTab)));
    const list = fav ? S.favorites : S.history;
    const g = $("libraryGrid");
    clear(g);
    appendCards(list, g);
    $("libraryEmpty").hidden = list.length > 0;
    $("libraryEmptyTitle").textContent = fav ? "No favorites yet" : "Nothing watched yet";
    $("libraryEmptyText").textContent = fav
      ? "Tap the heart on any video to keep it here. Everything is stored on this device only."
      : "Videos you open show up here, newest first. Stored on this device only.";
    $("libClear").hidden = fav || !S.history.length;
  }

  /* ================= routing ================= */
  function urlWith(changes) {
    const u = new URL(location.href);
    Object.keys(changes).forEach((k) => {
      const v = changes[k];
      if (v == null || v === "") u.searchParams.delete(k); else u.searchParams.set(k, v);
    });
    u.hash = "";
    return u;
  }
  function pushUrl(changes) { try { history.pushState(null, "", urlWith(changes)); } catch (e) {} }
  function replaceUrl(changes) { try { history.replaceState(null, "", urlWith(changes)); } catch (e) {} }

  function findKnown(id) {
    return S.feed.items.find((x) => x.id === id)
      || S.favorites.find((x) => x.id === id)
      || S.history.find((x) => x.id === id)
      || null;
  }

  function syntheticVideo(id) {
    let source = "YouTube", sourceId = id;
    if (id.startsWith("ph_") || id.startsWith("pornhub_")) { source = "Pornhub"; sourceId = id.split("_")[1]; }
    else if (id.startsWith("xnxx_")) { source = "XNXX"; sourceId = id.slice(5); }
    else if (id.startsWith("yp_")) { source = "YouPorn"; sourceId = id.slice(3); }
    else if (id.startsWith("yt_")) sourceId = id.slice(3);
    return normalizeVideo({ id, sourceId, source, title: id, embed: "", thumb: "", contentType: "short", category: S.category });
  }

  function restoreFromUrl() {
    const p = new URLSearchParams(location.search);
    const hashWatch = location.hash.match(/^#\/watch\/(.+)$/);
    const id = p.get("id") || (hashWatch ? decodeURIComponent(hashWatch[1]) : null);
    const q = p.get("q") || "";
    if (q) { S.query = q; $("q").value = q; toggleSearchClear(); renderChips(); }
    updateHomeHead();
    if (id) {
      const v = findKnown(id) || syntheticVideo(id);
      openWatch(v, { url: false, push: false });
      loadMore(); // fill "Up next" in the background
    } else {
      loadMore();
    }
    if (p.get("room")) autoJoinParty(p.get("room"));
  }

  window.addEventListener("popstate", () => {
    const p = new URLSearchParams(location.search);
    const id = p.get("id");
    if (id) {
      const v = findKnown(id) || syntheticVideo(id);
      openWatch(v, { url: false, history: false });
    } else if (S.view === "watch") {
      closeWatch({ url: false });
    }
  });

  /* ================= age gate ================= */
  function requireAdult(action) {
    if (S.ageOk) { action(); return; }
    pendingAdultAction = action;
    $("ageModal").hidden = false;
    setTimeout(() => $("ageYes").focus(), 30);
  }

  function updateAdultSetting() {
    const line = $("settingsAdultLine");
    if (line) line.textContent = S.ageOk
      ? "Adult access is enabled on this device. After dark always starts off when you reload."
      : "Adult access is off. After dark asks for confirmation before showing adult sources.";
    const forget = $("forgetAdult");
    if (forget) forget.hidden = !S.ageOk;
  }

  /* ================= watch together ================= */
  function party() { return S.party; }

  function setPartyStatus(text, warn) {
    const n = $("partyStatus");
    if (!n) return;
    n.textContent = text;
    n.classList.toggle("warn", Boolean(warn));
  }

  function addChat(msg) {
    const p = S.party;
    p.chat.push(Object.assign({ at: Date.now() }, msg));
    if (p.chat.length > 80) p.chat.splice(0, p.chat.length - 80);
    renderChat();
  }

  function renderChat() {
    const box = $("partyChat");
    if (!box) return;
    clear(box);
    S.party.chat.forEach((m) => {
      const d = el("div", "msg" + (m.system ? " sys" : "") + (m.mine ? " mine" : ""));
      if (m.system) d.textContent = m.text;
      else {
        const b = el("b", null, (m.name || "Guest") + ": ");
        d.appendChild(b);
        d.appendChild(document.createTextNode(m.text || ""));
      }
      box.appendChild(d);
    });
    box.scrollTop = box.scrollHeight;
    const body = $("partyBody");
    if (body) body.scrollTop = body.scrollHeight;
  }

  function renderPartyPlayers() {
    const ul = $("partyPlayers");
    const p = S.party;
    clear(ul);
    ul.hidden = !p.players.length;
    p.players.forEach((pl) => {
      const li = el("li", (pl.host ? "host " : "") + (pl.id === LoopParty.playerId() ? "me" : ""));
      if (pl.host) li.appendChild(el("span", "crown", "♛"));
      li.appendChild(document.createTextNode(pl.name + (pl.id === LoopParty.playerId() ? " (you)" : "")));
      const dot = el("span", "rdy" + (pl.ready ? "" : " no"));
      dot.title = pl.ready ? "Ready" : "Not ready";
      li.appendChild(dot);
      ul.appendChild(li);
    });
  }

  function renderPartyControls() {
    const p = S.party;
    const hostOnline = p.active && p.online && p.isHost && !p.ended;
    $("partyUseCurrent").hidden = !(hostOnline && S.watch);
    $("partyPlay").hidden = !(hostOnline && S.watch && (ytReady || currentVideoEl));
    $("partySync").hidden = !(hostOnline && S.watch);
    $("partyNext").hidden = !(hostOnline && S.watch);
    $("partyStart").hidden = !(hostOnline && S.watch && !ytReady && !currentVideoEl);
    $("partyReady").hidden = !(p.active && p.online && !p.isHost);
    $("partyReady").textContent = p.ready ? "Ready ✓" : "I'm ready";
    if (ytReady && ytPlayer && ytPlayer.getPlayerState) {
      $("partyPlay").textContent = ytPlayer.getPlayerState() === 1 ? "Pause" : "Play";
    } else if (currentVideoEl) {
      $("partyPlay").textContent = currentVideoEl.paused ? "Play" : "Pause";
    }
    $("partyControls").hidden = $("partyUseCurrent").hidden && $("partyPlay").hidden && $("partySync").hidden
      && $("partyNext").hidden && $("partyStart").hidden && $("partyReady").hidden;
  }

  function updatePartyNow(s) {
    const p = S.party;
    const snap = s || p.hostSnapshot;
    const v = p.isHost ? S.watch : (snap && snap.video ? normalizeVideo(snap.video) : S.watch);
    const box = $("partyNow");
    if (!v || (isAdultVideo(v) && !S.ageOk)) { box.hidden = true; return; }
    box.hidden = false;
    $("partyNowTitle").textContent = v.title;
    $("partyNowSub").textContent = [v.source, v.duration, p.isHost ? "you control playback" : "following the host"].filter(Boolean).join(" · ");
    const img = $("partyNowThumb");
    const tu = thumbUrl(v);
    if (tu) { img.src = tu; img.hidden = false; } else { img.removeAttribute("src"); img.hidden = true; }
  }

  function renderParty() {
    const p = S.party;
    if (!p.active) { $("partyDock").hidden = true; return; }
    $("partyDock").hidden = false;
    $("partyDot").className = "live-dot" + (p.online ? "" : " off");
    $("partyCode").hidden = !p.code;
    $("partyCode").textContent = p.code || "····";
    $("partyCopy").hidden = !p.online || !p.code;
    $("partyTitle").textContent = p.ended ? "Watch party ended" : (p.isHost ? "Watch together · host" : "Watch together");
    renderPartyPlayers();
    updatePartyNow();
    renderPartyControls();
  }

  function partyModalOpen() {
    if (S.party.active) { renderParty(); return; }
    $("partyName").value = lsGet(LS.name, "") || "";
    $("partyCodeInput").value = new URLSearchParams(location.search).get("room") || "";
    $("partyModal").hidden = false;
    setTimeout(() => $("partyName").focus(), 40);
  }

  async function startParty(opts) {
    opts = opts || {};
    if (typeof LoopParty === "undefined" || !LoopParty.open) {
      toast("Watch together isn't available on this page.");
      return;
    }
    const nameInput = $("partyName");
    const name = String(opts.name || (nameInput && nameInput.value) || lsGet(LS.name, "") || "Guest").trim().slice(0, 20) || "Guest";
    lsSet(LS.name, name);
    $("partyModal").hidden = true;
    S.party = {
      active: true, online: false, code: null, isHost: false, name,
      players: [], chat: [], ready: false, hostId: null,
      snapshot: null, hostSnapshot: null, ended: false,
    };
    $("partyDock").hidden = false;
    setPartyStatus("Connecting…", false);
    addChat({ system: true, text: opts.create ? "Creating a room…" : "Joining " + (opts.code || "room") + "…" });
    let mp = null;
    try {
      mp = await LoopParty.open({ create: Boolean(opts.create), code: opts.code || undefined, name });
    } catch (e) {
      setPartyStatus("Couldn't start the watch party.", true);
      addChat({ system: true, text: "Watch-party error: " + (e.message || e) });
      renderParty();
      return;
    }
    S.party.online = Boolean(mp.online);
    S.party.code = mp.code || null;
    S.party.isHost = Boolean(mp.isHost);
    if (!mp.online) {
      setPartyStatus("Solo mode — the watch-party server is unreachable. Watching still works.", true);
      addChat({ system: true, text: "Couldn't reach the watch-party server. You're watching solo; retry when you're online." });
    } else {
      setPartyStatus("Connected", false);
      addChat({ system: true, text: (mp.isHost ? "Room " + mp.code + " created. Share the link to invite friends." : "Joined room " + mp.code + ".") });
      if (mp.isHost && S.watch) {
        mountPlayer(S.watch, { party: true });
        LoopParty.hostVideo(S.watch, { playing: false, pos: 0, goAt: 0 });
      }
    }
    renderParty();
    if (S.party.online) LoopParty.setStatus("open");
  }

  function autoJoinParty(code) {
    if (!code || S.party.active) return;
    startParty({ create: false, code, name: lsGet(LS.name, "") || "Guest" });
  }

  function leaveParty() {
    if (typeof LoopParty !== "undefined" && LoopParty.leave) LoopParty.leave();
    S.party = {
      active: false, online: false, code: null, isHost: false, name: "",
      players: [], chat: [], ready: false, hostId: null,
      snapshot: null, hostSnapshot: null, ended: false,
    };
    $("partyDock").hidden = true;
    if (S.watch) mountPlayer(S.watch, { party: false });
    toast("Left the watch party");
  }

  function hostPlaybackNow() {
    if (!S.party.isHost) return;
    if (ytReady && ytPlayer && ytPlayer.getCurrentTime) {
      LoopParty.hostPlayback({ playing: ytPlayer.getPlayerState() === 1, pos: ytPlayer.getCurrentTime() });
    } else if (currentVideoEl) {
      LoopParty.hostPlayback({ playing: !currentVideoEl.paused, pos: currentVideoEl.currentTime });
    } else if (S.watch) {
      LoopParty.hostVideo(S.watch, { playing: false, pos: 0, goAt: 0 });
    }
  }

  /* ================= keyboard ================= */
  function isTyping(t) {
    if (!t) return false;
    const tag = t.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || t.isContentEditable;
  }

  function anyModalOpen() {
    return ["ageModal", "partyModal", "helpModal"].some((id) => !$(id).hidden);
  }

  function closeTopModal() {
    if (!$("ageModal").hidden) { $("ageModal").hidden = true; pendingAdultAction = null; return true; }
    if (!$("partyModal").hidden) { $("partyModal").hidden = true; return true; }
    if (!$("helpModal").hidden) { $("helpModal").hidden = true; return true; }
    return false;
  }

  document.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Escape") {
      if (closeTopModal()) return;
      if (S.view === "watch") closeWatch();
      return;
    }
    if (isTyping(e.target)) return;
    if (e.key === "/") { e.preventDefault(); $("q").focus(); return; }
    if (e.key === "?") { e.preventDefault(); $("helpModal").hidden = false; updateAdultSetting(); return; }
    if (e.key === "f" || e.key === "F") { if (S.watch) { e.preventDefault(); toggleFavorite(S.watch); } return; }
    if (e.key === "l" || e.key === "L") { e.preventDefault(); showLibrary(); return; }
    if (e.key === "h" || e.key === "H") { e.preventDefault(); showHome(); return; }
    if (S.view === "watch" && e.key === "ArrowRight") { e.preventDefault(); stepWatch(1); return; }
    if (S.view === "watch" && e.key === "ArrowLeft") { e.preventDefault(); stepWatch(-1); return; }
  });

  /* ================= events ================= */
  function bindEvents() {
    $("searchForm").addEventListener("submit", (e) => { e.preventDefault(); doSearch($("q").value); });
    $("q").addEventListener("input", toggleSearchClear);
    $("searchClear").addEventListener("click", () => { clearSearch(); $("q").focus(); });
    $("logoBtn").addEventListener("click", () => { showHome(); window.scrollTo({ top: 0, behavior: "smooth" }); });
    $("modeSwitch").addEventListener("click", (e) => {
      const b = e.target.closest("[data-mode]");
      if (b) requestMode(b.dataset.mode);
    });
    $("libraryBtn").addEventListener("click", showLibrary);
    $("libBack").addEventListener("click", showHome);
    $$(".lib-tabs [data-tab]").forEach((b) => b.addEventListener("click", () => { S.libraryTab = b.dataset.tab; renderLibrary(); }));
    $("libClear").addEventListener("click", () => {
      S.history = [];
      persistHistory();
      renderLibrary();
      toast("History cleared");
    });
    $("helpBtn").addEventListener("click", () => { $("helpModal").hidden = false; updateAdultSetting(); });
    $("footerHelp").addEventListener("click", () => { $("helpModal").hidden = false; updateAdultSetting(); });
    $("helpClose").addEventListener("click", () => { $("helpModal").hidden = true; });
    $("forgetAdult").addEventListener("click", () => {
      S.ageOk = false;
      lsSet(LS.age, null);
      updateAdultSetting();
      if (S.mode === "adult") applyMode("sfw");
      toast("Adult access turned off");
    });
    $("ageYes").addEventListener("click", () => {
      S.ageOk = true;
      lsSet(LS.age, "1");
      $("ageModal").hidden = true;
      updateAdultSetting();
      const action = pendingAdultAction;
      pendingAdultAction = null;
      if (action) action();
    });
    $("ageNo").addEventListener("click", () => {
      $("ageModal").hidden = true;
      pendingAdultAction = null;
      toast("Adult sources stay hidden");
    });
    $("bannerRetry").addEventListener("click", () => { hideBanner(); loadMore(); });
    $("bannerDismiss").addEventListener("click", hideBanner);
    $("emptyReset").addEventListener("click", () => { setCategory("All"); if (S.query) clearSearch(); });
    $("backBtn").addEventListener("click", () => closeWatch());
    $("prevBtn").addEventListener("click", () => stepWatch(-1));
    $("nextBtn").addEventListener("click", () => stepWatch(1));
    $("favBtn").addEventListener("click", () => { if (S.watch) toggleFavorite(S.watch); });
    $("shareBtn").addEventListener("click", async () => {
      const ok = await copyText(location.href);
      $("shareBtn").querySelector("span").textContent = ok ? "Copied ✓" : "Copy failed";
      setTimeout(() => { $("shareBtn").querySelector("span").textContent = "Copy link"; }, 1600);
      if (ok) toast("Link copied");
    });
    $("partyBtn").addEventListener("click", partyModalOpen);
    $("partyTopBtn") && $("partyTopBtn").addEventListener("click", partyModalOpen);
    $("partyModalClose").addEventListener("click", () => { $("partyModal").hidden = true; });
    $("partyCreate").addEventListener("click", () => startParty({ create: true }));
    $("partyJoinBtn").addEventListener("click", () => {
      const code = $("partyCodeInput").value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (!code) { $("partyCodeInput").focus(); return; }
      startParty({ create: false, code });
    });
    $("partyCodeInput").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); $("partyJoinBtn").click(); } });
    $("partyLeave").addEventListener("click", leaveParty);
    $("partyCopy").addEventListener("click", async () => {
      const ok = await copyText(LoopParty.inviteUrl());
      toast(ok ? "Invite link copied" : "Couldn't copy the link");
    });
    $("partyUseCurrent").addEventListener("click", () => { if (S.watch) { LoopParty.hostVideo(S.watch, { playing: false, pos: 0 }); hostPlaybackNow(); } });
    $("partyPlay").addEventListener("click", () => {
      if (ytReady && ytPlayer && ytPlayer.getPlayerState) {
        if (ytPlayer.getPlayerState() === 1) ytPlayer.pauseVideo(); else ytPlayer.playVideo();
      } else if (currentVideoEl) {
        if (currentVideoEl.paused) currentVideoEl.play().catch(() => {}); else currentVideoEl.pause();
      }
      setTimeout(renderPartyControls, 300);
    });
    $("partySync").addEventListener("click", hostPlaybackNow);
    $("partyNext").addEventListener("click", () => stepWatch(1));
    $("partyStart").addEventListener("click", () => {
      const goAt = Date.now() + 3200;
      LoopParty.hostStart(goAt);
      startCountdown(goAt);
    });
    $("partyReady").addEventListener("click", () => {
      S.party.ready = !S.party.ready;
      LoopParty.setReady(S.party.ready);
      $("partyReady").textContent = S.party.ready ? "Ready ✓" : "I'm ready";
    });
    $("partyChatForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const input = $("partyChatInput");
      const text = input.value.trim();
      if (!text) return;
      if (!S.party.online) { toast("Chat needs the watch-party server"); return; }
      LoopParty.sendChat(text);
      input.value = "";
    });
    window.addEventListener("offline", () => showBanner("You're offline. Loop will keep what's loaded and retry when you're back."));
    window.addEventListener("online", () => { hideBanner(); toast("Back online"); });

    const sentinel = $("sentinel");
    if ("IntersectionObserver" in window) {
      const obs = new IntersectionObserver((entries) => {
        if (entries.some((x) => x.isIntersecting) && S.view === "home" && !anyModalOpen()) loadMore();
      }, { rootMargin: "800px 0px" });
      obs.observe(sentinel);
    } else {
      window.addEventListener("scroll", debounce(() => {
        if (S.view !== "home") return;
        if (window.innerHeight + window.scrollY > document.body.offsetHeight - 900) loadMore();
      }, 200));
    }
  }

  function wireParty() {
    if (typeof LoopParty === "undefined") return;
    LoopParty.configure({
      onSession(s) {
        if (!S.party.active) return;
        S.party.online = Boolean(s.online);
        S.party.code = s.code || S.party.code;
        S.party.isHost = Boolean(s.isHost);
        renderParty();
      },
      onRoom(room) {
        if (!S.party.active || !room) return;
        const p = S.party;
        const prev = p.players || [];
        const prevIds = new Set(prev.map((x) => x.id));
        const prevHost = p.hostId;
        p.players = room.players || [];
        p.code = room.code || p.code;
        p.hostId = room.hostId;
        p.isHost = Boolean(LoopParty.isHost()) || room.hostId === LoopParty.playerId();
        const me = p.players.find((x) => x.id === LoopParty.playerId());
        p.ready = me ? Boolean(me.ready) : false;
        if (prev.length) {
          p.players.forEach((x) => { if (!prevIds.has(x.id)) addChat({ system: true, text: x.name + " joined." }); });
          const nowIds = new Set(p.players.map((x) => x.id));
          prev.forEach((x) => { if (!nowIds.has(x.id)) addChat({ system: true, text: x.name + " left." }); });
          if (prevHost && room.hostId && room.hostId !== prevHost) {
            const h = p.players.find((x) => x.id === room.hostId);
            addChat({ system: true, text: (h ? h.name : "Someone") + " is the host now." });
            if (room.hostId === LoopParty.playerId()) toast("You're the host now");
          }
        }
        renderParty();
      },
      onSync(snapshot) {
        if (!S.party.active) return;
        S.party.snapshot = snapshot;
        applySnapshot(snapshot);
      },
      onChat(m) {
        if (!S.party.active) return;
        addChat({ name: m.fromName || "Guest", text: m.text, mine: m.from === LoopParty.playerId() });
      },
      onStatus(s) {
        if (!S.party.active || !s) return;
        if (s.online === false) {
          S.party.online = false;
          const why = s.reason ? String(s.reason) : "";
          setPartyStatus(why ? "Solo mode: " + why : "Solo mode — the watch-party server is unreachable.", true);
        } else if (s.online === true) {
          S.party.online = true;
          setPartyStatus("Connected", false);
        }
        if (s.kind === "reconnecting") setPartyStatus("Connection lost. Reconnecting…", true);
        if (s.kind === "rejoining") setPartyStatus("Rejoining the room…", false);
        if (s.kind === "reconnected") { setPartyStatus("Reconnected", false); addChat({ system: true, text: "Reconnected." }); }
        if (s.kind === "lost") {
          S.party.ended = true;
          setPartyStatus(s.message || "The room has ended.", true);
          addChat({ system: true, text: s.message || "The room has ended." });
        }
        if (s.hostLeft) {
          const p = S.party;
          p.isHost = Boolean(s.newHostId && (LoopParty.isHost() || s.newHostId === LoopParty.playerId()));
          if (p.isHost) {
            setPartyStatus("You're the host now.", false);
            hostPlaybackNow();
          }
        }
        if (s.closed) {
          S.party.ended = true;
          setPartyStatus("The watch party ended.", true);
          addChat({ system: true, text: "The room closed." });
        }
        renderParty();
      },
    });
  }

  /* ================= boot ================= */
  function init() {
    bindEvents();
    wireParty();
    updateModeButtons();
    renderChips();
    renderSources();
    updateFavBadge();
    updateAdultSetting();
    restoreFromUrl();
  }

  init();
})();
