// Pulse Plus — progressive enhancement over the prebuilt Pulse bundle.
//
// Loaded AFTER the bundle as a deferred module. It never edits the bundle:
// it observes the rendered DOM (cards are <article> elements), injects a
// bookmark button per card, and adds its own UI under body, all styled with
// the .pulse-plus- prefix. Every entry point is wrapped so a missing
// selector can never throw or break the underlying app.
import {
  PRESETS,
  createSavedStore,
  normalizeItem,
  stableItemId,
  filterItems,
  rankSearch,
  moveFocusIndex,
  buildExportJSON,
  buildMarkdown,
  parseImportJSON,
  encodeShareHash,
  parseShareHash,
  stripAppPrefix,
  rewriteAssetPath,
} from "./core.js";

const KNOWN_DOMAINS = [
  "Creator", "Pop Culture", "Entertainment", "Film", "Food", "Style",
  "Gaming", "Tutorial", "Tech", "Tools", "Art", "Music", "Documentary",
  "Finance", "AI",
];

const CSS = `
body.pulse-plus-padded{padding-bottom:9.5rem}
.pulse-plus-card{position:relative}
.pulse-plus-card.pulse-plus-match{outline:2px solid rgb(245 166 35/.85);outline-offset:-2px}
.pulse-plus-card.pulse-plus-focused{outline:3px solid rgb(245 166 35);outline-offset:-3px;box-shadow:0 0 0 6px rgb(245 166 35/.15)}
.pulse-plus-hidden{display:none!important}
.pulse-plus-bookmark{position:absolute;top:.6rem;right:.6rem;z-index:5;display:inline-flex;align-items:center;gap:.25rem;
  padding:.35rem .6rem;border-radius:999px;border:1px solid rgb(255 255 255/.16);cursor:pointer;
  background:rgb(10 12 18/.82);color:#e8e6df;font:600 .72rem/1.2 system-ui,sans-serif;backdrop-filter:blur(6px)}
.pulse-plus-bookmark:hover{border-color:rgb(245 166 35/.8);color:#f5a623}
.pulse-plus-bookmark[aria-pressed="true"]{background:#f5a623;border-color:#f5a623;color:#12100a}
.pulse-plus-bookmark:focus-visible,.pulse-plus-btn:focus-visible,.pulse-plus-chip:focus-visible,
.pulse-plus-result:focus-visible,.pulse-plus-close:focus-visible,.pulse-plus-input:focus-visible{
  outline:2px solid #f5a623;outline-offset:2px}
.pulse-plus-deck{position:fixed;left:50%;transform:translateX(-50%);bottom:max(.75rem,env(safe-area-inset-bottom));
  z-index:90;width:min(760px,calc(100vw - 1rem));box-sizing:border-box;padding:.6rem .7rem;
  border:1px solid rgb(255 255 255/.1);border-radius:1rem;background:rgb(13 15 22/.94);color:#ece9e2;
  box-shadow:0 18px 50px rgb(0 0 0/.55);backdrop-filter:blur(14px);font-family:system-ui,sans-serif}
.pulse-plus-chips{display:flex;gap:.4rem;overflow-x:auto;padding-bottom:.45rem;scrollbar-width:none}
.pulse-plus-chips::-webkit-scrollbar{display:none}
.pulse-plus-chips[hidden]{display:none}
.pulse-plus-chip{flex:0 0 auto;padding:.4rem .7rem;border-radius:999px;cursor:pointer;
  border:1px solid rgb(255 255 255/.14);background:transparent;color:#b9b4a8;font:600 .78rem/1.2 system-ui,sans-serif}
.pulse-plus-chip:hover{color:#fff;border-color:rgb(245 166 35/.7)}
.pulse-plus-chip[aria-pressed="true"]{background:#f5a623;border-color:#f5a623;color:#12100a}
.pulse-plus-row{display:flex;flex-wrap:wrap;align-items:center;gap:.45rem}
.pulse-plus-btn{padding:.5rem .75rem;border-radius:.65rem;cursor:pointer;border:1px solid rgb(255 255 255/.14);
  background:rgb(255 255 255/.05);color:#ece9e2;font:600 .8rem/1.2 system-ui,sans-serif}
.pulse-plus-btn:hover{border-color:rgb(245 166 35/.8);color:#f5a623}
.pulse-plus-btn[aria-pressed="true"]{color:#f5a623;border-color:#f5a623}
.pulse-plus-status{margin-left:auto;font-size:.75rem;color:#9a958a;min-height:1em}
.pulse-plus-overlay{position:fixed;inset:0;z-index:120;display:flex;align-items:flex-start;justify-content:center;
  padding:12vh 1rem 1rem;background:rgb(0 0 0/.62);box-sizing:border-box}
.pulse-plus-overlay[hidden]{display:none}
.pulse-plus-sheet{width:min(640px,100%);max-height:78vh;overflow:auto;border-radius:1rem;box-sizing:border-box;
  border:1px solid rgb(255 255 255/.12);background:rgb(16 18 26/.98);color:#ece9e2;padding:1rem;
  box-shadow:0 24px 70px rgb(0 0 0/.6);font-family:system-ui,sans-serif}
.pulse-plus-input{width:100%;box-sizing:border-box;padding:.8rem .9rem;border-radius:.7rem;font-size:1rem;
  border:1px solid rgb(245 166 35/.55);background:#0b0d13;color:#fff}
.pulse-plus-results{display:grid;gap:.35rem;margin-top:.7rem}
.pulse-plus-result{display:block;width:100%;text-align:left;padding:.7rem .8rem;border-radius:.7rem;cursor:pointer;
  border:1px solid rgb(255 255 255/.09);background:rgb(255 255 255/.03);color:#ece9e2;font:inherit}
.pulse-plus-result:hover,.pulse-plus-result.pulse-plus-active{border-color:rgb(245 166 35/.8)}
.pulse-plus-result strong{display:block;font-size:.92rem;line-height:1.35}
.pulse-plus-result span{display:block;font-size:.78rem;color:#9a958a;margin-top:.2rem;
  overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.pulse-plus-drawer{position:fixed;top:0;right:0;z-index:120;height:100dvh;width:min(420px,100vw);box-sizing:border-box;
  border-left:1px solid rgb(255 255 255/.12);background:rgb(14 16 24/.98);color:#ece9e2;padding:1rem;overflow:auto;
  box-shadow:-18px 0 50px rgb(0 0 0/.5);font-family:system-ui,sans-serif}
.pulse-plus-drawer[hidden]{display:none}
.pulse-plus-drawer h2,.pulse-plus-sheet h2{margin:0 0 .8rem;font-size:1.15rem;font-family:system-ui,sans-serif}
.pulse-plus-drawer-head{display:flex;align-items:center;justify-content:space-between;gap:.6rem}
.pulse-plus-close{width:2.2rem;height:2.2rem;border-radius:999px;cursor:pointer;flex:0 0 auto;
  border:1px solid rgb(255 255 255/.16);background:transparent;color:#ece9e2;font-size:1rem}
.pulse-plus-actions{display:flex;flex-wrap:wrap;gap:.4rem;margin:.6rem 0}
.pulse-plus-share-url{width:100%;box-sizing:border-box;margin:.4rem 0;padding:.55rem .6rem;font-size:.72rem;
  border-radius:.55rem;border:1px solid rgb(255 255 255/.14);background:#0b0d13;color:#cfcabf}
.pulse-plus-list{list-style:none;margin:.6rem 0 0;padding:0;display:grid;gap:.5rem}
.pulse-plus-item{border:1px solid rgb(255 255 255/.09);border-radius:.8rem;padding:.7rem .8rem;background:rgb(255 255 255/.03)}
.pulse-plus-item strong{display:block;font-size:.88rem;line-height:1.4}
.pulse-plus-item .pulse-plus-meta{font-size:.72rem;color:#9a958a;margin:.25rem 0 .5rem}
.pulse-plus-item p{margin:0 0 .55rem;font-size:.8rem;color:#c8c3b8;line-height:1.45;
  display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.pulse-plus-item-actions{display:flex;gap:.4rem;flex-wrap:wrap}
.pulse-plus-note{font-size:.8rem;color:#9a958a;line-height:1.5}
.pulse-plus-msg{font-size:.8rem;color:#f5a623;min-height:1.2em}
.pulse-plus-kbd-table{width:100%;border-collapse:collapse;font-size:.88rem}
.pulse-plus-kbd-table td{padding:.45rem .3rem;border-bottom:1px solid rgb(255 255 255/.08);color:#c8c3b8}
.pulse-plus-kbd-table td:first-child{width:9rem;color:#ece9e2}
.pulse-plus-kbd-table kbd{padding:.12rem .45rem;border-radius:.35rem;background:#232635;
  border:1px solid rgb(255 255 255/.18);font:600 .8rem ui-monospace,monospace}
.pulse-plus-hint{font-size:.75rem;color:#9a958a;margin-top:.7rem}
@media (max-width:640px){
  .pulse-plus-overlay{align-items:flex-end;padding:0}
  .pulse-plus-sheet{width:100%;max-height:82dvh;border-radius:1.1rem 1.1rem 0 0}
  .pulse-plus-drawer{top:auto;bottom:0;left:0;right:0;width:100%;height:auto;max-height:82dvh;
    border-left:0;border-top:1px solid rgb(255 255 255/.12);border-radius:1.1rem 1.1rem 0 0}
  .pulse-plus-status{margin-left:0;width:100%}
}
@media (prefers-reduced-motion:reduce){
  .pulse-plus-bookmark,.pulse-plus-chip,.pulse-plus-btn{transition:none}
}
`;

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

function storageOrNull() {
  try {
    const s = window.localStorage;
    const probe = "pulse-plus-probe";
    s.setItem(probe, "1");
    s.removeItem(probe);
    return s;
  } catch {
    return null;
  }
}

function main() {
  // --- Route fix, stage 2 ---------------------------------------------------
  // Stage 1 (inline script in index.html) stripped the /apps/curaitor prefix
  // before the bundle booted so its BrowserRouter (path "/") matches.
  // The real URL is restored later (see scheduleRestore below): React only
  // creates its router history during its first render pass, which happens
  // after this module executes, so restoring synchronously here would make
  // the router capture the prefixed path again and render its 404 route.
  // replaceState without a popstate event leaves the router untouched.
  let origPath = null;
  let mount = "/";
  try {
    if (window.__pulseOrigPath) {
      origPath = String(window.__pulseOrigPath);
      mount = stripAppPrefix(origPath).mount || "/";
    } else {
      mount = stripAppPrefix(location.pathname).mount || "/";
    }
  } catch { /* fall through with "/" */ }

  function scheduleRestore() {
    if (!origPath) return;
    let tries = 0;
    let detectedAt = 0;
    const restore = () => {
      try {
        history.replaceState(null, "", origPath + location.search + location.hash);
      } catch { /* noop */ }
    };
    const timer = setInterval(() => {
      tries++;
      try {
        const root = document.getElementById("root");
        const text = root ? root.textContent || "" : "";
        const renderedApp =
          text.includes("Your taste engine") || // onboarding
          text.includes("picks curated") || // feed
          text.includes("Page not found"); // 404 (fallback path handles it)
        if (renderedApp && !detectedAt) detectedAt = Date.now();
        // Give React a grace period after first paint so its history has
        // definitely captured the stripped path before we restore the URL.
        if ((detectedAt && Date.now() - detectedAt > 150) || tries > 80) {
          clearInterval(timer);
          restore();
        }
      } catch {
        if (tries > 80) { clearInterval(timer); restore(); }
      }
    }, 25);
  }

  const store = createSavedStore(storageOrNull());
  let activePreset = "all";
  let query = "";
  let records = []; // [{el, item}]
  let focusedEl = null;
  let fixingRoute = false;

  // --- Styles ---------------------------------------------------------------
  const style = el("style", null, CSS);
  style.id = "pulse-plus-style";
  document.head.appendChild(style);

  // --- Deck (chips + buttons) ----------------------------------------------
  const deck = el("div", "pulse-plus-deck");
  deck.setAttribute("role", "region");
  deck.setAttribute("aria-label", "Pulse Plus controls");

  const chipsRow = el("div", "pulse-plus-chips");
  chipsRow.setAttribute("role", "group");
  chipsRow.setAttribute("aria-label", "Curated presets");
  const chipButtons = new Map();
  for (const preset of PRESETS) {
    const b = el("button", "pulse-plus-chip", preset.label);
    b.type = "button";
    b.dataset.preset = preset.id;
    b.setAttribute("aria-pressed", preset.id === "all" ? "true" : "false");
    b.addEventListener("click", () => setPreset(preset.id));
    chipButtons.set(preset.id, b);
    chipsRow.appendChild(b);
  }
  deck.appendChild(chipsRow);

  const row = el("div", "pulse-plus-row");
  const searchBtn = el("button", "pulse-plus-btn", "Search  ⌘K");
  searchBtn.type = "button";
  searchBtn.setAttribute("aria-haspopup", "dialog");
  const savedBtn = el("button", "pulse-plus-btn", "Saved (0)");
  savedBtn.type = "button";
  savedBtn.setAttribute("aria-haspopup", "dialog");
  const shareBtn = el("button", "pulse-plus-btn", "Share");
  shareBtn.type = "button";
  const helpBtn = el("button", "pulse-plus-btn", "Shortcuts  ?");
  helpBtn.type = "button";
  const statusEl = el("span", "pulse-plus-status");
  statusEl.setAttribute("aria-live", "polite");
  row.append(searchBtn, savedBtn, shareBtn, helpBtn, statusEl);
  deck.appendChild(row);
  document.body.appendChild(deck);
  document.body.classList.add("pulse-plus-padded");

  function setStatus(msg) {
    try { statusEl.textContent = msg || ""; } catch { /* noop */ }
    try { drawerMsg.textContent = msg || ""; } catch { /* noop */ }
  }

  // --- Command palette --------------------------------------------------------
  const paletteOverlay = el("div", "pulse-plus-overlay");
  paletteOverlay.hidden = true;
  const paletteSheet = el("div", "pulse-plus-sheet");
  paletteSheet.setAttribute("role", "dialog");
  paletteSheet.setAttribute("aria-modal", "true");
  paletteSheet.setAttribute("aria-label", "Search your feed");
  const paletteInput = el("input", "pulse-plus-input");
  paletteInput.type = "search";
  paletteInput.placeholder = "Search titles, topics, sources…";
  paletteInput.setAttribute("aria-label", "Search your feed");
  const resultsEl = el("div", "pulse-plus-results");
  const paletteHint = el("p", "pulse-plus-hint", "↑↓ to move · Enter to jump to a card · Esc to close");
  paletteSheet.append(paletteInput, resultsEl, paletteHint);
  paletteOverlay.appendChild(paletteSheet);
  document.body.appendChild(paletteOverlay);

  // --- Help overlay -----------------------------------------------------------
  const helpOverlay = el("div", "pulse-plus-overlay");
  helpOverlay.hidden = true;
  const helpSheet = el("div", "pulse-plus-sheet");
  helpSheet.setAttribute("role", "dialog");
  helpSheet.setAttribute("aria-modal", "true");
  helpSheet.setAttribute("aria-label", "Keyboard shortcuts");
  const helpRows = [
    ["/  or  ⌘K / Ctrl+K", "Open instant search"],
    ["Esc", "Close search, saved drawer, or this help"],
    ["?", "Show these shortcuts"],
    ["j", "Next card"],
    ["k", "Previous card"],
    ["s", "Save / unsave the focused card"],
    ["↑ ↓  +  Enter", "Choose a result in search (in the palette)"],
  ];
  const helpTitle = el("h2", null, "Keyboard shortcuts");
  const table = el("table", "pulse-plus-kbd-table");
  for (const [keys, desc] of helpRows) {
    const tr = el("tr");
    const tdK = el("td");
    const kbds = keys.split("+").map((k) => k.trim());
    kbds.forEach((k, i) => {
      if (i) tdK.appendChild(document.createTextNode(" + "));
      tdK.appendChild(el("kbd", null, k));
    });
    tr.append(tdK, el("td", null, desc));
    table.appendChild(tr);
  }
  const helpClose = el("button", "pulse-plus-btn", "Close");
  helpClose.type = "button";
  helpSheet.append(helpTitle, table, helpClose);
  helpOverlay.appendChild(helpSheet);
  document.body.appendChild(helpOverlay);

  // --- Saved drawer -----------------------------------------------------------
  const drawer = el("aside", "pulse-plus-drawer");
  drawer.hidden = true;
  drawer.setAttribute("role", "dialog");
  drawer.setAttribute("aria-label", "Saved items");

  const drawerHead = el("div", "pulse-plus-drawer-head");
  const drawerTitle = el("h2", null, "Saved items");
  const drawerClose = el("button", "pulse-plus-close", "✕");
  drawerClose.type = "button";
  drawerClose.setAttribute("aria-label", "Close saved items");
  drawerHead.append(drawerTitle, drawerClose);

  const actions = el("div", "pulse-plus-actions");
  const exportJsonBtn = el("button", "pulse-plus-btn", "Export JSON");
  const exportMdBtn = el("button", "pulse-plus-btn", "Export Markdown");
  const importLabel = el("label", "pulse-plus-btn", "Import JSON");
  const importInput = el("input");
  importInput.type = "file";
  importInput.accept = "application/json,.json";
  importInput.hidden = true;
  importInput.setAttribute("aria-label", "Import saved items from a JSON file");
  importLabel.appendChild(importInput);
  const copyShareBtn = el("button", "pulse-plus-btn", "Copy share link");
  const clearBtn = el("button", "pulse-plus-btn", "Clear all");
  clearBtn.type = "button";
  for (const b of [exportJsonBtn, exportMdBtn, copyShareBtn, clearBtn]) b.type = "button";
  actions.append(exportJsonBtn, exportMdBtn, importLabel, copyShareBtn, clearBtn);

  const shareUrlInput = el("input", "pulse-plus-share-url");
  shareUrlInput.type = "text";
  shareUrlInput.readOnly = true;
  shareUrlInput.setAttribute("aria-label", "Shareable link to this saved list");

  const drawerMsg = el("p", "pulse-plus-msg");
  drawerMsg.setAttribute("aria-live", "polite");
  const savedList = el("ul", "pulse-plus-list");
  const savedEmpty = el("p", "pulse-plus-note", "Nothing saved yet. Tap “Save” on any card, or press s on a focused card.");
  drawer.append(drawerHead, actions, shareUrlInput, drawerMsg, savedList, savedEmpty);
  document.body.appendChild(drawer);

  // --- State helpers ----------------------------------------------------------
  function currentItems() {
    return records.map((r) => r.item);
  }

  function setPreset(id) {
    activePreset = PRESETS.some((p) => p.id === id) ? id : "all";
    for (const [pid, btn] of chipButtons) {
      btn.setAttribute("aria-pressed", pid === activePreset ? "true" : "false");
    }
    applyFilters();
  }

  function matchedIds() {
    return new Set(filterItems(currentItems(), { query, preset: activePreset }).map((r) => r.item.id));
  }

  function applyFilters() {
    const ids = matchedIds();
    let visible = 0;
    for (const rec of records) {
      const show = ids.has(rec.item.id);
      rec.el.classList.toggle("pulse-plus-hidden", !show);
      if (show) visible++;
      const isMatch = query.trim() !== "" && show;
      rec.el.classList.toggle("pulse-plus-match", isMatch);
      if (!show && focusedEl === rec.el) {
        rec.el.classList.remove("pulse-plus-focused");
        focusedEl = null;
      }
    }
    chipsRow.hidden = records.length === 0;
    if (records.length) {
      statusEl.textContent = `${visible} of ${records.length} shown`;
    } else {
      statusEl.textContent = "";
    }
  }

  function updateSavedButtons() {
    for (const rec of records) {
      const btn = rec.el.querySelector(":scope > .pulse-plus-bookmark");
      if (!btn) continue;
      const saved = store.has(rec.item.id);
      btn.setAttribute("aria-pressed", saved ? "true" : "false");
      btn.textContent = saved ? "Saved" : "Save";
    }
  }

  function updateSavedCount() {
    savedBtn.textContent = `Saved (${store.size()})`;
    drawerTitle.textContent = `Saved items (${store.size()})`;
  }

  function toggleSaveFor(rec) {
    const nowSaved = store.toggle(rec.item);
    updateSavedButtons();
    updateSavedCount();
    renderSavedList();
    setStatus(nowSaved ? `Saved: ${rec.item.title}` : `Removed: ${rec.item.title}`);
    return nowSaved;
  }

  function focusCard(rec, { scroll = true } = {}) {
    if (!rec || !rec.el) return;
    for (const r of records) r.el.classList.remove("pulse-plus-focused");
    focusedEl = rec.el;
    rec.el.classList.add("pulse-plus-focused");
    try { rec.el.setAttribute("tabindex", "-1"); } catch { /* noop */ }
    try { rec.el.focus({ preventScroll: true }); } catch { /* noop */ }
    if (scroll) {
      try { rec.el.scrollIntoView({ block: "center", behavior: "smooth" }); }
      catch { try { rec.el.scrollIntoView(); } catch { /* noop */ } }
    }
  }

  function moveFocus(delta) {
    const visible = records.filter((r) => !r.el.classList.contains("pulse-plus-hidden"));
    if (!visible.length) return;
    let current = visible.findIndex((r) => r.el === focusedEl || r.el === document.activeElement);
    const next = moveFocusIndex(current, delta, visible.length);
    focusCard(visible[next]);
  }

  function focusedRecord() {
    return (
      records.find((r) => r.el === focusedEl) ||
      records.find((r) => r.el === document.activeElement) ||
      null
    );
  }

  // --- Card extraction / injection -------------------------------------------
  function extractItem(cardEl) {
    let textAll = "";
    try { textAll = (cardEl.innerText || cardEl.textContent || "").replace(/\s+/g, " ").trim(); }
    catch { textAll = ""; }
    const heading = cardEl.querySelector("h2, h3");
    let title = heading ? (heading.textContent || "").replace(/\s+/g, " ").trim() : "";
    let author = "";
    if (!title) {
      // Tweet / Instagram cards have no heading: author is the first <p>,
      // followed by handle and the post body (the longest <p>).
      const ps = [...cardEl.querySelectorAll("p")]
        .map((p) => (p.textContent || "").replace(/\s+/g, " ").trim())
        .filter(Boolean);
      author = ps[0] && ps[0].length < 60 ? ps[0] : "";
      const longest = [...ps].sort((a, b) => b.length - a.length)[0] || "";
      const authorAt = author ? textAll.indexOf(author) : -1;
      const fallbackBody = authorAt >= 0
        ? textAll.slice(authorAt + author.length).trim()
        : textAll;
      const body = longest && longest !== author ? longest : fallbackBody;
      title = author ? `${author} — ${body.slice(0, 80)}` : body.slice(0, 90);
    }
    let domain = "";
    for (const d of KNOWN_DOMAINS) {
      if (new RegExp(`(^|[^A-Za-z])${d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z]|$)`).test(textAll)) {
        domain = d;
        break;
      }
    }
    const id = cardEl.dataset.pulseId || stableItemId(title, "", textAll);
    return normalizeItem({ id, title, text: textAll, author, domain });
  }

  function ensureBookmark(cardEl, item) {
    let btn = cardEl.querySelector(":scope > .pulse-plus-bookmark");
    if (btn) return btn;
    btn = el("button", "pulse-plus-bookmark", "Save");
    btn.type = "button";
    btn.dataset.pulseId = item.id;
    btn.setAttribute("aria-label", `Save “${item.title}”`);
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      const rec = records.find((r) => r.el === cardEl);
      if (rec) toggleSaveFor(rec);
    });
    cardEl.classList.add("pulse-plus-card");
    cardEl.appendChild(btn);
    return btn;
  }

  function fixImages(scope) {
    try {
      const imgs = (scope || document).querySelectorAll("img");
      for (const img of imgs) {
        const src = img.getAttribute("src") || "";
        const fixed = rewriteAssetPath(src, mount);
        if (fixed !== src) img.setAttribute("src", fixed);
      }
    } catch { /* noop */ }
  }

  function findCardElements() {
    const root = document.getElementById("root") || document.body;
    let list = [...root.querySelectorAll("article")];
    list = list.filter((c) => !c.closest(".pulse-plus-sheet, .pulse-plus-drawer, [role='dialog']"));
    if (!list.length) {
      list = [...root.querySelectorAll(".glass-card")].filter(
        (c) => c.querySelector("h2") && !c.closest("[role='dialog']")
      );
    }
    return list;
  }

  function scan() {
    try {
      fixImages(document.getElementById("root") || document);
      const cardEls = findCardElements();
      const next = [];
      for (const cardEl of cardEls) {
        try {
          let rec = records.find((r) => r.el === cardEl);
          if (!rec) {
            const item = extractItem(cardEl);
            cardEl.dataset.pulseId = item.id;
            rec = { el: cardEl, item };
          }
          ensureBookmark(cardEl, rec.item);
          next.push(rec);
        } catch { /* skip a single bad card */ }
      }
      records = next;
      applyFilters();
      updateSavedButtons();
      check404AndFix();
    } catch { /* never throw into the host app */ }
  }

  let scanQueued = false;
  function scheduleScan() {
    if (scanQueued) return;
    scanQueued = true;
    const run = () => { scanQueued = false; scan(); };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else setTimeout(run, 0);
  }

  // --- Palette ---------------------------------------------------------------
  let paletteIndex = 0;
  let paletteTimer = null;

  function renderPaletteResults() {
    const q = paletteInput.value;
    const ranked = rankSearch(currentItems(), q).slice(0, 8);
    resultsEl.textContent = "";
    if (!records.length) {
      resultsEl.appendChild(el("p", "pulse-plus-note", "No cards in the feed yet — finish picking your interests first."));
      return;
    }
    if (!ranked.length) {
      resultsEl.appendChild(el("p", "pulse-plus-note", q ? `No matches for “${q}”.` : "No matches."));
      return;
    }
    paletteIndex = Math.min(paletteIndex, ranked.length - 1);
    ranked.forEach((r, i) => {
      const rec = records.find((x) => x.item.id === r.item.id);
      const b = el("button", "pulse-plus-result");
      b.type = "button";
      if (i === paletteIndex) b.classList.add("pulse-plus-active");
      const strong = el("strong", null, r.item.title);
      const meta = [r.item.domain, r.item.source, r.item.author].filter(Boolean).join(" · ");
      const span = el("span", null, meta ? `${meta} — ${r.item.text.slice(0, 140)}` : r.item.text.slice(0, 140));
      b.append(strong, span);
      b.addEventListener("click", () => {
        closePalette();
        if (rec) focusCard(rec);
      });
      resultsEl.appendChild(b);
    });
  }

  function openPalette() {
    paletteOverlay.hidden = false;
    drawer.hidden = true;
    helpOverlay.hidden = true;
    paletteInput.value = query;
    paletteIndex = 0;
    renderPaletteResults();
    try { paletteInput.focus(); paletteInput.select(); } catch { /* noop */ }
  }

  function closePalette() {
    if (paletteOverlay.hidden) return;
    paletteOverlay.hidden = true;
    const rec = focusedRecord();
    if (rec) focusCard(rec, { scroll: false });
    else { try { searchBtn.focus(); } catch { /* noop */ } }
  }

  paletteInput.addEventListener("input", () => {
    query = paletteInput.value;
    paletteIndex = 0;
    applyFilters();
    renderPaletteResults();
    if (paletteTimer) clearTimeout(paletteTimer);
    paletteTimer = setTimeout(() => {
      const first = records.find((r) => !r.el.classList.contains("pulse-plus-hidden"));
      if (first && query.trim()) {
        try { first.el.scrollIntoView({ block: "center", behavior: "smooth" }); } catch { /* noop */ }
      }
    }, 300);
  });

  paletteInput.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const btns = [...resultsEl.querySelectorAll(".pulse-plus-result")];
      if (!btns.length) return;
      paletteIndex = moveFocusIndex(paletteIndex, e.key === "ArrowDown" ? 1 : -1, btns.length);
      btns.forEach((b, i) => b.classList.toggle("pulse-plus-active", i === paletteIndex));
      try { btns[paletteIndex].scrollIntoView({ block: "nearest" }); } catch { /* noop */ }
    } else if (e.key === "Enter") {
      e.preventDefault();
      const btns = [...resultsEl.querySelectorAll(".pulse-plus-result")];
      const target = btns[paletteIndex] || btns[0];
      if (target) target.click();
    }
  });
  paletteOverlay.addEventListener("click", (e) => { if (e.target === paletteOverlay) closePalette(); });

  // --- Help ------------------------------------------------------------------
  function openHelp() {
    helpOverlay.hidden = false;
    drawer.hidden = true;
    paletteOverlay.hidden = true;
    try { helpClose.focus(); } catch { /* noop */ }
  }
  function closeHelp() {
    if (helpOverlay.hidden) return;
    helpOverlay.hidden = true;
    try { helpBtn.focus(); } catch { /* noop */ }
  }
  helpClose.addEventListener("click", closeHelp);
  helpOverlay.addEventListener("click", (e) => { if (e.target === helpOverlay) closeHelp(); });

  // --- Share ------------------------------------------------------------------
  function buildShareUrl() {
    const hash = encodeShareHash({ preset: activePreset, items: store.list() });
    const base = location.pathname + location.search;
    try { return new URL(base + hash, location.href).href; }
    catch { return base + hash; }
  }

  function refreshShareUrlInput() {
    shareUrlInput.value = buildShareUrl();
  }

  async function copyShareLink() {
    const url = buildShareUrl();
    try {
      history.replaceState(null, "", location.pathname + location.search + encodeShareHash({ preset: activePreset, items: store.list() }));
    } catch { /* noop */ }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(url);
        setStatus("Share link copied to clipboard.");
        refreshShareUrlInput();
        return;
      }
      throw new Error("clipboard unavailable");
    } catch {
      refreshShareUrlInput();
      try { shareUrlInput.select(); } catch { /* noop */ }
      setStatus("Share link is in the box above — copy it manually.");
    }
  }

  // --- Saved drawer -------------------------------------------------------------
  function renderSavedList() {
    updateSavedCount();
    savedList.textContent = "";
    const items = store.list();
    savedEmpty.hidden = items.length > 0;
    for (const item of items) {
      const li = el("li", "pulse-plus-item");
      li.appendChild(el("strong", null, item.title));
      const meta = [item.source, item.domain, item.author, item.savedAt ? `Saved ${item.savedAt.slice(0, 10)}` : ""]
        .filter(Boolean)
        .join(" · ");
      if (meta) li.appendChild(el("p", "pulse-plus-meta", meta));
      if (item.text && item.text !== item.title) li.appendChild(el("p", null, item.text));
      const actionsRow = el("div", "pulse-plus-item-actions");
      const showBtn = el("button", "pulse-plus-btn", "Show in feed");
      showBtn.type = "button";
      const removeBtn = el("button", "pulse-plus-btn", "Remove");
      removeBtn.type = "button";
      showBtn.addEventListener("click", () => {
        query = "";
        paletteInput.value = "";
        setPreset("all");
        drawer.hidden = true;
        scan();
        const rec = records.find((r) => r.item.id === item.id);
        if (rec) focusCard(rec);
        else setStatus("That item is not in the current feed.");
      });
      removeBtn.addEventListener("click", () => {
        store.remove(item.id);
        updateSavedButtons();
        updateSavedCount();
        renderSavedList();
        setStatus(`Removed: ${item.title}`);
      });
      actionsRow.append(showBtn, removeBtn);
      li.appendChild(actionsRow);
      savedList.appendChild(li);
    }
    refreshShareUrlInput();
  }

  function openDrawer() {
    drawer.hidden = false;
    paletteOverlay.hidden = true;
    helpOverlay.hidden = true;
    renderSavedList();
    try { drawerClose.focus(); } catch { /* noop */ }
  }
  function closeDrawer() {
    if (drawer.hidden) return;
    drawer.hidden = true;
    try { savedBtn.focus(); } catch { /* noop */ }
  }
  drawerClose.addEventListener("click", closeDrawer);

  function download(filename, content, type) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = el("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* noop */ } }, 500);
  }

  exportJsonBtn.addEventListener("click", () => {
    download("pulse-saved.json", buildExportJSON(store.list()), "application/json");
    setStatus(`Exported ${store.size()} saved item(s) as JSON.`);
  });
  exportMdBtn.addEventListener("click", () => {
    download("pulse-saved.md", buildMarkdown(store.list()), "text/markdown");
    setStatus(`Exported ${store.size()} saved item(s) as Markdown.`);
  });
  copyShareBtn.addEventListener("click", () => { void copyShareLink(); });
  shareBtn.addEventListener("click", () => { void copyShareLink(); });

  let clearArmed = false;
  let clearTimer = null;
  clearBtn.addEventListener("click", () => {
    if (!clearArmed) {
      clearArmed = true;
      clearBtn.textContent = "Confirm clear all?";
      clearTimer = setTimeout(() => { clearArmed = false; clearBtn.textContent = "Clear all"; }, 3000);
      return;
    }
    clearTimeout(clearTimer);
    clearArmed = false;
    clearBtn.textContent = "Clear all";
    store.clear();
    updateSavedButtons();
    updateSavedCount();
    renderSavedList();
    setStatus("Saved items cleared.");
  });

  importInput.addEventListener("change", async () => {
    const file = importInput.files && importInput.files[0];
    if (!file) return;
    try {
      const text = typeof file.text === "function"
        ? await file.text()
        : await new Promise((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(String(r.result || ""));
            r.onerror = () => reject(new Error("Could not read that file."));
            r.readAsText(file);
          });
      const items = parseImportJSON(text);
      const { added, skipped } = store.importItems(items);
      updateSavedButtons();
      updateSavedCount();
      renderSavedList();
      setStatus(`Imported ${added} item(s)${skipped ? `, skipped ${skipped} duplicate(s)` : ""}.`);
    } catch (err) {
      setStatus(err && err.message ? err.message : "Import failed.");
    } finally {
      importInput.value = "";
    }
  });

  // --- Hash restore --------------------------------------------------------------
  function applyShareHash() {
    const state = parseShareHash(location.hash);
    if (!state) return false;
    if (state.items.length) store.importItems(state.items);
    setPreset(state.preset);
    updateSavedButtons();
    updateSavedCount();
    renderSavedList();
    setStatus(state.items.length ? `Restored ${state.items.length} saved item(s) from link.` : "");
    return true;
  }

  // --- Keyboard --------------------------------------------------------------------
  function isTypingTarget(t) {
    if (!t) return false;
    const tag = (t.tagName || "").toUpperCase();
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || t.isContentEditable === true;
  }

  document.addEventListener("keydown", (e) => {
    try {
      if (e.key === "Escape") {
        if (!paletteOverlay.hidden) { closePalette(); return; }
        if (!helpOverlay.hidden) { closeHelp(); return; }
        if (!drawer.hidden) { closeDrawer(); return; }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === "k" || e.key === "K")) {
        e.preventDefault();
        if (paletteOverlay.hidden) openPalette(); else closePalette();
        return;
      }
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (isTypingTarget(e.target)) return;

      if (e.key === "/") {
        e.preventDefault();
        openPalette();
      } else if (e.key === "?") {
        e.preventDefault();
        openHelp();
      } else if (e.key === "j") {
        e.preventDefault();
        moveFocus(1);
      } else if (e.key === "k") {
        e.preventDefault();
        moveFocus(-1);
      } else if (e.key === "s") {
        const rec = focusedRecord();
        if (rec) { e.preventDefault(); toggleSaveFor(rec); }
      }
    } catch { /* never throw into the host app */ }
  });

  searchBtn.addEventListener("click", () => {
    if (paletteOverlay.hidden) openPalette(); else closePalette();
  });
  savedBtn.addEventListener("click", () => {
    if (drawer.hidden) openDrawer(); else closeDrawer();
  });
  helpBtn.addEventListener("click", () => {
    if (helpOverlay.hidden) openHelp(); else closeHelp();
  });

  // --- Route fix, stage 3 (fallback) ----------------------------------------------
  // If the bundle ever renders its 404 (e.g. after a popstate to the prefixed
  // path), strip the prefix, let the router re-match, then restore the URL.
  function check404AndFix() {
    try {
      const info = stripAppPrefix(location.pathname);
      if (!info.hasPrefix || fixingRoute) return;
      const root = document.getElementById("root");
      if (!root || !root.textContent.includes("Page not found")) return;
      fixingRoute = true;
      history.replaceState(null, "", info.stripped + location.search + location.hash);
      window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
      setTimeout(() => {
        try {
          history.replaceState(null, "", info.original + location.search + location.hash);
        } catch { /* noop */ }
        fixingRoute = false;
        scan();
      }, 60);
    } catch { fixingRoute = false; }
  }
  // Registered before React mounts (this module executes first), so on a
  // popstate our handler runs before the router's history listener: strip
  // the mount prefix synchronously and the router reads the stripped path
  // instead of flashing its 404 route. The real URL is restored after.
  window.addEventListener("popstate", () => {
    try {
      // The inline script in index.html strips the prefix before the
      // router's listener runs and leaves the real path here for us.
      if (window.__pulseRestoreTo) {
        const orig = String(window.__pulseRestoreTo);
        delete window.__pulseRestoreTo;
        fixingRoute = true;
        setTimeout(() => {
          try {
            history.replaceState(null, "", orig + location.search + location.hash);
          } catch { /* noop */ }
          fixingRoute = false;
          scan();
        }, 60);
        return;
      }
      const info = stripAppPrefix(location.pathname);
      if (info.hasPrefix && !fixingRoute) {
        fixingRoute = true;
        history.replaceState(null, "", info.stripped + location.search + location.hash);
        setTimeout(() => {
          try {
            history.replaceState(null, "", info.original + location.search + location.hash);
          } catch { /* noop */ }
          fixingRoute = false;
          scan();
        }, 60);
        return;
      }
    } catch { /* fall through */ }
    setTimeout(check404AndFix, 30);
  });

  // --- Boot --------------------------------------------------------------------------
  scheduleRestore();
  applyShareHash();
  scan();
  renderSavedList();
  updateSavedCount();

  const rootEl = document.getElementById("root") || document.body;
  const observer = new MutationObserver(() => scheduleScan());
  try { observer.observe(rootEl, { childList: true, subtree: true }); } catch { /* noop */ }
  window.addEventListener("load", scheduleScan);
  window.addEventListener("hashchange", () => {
    applyShareHash();
    scan();
  });

  // Small public handle (debugging / smoke tests); harmless if unused.
  window.__pulsePlus = {
    store,
    scan,
    getState: () => ({ preset: activePreset, query, cardCount: records.length, saved: store.size() }),
  };
}

try {
  main();
} catch {
  // Progressive enhancement must never take the host app down with it.
}
