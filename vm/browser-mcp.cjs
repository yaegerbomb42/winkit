#!/usr/bin/env node
// browser-local MCP (docs/notes/04): drives the VM's own Chromium over CDP on 127.0.0.1:9222,
// so DOM actions happen on the desktop the user watches. No dependencies; uses Node's WebSocket.
"use strict";

const CDP = "http://127.0.0.1:" + (process.env.WINKIT_CDP_PORT || "9222");

async function pageTarget() {
  const list = await (await fetch(CDP + "/json/list")).json();
  const page = list.find((t) => t.type === "page" && !/^devtools:/.test(t.url));
  if (page) return page;
  const created = await (await fetch(CDP + "/json/new?about:blank", { method: "PUT" })).json();
  return created;
}

async function withPage(fn) {
  const target = await pageTarget();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("CDP websocket failed")); });
  let id = 0;
  const pending = new Map();
  const events = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(String(m.data));
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    else if (msg.method) events.push(msg);
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    const t = setTimeout(() => { pending.delete(i); rej(new Error("CDP timeout: " + method)); }, 20000);
    pending.set(i, (msg) => { clearTimeout(t); msg.error ? rej(new Error(msg.error.message)) : res(msg.result); });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  try {
    return await fn(send, events);
  } finally {
    ws.close();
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
  if (!/^e\d{1,4}$/.test(String(ref))) throw new Error("ref must look like e12");
  return "(() => { const el = document.querySelector('[data-winkit-ref=\"" + ref + "\"]'); if (!el) return { miss: true }; " + body + " })()";
};

const TOOLS = [
  { name: "browser_navigate", description: "Navigate the VM Chromium tab to a URL.", inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } },
  { name: "browser_snapshot", description: "List interactive DOM elements in the VM Chromium tab with refs (e1, e2...). Reports canvas count; canvases/WebGL need computer_act.", inputSchema: { type: "object", properties: {} } },
  { name: "browser_click", description: "Click an element by ref from browser_snapshot.", inputSchema: { type: "object", properties: { ref: { type: "string" } }, required: ["ref"] } },
  { name: "browser_type", description: "Focus an element by ref and type text (replaces existing value).", inputSchema: { type: "object", properties: { ref: { type: "string" }, text: { type: "string" }, submit: { type: "boolean" } }, required: ["ref", "text"] } },
  { name: "browser_read", description: "Return visible text of the page (truncated).", inputSchema: { type: "object", properties: {} } },
  { name: "browser_dom_scene", description: "Read-only SceneV1 DOM evidence from the foreground tab: visible actionable elements with viewport rects, roles, labels, enabled/focused/sensitive flags, plus viewport geometry for desktop calibration. No page mutation.", inputSchema: { type: "object", properties: {} } },
];

async function call(name, a) {
  if (name === "browser_navigate") {
    const url = String(a.url || "");
    if (!/^(https?:|file:|about:)/.test(url)) throw new Error("only http(s), file and about URLs are allowed");
    return withPage(async (send) => { await send("Page.enable"); await send("Page.navigate", { url }); await new Promise((r) => setTimeout(r, 800)); return { url: await evaluate(send, "location.href"), title: await evaluate(send, "document.title") }; });
  }
  if (name === "browser_snapshot") return withPage((send) => evaluate(send, SNAPSHOT_JS));
  if (name === "browser_dom_scene") return domScene();
  if (name === "browser_click") return withPage((send) => evaluate(send, refExpr(a.ref, "el.scrollIntoView({block:'center'}); el.click(); return { clicked: true };")));
  if (name === "browser_type") return withPage((send) => evaluate(send, refExpr(a.ref, "el.focus(); if ('value' in el) { el.value = " + JSON.stringify(String(a.text || "")) + "; el.dispatchEvent(new Event('input', {bubbles:true})); el.dispatchEvent(new Event('change', {bubbles:true})); } else { el.textContent = " + JSON.stringify(String(a.text || "")) + "; } " + (a.submit ? "el.form && el.form.requestSubmit ? el.form.requestSubmit() : el.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}));" : "") + " return { typed: true };")));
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
