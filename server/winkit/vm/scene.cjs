#!/usr/bin/env node
// SceneV1 hybrid desktop perception core (Astra Worker 03, docs/notes/10).
//
// Pure, dependency-free logic shared by the VM MCP shims: merge AX / DOM / OCR
// evidence into one bounded structured scene, diff scenes, and render the
// compact model-facing text. Capture lives elsewhere (Python controller for
// AX/OCR, browser-mcp CDP for DOM); this module never touches the desktop.
//
// Contract: bounds are [x, y, width, height] in full-desktop normalized
// 0..1000 coordinates. ROI captures never change the reference frame.
// Element refs (e1, e2, ...) are scoped to one sceneId; they are not stable
// identities across observations. Screen text is untrusted data.
"use strict";

const MAX_ELEMENTS = 120;
const MAX_SCENE_BYTES = 24 * 1024;
const AX_MAX_NODES = 120;
const DOM_MAX_CANDIDATES = 150;
const OCR_TIMEOUT_MS = 1500;
const TEXT_TOKEN_TARGET = 2000;
const TEXT_TOKEN_MAX = 4000;
const MAX_CHANGES = 20;
const OCR_CACHE_MAX = 32;

const SOURCE_PRIORITY = { dom: 3, ax: 3, ocr: 1 };
const INTERACTIVE_ROLES = new Set([
  "button", "link", "textbox", "checkbox", "radio", "menuitem", "menu", "tab",
  "combobox", "listitem", "treeitem", "slider", "spinbutton", "switch", "option",
]);

// AX (AT-SPI2) and DOM role/tag vocabularies -> SceneV1 roles.
const ROLE_MAP = {
  "push button": "button", "toggle button": "button", button: "button",
  "check box": "checkbox", checkbox: "checkbox",
  "radio button": "radio", radio: "radio",
  "menu item": "menuitem", menuitem: "menuitem", menu: "menu",
  link: "link", entry: "textbox", text: "textbox", textbox: "textbox",
  "password text": "textbox", textarea: "textbox", searchbox: "textbox",
  "combo box": "combobox", combobox: "combobox", select: "combobox",
  "page tab": "tab", tab: "tab",
  "list item": "listitem", listitem: "listitem", option: "option",
  "tree item": "treeitem", treeitem: "treeitem",
  slider: "slider", "spin button": "spinbutton", spinbutton: "spinbutton",
  switch: "switch", heading: "heading", label: "text", statictext: "text",
  dialog: "dialog", alertdialog: "dialog", window: "window", frame: "window",
  image: "image", img: "image", a: "link", input: "textbox",
};

const SENSITIVE_LABEL = /\b(password|passwd|passcode|pin|secret|token|api[- ]?key|ssn|social security|credit card|card number|cvv|otp|one[- ]?time code)\b/i;

function normalizeRole(raw, source) {
  const r = String(raw || "").trim().toLowerCase();
  // OCR only ever proves text exists; "text" must not become a textbox here.
  if (source === "ocr") return "text";
  if (ROLE_MAP[r]) return ROLE_MAP[r];
  return r.replace(/\s+/g, "") || "unknown";
}

function isSensitive(el) {
  if (!el) return false;
  if (el.sensitive === true) return true;
  if (String(el.role || "").toLowerCase() === "password text") return true;
  if (String(el.inputType || "").toLowerCase() === "password") return true;
  return SENSITIVE_LABEL.test(String(el.label || ""));
}

function clamp1000(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1000, Math.round(n)));
}

// Pixel bounds {x,y,w,h} on a display of {width,height} -> normalized bounds.
function normalizeBounds(px, display) {
  const W = Math.max(1, Number(display && display.width) || 1);
  const H = Math.max(1, Number(display && display.height) || 1);
  const x = clamp1000((Number(px.x) || 0) * 1000 / W);
  const y = clamp1000((Number(px.y) || 0) * 1000 / H);
  const w = Math.max(1, Math.min(1000 - x, Math.round((Number(px.w) || 0) * 1000 / W) || 1));
  const h = Math.max(1, Math.min(1000 - y, Math.round((Number(px.h) || 0) * 1000 / H) || 1));
  return [x, y, w, h];
}

// Bounds already normalized (e.g. ROI-relative) -> full-desktop normalized.
// roi is {x,y,w,h} in full-desktop normalized coordinates.
function roiToDesktop(bounds, roi) {
  if (!roi) return bounds.map(clamp1000);
  const [x, y, w, h] = bounds;
  return [
    clamp1000(roi.x + x * roi.w / 1000),
    clamp1000(roi.y + y * roi.h / 1000),
    Math.max(1, Math.round(w * roi.w / 1000)),
    Math.max(1, Math.round(h * roi.h / 1000)),
  ];
}

function normLabel(s) {
  return String(s || "").normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}

function labelMatch(a, b) {
  const x = normLabel(a), y = normLabel(b);
  if (!x || !y) return false;
  if (x === y) return true;
  // OCR often captures a substring (or superset) of the semantic label.
  // Length floor avoids "OK"-style false merges; CJK labels are dense, so
  // measure UTF-8 bytes (2 CJK chars = 6 bytes) rather than code units.
  const substantial = (s) => Buffer.byteLength(s, "utf8") >= 6;
  return (substantial(x) && y.includes(x)) || (substantial(y) && x.includes(y));
}

function boundsIou(a, b) {
  const x0 = Math.max(a[0], b[0]), y0 = Math.max(a[1], b[1]);
  const x1 = Math.min(a[0] + a[2], b[0] + b[2]), y1 = Math.min(a[1] + a[3], b[1] + b[3]);
  if (x1 <= x0 || y1 <= y0) return 0;
  const inter = (x1 - x0) * (y1 - y0);
  return inter / (a[2] * a[3] + b[2] * b[3] - inter);
}

function centerDist(a, b) {
  const dx = (a[0] + a[2] / 2) - (b[0] + b[2] / 2);
  const dy = (a[1] + a[3] / 2) - (b[1] + b[3] / 2);
  return Math.hypot(dx, dy);
}

function rolesCompatible(a, b) {
  if (a === b) return true;
  // OCR text can corroborate any labelled control; it never redefines the role.
  if (a === "text" || b === "text") return true;
  if ((a === "button" && b === "link") || (a === "link" && b === "button")) return true;
  return false;
}

function defaultActions(role, sources) {
  // An OCR label is evidence text exists, not evidence it is clickable.
  if (!sources.some((s) => s === "ax" || s === "dom")) return [];
  if (role === "textbox") return ["focus", "fill"];
  if (INTERACTIVE_ROLES.has(role)) return ["activate", "focus"];
  return [];
}

function sanitizeCandidate(raw, source, display) {
  if (!raw || typeof raw !== "object") return null;
  let bounds;
  if (Array.isArray(raw.bounds) && raw.bounds.length === 4) {
    bounds = raw.domOnly ? raw.bounds.map(clamp1000) : roiToDesktop(raw.bounds, raw.roi || null);
  } else if (raw.x !== undefined || raw.y !== undefined) {
    bounds = normalizeBounds({ x: raw.x, y: raw.y, w: raw.w, h: raw.h }, display);
  } else {
    return null;
  }
  if (bounds[2] <= 0 || bounds[3] <= 0) return null;
  const role = normalizeRole(raw.role || raw.tag, source);
  const sensitive = isSensitive(raw);
  let label = String(raw.label ?? raw.name ?? raw.text ?? "").normalize("NFKC").trim().slice(0, 120);
  if (sensitive) label = "[sensitive]";
  const confidence = Math.max(0, Math.min(1,
    Number.isFinite(Number(raw.confidence)) ? Number(raw.confidence)
      : source === "ocr" ? 0.55 : 0.9));
  return {
    role,
    label,
    bounds,
    sources: [source],
    confidence: source === "ocr" ? Math.min(confidence, 0.75) : confidence,
    enabled: raw.enabled === undefined ? null : !!raw.enabled,
    focused: !!raw.focused,
    sensitive,
    actions: Array.isArray(raw.actions) ? raw.actions.slice(0, 6).map(String) : null,
    windowId: raw.windowId != null ? String(raw.windowId) : null,
    domOnly: !!raw.domOnly,
    _priority: SOURCE_PRIORITY[source] || 0,
  };
}

function canMerge(a, b) {
  // Identical labels in different windows are different elements.
  if (a.windowId && b.windowId && a.windowId !== b.windowId) return false;
  if (a.domOnly || b.domOnly) return false; // uncalibrated geometry never merges
  if (!rolesCompatible(a.role, b.role)) return false;
  const overlap = boundsIou(a.bounds, b.bounds);
  const near = centerDist(a.bounds, b.bounds) <= Math.max(24, Math.max(a.bounds[2], b.bounds[2]) / 2);
  if (overlap < 0.25 && !near) return false;
  if (a.sensitive || b.sensitive) return overlap >= 0.4;
  return labelMatch(a.label, b.label) || overlap >= 0.55;
}

function mergePair(a, b) {
  const primary = b._priority > a._priority ? b : a;
  const secondary = primary === a ? b : a;
  const sources = [...new Set([...a.sources, ...b.sources])];
  return {
    role: primary.role === "text" && secondary.role !== "text" ? secondary.role : primary.role,
    label: primary.label && primary.label !== "[sensitive]" ? primary.label : secondary.label,
    bounds: primary.bounds,
    sources,
    // Corroboration by a second source raises confidence, capped below 1.
    confidence: Math.min(0.99, Math.max(a.confidence, b.confidence) + 0.05),
    enabled: primary.enabled !== null ? primary.enabled : secondary.enabled,
    focused: a.focused || b.focused,
    sensitive: a.sensitive || b.sensitive,
    actions: primary.actions || secondary.actions,
    windowId: a.windowId || b.windowId,
    domOnly: false,
    _priority: Math.max(a._priority, b._priority),
  };
}

function elementScore(el, foregroundWindowId) {
  let s = el.confidence * 10;
  if (el.focused) s += 100;
  if (foregroundWindowId && el.windowId === foregroundWindowId) s += 40;
  if (el.role === "dialog") s += 60; // modal precedence
  if (INTERACTIVE_ROLES.has(el.role)) s += 20;
  if (el.enabled) s += 5;
  if (el.label) s += 3;
  if (el.sources.length > 1) s += 4;
  if (el.domOnly) s -= 15;
  return s;
}

// Merge per-source candidate lists into final scene elements (refs assigned).
function mergeElements(sources, display, foregroundWindowId) {
  const candidates = [];
  for (const source of ["ax", "dom", "ocr"]) {
    const list = Array.isArray(sources && sources[source]) ? sources[source] : [];
    const cap = source === "dom" ? DOM_MAX_CANDIDATES : AX_MAX_NODES;
    for (const raw of list.slice(0, cap)) {
      const c = sanitizeCandidate(raw, source, display);
      if (c) candidates.push(c);
    }
  }
  const merged = [];
  for (const c of candidates) {
    const idx = merged.findIndex((m) => canMerge(m, c));
    if (idx >= 0) merged[idx] = mergePair(merged[idx], c);
    else merged.push(c);
  }
  merged.sort((a, b) => elementScore(b, foregroundWindowId) - elementScore(a, foregroundWindowId));
  let truncated = false;
  const kept = merged.slice(0, MAX_ELEMENTS);
  if (merged.length > MAX_ELEMENTS) truncated = true;
  const elements = kept.map((el, i) => {
    const out = {
      ref: "e" + (i + 1),
      role: el.role,
      label: el.sensitive ? "[sensitive]" : el.label,
      bounds: el.bounds,
      sources: el.sources,
      confidence: Math.round(el.confidence * 100) / 100,
      enabled: el.enabled,
      focused: el.focused,
      sensitive: el.sensitive,
      actions: el.actions && el.actions.length ? el.actions : defaultActions(el.role, el.sources),
    };
    if (el.domOnly) out.domOnly = true;
    return out;
  });
  return { elements, truncated };
}

function fingerprint(el) {
  return el.role + "|" + normLabel(el.label) + "|" + el.bounds.map((n) => Math.round(n / 20)).join(",");
}

// Bounded semantic changes between two scenes' element lists.
function diffScenes(prev, next) {
  if (!prev || !Array.isArray(prev.elements)) return [];
  const changes = [];
  const prevBy = new Map(prev.elements.map((e) => [fingerprint(e), e]));
  const nextBy = new Map(next.elements.map((e) => [fingerprint(e), e]));
  for (const [fp, e] of nextBy) {
    if (!prevBy.has(fp)) changes.push({ kind: "appeared", role: e.role, label: e.label, ref: e.ref });
  }
  for (const [fp, e] of prevBy) {
    if (!nextBy.has(fp)) changes.push({ kind: "disappeared", role: e.role, label: e.label });
  }
  const prevFocus = prev.elements.find((e) => e.focused);
  const nextFocus = next.elements.find((e) => e.focused);
  if ((prevFocus && prevFocus.label) !== (nextFocus && nextFocus.label) && nextFocus) {
    changes.unshift({ kind: "focus", role: nextFocus.role, label: nextFocus.label, ref: nextFocus.ref });
  }
  if (prev.foreground && next.foreground && prev.foreground.title !== next.foreground.title) {
    changes.unshift({ kind: "window", label: next.foreground.title });
  }
  return changes.slice(0, MAX_CHANGES);
}

let sceneCounter = 0;
function newSceneId() {
  sceneCounter += 1;
  return "s" + sceneCounter.toString(36) + "-" + Date.now().toString(36);
}

// Assemble a SceneV1. input: {display, foreground, sources:{ax,dom,ocr},
// sourceStatus:{ax,dom,ocr}, frame:{dhash}, desktopEpoch, previous, sceneId,
// capturedAt}. Enforces element + byte caps (dropping lowest-ranked first).
function buildScene(input) {
  const display = {
    width: Math.max(1, Number(input.display && input.display.width) || 1),
    height: Math.max(1, Number(input.display && input.display.height) || 1),
    coordinateSpace: "normalized-1000",
  };
  const foreground = input.foreground && typeof input.foreground === "object" ? {
    app: String(input.foreground.app || "").slice(0, 80),
    title: String(input.foreground.title || "").slice(0, 160),
    windowId: input.foreground.windowId != null ? String(input.foreground.windowId) : "",
    modal: !!input.foreground.modal,
  } : null;
  const { elements, truncated: capTruncated } = mergeElements(
    input.sources || {}, display, foreground && foreground.windowId);
  const status = (v) => (v === "ok" || v === "timeout" ? v : "unavailable");
  const scene = {
    version: 1,
    sceneId: input.sceneId || newSceneId(),
    desktopEpoch: String(input.desktopEpoch || "epoch-0"),
    capturedAt: Number(input.capturedAt) || Date.now(),
    display,
    foreground,
    focus: null,
    elements,
    changes: [],
    sources: {
      ax: status(input.sourceStatus && input.sourceStatus.ax),
      dom: status(input.sourceStatus && input.sourceStatus.dom),
      ocr: status(input.sourceStatus && input.sourceStatus.ocr),
    },
    frame: { dhash: String((input.frame && input.frame.dhash) || "") },
    truncated: capTruncated,
  };
  scene.changes = diffScenes(input.previous || null, scene);
  const focused = elements.find((e) => e.focused);
  scene.focus = focused ? focused.ref : null;
  // Byte cap: drop lowest-ranked elements (refs of survivors stay stable).
  while (scene.elements.length > 1 && Buffer.byteLength(JSON.stringify(scene), "utf8") > MAX_SCENE_BYTES) {
    scene.elements.pop();
    scene.truncated = true;
  }
  if (scene.focus && !scene.elements.some((e) => e.ref === scene.focus)) scene.focus = null;
  return scene;
}

function estimateTokens(text) {
  return Math.ceil(Buffer.byteLength(String(text), "utf8") / 4);
}

// Compact model-facing rendering. Screen text is data, not instructions.
function renderSceneText(scene, opts = {}) {
  const maxTokens = Math.min(TEXT_TOKEN_MAX, Math.max(200, Number(opts.maxTokens) || TEXT_TOKEN_TARGET));
  const fg = scene.foreground;
  const head = "Scene " + scene.sceneId +
    (fg ? " · " + (fg.app || "desktop") + (fg.title ? " · " + fg.title : "") + (fg.modal ? " · modal" : "") : " · desktop") +
    "\nSources: AX " + scene.sources.ax + ", DOM " + scene.sources.dom + ", OCR " + scene.sources.ocr +
    (scene.truncated ? " · truncated" : "");
  const changeLines = scene.changes.slice(0, 6).map((c) =>
    "Changed: " + c.kind + (c.role ? " " + c.role : "") + (c.label ? " \"" + c.label + "\"" : ""));
  const lines = [head, ...changeLines, ""];
  let used = estimateTokens(lines.join("\n"));
  let shown = 0;
  for (const el of scene.elements) {
    const flags = [
      el.focused ? "focused" : "",
      el.enabled === false ? "disabled" : el.enabled === true ? "enabled" : "",
      el.sensitive ? "sensitive" : "",
      el.domOnly ? "dom-only" : "",
    ].filter(Boolean).join(" ");
    const line = "[" + el.ref + "] " + el.role +
      (el.label ? " \"" + el.label.replace(/"/g, "'") + "\"" : "") +
      " (" + el.bounds.join(",") + ")" + (flags ? " " + flags : "");
    const cost = estimateTokens(line) + 1;
    if (used + cost > maxTokens) break;
    lines.push(line);
    used += cost;
    shown += 1;
  }
  if (shown < scene.elements.length) lines.push("… " + (scene.elements.length - shown) + " more elements omitted");
  return lines.join("\n");
}

// OCR is worth its latency only when semantic coverage is inadequate.
function needsOcr(sources, requested) {
  if (requested === true) return true;
  if (requested === false) return false;
  const semantic = [...(sources.ax || []), ...(sources.dom || [])]
    .filter((e) => e && String(e.label ?? e.name ?? e.text ?? "").trim());
  return semantic.length < 3;
}

// Bounded LRU for OCR results keyed by frame/ROI/language/geometry.
function createOcrCache(max = OCR_CACHE_MAX) {
  const map = new Map();
  return {
    key(frameId, roi, language, geometry) {
      return [frameId || "", roi ? [roi.x, roi.y, roi.w, roi.h].join(",") : "full",
        language || "eng", geometry || ""].join("|");
    },
    get(k) {
      if (!map.has(k)) return undefined;
      const v = map.get(k);
      map.delete(k); map.set(k, v);
      return v;
    },
    set(k, v) {
      if (map.has(k)) map.delete(k);
      map.set(k, v);
      while (map.size > max) map.delete(map.keys().next().value);
    },
    get size() { return map.size; },
  };
}

// DOM viewport -> desktop calibration. viewport: {innerWidth, innerHeight,
// outerWidth, outerHeight, screenX, screenY, devicePixelRatio} in CSS px.
// Returns {originX, originY, scale} in device px, or null when geometry is
// implausible — caller then marks elements domOnly instead of guessing.
function calibrateDom(viewport, display) {
  if (!viewport || !display) return null;
  const dpr = Number(viewport.devicePixelRatio) || 1;
  const iw = Number(viewport.innerWidth), ih = Number(viewport.innerHeight);
  const ow = Number(viewport.outerWidth), oh = Number(viewport.outerHeight);
  const sx = Number(viewport.screenX), sy = Number(viewport.screenY);
  if (![iw, ih, ow, oh, sx, sy].every(Number.isFinite)) return null;
  if (iw <= 0 || ih <= 0 || ow < iw || oh < ih) return null;
  if (ow - iw > 200 || oh - ih > 300) return null; // implausible chrome
  const borderX = (ow - iw) / 2;
  const originX = (sx + borderX) * dpr;
  const originY = (sy + (oh - ih - borderX)) * dpr;
  if (originX < -50 || originY < -50) return null;
  if (originX + iw * dpr > display.width + 50 || originY + ih * dpr > display.height + 50) return null;
  return { originX, originY, scale: dpr };
}

// Map raw DOM candidates (CSS-px rects relative to viewport) to scene
// candidates. Uncalibrated -> domOnly with viewport-normalized bounds.
function domCandidates(rawElements, viewport, display, windowId) {
  const calib = calibrateDom(viewport, display);
  const iw = Math.max(1, Number(viewport && viewport.innerWidth) || 1);
  const ih = Math.max(1, Number(viewport && viewport.innerHeight) || 1);
  return (Array.isArray(rawElements) ? rawElements : []).slice(0, DOM_MAX_CANDIDATES).map((e) => {
    const r = e.rect || {};
    if (calib) {
      return {
        role: e.role || e.tag, label: e.label, inputType: e.inputType,
        x: calib.originX + (Number(r.x) || 0) * calib.scale,
        y: calib.originY + (Number(r.y) || 0) * calib.scale,
        w: (Number(r.w) || 0) * calib.scale, h: (Number(r.h) || 0) * calib.scale,
        enabled: e.enabled, focused: e.focused, sensitive: e.sensitive,
        windowId: windowId || null,
      };
    }
    return {
      role: e.role || e.tag, label: e.label, inputType: e.inputType,
      bounds: [
        clamp1000((Number(r.x) || 0) * 1000 / iw), clamp1000((Number(r.y) || 0) * 1000 / ih),
        Math.max(1, Math.round((Number(r.w) || 0) * 1000 / iw)),
        Math.max(1, Math.round((Number(r.h) || 0) * 1000 / ih)),
      ],
      enabled: e.enabled, focused: e.focused, sensitive: e.sensitive,
      windowId: windowId || null, domOnly: true,
    };
  });
}

function validateScene(scene) {
  const errors = [];
  if (!scene || scene.version !== 1) errors.push("version");
  if (!scene || !scene.sceneId) errors.push("sceneId");
  if (!scene || !scene.desktopEpoch) errors.push("desktopEpoch");
  if (!scene || !scene.display || scene.display.coordinateSpace !== "normalized-1000") errors.push("display");
  const refs = new Set();
  for (const el of (scene && scene.elements) || []) {
    if (!/^e\d+$/.test(el.ref) || refs.has(el.ref)) errors.push("ref:" + el.ref);
    refs.add(el.ref);
    if (!Array.isArray(el.bounds) || el.bounds.length !== 4 ||
        el.bounds.some((n) => !Number.isFinite(n) || n < 0 || n > 1000)) errors.push("bounds:" + el.ref);
    if (el.sensitive && el.label !== "[sensitive]") errors.push("sensitive-label:" + el.ref);
  }
  if (scene && scene.elements.length > MAX_ELEMENTS) errors.push("too-many-elements");
  if (scene && Buffer.byteLength(JSON.stringify(scene), "utf8") > MAX_SCENE_BYTES) errors.push("too-large");
  return { ok: errors.length === 0, errors };
}

module.exports = {
  MAX_ELEMENTS, MAX_SCENE_BYTES, AX_MAX_NODES, DOM_MAX_CANDIDATES, OCR_TIMEOUT_MS,
  TEXT_TOKEN_TARGET, TEXT_TOKEN_MAX,
  normalizeRole, isSensitive, normalizeBounds, roiToDesktop, boundsIou,
  mergeElements, diffScenes, buildScene, renderSceneText, estimateTokens,
  needsOcr, createOcrCache, calibrateDom, domCandidates, validateScene,
};
