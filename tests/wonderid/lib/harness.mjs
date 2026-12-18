// Shared zero-dependency test harness for the WonderID suite.
// Only Node.js built-ins are used. No network access is ever performed:
// every fetch / BroadcastChannel / DOM surface is an in-memory fake.

import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

export const LIB_DIR = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(LIB_DIR, "../../..");

export function readText(rel) {
  return readFileSync(path.join(ROOT, rel), "utf8");
}

export function readJson(rel) {
  return JSON.parse(readText(rel));
}

/** Run `node --check` on a repo-relative file. Returns {ok, status, stderr}. */
export function checkSyntax(rel) {
  const r = spawnSync(process.execPath, ["--check", path.join(ROOT, rel)], {
    encoding: "utf8",
  });
  return { ok: r.status === 0, status: r.status, stderr: (r.stderr || "") + (r.stdout || "") };
}

/** Yield to the macrotask queue a few times (not a sleep). */
export async function tick(times = 5) {
  for (let i = 0; i < times; i++) await new Promise((r) => setImmediate(r));
}

/* ------------------------------- localStorage ------------------------------ */

export function makeLocalStorage(seed = {}) {
  const store = new Map(Object.entries(seed).map(([k, v]) => [String(k), String(v)]));
  return {
    getItem(k) {
      k = String(k);
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      store.set(String(k), String(v));
    },
    removeItem(k) {
      store.delete(String(k));
    },
    _store: store,
  };
}

/* ---------------------------------- fetch ---------------------------------- */

export function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

/**
 * Recording fetch fake. `handler(url, opts)` may return a response object or
 * throw / reject to simulate being offline.
 */
export function makeFetch(handler) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    const call = {
      url: String(url),
      method: opts.method || "GET",
      headers: opts.headers || {},
      body: opts.body === undefined ? undefined : JSON.parse(opts.body),
      rawBody: opts.body,
    };
    calls.push(call);
    return handler(call.url, opts, call);
  };
  fn.calls = calls;
  return fn;
}

export function offlineFetch() {
  return makeFetch(() => {
    throw new Error("simulated network failure");
  });
}

/* ----------------------------- BroadcastChannel ---------------------------- */

/**
 * Spec-modeling BroadcastChannel hub: a message posted on one channel is
 * delivered to every *other* channel instance (never back to the sender).
 * Every post is recorded in `posted` as {from, data}.
 */
export function makeBroadcastChannelHub() {
  const channels = new Set();
  const posted = [];
  class FakeBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.onmessage = null;
      channels.add(this);
    }
    postMessage(data) {
      posted.push({ from: this, data });
      for (const ch of channels) {
        if (ch !== this && typeof ch.onmessage === "function") ch.onmessage({ data });
      }
    }
    close() {
      channels.delete(this);
    }
  }
  return { BroadcastChannel: FakeBroadcastChannel, channels, posted };
}

/* ------------------------------ wonder-id.js ------------------------------- */

const WONDER_ID_CODE = readText("assets/wonder-id.js");

/**
 * Load assets/wonder-id.js in a fresh vm context.
 * Options: hostname, origin, search, storageSeed, fetchHandler, fetchFn,
 *          broadcastHub (shared hub), noBroadcastChannel, document, extra.
 */
export function loadWonderID(opts = {}) {
  const hostname = opts.hostname ?? "127.0.0.1";
  const origin = opts.origin ?? `http://${hostname === "localhost" ? "localhost" : hostname}:8000`;
  const localStorage = makeLocalStorage(opts.storageSeed || {});
  const fetchFn = opts.fetchFn || opts.fetchHandler || offlineFetch();
  const hub = opts.noBroadcastChannel ? null : opts.broadcastHub || makeBroadcastChannelHub();
  const windowListeners = {};

  const sandbox = {
    location: {
      hostname,
      origin,
      search: opts.search ?? "",
      href: origin + (opts.search ?? ""),
      pathname: "/",
    },
    localStorage,
    fetch: fetchFn,
    addEventListener(type, cb) {
      (windowListeners[type] ??= []).push(cb);
    },
    removeEventListener() {},
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    AbortController,
    console,
  };
  if (hub) sandbox.BroadcastChannel = hub.BroadcastChannel;
  if (opts.wonderIdOrigin !== undefined) sandbox.WONDER_ID_ORIGIN = opts.wonderIdOrigin;
  if (opts.document) sandbox.document = opts.document;
  Object.assign(sandbox, opts.extra || {});
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(WONDER_ID_CODE, sandbox, { filename: "assets/wonder-id.js" });
  return {
    WonderID: sandbox.WonderID,
    sandbox,
    localStorage,
    store: localStorage._store,
    fetchFn,
    calls: fetchFn.calls || [],
    windowListeners,
    hub,
  };
}

/* -------------------------------- fake DOM --------------------------------- */

export class FakeElement {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.style = {};
    this.dataset = {};
    this.attrs = {};
    this.listeners = {};
    this.className = "";
    this.id = "";
    this.value = "";
    this.parentElement = null;
    this.removed = false;
    this.focused = false;
    this._text = "";
    this._innerHTML = "";
    this._qs = new Map();
    this.insertedHtml = "";
  }
  get textContent() {
    return this._text;
  }
  set textContent(v) {
    this._text = v == null ? "" : String(v);
    if (v === "" || v == null) this.children = [];
  }
  get innerHTML() {
    return this._innerHTML;
  }
  set innerHTML(v) {
    this._innerHTML = v == null ? "" : String(v);
  }
  get childElementCount() {
    return this.children.length;
  }
  addEventListener(type, cb) {
    (this.listeners[type] ??= []).push(cb);
  }
  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  remove() {
    this.removed = true;
    if (this.parentElement) {
      const i = this.parentElement.children.indexOf(this);
      if (i >= 0) this.parentElement.children.splice(i, 1);
      this.parentElement = null;
    }
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
  }
  getAttribute(k) {
    return k in this.attrs ? this.attrs[k] : null;
  }
  querySelector(sel) {
    if (!this._qs.has(sel)) {
      const el = new FakeElement("div");
      el._selector = sel;
      this._qs.set(sel, el);
    }
    return this._qs.get(sel);
  }
  querySelectorAll(sel) {
    if (sel === "button") return this.children.filter((c) => c.tagName === "BUTTON");
    return [];
  }
  insertAdjacentHTML(_pos, html) {
    this.insertedHtml += String(html);
  }
  focus() {
    this.focused = true;
  }
  scrollIntoView() {}
  click() {
    for (const cb of this.listeners.click || []) {
      cb({ target: this, preventDefault() {}, stopPropagation() {} });
    }
  }
  closest() {
    return null;
  }
  /** Test helper: synchronously invoke listeners registered for `type`. */
  dispatch(type, ev = {}) {
    for (const cb of this.listeners[type] || []) cb(ev);
  }
}

export function makeDocument({ readyState = "complete", querySelectorImpl = null } = {}) {
  const doc = {
    readyState,
    head: new FakeElement("head"),
    body: new FakeElement("body"),
    listeners: {},
    _all: [],
    createElement(tag) {
      const el = new FakeElement(tag);
      doc._all.push(el);
      return el;
    },
    getElementById(id) {
      return doc._all.find((e) => e.id === id && !e.removed) || null;
    },
    querySelector(sel) {
      return querySelectorImpl ? querySelectorImpl(sel) : null;
    },
    querySelectorAll() {
      return [];
    },
    addEventListener(type, cb) {
      (doc.listeners[type] ??= []).push(cb);
    },
    dispatch(type, ev = {}) {
      for (const cb of doc.listeners[type] || []) cb(ev);
    },
  };
  return doc;
}

/* ------------------------------ wonder-hub.js ------------------------------ */

const WONDER_HUB_CODE = readText("assets/wonder-hub.js");

/**
 * Load assets/wonder-hub.js in a vm context with a minimal fake DOM.
 * Timers are virtual: scheduled callbacks are recorded and only run when the
 * test flushes them (no real sleeping).
 */
export function loadWonderHub(opts = {}) {
  const registry = opts.registry ?? readJson("assets/apps-registry.json");
  const localStorage = makeLocalStorage(opts.storageSeed || {});
  const frameSrc = opts.frameSrc ?? null;
  let frameEl = null;
  if (frameSrc !== null) {
    frameEl = new FakeElement("iframe");
    frameEl.setAttribute("src", frameSrc);
  }
  const defaultQuery = (sel) => {
    if (!sel.includes("iframe")) return null;
    if (!frameEl) return null;
    const m = sel.match(/apps\/([a-z0-9-]+)\//);
    if (m && !frameSrc.includes("apps/" + m[1] + "/")) return null;
    return frameEl;
  };
  const document = makeDocument({
    readyState: opts.readyState ?? "complete",
    querySelectorImpl: opts.querySelectorImpl || defaultQuery,
  });

  const timers = [];
  let nextTimerId = 0;
  const fakeSetTimeout = (fn, ms) => {
    const id = ++nextTimerId;
    timers.push({ id, fn, ms: ms || 0 });
    return id;
  };
  const fakeClearTimeout = (id) => {
    const i = timers.findIndex((t) => t.id === id);
    if (i >= 0) timers.splice(i, 1);
  };
  function flushTimers(predicate = () => true) {
    const due = timers.filter(predicate);
    for (const t of due) {
      const i = timers.indexOf(t);
      if (i >= 0) timers.splice(i, 1);
    }
    for (const t of due) t.fn();
    return due.length;
  }

  const fetchFn =
    opts.fetchFn ||
    makeFetch((url) => {
      if (String(url).includes("apps-registry.json")) return jsonResponse(200, registry);
      return jsonResponse(404, {});
    });

  const assigned = [];
  const windowListeners = {};
  const sandbox = {
    document,
    localStorage,
    fetch: fetchFn,
    location: {
      search: opts.locationSearch ?? "",
      pathname: opts.pathname ?? "/",
      origin: opts.origin ?? "http://127.0.0.1:8000",
      href: (opts.origin ?? "http://127.0.0.1:8000") + (opts.locationSearch ?? ""),
      assign(p) {
        assigned.push(String(p));
      },
    },
    navigator: { clipboard: { writeText: async () => {} } },
    URL,
    URLSearchParams,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    setInterval: () => ++nextTimerId,
    clearInterval: () => {},
    console,
    prompt() {},
    confirm() { return true; },
    // window-level events (wonder-hub.js listens for cross-tab "storage" updates)
    addEventListener(type, cb) {
      (windowListeners[type] ??= []).push(cb);
    },
    removeEventListener(type, cb) {
      windowListeners[type] = (windowListeners[type] || []).filter((f) => f !== cb);
    },
  };
  if (opts.wonderID !== undefined) sandbox.WonderID = opts.wonderID;
  if (opts.extra) Object.assign(sandbox, opts.extra);
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(WONDER_HUB_CODE, sandbox, { filename: "assets/wonder-hub.js" });

  function paletteParts() {
    const palette = document.body.children.find((c) => c.id === "wonderhub-palette") || null;
    if (!palette) return { palette: null, input: null, list: null, filters: null };
    return {
      palette,
      input: palette._qs.get("#wh-input") || null,
      list: palette._qs.get("#wh-list") || null,
      filters: palette._qs.get(".wh-filters") || null,
    };
  }

  return {
    WonderHub: sandbox.WonderHub,
    sandbox,
    document,
    body: document.body,
    localStorage,
    store: localStorage._store,
    fetchFn,
    calls: fetchFn.calls || [],
    timers,
    flushTimers,
    assigned,
    paletteParts,
  };
}

/* --------------------------- server (wonderid.mjs) ------------------------- */

let ipCounter = 0;
/** Unique TEST-NET-2 address per call so per-IP rate buckets never collide. */
export function nextIp() {
  ipCounter += 1;
  return `198.51.100.${(ipCounter % 250) + 1}`;
}

/**
 * Invoke server handleWonderId() with mock req/res. The request body is fed
 * only once the handler has attached its `data` listener.
 */
export async function invokeWonder(mod, { method = "GET", path, url, body, token, ip, state, saveState } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.headers = {};
  if (token !== undefined && token !== null) req.headers.authorization = "Bearer " + token;
  req.socket = { remoteAddress: ip || nextIp() };
  req.url = url || path;
  req.destroy = () => {};
  const res = {
    statusCode: null,
    headers: null,
    bodyText: "",
    writableEnded: false,
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers;
    },
    end(data) {
      this.bodyText = data == null ? "" : String(data);
      this.writableEnded = true;
    },
  };

  let settled = false;
  const promise = mod.handleWonderId({
    req,
    res,
    path,
    state: state || {},
    saveState: saveState || (() => {}),
  });
  promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    }
  );

  if (body !== undefined) {
    const payload = typeof body === "string" ? body : JSON.stringify(body);
    for (let i = 0; i < 500 && req.listenerCount("data") === 0 && !settled; i++) {
      await new Promise((r) => setImmediate(r));
    }
    if (req.listenerCount("data") > 0) {
      req.emit("data", Buffer.from(payload));
      req.emit("end");
    }
  }

  const handled = await promise;
  let json = null;
  if (res.bodyText) {
    try {
      json = JSON.parse(res.bodyText);
    } catch {
      json = null;
    }
  }
  return { handled, status: res.statusCode, headers: res.headers, json, text: res.bodyText };
}

/* ----------------------------- static analysis ----------------------------- */

/** Statically extract slugs from the WONDER_APPS literal in wonderid.mjs. */
export function extractWonderAppSlugs(source) {
  const start = source.indexOf("const WONDER_APPS = [");
  if (start === -1) return [];
  const end = source.indexOf("];", start);
  const block = source.slice(start, end === -1 ? undefined : end);
  return [...block.matchAll(/slug:\s*"([^"]+)"/g)].map((m) => m[1]);
}

/** All module specifiers imported by a source file. */
export function extractImportSpecifiers(source) {
  return [...source.matchAll(/^\s*import[^;\n]*?from\s*["']([^"']+)["']/gm)].map((m) => m[1]);
}
