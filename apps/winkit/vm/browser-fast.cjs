#!/usr/bin/env node
// Fast browser-control primitives for the VM Chromium tab.
//
// Everything here is deliberately split in two halves:
//   * in-page collectors  -- plain functions stringified into Runtime.evaluate
//   * pure formatters      -- take the collector's JSON and shape it for an LLM
//
// That split keeps token budgeting, ref maps and state rendering unit-testable
// with fake page objects: no browser, X server, network or timers are needed.
"use strict";

/* ───────────────────────────── compact DOM snapshot ───────────────────────────── */

// Selector is intentionally broad; collectCompactDom() filters by computed role
// so custom widgets that only expose an ARIA role are still discovered.
const COMPACT_CANDIDATE_SELECTOR =
  "a,button,input,select,textarea,summary,[role],[contenteditable]";

const INTERACTIVE_ROLES = {
  button: true, link: true, checkbox: true, radio: true, switch: true, tab: true,
  menuitem: true, menuitemcheckbox: true, menuitemradio: true, option: true,
  slider: true, spinbutton: true, textbox: true, searchbox: true, combobox: true,
  listbox: true, treeitem: true, gridcell: true,
};

/**
 * In-page collector. Runs inside Chromium via Runtime.evaluate.
 *
 * Assigns data-winkit-ref="eN" to every visible interactive element so later
 * steps can target `[data-winkit-ref="eN"]`, and returns a compact descriptor
 * per element: role, accessible name, value/state, rounded viewport rect.
 */
function collectCompactDom(options) {
  options = options || {};
  var maxElements = options.maxElements != null ? options.maxElements : 150;
  var maxLabel = options.maxLabel != null ? options.maxLabel : 80;
  var maxValue = options.maxValue != null ? options.maxValue : 120;
  var doc = document;
  var win = window;
  var vw = win.innerWidth || 0;
  var vh = win.innerHeight || 0;
  var ROLES = {
    button: 1, link: 1, checkbox: 1, radio: 1, switch: 1, tab: 1,
    menuitem: 1, menuitemcheckbox: 1, menuitemradio: 1, option: 1,
    slider: 1, spinbutton: 1, textbox: 1, searchbox: 1, combobox: 1,
    listbox: 1, treeitem: 1, gridcell: 1
  };

  function clean(s) {
    return String(s == null ? "" : s).replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  }
  function clip(s, n) {
    s = String(s == null ? "" : s);
    return s.length > n ? s.slice(0, n - 1) + "\u2026" : s;
  }
  function textOf(node) {
    if (!node) return "";
    return clean(node.innerText != null ? node.innerText : node.textContent);
  }
  function cssEscape(value) {
    if (win.CSS && win.CSS.escape) return win.CSS.escape(String(value));
    return String(value).replace(/["\\]/g, "\\$&");
  }

  function implicitRole(el, tag, type) {
    if (tag === "a") return el.hasAttribute("href") ? "link" : null;
    if (tag === "button") return "button";
    if (tag === "summary") return "button";
    if (tag === "select") return el.multiple ? "listbox" : "combobox";
    if (tag === "textarea") return "textbox";
    if (el.isContentEditable) return "textbox";
    if (tag !== "input") return null;
    if (type === "checkbox") return "checkbox";
    if (type === "radio") return "radio";
    if (type === "range") return "slider";
    if (type === "number") return "spinbutton";
    if (type === "search") return "searchbox";
    if (type === "submit" || type === "button" || type === "reset" || type === "image") return "button";
    if (type === "hidden") return null;
    return "textbox";
  }

  function roleOf(el) {
    var explicit = clean(el.getAttribute("role")).split(" ")[0];
    if (explicit) return explicit;
    return implicitRole(el, el.tagName.toLowerCase(), (el.getAttribute("type") || "").toLowerCase());
  }

  function isVisible(el, rect) {
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;
    if (rect.bottom < 0 || rect.right < 0 || rect.top > vh || rect.left > vw) return false;
    var style = win.getComputedStyle ? win.getComputedStyle(el) : null;
    if (style && (style.visibility === "hidden" || style.display === "none" || style.opacity === "0")) return false;
    if (el.closest && el.closest('[aria-hidden="true"],[inert]')) return false;
    return true;
  }

  function labelOf(el, tag, type, role) {
    if (type === "password") return "[sensitive]";
    var by = clean(el.getAttribute("aria-labelledby"));
    if (by) {
      var parts = by.split(" ").map(function (id) { return textOf(doc.getElementById(id)); }).filter(Boolean);
      if (parts.length) return clip(parts.join(" "), maxLabel);
    }
    var aria = clean(el.getAttribute("aria-label"));
    if (aria) return clip(aria, maxLabel);
    var alt = clean(el.getAttribute("alt"));
    if (alt) return clip(alt, maxLabel);
    if (el.id) {
      var forLabel = doc.querySelector('label[for="' + cssEscape(el.id) + '"]');
      var forText = textOf(forLabel);
      if (forText) return clip(forText, maxLabel);
    }
    var wrapping = el.closest ? el.closest("label") : null;
    var wrapText = textOf(wrapping);
    if (wrapText) return clip(wrapText, maxLabel);
    var inner = textOf(el);
    if (inner) return clip(inner, maxLabel);
    var placeholder = clean(el.getAttribute("placeholder"));
    if (placeholder) return clip(placeholder, maxLabel);
    var title = clean(el.getAttribute("title"));
    if (title) return clip(title, maxLabel);
    if ((type === "submit" || type === "button" || type === "reset") && el.value) return clip(el.value, maxLabel);
    if (role === "img" && alt) return clip(alt, maxLabel);
    return "";
  }

  function valueOf(el, tag, type) {
    if (type === "password") return null;
    if (type === "checkbox" || type === "radio") return null;
    if (type === "file") return el.files ? el.files.length + " file(s)" : "";
    if (tag === "select") {
      if (el.multiple) {
        var selected = [];
        for (var i = 0; i < el.options.length; i++) if (el.options[i].selected) selected.push(el.options[i].value);
        return selected;
      }
      return el.value;
    }
    if (tag === "input" || tag === "textarea") return el.value;
    if (el.isContentEditable) return textOf(el);
    return null;
  }

  function stateOf(el, tag, type, role) {
    var state = {};
    var checkable = type === "checkbox" || type === "radio" || role === "checkbox" || role === "radio" || role === "switch";
    if (checkable) state.checked = el.indeterminate ? "mixed" : !!el.checked;
    var ariaChecked = el.getAttribute("aria-checked");
    if (ariaChecked != null) state.checked = ariaChecked;
    var pairs = [["aria-selected", "selected"], ["aria-expanded", "expanded"], ["aria-pressed", "pressed"], ["aria-current", "current"]];
    for (var i = 0; i < pairs.length; i++) {
      var raw = el.getAttribute(pairs[i][0]);
      if (raw != null) state[pairs[i][1]] = raw === "true" ? true : raw === "false" ? false : raw;
    }
    if (el.disabled === true || el.getAttribute("aria-disabled") === "true") state.disabled = true;
    if (el.required === true || el.getAttribute("aria-required") === "true") state.required = true;
    if (el.readOnly === true || el.getAttribute("aria-readonly") === "true") state.readonly = true;
    if (doc.activeElement === el) state.focused = true;
    if (tag === "select" && el.multiple) state.multiple = true;
    return state;
  }

  var nodes = [];
  try {
    nodes = Array.prototype.slice.call(doc.querySelectorAll("a,button,input,select,textarea,summary,[role],[contenteditable]"));
  } catch (e) {
    nodes = [];
  }
  var seen = [];
  for (var n = 0; n < nodes.length; n++) {
    var el = nodes[n];
    var tag = el.tagName ? el.tagName.toLowerCase() : "";
    var type = (el.getAttribute("type") || "").toLowerCase();
    if (type === "hidden") continue;
    var role = roleOf(el);
    var interactive = (role && ROLES[role]) || tag === "input" || (tag === "a" && el.hasAttribute("href")) ||
      tag === "button" || tag === "select" || tag === "textarea" || tag === "summary" || el.isContentEditable;
    if (!interactive) continue;
    var rect = el.getBoundingClientRect();
    if (!isVisible(el, rect)) continue;
    seen.push({ el: el, tag: tag, type: type, role: role || tag, rect: rect });
  }
  var total = seen.length;
  var picked = seen.slice(0, maxElements);
  // Refs are per-snapshot: clear the previous generation first so eN is unique.
  try {
    var stale = doc.querySelectorAll("[data-winkit-ref]");
    for (var s = 0; s < stale.length; s++) stale[s].removeAttribute("data-winkit-ref");
  } catch (e) { /* no document mutation support */ }
  var elements = [];
  for (var p = 0; p < picked.length; p++) {
    var item = picked[p];
    var ref = "e" + (p + 1);
    try { item.el.setAttribute("data-winkit-ref", ref); } catch (e) { /* detached node */ }
    var value = valueOf(item.el, item.tag, item.type);
    var descriptor = {
      ref: ref,
      tag: item.tag,
      role: item.role,
      name: labelOf(item.el, item.tag, item.type, item.role),
      rect: {
        x: Math.round(item.rect.x), y: Math.round(item.rect.y),
        w: Math.round(item.rect.width), h: Math.round(item.rect.height)
      }
    };
    if (value != null && value !== "") {
      descriptor.value = Array.isArray(value) ? value.map(function (v) { return clip(v, maxValue); }) : clip(value, maxValue);
    }
    if (item.type) descriptor.inputType = item.type;
    if (item.type === "password") descriptor.sensitive = true;
    var state = stateOf(item.el, item.tag, item.type, item.role);
    if (Object.keys(state).length) descriptor.state = state;
    elements.push(descriptor);
  }
  return {
    url: doc.location ? doc.location.href : "",
    title: doc.title || "",
    viewport: { width: vw, height: vh, dpr: win.devicePixelRatio || 1 },
    canvas: doc.querySelectorAll("canvas").length,
    total: total,
    elements: elements
  };
}

function compactSnapshotExpression(options) {
  return "(" + collectCompactDom.toString() + ")(" + JSON.stringify(options || {}) + ")";
}

function normalizeRef(value) {
  var s = String(value == null ? "" : value).trim().toLowerCase();
  if (/^e\d{1,4}$/.test(s)) return "@" + s;
  if (/^@e\d{1,4}$/.test(s)) return s;
  throw new Error("ref must look like @e12");
}

function roundRect(rect) {
  if (!rect) return null;
  var num = function (v) { return Math.round(Number(v) || 0); };
  var x = num(rect.x), y = num(rect.y);
  var w = num(rect.w != null ? rect.w : rect.width);
  var h = num(rect.h != null ? rect.h : rect.height);
  return { x: x, y: y, w: w, h: h };
}

function normalizeElement(el, index) {
  el = el || {};
  var role = String(el.role || el.tag || "element");
  return {
    ref: normalizeRef(el.ref || "e" + (index + 1)),
    tag: el.tag ? String(el.tag) : "",
    role: role,
    name: el.name != null ? String(el.name) : el.label != null ? String(el.label) : "",
    value: el.value == null ? null : el.value,
    state: el.state && typeof el.state === "object" ? el.state : {},
    rect: roundRect(el.rect || el.boundingBox || null),
    sensitive: el.sensitive === true,
  };
}

const STATE_ORDER = ["checked", "selected", "expanded", "pressed", "current", "disabled", "required", "readonly", "focused", "multiple"];

function formatStateTokens(state) {
  if (!state) return "";
  var tokens = [];
  for (var i = 0; i < STATE_ORDER.length; i++) {
    var key = STATE_ORDER[i];
    if (!Object.prototype.hasOwnProperty.call(state, key)) continue;
    var value = state[key];
    if (key === "checked") {
      tokens.push(value === "mixed" ? "mixed" : value === true || value === "true" ? "checked" : value === false || value === "false" ? "unchecked" : key + "=" + value);
    } else if (key === "expanded") {
      tokens.push(value === true || value === "true" ? "expanded" : value === false || value === "false" ? "collapsed" : key + "=" + value);
    } else if (key === "pressed") {
      tokens.push(value === true || value === "true" ? "pressed" : value === "mixed" ? "pressed=mixed" : "not-pressed");
    } else if (key === "current") {
      tokens.push("current=" + value);
    } else if (value === true || value === "true") {
      tokens.push(key);
    } else if (value !== false && value !== "false") {
      tokens.push(key + "=" + value);
    }
  }
  return tokens.join(" ");
}

function quote(value) {
  return JSON.stringify(String(value));
}

function formatElementLine(element) {
  var parts = [element.ref, element.role];
  if (element.name) parts.push(quote(element.name));
  if (element.value != null && element.value !== "") {
    if (Array.isArray(element.value)) parts.push("= [" + element.value.map(quote).join(", ") + "]");
    else parts.push("= " + quote(element.value));
  }
  var state = formatStateTokens(element.state);
  if (state) parts.push(state);
  if (element.rect) parts.push("@" + element.rect.x + "," + element.rect.y + " " + element.rect.w + "x" + element.rect.h);
  return parts.join(" ");
}

function buildRefMap(elements) {
  var map = {};
  for (var i = 0; i < (elements || []).length; i++) {
    var e = elements[i] || {};
    var ref = normalizeRef(e.ref || "e" + (i + 1));
    map[ref] = {
      selector: '[data-winkit-ref="' + ref.slice(1) + '"]',
      tag: e.tag || "",
      role: e.role || "",
      name: e.name || "",
    };
  }
  return map;
}

/**
 * Pure formatter: raw collector JSON -> compact LLM-facing snapshot.
 * Returns { url, title, viewport, canvas, count, total, text, elements, refMap }.
 */
function formatCompactSnapshot(raw, options) {
  raw = raw || {};
  options = options || {};
  var maxElements = options.maxElements != null ? options.maxElements : 150;
  var source = Array.isArray(raw.elements) ? raw.elements : [];
  var elements = source.slice(0, maxElements).map(normalizeElement);
  var total = Number(raw.total);
  if (!Number.isFinite(total) || total < elements.length) total = source.length;
  var lines = [];
  lines.push("url: " + (raw.url || ""));
  if (raw.title) lines.push("title: " + String(raw.title).replace(/\s+/g, " ").trim());
  if (raw.viewport) {
    var vp = raw.viewport;
    lines.push("viewport: " + (vp.width || 0) + "x" + (vp.height || 0) + (vp.dpr && vp.dpr !== 1 ? " dpr=" + vp.dpr : ""));
  }
  if (raw.canvas) lines.push("canvas: " + raw.canvas);
  lines.push("elements: " + elements.length + (total > elements.length ? " of " + total : ""));
  for (var i = 0; i < elements.length; i++) lines.push(formatElementLine(elements[i]));
  if (total > elements.length) lines.push("\u2026[+" + (total - elements.length) + " more elements]");
  return {
    url: raw.url || "",
    title: raw.title || "",
    viewport: raw.viewport || null,
    canvas: raw.canvas || 0,
    count: elements.length,
    total: total,
    text: lines.join("\n"),
    elements: elements,
    refMap: buildRefMap(elements),
  };
}


/**
 * Diff two compact snapshots of the SAME url. Agents re-snapshot after every
 * action; resending 100+ unchanged element lines is the dominant token cost
 * of browser operation. Identity is role+name+occurrence (refs are positional
 * and shift when elements come/go); value/state/rect changes are "~" lines
 * carrying the NEW ref so the agent can act on them immediately.
 * Returns { diffable, changed, added, removed, text }.
 */
function diffCompactSnapshots(prev, next) {
  if (!prev || !next || prev.url !== next.url) return { diffable: false, changed: 0, added: 0, removed: 0, text: "" };
  function keyed(elements) {
    var seen = {}, map = {};
    (elements || []).forEach(function (e) {
      var base = e.role + "\u0000" + e.name;
      var n = seen[base] = (seen[base] || 0) + 1;
      map[base + "\u0000" + n] = e;
    });
    return map;
  }
  function sig(e) {
    return JSON.stringify([e.value, formatStateTokens(e.state), e.rect]);
  }
  var before = keyed(prev.elements), after = keyed(next.elements);
  var lines = [], added = 0, removed = 0, changed = 0, unchanged = 0;
  Object.keys(after).forEach(function (k) {
    if (!before[k]) { added++; lines.push("+ " + formatElementLine(after[k])); }
    else if (sig(before[k]) !== sig(after[k])) { changed++; lines.push("~ " + formatElementLine(after[k])); }
    else unchanged++;
  });
  Object.keys(before).forEach(function (k) {
    if (!after[k]) { removed++; lines.push("- " + before[k].role + (before[k].name ? " " + quote(before[k].name) : "")); }
  });
  var header = "diff vs previous snapshot: " + unchanged + " unchanged, " + changed + " changed, " + added + " added, " + removed + " removed (refs are current)";
  return { diffable: true, changed: changed, added: added, removed: removed, unchanged: unchanged, text: [header].concat(lines).join("\n") };
}

/**
 * Resolve a step target: "@e3"/"e3" via the last ref map, anything else is CSS.
 * With a populated map an unknown ref is an error (the page moved on); without
 * a map we fall back to the data attribute the collector installed.
 */
function resolveTarget(target, refMap) {
  var s = String(target == null ? "" : target).trim();
  if (!s) throw new Error("target is required");
  if (s.charAt(0) === "@" || /^e\d{1,4}$/i.test(s)) {
    var ref = normalizeRef(s);
    if (refMap && Object.prototype.hasOwnProperty.call(refMap, ref)) {
      var entry = refMap[ref];
      if (typeof entry === "string") return entry;
      if (entry && Number.isFinite(entry.backendNodeId)) return ref; // AX ref: CDP actuation by backendNodeId
      return entry.selector;
    }
    if (refMap && Object.keys(refMap).length) throw new Error("unknown ref " + ref + "; take a fresh compact snapshot");
    return '[data-winkit-ref="' + ref.slice(1) + '"]';
  }
  return s;
}

/**
 * High-level snapshot with dependency injection: `page` only needs evaluate().
 * Stores nothing globally; the returned refMap is what later steps consume.
 */
async function buildCompactDomSnapshot(page, options) {
  if (!page || typeof page.evaluate !== "function") throw new Error("page.evaluate is required");
  var raw = await page.evaluate(compactSnapshotExpression(options || {}));
  return formatCompactSnapshot(raw, options || {});
}


/* ─────────────────────── AX snapshot (mini-Skydive) ─────────────────────── */
// Real accessibility tree via CDP Accessibility.getFullAXTree, normalized to
// the same shape as the compact DOM snapshot so diff/batch/refs are shared.
// Clean-room pattern (Browser Use / Cua / MiniSkydive all expose AX-first
// observation; no code copied — see docs/MINI-SKYDIVE.md). Refs carry
// backendDOMNodeId: actuation goes through DOM/Input CDP, no selector guess.

const AX_INTERACTIVE_ROLES = {
  button: 1, link: 1, checkbox: 1, radio: 1, switch: 1, tab: 1, menuitem: 1,
  menuitemcheckbox: 1, menuitemradio: 1, option: 1, slider: 1, spinbutton: 1,
  textbox: 1, searchbox: 1, combobox: 1, listbox: 1, treeitem: 1, gridcell: 1,
};

function axProp(node, name) {
  const props = (node && node.properties) || [];
  for (let i = 0; i < props.length; i++) if (props[i].name === name) return props[i].value ? props[i].value.value : undefined;
  return undefined;
}

/**
 * Pure formatter: CDP AX nodes -> compact snapshot {source:"ax", text,
 * elements, refMap, count, total}. Ignored/non-interactive nodes drop;
 * masked values (password dots) are redacted, never echoed.
 */
function formatAxSnapshot(nodes, options) {
  options = options || {};
  const maxElements = options.maxElements != null ? options.maxElements : 150;
  const maxLabel = options.maxLabel != null ? options.maxLabel : 80;
  const maxValue = options.maxValue != null ? options.maxValue : 120;
  const clip = (v, n) => { const s = String(v == null ? "" : v).replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "\u2026" : s; };
  const picked = [];
  let total = 0;
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (!node || node.ignored) continue;
    const role = node.role && node.role.value ? String(node.role.value) : "";
    if (!AX_INTERACTIVE_ROLES[role]) continue;
    if (!Number.isFinite(node.backendDOMNodeId)) continue;
    total++;
    if (picked.length >= maxElements) continue;
    const name = clip(node.name && node.name.value, maxLabel);
    let value = node.value && node.value.value != null ? String(node.value.value) : null;
    let sensitive = false;
    if (value != null && /^[•*●]+$/.test(value.trim())) { value = "[sensitive]"; sensitive = true; }
    else if (value != null) value = clip(value, maxValue);
    if (value === "") value = null;
    const state = {};
    for (const key of ["checked", "selected", "expanded", "pressed", "disabled", "required", "readonly", "focused"]) {
      const v = axProp(node, key);
      if (v !== undefined) state[key] = v;
    }
    const current = axProp(node, "current");
    if (current !== undefined && current !== false) state.current = current;
    picked.push({
      ref: "@e" + (picked.length + 1), tag: "", role, name, value, state,
      rect: null, sensitive, backendNodeId: node.backendDOMNodeId,
    });
  }
  const lines = ["url: " + (options.url || "")];
  if (options.title) lines.push("title: " + clip(options.title, 200));
  if (options.canvas) lines.push("canvas: " + options.canvas);
  lines.push("elements: " + picked.length + (total > picked.length ? " of " + total : "") + " (ax)");
  for (const e of picked) lines.push(formatElementLine(e));
  if (total > picked.length) lines.push("\u2026[+" + (total - picked.length) + " more elements]");
  const refMap = {};
  for (const e of picked) refMap[e.ref] = { backendNodeId: e.backendNodeId, role: e.role, name: e.name };
  return {
    url: options.url || "", title: options.title || "", viewport: null,
    canvas: options.canvas || 0, count: picked.length, total,
    source: "ax", text: lines.join("\n"), elements: picked, refMap,
  };
}

/**
 * Screenshot is the fallback, not the loop: only when AX cannot ground the
 * page (no interactive nodes, canvas surface with almost no controls, or
 * mostly-unnamed controls a model cannot disambiguate).
 */
function needsScreenshotFallback(snapshot) {
  const count = snapshot ? snapshot.count || 0 : 0;
  if (!count) return { needed: true, reason: "empty" };
  if (snapshot.canvas > 0 && count < 3) return { needed: true, reason: "canvas" };
  const unnamed = (snapshot.elements || []).filter((e) => !e.name).length;
  if (count >= 3 && unnamed / count > 0.6) return { needed: true, reason: "unnamed" };
  return { needed: false, reason: null };
}

/* ─────────────────────────── structured content extraction ─────────────────────────── */

/**
 * In-page collector for readable text, tables-as-rows and links.
 * Bounded on the browser side too so a giant page cannot blow up the CDP reply.
 */
function collectStructuredContent(options) {
  options = options || {};
  var maxTables = options.maxTables || 20;
  var maxTableRows = options.maxTableRows || 50;
  var maxLinks = options.maxLinks || 200;
  var maxTextChars = options.maxTextChars || 40000;
  var doc = document;

  function clean(s) {
    return String(s == null ? "" : s).replace(/\u00a0/g, " ")
      .replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  var root = doc.querySelector('main,[role="main"],article') || doc.body;
  var text = clean(root ? (root.innerText != null ? root.innerText : root.textContent) : "");
  if (text.length > maxTextChars) text = text.slice(0, maxTextChars);

  var tables = [];
  var tableEls = doc.querySelectorAll("table");
  for (var ti = 0; ti < tableEls.length && tables.length < maxTables; ti++) {
    var table = tableEls[ti];
    var trs = table.querySelectorAll("tr");
    var rows = [];
    for (var ri = 0; ri < trs.length && rows.length < maxTableRows; ri++) {
      var cells = trs[ri].querySelectorAll("th,td");
      var row = [];
      for (var ci = 0; ci < cells.length; ci++) {
        row.push(clean(cells[ci].innerText != null ? cells[ci].innerText : cells[ci].textContent).slice(0, 500));
      }
      if (row.length) rows.push(row);
    }
    if (!rows.length) continue;
    var headers = [];
    if (trs[0] && trs[0].querySelectorAll("th").length && !trs[0].querySelectorAll("td").length) headers = rows.shift();
    var captionEl = table.querySelector("caption");
    tables.push({
      caption: captionEl ? clean(captionEl.textContent).slice(0, 200) : "",
      headers: headers,
      rows: rows,
      truncated: trs.length > rows.length + (headers.length ? 1 : 0)
    });
  }

  var links = [];
  var seen = {};
  var anchors = doc.querySelectorAll("a[href]");
  for (var ai = 0; ai < anchors.length && links.length < maxLinks; ai++) {
    var anchor = anchors[ai];
    var href = anchor.href || anchor.getAttribute("href") || "";
    if (!href || /^javascript:/i.test(href)) continue;
    var label = clean(anchor.innerText || anchor.getAttribute("aria-label") || anchor.getAttribute("title") || "").slice(0, 200);
    var key = href + "\u0000" + label;
    if (seen[key]) continue;
    seen[key] = 1;
    links.push({ text: label, href: href });
  }

  return {
    url: doc.location ? doc.location.href : "",
    title: doc.title || "",
    text: text,
    tables: tables,
    links: links,
  };
}

function structuredContentExpression(options) {
  return "(" + collectStructuredContent.toString() + ")(" + JSON.stringify(options || {}) + ")";
}

function fitText(text, cap, marker) {
  text = String(text == null ? "" : text);
  if (cap <= 0) return { text: "", kept: 0, truncated: text.length > 0 };
  if (text.length <= cap) return { text: text, kept: text.length, truncated: false };
  if (cap <= marker.length) return { text: text.slice(0, cap), kept: cap, truncated: true };
  var kept = cap - marker.length;
  return { text: text.slice(0, kept) + marker, kept: kept, truncated: true };
}

/**
 * Pure formatter with a strict total character budget.
 * Section shares (text 60%, tables 30%, links rest) roll over: an unused text
 * allocation becomes table room, unused table room becomes link room.
 */
function formatStructuredContent(raw, options) {
  raw = raw || {};
  options = options || {};
  var requested = options.maxChars != null ? Number(options.maxChars) : 8000;
  var limit = Number.isFinite(requested) ? Math.max(0, Math.floor(requested)) : 8000;
  var marker = options.marker || "\u2026[truncated]";
  var used = 0;
  var remaining = function () { return Math.max(0, limit - used); };
  var truncated = { text: false, tables: false, links: false };
  var markers = [];
  var rawTables = Array.isArray(raw.tables) ? raw.tables : [];
  var rawLinks = Array.isArray(raw.links) ? raw.links : [];

  // Sections that are absent hand their share to text so a text-only page can
  // use the whole budget instead of stopping at 60%.
  var textShare = Math.floor(limit * 0.6);
  var tableShare = Math.floor(limit * 0.3);
  var linkShare = limit - textShare - tableShare;
  if (!rawTables.length) { textShare += tableShare; tableShare = 0; }
  if (!rawLinks.length) textShare += linkShare;
  var rawText = String(raw.text || "");
  var textFit = fitText(rawText, Math.min(remaining(), textShare), marker);
  truncated.text = textFit.truncated;
  used += textFit.text.length;
  if (textFit.truncated) markers.push("text: " + marker + " (" + (rawText.length - textFit.kept) + " chars omitted)");

  var tableAllowance = Math.min(remaining(), tableShare + Math.max(0, textShare - textFit.text.length));
  var tableUsed = 0;
  var tables = [];
  for (var i = 0; i < rawTables.length; i++) {
    if (tableUsed >= tableAllowance) { truncated.tables = true; break; }
    var src = rawTables[i] || {};
    var caption = String(src.caption || "").slice(0, 200);
    var headers = (Array.isArray(src.headers) ? src.headers : []).map(String);
    var srcRows = Array.isArray(src.rows) ? src.rows : [];
    var rows = [];
    var cost = caption.length + headers.join("|").length + 4;
    if (cost > tableAllowance - tableUsed) { truncated.tables = true; break; }
    for (var r = 0; r < srcRows.length; r++) {
      var row = (Array.isArray(srcRows[r]) ? srcRows[r] : []).map(String);
      var rowCost = row.join("|").length + 1;
      if (cost + rowCost > tableAllowance - tableUsed) {
        var room = (tableAllowance - tableUsed) - cost;
        if (room > 8) {
          var partial = [];
          for (var c = 0; c < row.length && room > 0; c++) {
            if (row[c].length + 1 <= room) { partial.push(row[c]); room -= row[c].length + 1; }
            else { partial.push(row[c].slice(0, Math.max(0, room - 1))); room = 0; }
          }
          if (partial.length) rows.push(partial);
        }
        truncated.tables = true;
        break;
      }
      rows.push(row);
      cost += rowCost;
    }
    if (rows.length < srcRows.length || src.truncated) truncated.tables = true;
    tables.push({ caption: caption, headers: headers, rows: rows, truncated: rows.length < srcRows.length || !!src.truncated });
    tableUsed += cost;
    if (rows.length < srcRows.length) break;
  }
  used += tableUsed;
  if (truncated.tables) markers.push("tables: " + marker);

  var links = [];
  for (var l = 0; l < rawLinks.length; l++) {
    var link = rawLinks[l] || {};
    var text = String(link.text || "");
    var href = String(link.href || "");
    var need = text.length + href.length + 4;
    if (need <= remaining()) {
      links.push({ text: text, href: href });
      used += need;
      continue;
    }
    var roomLeft = remaining();
    if (roomLeft > 8) {
      var hrefRoom = Math.min(href.length, Math.floor(roomLeft / 2));
      var textRoom = Math.max(0, roomLeft - hrefRoom - 4);
      links.push({ text: text.slice(0, textRoom), href: href.slice(0, hrefRoom), truncated: true });
      used += textRoom + hrefRoom + 4;
    }
    truncated.links = true;
    break;
  }
  if (truncated.links) markers.push("links: " + marker);

  var tableRows = tables.reduce(function (n, t) { return n + t.rows.length; }, 0);
  return {
    url: raw.url || "",
    title: raw.title || "",
    text: textFit.text,
    tables: tables,
    links: links,
    counts: { textChars: textFit.text.length, tables: tables.length, tableRows: tableRows, links: links.length },
    truncated: truncated,
    markers: markers,
    budget: { limit: limit, used: used, remaining: Math.max(0, limit - used) },
  };
}

async function extractStructuredContent(page, options) {
  if (!page || typeof page.evaluate !== "function") throw new Error("page.evaluate is required");
  var raw = await page.evaluate(structuredContentExpression(options || {}));
  return formatStructuredContent(raw, options || {});
}

/* ───────────────────────────────── batch steps ───────────────────────────────── */

const BATCH_ACTIONS = ["fill", "click", "press", "select", "wait_for_selector", "wait_ms"];

function pageMethod(page, name) {
  if (!page || typeof page[name] !== "function") throw new Error("page adapter is missing " + name + "()");
  return page[name].bind(page);
}

/**
 * Execute fill/click/press/select/wait_for_selector/wait_ms steps in order.
 * Every step gets a result row; on the first failure the rest are marked
 * skipped unless {abortOnError:false}. Targets resolve through `refMap`.
 */
async function runBatchSteps(steps, page, options) {
  options = options || {};
  var maxSteps = options.maxSteps || 25;
  var abortOnError = options.abortOnError !== false;
  if (!Array.isArray(steps)) throw new Error("steps must be an array");
  if (!steps.length) throw new Error("steps must not be empty");
  if (steps.length > maxSteps) throw new Error("at most " + maxSteps + " steps per batch");
  var refMap = options.refMap || null;
  var defaultTimeoutMs = options.defaultTimeoutMs != null ? Number(options.defaultTimeoutMs) : 5000;
  var maxWaitMs = options.maxWaitMs != null ? Number(options.maxWaitMs) : 10000;
  var results = [];
  var aborted = false;

  for (var i = 0; i < steps.length; i++) {
    var step = steps[i] || {};
    var action = String(step.action || step.type || "").trim();
    var record = {
      index: i,
      action: action || null,
      target: step.target != null ? String(step.target) : null,
      ok: false,
    };
    if (aborted) {
      record.skipped = true;
      record.error = "skipped after earlier failure";
      results.push(record);
      continue;
    }
    try {
      if (BATCH_ACTIONS.indexOf(action) < 0) throw new Error('unknown action "' + action + '"');
      if (action === "wait_ms") {
        var ms = Number(step.ms != null ? step.ms : step.value != null ? step.value : 0);
        if (!Number.isFinite(ms) || ms < 0) throw new Error("wait_ms needs a non-negative ms");
        if (ms > maxWaitMs) throw new Error("wait_ms exceeds " + maxWaitMs);
        await pageMethod(page, "waitMs")(ms);
      } else if (action === "wait_for_selector") {
        var waitSelector = resolveTarget(step.target, refMap);
        var timeoutMs = Number(step.timeoutMs != null ? step.timeoutMs : defaultTimeoutMs);
        if (!Number.isFinite(timeoutMs) || timeoutMs < 0) throw new Error("timeoutMs must be >= 0");
        await pageMethod(page, "waitForSelector")(waitSelector, { timeoutMs: timeoutMs, state: step.state || "visible" });
      } else if (action === "click") {
        await pageMethod(page, "click")(resolveTarget(step.target, refMap), step);
      } else if (action === "fill") {
        if (step.text == null) throw new Error("fill needs text");
        await pageMethod(page, "fill")(resolveTarget(step.target, refMap), String(step.text));
      } else if (action === "press") {
        var key = String(step.key != null ? step.key : step.text != null ? step.text : "");
        if (!key) throw new Error("press needs a key");
        await pageMethod(page, "press")(key, step.target != null ? resolveTarget(step.target, refMap) : null);
      } else if (action === "select") {
        var values = Array.isArray(step.values) ? step.values.map(String) : step.value != null ? [String(step.value)] : null;
        if (!values || !values.length) throw new Error("select needs value or values");
        await pageMethod(page, "select")(resolveTarget(step.target, refMap), values);
      }
      record.ok = true;
    } catch (e) {
      record.ok = false;
      record.error = String((e && e.message) || e);
      if (abortOnError) aborted = true;
    }
    results.push(record);
  }

  var failed = results.filter(function (r) { return !r.ok && !r.skipped; }).length;
  return {
    ok: failed === 0,
    aborted: aborted,
    executed: results.filter(function (r) { return r.ok; }).length,
    total: steps.length,
    results: results,
  };
}

/* ────────────────────────────── CDP DOM page adapter ────────────────────────────── */

function assertHit(result, selector) {
  if (result && result.miss) throw new Error("no element matches " + selector);
  if (result && result.ok === false) throw new Error(result.error || "action failed for " + selector);
  return result;
}

/**
 * Build the page adapter used by runBatchSteps on top of a single
 * `evaluate(expression)` function (one CDP connection). Timers are injectable
 * so tests stay deterministic.
 */
function createDomPageAdapter(evaluate, options) {
  options = options || {};
  if (typeof evaluate !== "function") throw new Error("evaluate is required");
  var delay = options.delay || function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); };
  var now = options.now || function () { return Date.now(); };
  var pollMs = options.pollMs || 100;
  var sel = function (selector) { return JSON.stringify(String(selector)); };

  return {
    async click(selector) {
      var result = await evaluate("(() => { const el = document.querySelector(" + sel(selector) + "); if (!el) return {miss:true}; el.scrollIntoView({block:'center'}); if (typeof el.focus === 'function') el.focus(); el.click(); return {ok:true}; })()");
      return assertHit(result, selector);
    },
    async fill(selector, text) {
      var result = await evaluate("(() => { const el = document.querySelector(" + sel(selector) + "); if (!el) return {miss:true}; el.scrollIntoView({block:'center'}); if (typeof el.focus === 'function') el.focus(); const v = " + JSON.stringify(String(text)) + "; if ('value' in el) { el.value = v; } else { el.textContent = v; } el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true})); return {ok:true}; })()");
      return assertHit(result, selector);
    },
    async press(key, selector) {
      var targetExpr = selector == null ? "document.activeElement" : "document.querySelector(" + sel(selector) + ")";
      var result = await evaluate("(() => { const el = " + targetExpr + "; if (!el) return {miss:true}; if (typeof el.focus === 'function') el.focus(); const key = " + JSON.stringify(String(key)) + "; const init = {key: key, bubbles: true, cancelable: true}; const down = new KeyboardEvent('keydown', init); el.dispatchEvent(down); if (!down.defaultPrevented) { if (key === 'Enter' && el.form && typeof el.form.requestSubmit === 'function') el.form.requestSubmit(); else if (key.length === 1) el.dispatchEvent(new KeyboardEvent('keypress', init)); } el.dispatchEvent(new KeyboardEvent('keyup', init)); return {ok:true}; })()");
      return assertHit(result, selector == null ? "activeElement" : selector);
    },
    async select(selector, values) {
      var result = await evaluate("(() => { const el = document.querySelector(" + sel(selector) + "); if (!el) return {miss:true}; if (!el.options) return {ok:false, error:'element is not a select'}; const wanted = " + JSON.stringify((values || []).map(String)) + "; for (const opt of Array.from(el.options)) opt.selected = wanted.indexOf(opt.value) >= 0 || wanted.indexOf(opt.text) >= 0; el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true})); return {ok:true}; })()");
      return assertHit(result, selector);
    },
    async waitForSelector(selector, opts) {
      opts = opts || {};
      var timeoutMs = Math.max(0, Number(opts.timeoutMs) || 0);
      var state = opts.state || "visible";
      var deadline = now() + timeoutMs;
      var expression = "(() => { const el = document.querySelector(" + sel(selector) + "); if (!el) return {found:false, visible:false}; const r = el.getBoundingClientRect(); const s = getComputedStyle(el); const visible = r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; return {found:true, visible:visible}; })()";
      for (;;) {
        var result = await evaluate(expression);
        var found = !!(result && result.found);
        var visible = !!(result && result.visible);
        var done = state === "attached" ? found : state === "hidden" ? !visible : visible;
        if (done) return { ok: true, state: state };
        if (now() >= deadline) break;
        await delay(Math.min(pollMs, Math.max(0, deadline - now())));
      }
      throw new Error("timed out after " + timeoutMs + "ms waiting for " + selector + " (" + state + ")");
    },
    async waitMs(ms) {
      await delay(Math.max(0, Number(ms) || 0));
      return { ok: true };
    },
  };
}

module.exports = {
  COMPACT_CANDIDATE_SELECTOR,
  INTERACTIVE_ROLES,
  BATCH_ACTIONS,
  STATE_ORDER,
  collectCompactDom,
  compactSnapshotExpression,
  formatCompactSnapshot,
  buildCompactDomSnapshot,
  formatAxSnapshot,
  needsScreenshotFallback,
  buildRefMap,
  diffCompactSnapshots,
  normalizeRef,
  resolveTarget,
  collectStructuredContent,
  structuredContentExpression,
  formatStructuredContent,
  extractStructuredContent,
  runBatchSteps,
  createDomPageAdapter,
};
