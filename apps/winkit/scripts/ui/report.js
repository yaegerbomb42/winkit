// 80-report.js — live page wiring for sprint/80-reportserver.mjs.
// Copy-adapted from sprint/70-storereport.js (70 files untouched): same
// textContent-only rendering discipline, but data comes from GET /api/snapshot
// (loopback server) instead of an embedded JSON block. View logic is imported
// from ./70-report.mjs (ES module, served by the report server).
// Auto-refresh: 60s countdown, paused while the tab is hidden; the server-side
// cache is bypassed only on manual refresh (?fresh=1). On fetch failure the
// page shows an honest SERVER DATA UNAVAILABLE banner over the demo snapshot —
// it never presents demo data as live.
import { snapshotToViewModel, formatBytes, demoSnapshot } from "./reportview.mjs";

const REFRESH_SEC = 60;
let countdown = REFRESH_SEC;
let timer = null;

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}
const byId = (id) => document.getElementById(id);
const clear = (node) => { node.textContent = ""; };

const KIND_LABELS = {
  "state-home": "State home (live)", "home16": "16 snapshots", "arch25": "25 archives",
  "ws42": "42 workspace backups", "core46": "46 core backups", "wkenc": "Encrypted bundles (.wkenc)",
  "plain-backup": "Plain tar/dir backups", "unknown-dest": "Unknown dests",
};
const kindLabel = (k) => KIND_LABELS[k] || k;

function verdictText(vm) {
  if (vm.verdict === "FAIL") {
    if (vm.health && vm.health.verdict === "FAIL") return ["FAIL — health check failed", "See health findings below."];
    return ["FAIL — unencrypted credential-bearing stores present", vm.riskList.length + " store(s) carry credentials in plaintext. Encrypt or relocate them (see risk list)."];
  }
  if (vm.verdict === "WARN") {
    if (vm.totals.backupStores === 0) return ["WARN — NO-BACKUPS-EXIST", "No backup stores exist yet — only the live state home. Run a first 42/46 backup."];
    return ["PASS WITH WARNINGS", "Stores are healthy overall, with warnings below."];
  }
  return ["ALL CLEAR", "Backup stores present, no unencrypted credential-bearing stores."];
}

function render(vm) {
  const meta = byId("report-meta");
  if (meta) {
    clear(meta);
    meta.appendChild(document.createTextNode("Snapshot generated " + (vm.generatedAt || "unknown") + " · source format: " + vm.source + " · "));
    meta.appendChild(el("code", null, vm.totals.stores + " store(s) inventoried"));
  }
  const banner = byId("verdict-banner");
  const vt = verdictText(vm);
  if (banner) banner.setAttribute("data-verdict", vm.verdict);
  const vtEl = byId("verdict-title"); if (vtEl) vtEl.textContent = vt[0];
  const vdEl = byId("verdict-detail"); if (vdEl) vdEl.textContent = vt[1];

  const kpis = byId("kpis");
  if (kpis) {
    clear(kpis);
    const tiles = [
      ["Total backup bytes", formatBytes(vm.totals.backupBytes), vm.totals.backupBytes === null ? "unknown (not reported)" : String(vm.totals.backupBytes) + " B"],
      ["Backup stores", String(vm.totals.backupStores), vm.totals.stores + " incl. state home"],
      ["Manifests", String(vm.totals.manifests), "across all stores"],
      ["Credential-bearing", String(vm.totals.credentialBearingStores), vm.riskList.length ? "see risk list ↓" : vm.totals.credentialBearingStores ? "state home only (not in risk list)" : "none flagged"],
      ["State home", formatBytes(vm.totals.stateHomeBytes), "live system (not a backup)"],
    ];
    for (const t of tiles) {
      const tile = el("div", "tile");
      tile.appendChild(el("p", "label", t[0]));
      tile.appendChild(el("p", "value", t[1]));
      tile.appendChild(el("p", "hint", t[2]));
      kpis.appendChild(tile);
    }
  }

  const bar = byId("sizebar"), legend = byId("size-legend");
  if (bar && legend) {
    clear(bar); clear(legend);
    if (!vm.sizeShares.length || vm.totals.backupBytes === 0) {
      const seg = el("div", "seg seg-0", "");
      seg.style.width = "100%";
      bar.appendChild(seg);
      legend.appendChild(el("span", null, "No backup bytes recorded."));
    } else {
      vm.sizeShares.forEach((s, i) => {
        const seg = el("div", "seg seg-" + (i % 6), "");
        seg.style.width = s.pct + "%";
        seg.setAttribute("title", kindLabel(s.kind) + ": " + formatBytes(s.bytes) + " (" + s.pct + "%)");
        bar.appendChild(seg);
        const item = el("span", null);
        item.appendChild(el("span", "swatch seg-" + (i % 6), ""));
        item.appendChild(document.createTextNode(kindLabel(s.kind) + " — " + formatBytes(s.bytes) + " (" + s.pct + "%)"));
        legend.appendChild(item);
      });
    }
  }

  const ageWrap = byId("age-bars");
  if (ageWrap) {
    clear(ageWrap);
    const rows = [
      ["Fresh (≤7d)", vm.ageBuckets.fresh7d, "fresh"],
      ["Aging (7–30d)", vm.ageBuckets.week30d, "week"],
      ["Stale (>30d)", vm.ageBuckets.stale, "stale"],
      ["Unknown age", vm.ageBuckets.unknown, "unknown"],
    ];
    const max = Math.max(1, vm.ageBuckets.fresh7d, vm.ageBuckets.week30d, vm.ageBuckets.stale, vm.ageBuckets.unknown);
    for (const r of rows) {
      const row = el("div", "age-row");
      row.appendChild(el("span", null, r[0]));
      const track = el("div", "age-track");
      const fill = el("div", "age-fill " + r[2], "");
      fill.style.width = Math.round((r[1] / max) * 100) + "%";
      track.appendChild(fill);
      row.appendChild(track);
      row.appendChild(el("span", null, String(r[1])));
      ageWrap.appendChild(row);
    }
  }

  const wrap = byId("stores-table-wrap");
  if (wrap) {
    clear(wrap);
    if (!vm.stores.length) {
      wrap.appendChild(el("p", "clear", "No stores in this snapshot."));
    } else {
      const table = el("table");
      const head = el("thead");
      const hrow = el("tr");
      for (const h of ["Kind", "Path", "Bytes", "Manifests", "Blobs", "Age (newest)", "Encrypted", "Credential?"]) hrow.appendChild(el("th", null, h));
      head.appendChild(hrow);
      table.appendChild(head);
      const tbody = el("tbody");
      for (const s of vm.stores) {
        const tr = el("tr");
        if (s.credentialBearing) tr.setAttribute("data-cred", "true");
        tr.appendChild(el("td", null, kindLabel(s.kind)));
        const pathTd = el("td", null);
        pathTd.appendChild(el("code", null, s.path || "(no path)"));
        tr.appendChild(pathTd);
        tr.appendChild(el("td", null, s.bytes === null ? "unknown" : formatBytes(s.bytes)));
        tr.appendChild(el("td", null, s.manifests === null ? "—" : String(s.manifests)));
        tr.appendChild(el("td", null, s.blobs === null ? "—" : String(s.blobs)));
        tr.appendChild(el("td", null, s.ageDays === null ? "unknown" : s.ageDays + "d"));
        tr.appendChild(el("td", null, s.encrypted ? "yes (" + s.encryptionLabel + ")" : "no"));
        tr.appendChild(el("td", "cred", s.credentialBearing ? "YES" : "no"));
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      wrap.appendChild(table);
    }
  }

  const risk = byId("risk-section");
  if (risk) {
    clear(risk);
    if (!vm.riskList.length) {
      risk.appendChild(el("p", "clear", "No unencrypted credential-bearing stores. ✓"));
    } else {
      const box = el("div", "risk");
      box.appendChild(el("p", null, vm.riskList.length + " store(s) carry credentials in plaintext:"));
      const ul = el("ul");
      for (const r of vm.riskList) {
        const li = el("li", null);
        li.appendChild(el("strong", null, r.kind + " "));
        li.appendChild(el("code", null, r.path));
        if (r.evidence && r.evidence.length) li.appendChild(document.createTextNode(" — " + r.evidence.join("; ")));
        ul.appendChild(li);
      }
      box.appendChild(ul);
      risk.appendChild(box);
    }
  }
  return vm;
}

function setStatus(text) {
  const s = byId("status-line");
  if (s) s.textContent = text;
}
function setCountdown() {
  const c = byId("countdown");
  if (c) c.textContent = document.hidden ? "(auto-refresh paused — tab hidden)" : "(auto-refresh in " + countdown + "s)";
}

function renderFromObject(obj, label) {
  try {
    const vm = render(snapshotToViewModel(obj));
    setStatus("Loaded " + label + " (" + vm.source + ", " + vm.stores.length + " store(s)).");
    return vm;
  } catch (e) {
    setStatus("Could not render snapshot: " + e.message);
    return null;
  }
}

function showOfflineBanner(message) {
  const banner = byId("verdict-banner");
  if (banner) banner.setAttribute("data-verdict", "FAIL");
  const t = byId("verdict-title"); if (t) t.textContent = "SERVER DATA UNAVAILABLE";
  const d = byId("verdict-detail"); if (d) d.textContent = message + " — showing the demo snapshot below; it is NOT live data.";
}

async function fetchAndRender(manual) {
  setStatus(manual ? "Refreshing (cache bypassed)…" : "Refreshing…");
  try {
    const res = await fetch("/api/snapshot" + (manual ? "?fresh=1" : ""), { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    renderFromObject(data.snapshot, "server /api/snapshot" + (data.meta?.fresh ? " (fresh inventory)" : " (cached " + data.meta?.cacheAgeSec + "s)"));
    countdown = REFRESH_SEC;
    setCountdown();
  } catch (e) {
    renderFromObject(demoSnapshot(new Date().toISOString()), "offline demo fallback");
    showOfflineBanner("Could not fetch /api/snapshot: " + e.message);
    setStatus("Server data unavailable: " + e.message + " — demo shown, clearly labelled.");
  }
}

function startCountdown() {
  if (timer) clearInterval(timer);
  timer = setInterval(() => {
    if (document.hidden) { setCountdown(); return; }
    countdown--;
    if (countdown <= 0) { countdown = REFRESH_SEC; fetchAndRender(false); }
    setCountdown();
  }, 1000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && countdown <= 0) fetchAndRender(false);
    setCountdown();
  });
}

function loadFile(file, label) {
  file.text().then((text) => {
    try { renderFromObject(JSON.parse(text), label); }
    catch (e) { setStatus("Could not parse " + label + " as JSON: " + e.message); }
  });
}

function init() {
  fetchAndRender(false);
  startCountdown();
  setCountdown();

  const input = byId("file-input");
  if (input) input.addEventListener("change", () => { if (input.files && input.files[0]) loadFile(input.files[0], "file " + input.files[0].name); });
  const demoBtn = byId("demo-btn");
  if (demoBtn) demoBtn.addEventListener("click", () => renderFromObject(demoSnapshot(new Date().toISOString()), "demo snapshot"));
  const refreshBtn = byId("refresh-btn");
  if (refreshBtn) refreshBtn.addEventListener("click", () => fetchAndRender(true));

  const label = document.querySelector("label.btn");
  if (label) label.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); const i2 = byId("file-input"); if (i2) i2.click(); }
  });

  document.body.addEventListener("dragover", (ev) => { ev.preventDefault(); document.body.classList.add("dragging"); });
  document.body.addEventListener("dragleave", () => document.body.classList.remove("dragging"));
  document.body.addEventListener("drop", (ev) => {
    ev.preventDefault();
    document.body.classList.remove("dragging");
    const f = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
    if (f) loadFile(f, "dropped file " + f.name);
  });
}

init();
