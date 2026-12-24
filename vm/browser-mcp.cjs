#!/usr/bin/env node
// browser-local MCP (docs/notes/04): drives the VM's own Chromium over CDP on 127.0.0.1:9222,
// so DOM actions happen on the desktop the user watches. No dependencies; uses Node's WebSocket.
"use strict";

const CDP = "http://127.0.0.1:" + (process.env.WINKIT_CDP_PORT || "9222");

// Fast browser primitives live in browser-fast.cjs. The embedded single-file
// fallback only ships the classic vm files, so degrade instead of crashing.
let fast = null;
try { fast = require("./browser-fast.cjs"); } catch (e) { fast = null; }
// Ref map from the latest compact snapshot; batch steps resolve @eN through it.
let lastRefMap = null;
let lastSnapshot = null;
let lastAxSnapshot = null;

async function pageTarget() {
  const list = await (await fetch(CDP + "/json/list")).json();
  const page = list.find((t) => t.type === "page" && !/^devtools:/.test(t.url));
  if (page) return page;
  const created = await (await fetch(CDP + "/json/new?about:blank", { method: "PUT" })).json();
  return created;
}

// Persistent CDP session (mini-Skydive): one WebSocket reused across tool
// calls instead of connect/handshake per call. A dead session (tab closed,
// Chromium restart) is dropped and re-established once per call.
let cdpSession = null;
async function openSession() {
  const target = await pageTarget();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("CDP websocket failed")); });
  let id = 0;
  const pending = new Map();
  const events = [];
  const session = { ws, targetId: target.id, events, dead: false, calls: 0 };
  ws.onmessage = (m) => {
    const msg = JSON.parse(String(m.data));
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    else if (msg.method) events.push(msg);
  };
  ws.onclose = () => {
    session.dead = true;
    if (cdpSession === session) cdpSession = null;
    // In-flight commands are UNCERTAIN (may have landed): fail fast, never
    // auto-retry them. Only a command refused before sending may reconnect.
    for (const settle of pending.values()) settle({ error: { message: "CDP connection lost mid-command (uncertain, not retried)" } });
    pending.clear();
  };
  session.send = (method, params = {}) => new Promise((res, rej) => {
    if (session.dead) return rej(new Error("CDP session closed"));
    const i = ++id;
    const t = setTimeout(() => { pending.delete(i); rej(new Error("CDP timeout: " + method)); }, 20000);
    pending.set(i, (msg) => { clearTimeout(t); msg.error ? rej(new Error(msg.error.message)) : res(msg.result); });
    try { ws.send(JSON.stringify({ id: i, method, params })); } catch (e) { clearTimeout(t); pending.delete(i); rej(e); }
  });
  return session;
}
async function withPage(fn) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!cdpSession || cdpSession.dead) cdpSession = await openSession();
    const session = cdpSession;
    session.calls++;
    try {
      return await fn(session.send, session.events);
    } catch (e) {
      // Only transport death earns a reconnect+retry; page errors are real.
      // Retry is safe here because a dead socket means the command may not
      // have landed — but a landed click retried could double-act, so only
      // retry when the socket died before/without a CDP response timeout.
      const transport = /CDP session closed|websocket/i.test(String(e && e.message));
      try { session.ws.close(); } catch (err) {}
      if (cdpSession === session) cdpSession = null;
      if (!transport || attempt === 1) throw e;
    }
  }
}

async function evaluate(send, expression) {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + " " + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || ""));
  return r.result ? r.result.value : undefined;
}

const SNAPSHOT_JS = `(() => {
  const sel = 'a,button,input,textarea,select,[role=button],[role=link],[role=tab],[role=menuitem],[contenteditable=true]';
  const els = Array.from(document.querySelectorAll(sel)).filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).slice(0, 150);
  els.forEach((e, i) => e.setAttribute('data-winkit-ref', 'e' + (i + 1)));
  return { url: location.href, title: document.title, canvas: document.querySelectorAll('canvas').length,
    elements: els.map((e, i) => ({ ref: 'e' + (i + 1), tag: e.tagName.toLowerCase(), role: e.getAttribute('role') || undefined,
      text: (e.innerText || e.value || e.getAttribute('aria-label') || e.getAttribute('placeholder') || '').trim().slice(0, 80) })) };
})()`;

// SceneV1 DOM evidence (Astra Worker 03): read-only extraction of visible actionable
// elements from the foreground tab. Fixed script — no caller-supplied JS is evaluated.
// Rects are CSS px relative to the viewport; scene.cjs calibrates them to the desktop
// or marks them domOnly. Password values are never read.
const DOM_SCENE_JS = `(() => {
  const sel = 'a,button,input,textarea,select,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[contenteditable=true],h1,h2,h3,[role=dialog],[role=alertdialog]';
  const els = Array.from(document.querySelectorAll(sel)).filter(e => {
    const r = e.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    if (r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) return false;
    const s = getComputedStyle(e);
    return s.visibility !== 'hidden' && s.display !== 'none';
  }).slice(0, 150);
  const labelOf = (e) => {
    const type = (e.getAttribute('type') || '').toLowerCase();
    if (type === 'password') return '[sensitive]';
    return (e.getAttribute('aria-label') || e.innerText || e.getAttribute('placeholder') ||
      e.getAttribute('title') || (e.tagName === 'INPUT' ? '' : e.value) || '').trim().slice(0, 120);
  };
  return {
    url: location.href, title: document.title,
    visibility: document.visibilityState, hasFocus: document.hasFocus(),
    viewport: { innerWidth, innerHeight, outerWidth, outerHeight, screenX, screenY,
      devicePixelRatio: window.devicePixelRatio || 1 },
    elements: els.map(e => {
      const r = e.getBoundingClientRect();
      const type = (e.getAttribute('type') || '').toLowerCase();
      return {
        tag: e.tagName.toLowerCase(),
        role: e.getAttribute('role') || (type === 'checkbox' ? 'checkbox' : type === 'radio' ? 'radio' : undefined),
        inputType: type || undefined,
        label: labelOf(e),
        rect: { x: r.x, y: r.y, w: r.width, h: r.height },
        enabled: e.disabled === true ? false : (e.getAttribute('aria-disabled') === 'true' ? false : true),
        focused: document.activeElement === e,
        sensitive: type === 'password',
      };
    }),
  };
})()`;

// DOM scene from the foreground Chromium tab only. A background/hidden tab yields
// status "unavailable" rather than evidence from a page the user is not looking at.
async function domScene() {
  try {
    const r = await withPage((send) => evaluate(send, DOM_SCENE_JS));
    if (!r || r.visibility !== "visible") {
      return { status: "unavailable", elements: [], viewport: (r && r.viewport) || null, title: (r && r.title) || "" };
    }
    return { status: "ok", elements: r.elements || [], viewport: r.viewport, title: r.title || "", url: r.url || "" };
  } catch (e) {
    return { status: /timeout/i.test(String(e && e.message)) ? "timeout" : "unavailable", elements: [], viewport: null, title: "" };
  }
}

const refExpr = (ref, body) => {
  // Accept both the classic "e12" and the compact-snapshot "@e12" spelling.
  const normalized = String(ref == null ? "" : ref).trim().replace(/^@/, "");
  if (!/^e\d{1,4}$/.test(normalized)) throw new Error("ref must look like e12 or @e12");
  return "(() => { const el = document.querySelector('[data-winkit-ref=\"" + normalized + "\"]'); if (!el) return { miss: true }; " + body + " })()";
};


// ── AX snapshot + screenshot fallback (mini-Skydive) ──
async function axSnapshot(send, a) {
  await send("Accessibility.enable");
  const [tree, info] = await Promise.all([
    send("Accessibility.getFullAXTree"),
    evaluate(send, "({url: location.href, title: document.title, canvas: document.querySelectorAll('canvas').length})"),
  ]);
  return fast.formatAxSnapshot(tree.nodes || [], { url: info.url, title: info.title, canvas: info.canvas, maxElements: a.maxElements });
}
async function screenshotFallback(send, reason) {
  const shot = await send("Page.captureScreenshot", { format: "jpeg", quality: 55 });
  const data = String(shot.data || "");
  // Cap inline payload: an oversized frame is reported, not dumped into context.
  if (data.length > 900000) return { fallback: reason, screenshotOmitted: "oversized:" + data.length };
  return { fallback: reason, screenshot: { mime: "image/jpeg", dataUrl: "data:image/jpeg;base64," + data } };
}
// Actuate an AX ref by backendDOMNodeId: scroll, box-model center, real Input
// events (not el.click()) so canvas-adjacent/framework handlers see a user.
async function backendClick(send, backendNodeId) {
  await send("DOM.scrollIntoViewIfNeeded", { backendNodeId }).catch(() => {});
  const box = await send("DOM.getBoxModel", { backendNodeId });
  const q = box && box.model && box.model.content;
  if (!q || q.length < 8) throw new Error("AX element has no box (hidden?)");
  const x = (q[0] + q[2] + q[4] + q[6]) / 4, y = (q[1] + q[3] + q[5] + q[7]) / 4;
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  return { clicked: true, x: Math.round(x), y: Math.round(y) };
}
async function backendType(send, backendNodeId, text) {
  await send("DOM.focus", { backendNodeId });
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", modifiers: 2 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", modifiers: 2 });
  await send("Input.insertText", { text: String(text || "") });
  return { typed: true };
}
function backendIdFor(ref) {
  const entry = lastRefMap && lastRefMap["@" + String(ref || "").replace(/^@/, "")];
  return entry && Number.isFinite(entry.backendNodeId) ? entry.backendNodeId : null;
}

const STEP_SCHEMA = {
  type: "object",
  properties: {
    action: { type: "string", enum: ["fill", "click", "press", "select", "wait_for_selector", "wait_ms"] },
    target: { type: "string", description: "@eN ref from browser_compact_snapshot or a CSS selector." },
    text: { type: "string", description: "fill text, or the key for press." },
    key: { type: "string", description: "press key, e.g. Enter." },
    value: { type: "string", description: "select option value." },
    values: { type: "array", items: { type: "string" }, description: "select option values (multi-select)." },
    ms: { type: "number", description: "wait_ms duration." },
    timeoutMs: { type: "number", description: "wait_for_selector timeout." },
    state: { type: "string", enum: ["attached", "visible", "hidden"], description: "wait_for_selector state (default visible)." },
  },
  required: ["action"],
};

// Only advertise the fast tools when browser-fast.cjs is available in this install.
const FAST_TOOLS = [
  { name: "browser_compact_snapshot", description: "Compact semantic snapshot of the VM Chromium tab: visible interactive elements get short refs (@e1, @e2...) with role, accessible label, value/state and rounded bounding boxes. Far fewer tokens than raw HTML; reuse refs with browser_click, browser_type or batch_browser_steps.", inputSchema: { type: "object", properties: { maxElements: { type: "integer" }, maxLabel: { type: "integer" }, maxValue: { type: "integer" }, diff: { type: "boolean", description: "true: return only changes vs the previous snapshot of the same URL (far fewer tokens); falls back to full snapshot on URL change." } } } },
  { name: "batch_browser_steps", description: "Run several browser steps in one call: fill, click, press, select, wait_for_selector, wait_ms. Targets are @eN refs from browser_compact_snapshot or CSS selectors. Returns per-step results and aborts on the first error by default.", inputSchema: { type: "object", properties: { steps: { type: "array", items: STEP_SCHEMA, minItems: 1, maxItems: 25 }, abortOnError: { type: "boolean", description: "false keeps going after a failed step (default true)." }, diff: { type: "boolean", description: "true: append ONE trailing AX diff after the batch instead of re-snapshotting per step." } }, required: ["steps"] } },
  { name: "browser_ax_snapshot", description: "Accessibility-tree snapshot of the VM Chromium tab (CDP Accessibility.getFullAXTree): interactive elements with @eN refs actuated by backendNodeId via real Input events. Prefer over screenshots; diff:true returns only changes vs previous AX snapshot. screenshot:'auto' (default) attaches a JPEG only when AX cannot ground the page (empty/canvas/unnamed).", inputSchema: { type: "object", properties: { maxElements: { type: "integer" }, diff: { type: "boolean" }, screenshot: { type: "string", enum: ["auto", "always", "never"] } } } },
  { name: "extract_structured_content", description: "Extract clean readable text, tables (headers + rows) and links from the VM Chromium tab under a strict character budget, with explicit truncation markers.", inputSchema: { type: "object", properties: { maxChars: { type: "integer" }, maxTables: { type: "integer" }, maxTableRows: { type: "integer" }, maxLinks: { type: "integer" } } } },
];

const TOOLS = [
  { name: "browser_navigate", description: "Navigate the VM Chromium tab to a URL.", inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } },
  { name: "browser_snapshot", description: "List interactive DOM elements in the VM Chromium tab with refs (e1, e2...). Reports canvas count; canvases/WebGL need computer_act.", inputSchema: { type: "object", properties: {} } },
  { name: "browser_click", description: "Click an element by ref from browser_snapshot or browser_compact_snapshot.", inputSchema: { type: "object", properties: { ref: { type: "string" } }, required: ["ref"] } },
  { name: "browser_type", description: "Focus an element by ref and type text (replaces existing value).", inputSchema: { type: "object", properties: { ref: { type: "string" }, text: { type: "string" }, submit: { type: "boolean" } }, required: ["ref", "text"] } },
  { name: "browser_read", description: "Return visible text of the page (truncated).", inputSchema: { type: "object", properties: {} } },
  { name: "browser_dom_scene", description: "Read-only SceneV1 DOM evidence from the foreground tab: visible actionable elements with viewport rects, roles, labels, enabled/focused/sensitive flags, plus viewport geometry for desktop calibration. No page mutation.", inputSchema: { type: "object", properties: {} } },
].concat(fast ? FAST_TOOLS : []);

async function call(name, a) {
  if (name === "browser_navigate") {
    const url = String(a.url || "");
    if (!/^(https?:|file:|about:)/.test(url)) throw new Error("only http(s), file and about URLs are allowed");
    return withPage(async (send) => { await send("Page.enable"); await send("Page.navigate", { url }); await new Promise((r) => setTimeout(r, 800)); return { url: await evaluate(send, "location.href"), title: await evaluate(send, "document.title") }; });
  }
  if (name === "browser_snapshot") return withPage(async (send) => {
    const r = await evaluate(send, SNAPSHOT_JS);
    if (r && Array.isArray(r.elements)) {
      const map = {};
      for (const el of r.elements) if (el && el.ref) map["@" + el.ref] = { selector: '[data-winkit-ref="' + el.ref + '"]' };
      lastRefMap = map;
    }
    return r;
  });
  if (name === "browser_dom_scene") return domScene();
  if (name === "browser_compact_snapshot") {
    if (!fast) throw new Error("browser-fast.cjs is unavailable in this install");
    return withPage(async (send) => {
      const snap = await fast.buildCompactDomSnapshot({ evaluate: (expr) => evaluate(send, expr) }, a);
      lastRefMap = snap.refMap;
      const prev = lastSnapshot;
      lastSnapshot = snap;
      if (a && a.diff && prev && typeof fast.diffCompactSnapshots === "function") {
        const d = fast.diffCompactSnapshots(prev, snap);
        if (d.diffable && d.text.length < snap.text.length) return { url: snap.url, title: snap.title, count: snap.count, total: snap.total, diff: true, changed: d.changed, added: d.added, removed: d.removed, unchanged: d.unchanged, text: d.text, refMap: snap.refMap };
      }
      return snap;
    });
  }
  if (name === "browser_ax_snapshot") {
    if (!fast) throw new Error("browser-fast.cjs is unavailable in this install");
    return withPage(async (send) => {
      const snap = await axSnapshot(send, a);
      lastRefMap = snap.refMap;
      const prev = lastAxSnapshot;
      lastAxSnapshot = snap;
      let out = snap;
      if (a && a.diff && prev) {
        const d = fast.diffCompactSnapshots(prev, snap);
        if (d.diffable && d.text.length < snap.text.length) out = { url: snap.url, title: snap.title, count: snap.count, total: snap.total, source: "ax", diff: true, changed: d.changed, added: d.added, removed: d.removed, unchanged: d.unchanged, text: d.text, refMap: snap.refMap };
      }
      const mode = (a && a.screenshot) || "auto";
      const verdict = fast.needsScreenshotFallback(snap);
      if (mode === "always" || (mode === "auto" && verdict.needed)) {
        Object.assign(out, await screenshotFallback(send, verdict.reason || "requested"));
      }
      return out;
    });
  }
  if (name === "batch_browser_steps") {
    if (!fast) throw new Error("browser-fast.cjs is unavailable in this install");
    return withPage(async (send) => {
      const page = fast.createDomPageAdapter((expr) => evaluate(send, expr));
      const domClick = page.click, domFill = page.fill;
      page.click = async (target, step) => { const id = backendIdFor(target); return id != null ? backendClick(send, id) : domClick(target, step); };
      page.fill = async (target, text) => { const id = backendIdFor(target); return id != null ? backendType(send, id, text) : domFill(target, text); };
      const result = await fast.runBatchSteps(a.steps, page, { refMap: lastRefMap, abortOnError: a.abortOnError, maxSteps: 25 });
      if (a && a.diff) {
        try {
          const snap = await axSnapshot(send, {});
          const d = lastAxSnapshot ? fast.diffCompactSnapshots(lastAxSnapshot, snap) : null;
          lastAxSnapshot = snap; lastRefMap = snap.refMap;
          result.ax = d && d.diffable && d.text.length < snap.text.length
            ? { diff: true, changed: d.changed, added: d.added, removed: d.removed, unchanged: d.unchanged, text: d.text, refMap: snap.refMap }
            : { diff: false, count: snap.count, text: snap.text, refMap: snap.refMap };
        } catch (e) { result.axError = String(e.message || e); }
      }
      return result;
    });
  }
  if (name === "extract_structured_content") {
    if (!fast) throw new Error("browser-fast.cjs is unavailable in this install");
    return withPage((send) => fast.extractStructuredContent({ evaluate: (expr) => evaluate(send, expr) }, a));
  }
  if (name === "browser_click") return withPage(async (send) => { const id = backendIdFor(a.ref); return id != null ? backendClick(send, id) : evaluate(send, refExpr(a.ref, "el.scrollIntoView({block:'center'}); el.click(); return { clicked: true };")); });
  if (name === "browser_type") return withPage(async (send) => { const id = backendIdFor(a.ref); if (id != null) { const r = await backendType(send, id, a.text); if (a.submit) { await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter" }); await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter" }); } return r; } return evaluate(send, refExpr(a.ref, "el.focus(); if ('value' in el) { el.value = " + JSON.stringify(String(a.text || "")) + "; el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true})); } else { el.textContent = " + JSON.stringify(String(a.text || "")) + "; } " + (a.submit ? "el.form && el.form.requestSubmit ? el.form.requestSubmit() : el.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}));" : "") + " return { typed: true };")); });
  if (name === "browser_read") return withPage(async (send) => ({ url: await evaluate(send, "location.href"), text: String(await evaluate(send, "document.body ? document.body.innerText : ''")).slice(0, 12000) }));
  throw new Error("unknown tool " + name);
}

// MCP protocol revisions these servers implement; unknown/newer requests get the newest supported one.
const SUPPORTED_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
function negotiateProtocolVersion(requested) {
  return typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[SUPPORTED_PROTOCOL_VERSIONS.length - 1];
}
const out = (m) => process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: "2.0" }, m)) + "\n");
async function handle(msg) {
  if (msg.id === undefined || msg.id === null) return;
  const id = msg.id;
  if (msg.method === "initialize") return out({ id, result: { protocolVersion: negotiateProtocolVersion(msg.params && msg.params.protocolVersion), capabilities: { tools: {} }, serverInfo: { name: "browser-local", version: "1.0.0" } } });
  if (msg.method === "tools/list") return out({ id, result: { tools: TOOLS } });
  if (msg.method === "ping") return out({ id, result: {} });
  if (msg.method === "tools/call") {
    const p = msg.params || {};
    try {
      const r = await call(p.name, p.arguments || {});
      return out({ id, result: { content: [{ type: "text", text: JSON.stringify(r) }], isError: !!(r && r.miss) } });
    } catch (e) {
      return out({ id, result: { isError: true, content: [{ type: "text", text: String(e.message || e) }] } });
    }
  }
  out({ id, error: { code: -32601, message: "method not found" } });
}
let buf = "";
// Only serve stdio when executed as an MCP server; importing for tests must not hold stdin open.
if (require.main === module) process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line) { try { handle(JSON.parse(line)); } catch (e) {} }
  }
});

module.exports = Object.assign(module.exports || {}, { negotiateProtocolVersion, domScene, DOM_SCENE_JS });
