// Pixel Forge — DOM/canvas wiring. All pure logic lives in the sibling modules.
import {
  addFrame, clampFps, clearFrame, cloneDoc, cloneFrame, createDoc, deleteFrame,
  diffFrames, duplicateFrame, getPixel, moveFrame, resizeDoc, setPixel,
} from "./doc.js";
import { bresenham, drawLine, eyedropper, floodFill, stampPixel } from "./tools.js";
import { History } from "./history.js";
import { decodeShare, encodeShare, exportJSON, importJSON } from "./codec.js";
import { compositeFrame, compositeSheet } from "./sheet.js";
import { getPalette, hexToRgba, normalizeHex, paletteIds, rgbaToHex } from "./palettes.js";

const $ = (id) => document.getElementById(id);
const els = {
  stage: $("stage"), status: $("statusLine"), toast: $("toast"),
  sizeSelect: $("sizeSelect"), zoomRange: $("zoomRange"), zoomVal: $("zoomVal"),
  gridToggle: $("gridToggle"), onionToggle: $("onionToggle"),
  gridBtn: $("gridBtn"), onionBtn: $("onionBtn"), mirrorBtn: $("mirrorBtn"), mirrorLabel: $("mirrorLabel"),
  undoBtn: $("undoBtn"), redoBtn: $("redoBtn"), newBtn: $("newBtn"), clearBtn: $("clearBtn"), fitBtn: $("fitBtn"),
  currentSwatch: $("currentSwatch"), currentHex: $("currentHex"), customColor: $("customColor"),
  transparentBtn: $("transparentBtn"), paletteSelect: $("paletteSelect"),
  swatches: $("swatches"), recentSwatches: $("recentSwatches"),
  fpsRange: $("fpsRange"), fpsVal: $("fpsVal"), playBtn: $("playBtn"), preview: $("preview"), previewInfo: $("previewInfo"),
  scaleSelect: $("scaleSelect"), framesRow: $("framesRow"),
  collabName: $("collabName"), collabInfo: $("collabInfo"), leaveCollabBtn: $("leaveCollabBtn"),
  shareInfo: $("shareInfo"),
};

const LS_DOC = "pixel-forge:doc";
const LS_PREFS = "pixel-forge:prefs";
const LS_EXPORTED = "pixel-forge:exported";

function lsGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } }

/* --------------------------------- state -------------------------------- */
let doc = createDoc(16, 16, { fps: 8, paletteId: "sweetie16" });
const history = new History(100);
let tool = "pencil";
let symmetry = "none";
let showGrid = true;
let onion = false;
let zoom = 24; // css px per cell on the stage canvas
let color = "#ef7d57"; // hex string, or null = transparent
let recentColors = [];
let playing = false;
let playTimer = null;
let previewIndex = 0;
let mp = null;
let lastPlayerCount = 0;
let autosaveTimer = null;
let savedPrefsTimer = null;

// Stroke state
let drawing = false;
let lastPos = null;
let strokeBefore = null; // clone of frame before stroke began
let lineStart = null;

const MIRROR_ORDER = ["none", "h", "v", "both"];
const MIRROR_LABELS = { none: "Mirror: off", h: "Mirror: ↔ H", v: "Mirror: ↕ V", both: "Mirror: ✛ both" };

/* ------------------------------- demo sprite ---------------------------- */
function fillRect(frame, w, h, x, y, rw, rh, hex) {
  for (let yy = y; yy < y + rh; yy++) for (let xx = x; xx < x + rw; xx++) setPixel(frame, w, h, xx, yy, hex);
}

function makeDemoDoc() {
  const d = createDoc(16, 16, { fps: 8, paletteId: "sweetie16" });
  const W = 16, H = 16;
  const outline = "#1a1c2c", green = "#38b764", light = "#a7f070", shade = "#257179";
  const f1 = d.frames[0];
  // frame 1: tall slime
  fillRect(f1, W, H, 3, 4, 10, 9, outline);
  fillRect(f1, W, H, 4, 5, 8, 7, green);
  fillRect(f1, W, H, 4, 10, 8, 2, shade);
  fillRect(f1, W, H, 5, 6, 2, 2, light);
  fillRect(f1, W, H, 5, 8, 2, 2, "#ffffff"); fillRect(f1, W, H, 5, 8, 1, 2, outline);
  fillRect(f1, W, H, 9, 8, 2, 2, "#ffffff"); fillRect(f1, W, H, 10, 8, 1, 2, outline);
  fillRect(f1, W, H, 4, 10, 1, 1, "#ef7d57"); fillRect(f1, W, H, 11, 10, 1, 1, "#ef7d57");
  // frame 2: squashed (bounce)
  const f2 = cloneFrame(f1); f2.fill(0);
  fillRect(f2, W, H, 2, 6, 12, 7, outline);
  fillRect(f2, W, H, 3, 7, 10, 5, green);
  fillRect(f2, W, H, 3, 11, 10, 1, shade);
  fillRect(f2, W, H, 4, 8, 2, 1, light);
  fillRect(f2, W, H, 4, 9, 2, 2, "#ffffff"); fillRect(f2, W, H, 4, 9, 1, 2, outline);
  fillRect(f2, W, H, 10, 9, 2, 2, "#ffffff"); fillRect(f2, W, H, 11, 9, 1, 2, outline);
  // frame 3: tall again, happy closed eyes
  const f3 = cloneFrame(f1);
  fillRect(f3, W, H, 5, 8, 2, 1, outline); fillRect(f3, W, H, 9, 8, 2, 1, outline);
  fillRect(f3, W, H, 7, 10, 2, 1, "#ef7d57");
  d.frames = [f1, f2, f3];
  d.currentFrame = 0;
  return d;
}

/* -------------------------------- rendering ----------------------------- */
function drawPixelsToCtx(ctx, frame, w, h, cell, originX = 0, originY = 0) {
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = getPixel(frame, w, h, x, y);
    if (!p || p[3] === 0) continue;
    ctx.fillStyle = `rgba(${p[0]},${p[1]},${p[2]},${p[3] / 255})`;
    ctx.fillRect(originX + x * cell, originY + y * cell, cell, cell);
  }
}

function drawStage() {
  const { width: w, height: h } = doc;
  const canvas = els.stage;
  const cw = w * zoom, ch = h * zoom;
  if (canvas.width !== cw) canvas.width = cw;
  if (canvas.height !== ch) canvas.height = ch;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = false;
  // checkerboard (transparency)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    ctx.fillStyle = (x + y) % 2 ? "#20243a" : "#2b3050";
    ctx.fillRect(x * zoom, y * zoom, zoom, zoom);
  }
  if (onion && doc.currentFrame > 0) {
    ctx.globalAlpha = 0.35;
    drawPixelsToCtx(ctx, doc.frames[doc.currentFrame - 1], w, h, zoom);
    ctx.globalAlpha = 1;
  }
  drawPixelsToCtx(ctx, doc.frames[doc.currentFrame], w, h, zoom);
  if (showGrid) {
    ctx.strokeStyle = "rgba(255,255,255,0.14)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= w; x++) { ctx.moveTo(x * zoom + 0.5, 0); ctx.lineTo(x * zoom + 0.5, ch); }
    for (let y = 0; y <= h; y++) { ctx.moveTo(0, y * zoom + 0.5); ctx.lineTo(cw, y * zoom + 0.5); }
    ctx.stroke();
  }
  canvas.style.width = cw + "px";
  canvas.style.height = ch + "px";
}

function drawThumb(canvas, frame) {
  const cell = Math.max(1, Math.floor(56 / Math.max(doc.width, doc.height)));
  canvas.width = doc.width * cell;
  canvas.height = doc.height * cell;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = "#07080f"; ctx.fillRect(0, 0, canvas.width, canvas.height);
  drawPixelsToCtx(ctx, frame, doc.width, doc.height, cell);
}

function drawPreview(frame) {
  const canvas = els.preview;
  const size = 96;
  const cell = Math.max(1, Math.floor(size / Math.max(doc.width, doc.height)));
  canvas.width = doc.width * cell;
  canvas.height = doc.height * cell;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = "#07080f"; ctx.fillRect(0, 0, canvas.width, canvas.height);
  drawPixelsToCtx(ctx, frame, doc.width, doc.height, cell);
  els.previewInfo.textContent = `Frame ${previewIndex + 1} of ${doc.frames.length} · ${doc.fps} fps`;
}

function renderFrames() {
  els.framesRow.textContent = "";
  doc.frames.forEach((frame, i) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "frame-thumb";
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", String(i === doc.currentFrame));
    btn.setAttribute("aria-current", String(i === doc.currentFrame));
    btn.setAttribute("aria-label", `Frame ${i + 1} of ${doc.frames.length}`);
    const c = document.createElement("canvas");
    drawThumb(c, frame);
    const label = document.createElement("span");
    label.className = "n";
    label.textContent = `#${i + 1}`;
    btn.append(c, label);
    btn.addEventListener("click", () => selectFrame(i));
    els.framesRow.appendChild(btn);
  });
}

function selectFrame(i) {
  if (i < 0 || i >= doc.frames.length) return;
  doc.currentFrame = i;
  previewIndex = i;
  drawStage(); renderFrames(); drawPreview(doc.frames[previewIndex]);
  setStatus(`Frame ${i + 1} of ${doc.frames.length}`);
  scheduleAutosave();
}

function updateUndoButtons() {
  els.undoBtn.disabled = !history.canUndo();
  els.redoBtn.disabled = !history.canRedo();
}

function syncSizeSelect() { els.sizeSelect.value = String(doc.width); }

function afterDocChange() {
  syncSizeSelect();
  previewIndex = Math.min(previewIndex, doc.frames.length - 1);
  drawStage();
  renderFrames();
  if (!playing) drawPreview(doc.frames[doc.currentFrame]);
  updateUndoButtons();
  scheduleAutosave();
  savePrefsSoon();
}

function pushHistory() {
  history.push(cloneDoc(doc));
  updateUndoButtons();
}

function setStatus(text) { els.status.textContent = text; }

let toastTimer = null;
function toast(text) {
  els.toast.textContent = text;
  els.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove("show"), 2800);
}

/* ------------------------------ persistence ----------------------------- */
function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    try { lsSet(LS_DOC, JSON.stringify({ ...exportJSON(doc), paletteId: doc.paletteId })); } catch { /* ignore */ }
  }, 250);
}

function loadLocalDoc() {
  const raw = lsGet(LS_DOC);
  if (!raw) return null;
  try { return importJSON(raw); } catch { return null; }
}

function savePrefsSoon() {
  clearTimeout(savedPrefsTimer);
  savedPrefsTimer = setTimeout(savePrefs, 300);
}

function savePrefs() {
  const prefs = {
    zoom, grid: showGrid, onion, paletteId: doc.paletteId,
    fps: doc.fps, mirror: symmetry, recentColors: recentColors.slice(0, 12),
  };
  lsSet(LS_PREFS, JSON.stringify(prefs));
  try {
    if (window.WonderID && typeof window.WonderID.saveSettings === "function") {
      Promise.resolve(window.WonderID.saveSettings(prefs)).catch(() => {});
    }
  } catch { /* offline-safe */ }
}

function applyPrefs(prefs) {
  if (!prefs || typeof prefs !== "object") return;
  if (Number.isFinite(prefs.zoom)) { zoom = Math.max(6, Math.min(44, prefs.zoom)); els.zoomRange.value = String(zoom); els.zoomVal.textContent = `${zoom}px`; }
  if (typeof prefs.grid === "boolean") { showGrid = prefs.grid; els.gridToggle.checked = showGrid; }
  if (typeof prefs.onion === "boolean") { onion = prefs.onion; els.onionToggle.checked = onion; }
  if (typeof prefs.paletteId === "string") { doc.paletteId = prefs.paletteId; }
  if (Number.isFinite(prefs.fps)) { doc.fps = clampFps(prefs.fps); els.fpsRange.value = String(doc.fps); els.fpsVal.textContent = String(doc.fps); }
  if (MIRROR_ORDER.includes(prefs.mirror)) symmetry = prefs.mirror;
  if (Array.isArray(prefs.recentColors)) {
    recentColors = prefs.recentColors.filter((c) => normalizeHex(c)).slice(0, 12);
  }
}

function localPrefs() {
  try { const raw = lsGet(LS_PREFS); return raw ? JSON.parse(raw) : null; } catch { return null; }
}

/* --------------------------------- tools -------------------------------- */
function currentFrame() { return doc.frames[doc.currentFrame]; }

function toolColor() {
  if (tool === "eraser") return null;
  return color; // may be null (transparent swatch)
}

function setTool(next) {
  tool = next;
  document.querySelectorAll("[data-tool]").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.tool === next));
  });
  els.stage.style.cursor = next === "eyedropper" ? "copy" : "crosshair";
  const names = { pencil: "Pencil", eraser: "Eraser", fill: "Fill bucket", line: "Line", eyedropper: "Eyedropper — click a pixel to pick its color" };
  setStatus(names[next] || next);
}

function cycleMirror() {
  const i = MIRROR_ORDER.indexOf(symmetry);
  symmetry = MIRROR_ORDER[(i + 1) % MIRROR_ORDER.length];
  syncMirrorUI();
  savePrefsSoon();
}

function syncMirrorUI() {
  els.mirrorLabel.textContent = MIRROR_LABELS[symmetry];
  els.mirrorBtn.setAttribute("aria-pressed", String(symmetry !== "none"));
}

function syncGridUI() {
  els.gridToggle.checked = showGrid;
  els.gridBtn.setAttribute("aria-pressed", String(showGrid));
}

function syncOnionUI() {
  els.onionToggle.checked = onion;
  els.onionBtn.setAttribute("aria-pressed", String(onion));
}

function setColor(hex, opts = {}) {
  color = hex == null ? null : normalizeHex(hex);
  els.currentSwatch.classList.toggle("transparent", color === null);
  els.currentSwatch.style.background = color || "";
  els.currentHex.textContent = color || "transparent";
  els.transparentBtn.setAttribute("aria-pressed", String(color === null));
  if (color && normalizeHex(els.customColor.value) !== color) els.customColor.value = color;
  document.querySelectorAll("#swatches .swatch, #recentSwatches .swatch").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.color === color));
  });
  if (color && opts.recent !== false) {
    recentColors = [color, ...recentColors.filter((c) => c !== color)].slice(0, 12);
    renderRecent();
    savePrefsSoon();
  }
}

function renderRecent() {
  els.recentSwatches.textContent = "";
  for (const hex of recentColors) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "swatch";
    b.dataset.color = hex;
    b.style.background = hex;
    b.setAttribute("aria-pressed", String(hex === color));
    b.setAttribute("aria-label", `Recent color ${hex}`);
    b.title = hex;
    b.addEventListener("click", () => setColor(hex));
    els.recentSwatches.appendChild(b);
  }
}

function renderPalette() {
  const sel = els.paletteSelect;
  if (!sel.options.length) {
    for (const id of paletteIds()) {
      const opt = document.createElement("option");
      opt.value = id;
      opt.textContent = getPalette(id).name;
      sel.appendChild(opt);
    }
  }
  sel.value = doc.paletteId in { pico8: 1, gameboy: 1, endesga32: 1, grayscale: 1, sweetie16: 1 } ? doc.paletteId : "pico8";
  const pal = getPalette(sel.value);
  doc.paletteId = pal.id;
  els.swatches.textContent = "";
  for (const hex of pal.colors) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "swatch";
    b.dataset.color = hex;
    b.style.background = hex;
    b.setAttribute("aria-pressed", String(hex === color));
    b.setAttribute("aria-label", `Color ${hex}`);
    b.title = hex;
    b.addEventListener("click", () => setColor(hex));
    els.swatches.appendChild(b);
  }
}

/* ------------------------------ pointer draw ---------------------------- */
function posFromEvent(e) {
  const rect = els.stage.getBoundingClientRect();
  const x = Math.floor(((e.clientX - rect.left) / rect.width) * doc.width);
  const y = Math.floor(((e.clientY - rect.top) / rect.height) * doc.height);
  return { x, y, inside: x >= 0 && y >= 0 && x < doc.width && y < doc.height };
}

function pickAt(x, y) {
  const rgba = eyedropper(currentFrame(), doc.width, doc.height, x, y);
  if (!rgba) { setStatus("Outside the canvas"); return; }
  if (rgba[3] === 0) { setColor(null); setStatus("Picked transparent"); }
  else { const hex = rgbaToHex(rgba); setColor(hex); setStatus(`Picked ${hex}`); }
}

function broadcastDiff(before, after, frameIndex) {
  if (!mp || !mp.online) return;
  try {
    for (const d of diffFrames(before, after, doc.width, doc.height)) {
      mp.send("px", { f: frameIndex, i: d.i, c: d.c });
    }
  } catch { /* collab is best-effort */ }
}

function finishStroke() {
  if (strokeBefore) {
    broadcastDiff(strokeBefore, currentFrame(), doc.currentFrame);
    strokeBefore = null;
  }
  renderFrames();
  scheduleAutosave(); savePrefsSoon();
}

els.stage.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  try { els.stage.setPointerCapture(e.pointerId); } catch { /* noop */ }
  els.stage.focus({ preventScroll: true });
  const { x, y, inside } = posFromEvent(e);
  if (!inside) return;
  if (e.altKey || tool === "eyedropper") { pickAt(x, y); return; }

  if (tool === "fill") {
    pushHistory();
    const before = cloneFrame(currentFrame());
    const changed = floodFill(currentFrame(), doc.width, doc.height, x, y, toolColor());
    broadcastDiff(before, currentFrame(), doc.currentFrame);
    drawStage(); renderFrames(); scheduleAutosave();
    setStatus(changed ? `Filled ${changed} pixels` : "Fill: same color, nothing changed");
    return;
  }

  pushHistory();
  strokeBefore = cloneFrame(currentFrame());
  if (tool === "line") {
    lineStart = { x, y };
    drawing = true;
    return;
  }
  drawing = true;
  lastPos = { x, y };
  for (const p of stampPixel(currentFrame(), doc.width, doc.height, x, y, toolColor(), symmetry)) void p;
  drawStage();
});

els.stage.addEventListener("pointermove", (e) => {
  const { x, y, inside } = posFromEvent(e);
  if (inside) setStatus(`${x}, ${y} · ${tool}${symmetry !== "none" ? " · mirror " + symmetry : ""}`);
  if (!drawing || !inside) return;
  if (tool === "line" && lineStart && strokeBefore) {
    // restore, then preview the line
    const frame = currentFrame();
    frame.set(strokeBefore);
    drawLine(frame, doc.width, doc.height, lineStart.x, lineStart.y, x, y, toolColor(), symmetry);
    drawStage();
    return;
  }
  if ((tool === "pencil" || tool === "eraser") && lastPos) {
    for (const [px, py] of bresenham(lastPos.x, lastPos.y, x, y)) {
      stampPixel(currentFrame(), doc.width, doc.height, px, py, toolColor(), symmetry);
    }
    lastPos = { x, y };
    drawStage();
  }
});

function endStroke() {
  if (!drawing) return;
  drawing = false;
  lastPos = null;
  lineStart = null;
  finishStroke();
}
els.stage.addEventListener("pointerup", endStroke);
els.stage.addEventListener("pointercancel", endStroke);

/* --------------------------------- history ------------------------------ */
function doUndo() {
  const prev = history.undo(cloneDoc(doc));
  if (!prev) { setStatus("Nothing to undo"); return; }
  doc = prev;
  renderPalette();
  afterDocChange();
  setStatus("Undone");
}
function doRedo() {
  const next = history.redo(cloneDoc(doc));
  if (!next) { setStatus("Nothing to redo"); return; }
  doc = next;
  renderPalette();
  afterDocChange();
  setStatus("Redone");
}
els.undoBtn.addEventListener("click", doUndo);
els.redoBtn.addEventListener("click", doRedo);

/* ------------------------------- toolbar UI ----------------------------- */
document.querySelectorAll("[data-tool]").forEach((b) => b.addEventListener("click", () => setTool(b.dataset.tool)));
els.mirrorBtn.addEventListener("click", cycleMirror);
els.gridBtn.addEventListener("click", () => { showGrid = !showGrid; syncGridUI(); drawStage(); savePrefsSoon(); });
els.onionBtn.addEventListener("click", () => { onion = !onion; syncOnionUI(); drawStage(); savePrefsSoon(); });
els.gridToggle.addEventListener("change", () => { showGrid = els.gridToggle.checked; syncGridUI(); drawStage(); savePrefsSoon(); });
els.onionToggle.addEventListener("change", () => { onion = els.onionToggle.checked; syncOnionUI(); drawStage(); savePrefsSoon(); });

els.sizeSelect.addEventListener("change", () => {
  const v = Number(els.sizeSelect.value);
  if (v === doc.width && v === doc.height) return;
  pushHistory();
  resizeDoc(doc, v, v);
  afterDocChange();
  toast(`Canvas resized to ${v}×${v} (cropped/padded)`);
});

els.zoomRange.addEventListener("input", () => {
  zoom = Number(els.zoomRange.value);
  els.zoomVal.textContent = `${zoom}px`;
  drawStage();
  savePrefsSoon();
});

els.fitBtn.addEventListener("click", () => {
  const wrapW = els.stage.parentElement.clientWidth || 600;
  const cell = Math.max(6, Math.min(44, Math.floor((wrapW - 48) / doc.width)));
  zoom = cell;
  els.zoomRange.value = String(cell);
  els.zoomVal.textContent = `${cell}px`;
  drawStage(); savePrefsSoon();
});

els.newBtn.addEventListener("click", () => {
  pushHistory();
  const keepPalette = doc.paletteId;
  doc = createDoc(doc.width, doc.height, { fps: doc.fps, paletteId: keepPalette });
  history.clear(); updateUndoButtons();
  afterDocChange();
  toast("New blank document");
});

els.clearBtn.addEventListener("click", () => {
  pushHistory();
  const before = cloneFrame(currentFrame());
  clearFrame(doc);
  broadcastDiff(before, currentFrame(), doc.currentFrame);
  drawStage(); renderFrames(); scheduleAutosave();
  setStatus("Frame cleared");
});

els.customColor.addEventListener("input", () => setColor(els.customColor.value));
els.transparentBtn.addEventListener("click", () => setColor(null));
els.paletteSelect.addEventListener("change", () => {
  doc.paletteId = els.paletteSelect.value;
  renderPalette();
  savePrefsSoon();
});

/* --------------------------------- frames ------------------------------- */
$("addFrameBtn").addEventListener("click", () => {
  pushHistory(); addFrame(doc); previewIndex = doc.currentFrame;
  afterDocChange(); toast(`Frame ${doc.currentFrame + 1} added`);
});
$("dupFrameBtn").addEventListener("click", () => {
  pushHistory(); duplicateFrame(doc); previewIndex = doc.currentFrame;
  afterDocChange(); toast("Frame duplicated");
});
$("delFrameBtn").addEventListener("click", () => {
  if (doc.frames.length <= 1) { toast("A document needs at least one frame"); return; }
  pushHistory(); deleteFrame(doc); previewIndex = doc.currentFrame;
  afterDocChange(); toast("Frame deleted");
});
$("moveLeftBtn").addEventListener("click", () => {
  if (doc.currentFrame === 0) return;
  pushHistory(); moveFrame(doc, doc.currentFrame, doc.currentFrame - 1);
  previewIndex = doc.currentFrame; afterDocChange();
});
$("moveRightBtn").addEventListener("click", () => {
  if (doc.currentFrame >= doc.frames.length - 1) return;
  pushHistory(); moveFrame(doc, doc.currentFrame, doc.currentFrame + 1);
  previewIndex = doc.currentFrame; afterDocChange();
});

els.fpsRange.addEventListener("input", () => {
  doc.fps = clampFps(Number(els.fpsRange.value));
  els.fpsRange.value = String(doc.fps);
  els.fpsVal.textContent = String(doc.fps);
  if (playing) restartPlayback();
  else drawPreview(doc.frames[previewIndex]);
  savePrefsSoon(); scheduleAutosave();
});

function restartPlayback() {
  clearInterval(playTimer);
  playTimer = setInterval(() => {
    previewIndex = (previewIndex + 1) % doc.frames.length;
    drawPreview(doc.frames[previewIndex]);
    renderFrames();
  }, Math.round(1000 / doc.fps));
}

function togglePlay() {
  playing = !playing;
  els.playBtn.setAttribute("aria-pressed", String(playing));
  els.playBtn.textContent = playing ? "⏸ Pause preview" : "▶ Play preview";
  if (playing) { restartPlayback(); setStatus("Playing preview"); }
  else { clearInterval(playTimer); drawPreview(doc.frames[doc.currentFrame]); previewIndex = doc.currentFrame; }
}
els.playBtn.addEventListener("click", togglePlay);

/* --------------------------------- export ------------------------------- */
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function noteFirstExport() {
  if (lsGet(LS_EXPORTED)) return;
  lsSet(LS_EXPORTED, "1");
  try {
    if (window.WonderID && typeof window.WonderID.achievement === "function") {
      Promise.resolve(window.WonderID.achievement("first-export", "First Export")).catch(() => {});
    }
  } catch { /* offline-safe */ }
}

function rgbaToCanvas(composited) {
  const c = document.createElement("canvas");
  c.width = composited.width; c.height = composited.height;
  const ctx = c.getContext("2d");
  ctx.putImageData(new ImageData(new Uint8ClampedArray(composited.data), composited.width, composited.height), 0, 0);
  return c;
}

function exportPngCurrent() {
  const scale = Number(els.scaleSelect.value) || 4;
  const canvas = rgbaToCanvas(compositeFrame(currentFrame(), doc.width, doc.height, scale));
  canvas.toBlob((blob) => {
    if (!blob) { toast("PNG export failed"); return; }
    downloadBlob(blob, `pixel-forge-frame${doc.currentFrame + 1}-${doc.width}x${doc.height}@${scale}x.png`);
    noteFirstExport(); toast("PNG downloaded");
  }, "image/png");
}

function exportSpritesheet() {
  const scale = Number(els.scaleSelect.value) || 4;
  const canvas = rgbaToCanvas(compositeSheet(doc.frames, doc.width, doc.height, scale));
  canvas.toBlob((blob) => {
    if (!blob) { toast("Spritesheet export failed"); return; }
    downloadBlob(blob, `pixel-forge-sheet-${doc.frames.length}f-${doc.width}x${doc.height}@${scale}x.png`);
    noteFirstExport(); toast(`Spritesheet downloaded (${doc.frames.length} frames)`);
  }, "image/png");
}

function exportJsonFile() {
  const blob = new Blob([JSON.stringify(exportJSON(doc), null, 2)], { type: "application/json" });
  downloadBlob(blob, "pixel-forge.json");
  noteFirstExport(); toast("JSON downloaded");
}

$("exportPngBtn").addEventListener("click", exportPngCurrent);
$("exportSheetBtn").addEventListener("click", exportSpritesheet);
$("exportJsonBtn").addEventListener("click", exportJsonFile);
$("importJsonBtn").addEventListener("click", () => $("importFile").click());
$("importFile").addEventListener("change", async (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try {
    const text = await file.text();
    const imported = importJSON(text);
    pushHistory();
    doc = imported;
    previewIndex = 0;
    renderPalette();
    afterDocChange();
    toast("Document imported");
  } catch (err) {
    toast(`Import failed: ${err.message || err}`);
  }
});

/* ---------------------------------- share ------------------------------- */
async function copyShareLink() {
  let url;
  try {
    const share = encodeShare(doc);
    history.replaceState(null, "", "#" + share);
    url = location.href.split("#")[0] + "#" + share;
  } catch (err) {
    toast(`Share link failed: ${err.message || err}`); return;
  }
  els.shareInfo.textContent = "Link copied — it encodes this sprite in the URL hash.";
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(url);
      toast("Share link copied to clipboard");
      return;
    }
    throw new Error("clipboard unavailable");
  } catch {
    els.shareInfo.textContent = url;
    toast("Share link is in the address bar — copy it from there");
  }
}
$("shareBtn").addEventListener("click", copyShareLink);
$("shareBtnTop").addEventListener("click", copyShareLink);

/* --------------------------------- collab ------------------------------- */
function collabStatus(text) { els.collabInfo.textContent = text; }

async function startCollab(create) {
  if (mp && mp.online) { toast("Already in a room"); return; }
  if (!window.WonderMP) { collabStatus("Solo mode — multiplayer client unavailable."); toast("Solo mode: multiplayer unavailable"); return; }
  const name = (els.collabName.value || "").trim() || lsGet("wondermp_name") || "Artist";
  els.collabName.value = name;
  collabStatus("Connecting…");
  try {
    const opts = {
      game: "pixel-forge", name, maxPlayers: 4,
      onRoom(room) {
        const players = (room && room.players) || [];
        collabStatus(mp && mp.online
          ? `Room ${mp.code || room.code} · ${players.length} artist(s) online${mp.isHost ? " · you host" : ""}`
          : "Solo mode");
        if (mp && mp.online && mp.isHost && players.length > 1 && players.length !== lastPlayerCount) {
          try { mp.setState({ doc: exportJSON(doc) }); } catch { /* noop */ }
        }
        lastPlayerCount = players.length;
      },
      onMsg({ event, data }) {
        if (event !== "px" || !data) return;
        const f = data.f, idx = data.i;
        if (!Number.isInteger(f) || !Number.isInteger(idx)) return;
        if (f < 0 || f >= doc.frames.length) return;
        const total = doc.width * doc.height;
        if (idx < 0 || idx >= total) return;
        const x = idx % doc.width, y = Math.floor(idx / doc.width);
        const rgba = data.c == null ? null : hexToRgba(normalizeHex(data.c) || data.c);
        setPixel(doc.frames[f], doc.width, doc.height, x, y, rgba);
        if (f === doc.currentFrame) drawStage();
        renderFrames();
        scheduleAutosave();
      },
      onState(state) {
        if (!state || !state.doc) return;
        try {
          doc = importJSON(state.doc);
          previewIndex = doc.currentFrame;
          renderPalette();
          afterDocChange();
          setStatus("Document synced from host");
        } catch { /* ignore bad state */ }
      },
      onStatus(s) {
        if (s && s.online === false && s.reason) collabStatus(`Solo mode (${s.reason}) — keep drawing, it saves locally.`);
        if (s && s.hostLeft) collabStatus("Host left — you are now hosting.");
      },
    };
    mp = create ? await window.WonderMP.create(opts) : await window.WonderMP.join(opts);
    try { if (typeof window.WonderMP.mountPill === "function") window.WonderMP.mountPill(mp, { label: "Pixel Forge" }); } catch { /* noop */ }
    if (!mp.online) {
      collabStatus("Solo mode — collab server unreachable. Your sprite still autosaves locally.");
      toast("Solo mode: collab server unreachable — keep drawing");
      els.leaveCollabBtn.hidden = false;
      return;
    }
    els.leaveCollabBtn.hidden = false;
    if (mp.isHost) { try { mp.setState({ doc: exportJSON(doc) }); } catch { /* noop */ } }
    collabStatus(`Room ${mp.code} — share the invite link to draw together.`);
    toast(`Collab room ${mp.code} open`);
  } catch {
    collabStatus("Solo mode — could not join a room. Keep drawing; everything autosaves locally.");
    toast("Solo mode: could not join collab room");
  }
}

$("collabBtn").addEventListener("click", () => startCollab(true));
$("collabBtn2").addEventListener("click", () => startCollab(true));
els.leaveCollabBtn.addEventListener("click", () => {
  try { if (mp) mp.leave(); } catch { /* noop */ }
  mp = null;
  els.leaveCollabBtn.hidden = true;
  collabStatus("Solo mode. Start a room to draw together live.");
  toast("Left collab room");
});

/* -------------------------------- keyboard ------------------------------ */
window.addEventListener("keydown", (e) => {
  const t = e.target;
  const tag = t && t.tagName;
  const typing = tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA";
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !e.shiftKey && e.key.toLowerCase() === "z") { e.preventDefault(); doUndo(); return; }
  if ((mod && e.shiftKey && e.key.toLowerCase() === "z") || (e.ctrlKey && e.key.toLowerCase() === "y")) { e.preventDefault(); doRedo(); return; }
  if (typing) return;
  const k = e.key.toLowerCase();
  if (k === "b") setTool("pencil");
  else if (k === "e") setTool("eraser");
  else if (k === "g") setTool("fill");
  else if (k === "l") setTool("line");
  else if (k === "i") setTool("eyedropper");
  else if (k === "m") cycleMirror();
  else if (k === "h") { showGrid = !showGrid; syncGridUI(); drawStage(); savePrefsSoon(); }
  else if (k === "o") { onion = !onion; syncOnionUI(); drawStage(); savePrefsSoon(); }
  else if (k === "[") selectFrame(Math.max(0, doc.currentFrame - 1));
  else if (k === "]") selectFrame(Math.min(doc.frames.length - 1, doc.currentFrame + 1));
  else if (k === " " && t === els.stage) { e.preventDefault(); togglePlay(); }
});

/* ---------------------------------- init -------------------------------- */
function initFromHashOrStorage() {
  const hash = location.hash || "";
  if (hash.includes("pf1.")) {
    try {
      doc = decodeShare(hash.slice(hash.indexOf("pf1.")));
      doc.paletteId = localPrefs()?.paletteId || "pico8";
      setStatus("Loaded sprite from share link");
      return true;
    } catch (err) {
      setStatus(`Share link could not be read (${err.message || err})`);
    }
  }
  const local = loadLocalDoc();
  if (local) { doc = local; return true; }
  doc = makeDemoDoc();
  return false;
}

async function initWonderID() {
  if (!window.WonderID) return;
  try {
    await window.WonderID.init({ appId: "pixel-forge", appName: "Pixel Forge" });
    try { if (typeof window.WonderID.mountProfilePill === "function") window.WonderID.mountProfilePill(); } catch { /* noop */ }
    if (typeof window.WonderID.settings === "function") {
      const remote = await window.WonderID.settings();
      if (remote && Object.keys(remote).length) { applyPrefs(remote); renderPalette(); syncMirrorUI(); syncGridUI(); syncOnionUI(); drawStage(); }
    }
  } catch { /* offline-safe: local prefs already applied */ }
}

// Opening/pasting a share link in an already-open tab updates the hash without
// a reload — pick the new document up (undoable, like an import).
window.addEventListener("hashchange", () => {
  const hash = location.hash || "";
  const at = hash.indexOf("pf1.");
  if (at < 0) return;
  try {
    const shared = decodeShare(hash.slice(at));
    pushHistory();
    doc = shared;
    previewIndex = 0;
    renderPalette();
    afterDocChange();
    setStatus("Loaded sprite from share link");
  } catch (err) {
    setStatus(`Share link could not be read (${err.message || err})`);
  }
});

initFromHashOrStorage();
applyPrefs(localPrefs());
if (doc.paletteId && els.paletteSelect) { /* palette resolved below */ }
renderPalette();
syncMirrorUI(); syncGridUI(); syncOnionUI();
setColor(color, { recent: false });
renderRecent();
const storedName = lsGet("wondermp_name");
if (storedName) els.collabName.value = storedName;
els.fpsRange.value = String(doc.fps);
els.fpsVal.textContent = String(doc.fps);
syncSizeSelect();
afterDocChange();

initWonderID();

const roomParam = new URLSearchParams(location.search).get("room");
if (roomParam) {
  startCollab(false);
}
