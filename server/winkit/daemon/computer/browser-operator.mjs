// Signed-in browser operator: persistent per-workspace Chromium profile +
// screenshot/DOM/click/type loop over CDP, approval-gated at the route layer.
//
// Parity slice (docs/COMPETITOR-PARITY.md: signed-in browser operator).
// The profile directory (cookies/sessions) lives under the daemon home and
// survives daemon restart; only the live process is ephemeral. Navigation
// reuses the SSRF gate (public http(s), no credentials, no private hosts) —
// a signed-in operator must never become an SSRF oracle into the daemon or
// cloud metadata. When no Chromium binary exists the operator reports
// available:false honestly instead of faking a session.
//
// Coordinate with lane A (persistent admin computer): this module owns the
// browser profile/session only; the computer container/screen stays lane A's.
//
// Token efficiency (2026-12-23): the VM fast path (vm/browser-fast.cjs)
// already diffs snapshots, but this operator returned the full DOM on every
// call and took one action per round trip. Now `dom` with diff:true returns
// only changed/added @eN elements (unchanged page text elided), `batch`
// executes up to 25 steps in one call and returns ONE trailing diff, and
// @eN refs resolve for click/type. The approval gate is unchanged and sees
// inside batches via batchGate() — consequential steps still need the same
// payload-bound pending approval at the route layer.
//
// Mini-Skydive (2026-12-23): action "ax" returns the real CDP accessibility
// tree (Accessibility.getFullAXTree) with the same diff contract; screenshot
// attaches only as fallback when AX cannot ground (empty/canvas). The agent
// MCP path (vm/browser-mcp.cjs) adds persistent-CDP reuse + backendNodeId
// actuation; see docs/MINI-SKYDIVE.md for licenses/measurements.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { assertPublicUrl } from "../tools/browser.mjs";

export class BrowserOperatorError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const CHROMIUM_CANDIDATES = [
  "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable", "/snap/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
];

export function findChromium(env = process.env, exists = fs.existsSync) {
  const override = env.WINKIT_CHROMIUM_BIN;
  if (override) return exists(override) ? override : null;
  for (const c of CHROMIUM_CANDIDATES) if (exists(c)) return c;
  return null;
}

const CONSEQUENTIAL_LABEL = /\b(buy|purchase|pay|checkout|send|submit|post|publish|delete|remove|confirm|place order|sign up|subscribe|transfer|withdraw)\b/i;

export function isConsequentialBrowserAction(action, elementLabel = "") {
  if (!action || typeof action !== "object") return false;
  if (action.consequential === true) return true;
  if (action.action === "click") return CONSEQUENTIAL_LABEL.test(String(elementLabel || ""));
  return false;
}

const ACTIONS = new Set(["navigate", "click", "type", "key", "scroll", "screenshot", "dom", "batch", "ax"]);
const BATCH_ACTIONS = new Set(["navigate", "click", "type", "key", "scroll", "wait"]);
export const MAX_BATCH_STEPS = 25;
const REF_RE = /^@e\d{1,4}$/;

// Pure diff of two full snapshots (elements carry @eN refs). Identity is
// role+label+occurrence (refs are positional and shift); a selector/value
// move under the same identity is "changed" and carries the NEW ref so the
// model can act on it immediately. Cross-URL snapshots refuse to diff.
export function diffDomSnapshots(prev, next) {
  if (!prev || !next || prev.url !== next.url) {
    return { diffable: false, unchanged: 0, changed: [], added: [], removed: [] };
  }
  const keyed = (elements) => {
    const seen = new Map();
    const map = new Map();
    for (const e of elements || []) {
      const base = (e.role || "") + "\u0000" + (e.label || "");
      const n = (seen.get(base) || 0) + 1;
      seen.set(base, n);
      map.set(base + "\u0000" + n, e);
    }
    return map;
  };
  const sig = (e) => JSON.stringify([e.selector || "", e.value ?? null]);
  const before = keyed(prev.elements);
  const after = keyed(next.elements);
  const changed = [];
  const added = [];
  const removed = [];
  let unchanged = 0;
  for (const [k, e] of after) {
    if (!before.has(k)) added.push(e);
    else if (sig(before.get(k)) !== sig(e)) changed.push(e);
    else unchanged++;
  }
  for (const [k, e] of before) {
    if (!after.has(k)) removed.push({ ref: e.ref, role: e.role || "", label: e.label || "" });
  }
  return { diffable: true, unchanged, changed, added, removed };
}

const AX_INTERACTIVE = new Set(["button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "slider", "spinbutton", "textbox", "searchbox", "combobox", "listbox", "treeitem", "gridcell"]);

// CDP Accessibility.getFullAXTree nodes -> operator element shape (@eN ref,
// role, label, backendNodeId; selector empty — AX refs actuate by node id in
// the VM MCP path, and here they ground/diff). Masked values never echo.
export function normalizeAxNodes(nodes, maxElements = 150) {
  const out = [];
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (!node || node.ignored || out.length >= maxElements) continue;
    const role = String(node.role?.value || "");
    if (!AX_INTERACTIVE.has(role) || !Number.isFinite(node.backendDOMNodeId)) continue;
    let value = node.value?.value != null ? String(node.value.value) : undefined;
    if (value !== undefined && /^[\u2022*\u25cf]+$/.test(value.trim())) value = "[sensitive]";
    out.push({
      ref: "@e" + (out.length + 1),
      selector: "",
      label: String(node.name?.value || "").replace(/\s+/g, " ").trim().slice(0, 120),
      role,
      backendNodeId: node.backendDOMNodeId,
      ...(value ? { value: value.slice(0, 120) } : {}),
    });
  }
  return out;
}

// Validate + normalize batch steps up front, so an invalid/SSRF step refuses
// the whole batch before anything executes (never a partial run into a bad
// step). Returns canonical steps; typed text stays in the exec form only —
// batchGate derives a redacted payload form for the approval record.
export function canonicalBatchSteps(steps) {
  if (!Array.isArray(steps) || !steps.length) throw new BrowserOperatorError("batch needs a non-empty steps array");
  if (steps.length > MAX_BATCH_STEPS) throw new BrowserOperatorError("at most " + MAX_BATCH_STEPS + " steps per batch");
  return steps.map((raw, i) => {
    const step = raw && typeof raw === "object" ? raw : {};
    const action = String(step.action || "");
    if (!BATCH_ACTIONS.has(action)) throw new BrowserOperatorError("batch step " + i + ": unknown action " + JSON.stringify(action));
    if (action === "navigate") {
      let checked;
      try { checked = assertPublicUrl(String(step.url || "")); }
      catch (e) { throw new BrowserOperatorError("batch step " + i + ": " + String(e.message || e)); }
      return { action, url: checked.url };
    }
    if (action === "click") {
      const selector = String(step.selector || "").slice(0, 500);
      if (selector) return { action, selector };
      if (Number.isFinite(step.x) && Number.isFinite(step.y)) return { action, x: step.x, y: step.y };
      throw new BrowserOperatorError("batch step " + i + ": click needs selector or x/y");
    }
    if (action === "type") {
      const selector = String(step.selector || "").slice(0, 500);
      const text = String(step.text ?? "");
      if (!selector) throw new BrowserOperatorError("batch step " + i + ": type needs selector");
      if (text.length > 4000) throw new BrowserOperatorError("batch step " + i + ": type text too long (max 4000)");
      return { action, selector, text };
    }
    if (action === "key") {
      const key = String(step.key || "").slice(0, 32);
      if (!key) throw new BrowserOperatorError("batch step " + i + ": key is required");
      return { action, key };
    }
    if (action === "scroll") return { action, dy: Number(step.dy) || 600 };
    const ms = Number(step.ms);
    if (!Number.isFinite(ms) || ms < 0 || ms > 2000) throw new BrowserOperatorError("batch step " + i + ": wait ms must be 0..2000");
    return { action, ms };
  });
}

export class BrowserOperator {
  constructor({ root, workspaceId, driverFactory = null, chromiumBin = undefined, env = process.env }) {
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(String(workspaceId || ""))) throw new BrowserOperatorError("invalid workspace id");
    this.workspaceId = workspaceId;
    this.dir = path.join(root, workspaceId);
    this.profileDir = path.join(this.dir, "profile");
    this.stateFile = path.join(this.dir, "session.json");
    this.driverFactory = driverFactory;
    this.chromiumBin = chromiumBin === undefined ? findChromium(env) : chromiumBin;
    this.driver = null;
    this.session = null;
    this.lastDom = null;
    this.lastAx = null; // last full snapshot, the diff base + @ref table
    this.lastAx = null; // last AX snapshot, its own diff base
    this.engaged = false; // morph event fires on first act after start
  }

  readState() {
    try { return JSON.parse(fs.readFileSync(this.stateFile, "utf8")); } catch { return null; }
  }

  writeState(patch) {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const next = { ...(this.readState() || {}), ...patch };
    const tmp = this.stateFile + "." + process.pid + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(tmp, this.stateFile);
    return next;
  }

  status() {
    const state = this.readState();
    const available = !!(this.driverFactory || this.chromiumBin);
    return {
      available,
      reason: available ? null : "no Chromium binary found (set WINKIT_CHROMIUM_BIN); signed-in browser operator unavailable on this host",
      profilePersisted: fs.existsSync(this.profileDir),
      session: this.session,
      lastUrl: state?.lastUrl || null,
      lastTitle: state?.lastTitle || null,
    };
  }

  async start() {
    if (this.driver) return this.status();
    if (!this.driverFactory && !this.chromiumBin) {
      throw new BrowserOperatorError(this.status().reason, 503);
    }
    fs.mkdirSync(this.profileDir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(this.profileDir, 0o700); } catch { /* best effort */ }
    this.driver = this.driverFactory
      ? await this.driverFactory({ profileDir: this.profileDir })
      : await createCdpDriver({ chromiumBin: this.chromiumBin, profileDir: this.profileDir });
    this.session = { id: "browser-" + this.workspaceId, startedAt: new Date().toISOString(), url: this.readState()?.lastUrl || null, title: this.readState()?.lastTitle || null };
    this.lastDom = null;
    this.lastAx = null;
    this.engaged = false;
    return this.status();
  }

  async stop() {
    if (this.driver) { try { await this.driver.close(); } catch { /* already gone */ } }
    this.driver = null;
    this.session = null;
    this.lastDom = null;
    this.lastAx = null;
    this.engaged = false;
    return this.status();
  }

  // "@e12" -> the selector that ref pointed at in the last snapshot. Plain
  // selectors pass through. Unknown refs refuse: the page moved on and
  // guessing would click the wrong element.
  resolveSelector(selector) {
    const s = String(selector || "");
    if (!REF_RE.test(s)) return s;
    const hit = (this.lastDom?.elements || []).find((e) => e.ref === s);
    if (!hit) throw new BrowserOperatorError("unknown ref " + s + "; take a fresh dom snapshot", 404);
    return hit.selector;
  }

  async labelFor(selector) {
    if (!this.driver || typeof this.driver.labelFor !== "function") return "";
    let resolved;
    try { resolved = this.resolveSelector(selector); }
    catch { return ""; } // unknown ref: act() will refuse it before any click
    try { return String(await this.driver.labelFor(resolved) || ""); } catch { return ""; }
  }

  // Approval-gate view of a batch: canonical steps with @refs resolved to
  // selectors (so an approved batch cannot be re-pointed by a later
  // snapshot), whether any step is consequential, and a payload form with
  // typed text hashed out (approval records must not store form secrets).
  async batchGate(steps, { consequential = false } = {}) {
    const canonical = canonicalBatchSteps(steps).map((step) => (
      step.selector ? { ...step, selector: this.resolveSelector(step.selector) } : step
    ));
    const payloadSteps = canonical.map((step) => (step.action === "type"
      ? { action: "type", selector: step.selector, textSha256: crypto.createHash("sha256").update(step.text).digest("hex"), textChars: step.text.length }
      : step));
    if (consequential || (Array.isArray(steps) && steps.some((s) => s && s.consequential === true))) {
      return { consequential: true, label: "", canonical, payloadSteps };
    }
    for (const step of canonical) {
      if (step.action !== "click" || !step.selector) continue;
      const label = await this.labelFor(step.selector);
      if (isConsequentialBrowserAction(step, label)) {
        return { consequential: true, label, canonical, payloadSteps };
      }
    }
    return { consequential: false, label: "", canonical, payloadSteps };
  }

  // Full snapshot with @eN refs, or — when diffWanted and a same-URL base
  // exists — only the changed/added elements plus removed stubs, with
  // unchanged page text elided. Legacy shape (no diff flag) is unchanged
  // apart from the additive ref on each element.
  async snapshotDom(diffWanted) {
    const raw = await this.driver.dom();
    const full = {
      url: raw?.url || null,
      title: raw?.title || null,
      text: String(raw?.text ?? ""),
      elements: (Array.isArray(raw?.elements) ? raw.elements : []).map((e, i) => ({
        ref: "@e" + (i + 1),
        selector: String(e?.selector || ""),
        label: String(e?.label || ""),
        role: String(e?.role || ""),
        ...(e?.value !== undefined ? { value: String(e.value) } : {}),
      })),
    };
    const prev = this.lastDom;
    this.lastDom = full;
    if (!diffWanted || !prev || prev.url !== full.url) {
      return { ...full, diff: false, count: full.elements.length };
    }
    const d = diffDomSnapshots(prev, full);
    const textUnchanged = prev.text === full.text;
    return {
      url: full.url,
      title: full.title,
      diff: true,
      count: full.elements.length,
      unchanged: d.unchanged,
      changed: d.changed,
      added: d.added,
      removed: d.removed,
      elements: [...d.changed, ...d.added],
      text: textUnchanged ? null : full.text,
      textUnchanged,
    };
  }

  // AX snapshot (mini-Skydive): same diff contract as dom, source:"ax".
  // Screenshot fallback only when AX cannot ground (empty, or canvas with
  // <3 controls) and screenshot:"auto" (default) — pixels are the fallback,
  // not the loop. Returns {ax, screenshot?}.
  async snapshotAx(diffWanted, screenshotMode = "auto") {
    const raw = await this.driver.ax();
    const elements = normalizeAxNodes(raw?.nodes);
    const full = { url: raw?.url || null, title: raw?.title || null, text: "", elements };
    const prev = this.lastAx;
    this.lastAx = full;
    let ax;
    if (!diffWanted || !prev || prev.url !== full.url) {
      ax = { url: full.url, title: full.title, source: "ax", diff: false, count: elements.length, elements };
    } else {
      const d = diffDomSnapshots(
        { url: prev.url, elements: prev.elements.map((e) => ({ ...e, selector: String(e.backendNodeId) })) },
        { url: full.url, elements: elements.map((e) => ({ ...e, selector: String(e.backendNodeId) })) },
      );
      ax = { url: full.url, title: full.title, source: "ax", diff: true, count: elements.length, unchanged: d.unchanged, changed: d.changed, added: d.added, removed: d.removed, elements: [...d.changed, ...d.added] };
    }
    const canvas = Number(raw?.canvas) || 0;
    const fallback = elements.length === 0 ? "empty" : canvas > 0 && elements.length < 3 ? "canvas" : null;
    if (fallback && screenshotMode !== "never" && typeof this.driver.screenshot === "function") {
      const shot = await this.driver.screenshot();
      return { ax: { ...ax, fallback }, screenshot: { mime: shot.mime || "image/png", dataUrl: "data:" + (shot.mime || "image/png") + ";base64," + shot.data } };
    }
    return { ax };
  }

  async executeStep(step) {
    if (step.action === "navigate") return this.driver.navigate(step.url);
    if (step.action === "click") return this.driver.click(step.selector ? this.resolveSelector(step.selector) : "", step.x, step.y);
    if (step.action === "type") return this.driver.type(this.resolveSelector(step.selector), step.text);
    if (step.action === "key") return this.driver.key(step.key);
    if (step.action === "scroll") return this.driver.scroll(step.dy);
    await new Promise((r) => setTimeout(r, step.ms)); // wait
    return {};
  }

  async runBatch(steps, { diffSource = "dom" } = {}) {
    const canonical = canonicalBatchSteps(steps); // all-or-nothing validation
    const results = [];
    let aborted = false;
    let last = {};
    for (let i = 0; i < canonical.length; i++) {
      const step = canonical[i];
      if (aborted) {
        results.push({ index: i, action: step.action, ok: false, skipped: true, error: "skipped after earlier failure" });
        continue;
      }
      try {
        last = (await this.executeStep(step)) || {};
        results.push({ index: i, action: step.action, ok: true });
      } catch (e) {
        aborted = true;
        results.push({ index: i, action: step.action, ok: false, error: String(e?.message || e) });
      }
    }
    // One trailing diff instead of a DOM dump per step. A snapshot failure
    // must not erase the step results the model needs to recover.
    // diffSource:"ax" (lane G gap: batch trailed DOM even on the AX-first
    // path) returns one trailing AX diff instead; default stays DOM so
    // existing callers keep their shape. No screenshot in a batch trailer.
    let dom = null;
    let domError = null;
    let ax = null;
    let axError = null;
    if (diffSource === "ax" && typeof this.driver.ax === "function") {
      try { ax = (await this.snapshotAx(true, "never")).ax; }
      catch (e) { axError = String(e?.message || e); }
    } else {
      try { dom = await this.snapshotDom(true); }
      catch (e) { domError = String(e?.message || e); }
    }
    return {
      ok: !aborted,
      steps: results,
      dom,
      ...(ax ? { ax } : {}),
      ...(domError ? { domError } : {}),
      ...(axError ? { axError } : {}),
      url: ax?.url || dom?.url || last.url || null,
      title: ax?.title || dom?.title || last.title || null,
    };
  }

  async act(input = {}) {
    const action = String(input.action || "");
    if (!ACTIONS.has(action)) throw new BrowserOperatorError("action must be one of " + [...ACTIONS].join(", "));
    if (!this.driver) await this.start();
    let result;
    if (action === "navigate") {
      let checked;
      try { checked = assertPublicUrl(String(input.url || "")); }
      catch (e) { throw new BrowserOperatorError(String(e.message || e), 400); }
      result = await this.driver.navigate(checked.url);
    } else if (action === "click") {
      const selector = String(input.selector || "").slice(0, 500);
      if (!selector && !(Number.isFinite(input.x) && Number.isFinite(input.y))) throw new BrowserOperatorError("click needs selector or x/y");
      result = await this.driver.click(selector ? this.resolveSelector(selector) : "", input.x, input.y);
    } else if (action === "type") {
      const selector = String(input.selector || "").slice(0, 500);
      const text = String(input.text ?? "");
      if (!selector) throw new BrowserOperatorError("type needs selector");
      if (text.length > 4000) throw new BrowserOperatorError("type text too long (max 4000)");
      result = await this.driver.type(this.resolveSelector(selector), text);
    } else if (action === "key") {
      const key = String(input.key || "").slice(0, 32);
      if (!key) throw new BrowserOperatorError("key is required");
      result = await this.driver.key(key);
    } else if (action === "scroll") {
      result = await this.driver.scroll(Number(input.dy) || 600);
    } else if (action === "screenshot") {
      const shot = await this.driver.screenshot();
      result = { screenshot: { mime: shot.mime || "image/png", dataUrl: "data:" + (shot.mime || "image/png") + ";base64," + shot.data } };
    } else if (action === "ax") {
      if (typeof this.driver.ax !== "function") throw new BrowserOperatorError("AX snapshot unavailable on this driver", 503);
      result = await this.snapshotAx(input.diff === true, input.screenshot === "never" ? "never" : "auto");
    } else if (action === "batch") {
      result = await this.runBatch(input.steps, { diffSource: input.diffSource === "ax" ? "ax" : "dom" });
    } else {
      result = { dom: await this.snapshotDom(input.diff === true) };
    }
    const url = result?.url || result?.dom?.url || result?.ax?.url || this.session?.url || null;
    const title = result?.title || result?.dom?.title || result?.ax?.title || this.session?.title || null;
    if (this.session) { this.session.url = url; this.session.title = title; }
    this.writeState({ lastUrl: url, lastTitle: title, lastActionAt: new Date().toISOString() });
    // Formless morph: the agent has taken browser-operator form. Reported
    // once per session engage; the route journals it when a runId is present.
    const morph = this.engaged ? null : { form: "browser-operator", engaged: true };
    this.engaged = true;
    return {
      ok: result?.ok !== false, action, url, title,
      ...(result?.dom ? { dom: result.dom } : {}),
      ...(result?.ax ? { ax: result.ax } : {}),
      ...(result?.steps ? { steps: result.steps } : {}),
      ...(result?.domError ? { domError: result.domError } : {}),
      ...(result?.axError ? { axError: result.axError } : {}),
      ...(result?.screenshot ? { screenshot: result.screenshot } : {}),
      ...(morph ? { morph } : {}),
    };
  }
}

// ── CDP driver (real Chromium, loopback DevTools only) ──

export async function createCdpDriver({ chromiumBin, profileDir, spawnImpl = spawn, fetchImpl = fetch, WebSocketImpl = globalThis.WebSocket }) {
  const proc = spawnImpl(chromiumBin, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0",
    "--user-data-dir=" + profileDir, "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const portFile = path.join(profileDir, "DevToolsActivePort");
  let port = null;
  for (let i = 0; i < 100 && !port; i++) {
    try {
      const first = fs.readFileSync(portFile, "utf8").split("\n")[0].trim();
      if (/^\d+$/.test(first)) port = Number(first);
    } catch { /* not written yet */ }
    if (!port) await new Promise((r) => setTimeout(r, 100));
  }
  if (!port) { try { proc.kill("SIGTERM"); } catch { /* gone */ } throw new BrowserOperatorError("Chromium did not expose DevTools port", 503); }
  const version = await (await fetchImpl("http://127.0.0.1:" + port + "/json/version")).json();
  const ws = new WebSocketImpl(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  const listeners = new Map();
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new BrowserOperatorError("CDP error: " + (msg.error.message || "unknown"), 502));
      else resolve(msg.result);
    } else if (msg.method && listeners.has(msg.method)) {
      for (const fn of listeners.get(msg.method)) fn(msg.params);
    }
  });
  const send = (method, params = {}, sessionId = undefined) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const page = (method, params) => send(method, params, sessionId);
  await page("Page.enable");
  await page("Runtime.enable");
  const evaluate = async (expression) => {
    const r = await page("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new BrowserOperatorError("page evaluation failed", 502);
    return r.result?.value;
  };
  const pageInfo = async () => evaluate("({url: location.href, title: document.title})");
  return {
    async navigate(url) {
      await page("Page.navigate", { url });
      await new Promise((resolve) => {
        const done = () => resolve();
        const arr = listeners.get("Page.loadEventFired") || [];
        arr.push(done); listeners.set("Page.loadEventFired", arr);
        setTimeout(done, 15_000);
      });
      return pageInfo();
    },
    async dom() {
      return evaluate(`(() => {
        const els = [...document.querySelectorAll("a,button,input,select,textarea,[role=button]")].slice(0, 120).map((el, i) => {
          if (!el.id) el.dataset.winkitIdx = String(i);
          return {
            selector: el.id ? "#" + CSS.escape(el.id) : "[data-winkit-idx='" + el.dataset.winkitIdx + "']",
            label: (el.innerText || el.value || el.getAttribute("aria-label") || el.placeholder || "").trim().slice(0, 120),
            role: el.getAttribute("role") || el.tagName.toLowerCase(),
            // Form value feeds the snapshot diff signature (typed text shows
            // as one changed @eN instead of a full re-dump).
            ...(["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) ? { value: String(el.value || "").slice(0, 120) } : {}),
          };
        });
        return { url: location.href, title: document.title, text: (document.body?.innerText || "").slice(0, 12000), elements: els };
      })()`);
    },
    async ax() {
      await page("Accessibility.enable");
      const [tree, info] = await Promise.all([
        page("Accessibility.getFullAXTree"),
        evaluate("({url: location.href, title: document.title, canvas: document.querySelectorAll('canvas').length})"),
      ]);
      return { url: info.url, title: info.title, canvas: info.canvas, nodes: tree.nodes || [] };
    },
    async screenshot() {
      const r = await page("Page.captureScreenshot", { format: "png" });
      return { mime: "image/png", data: r.data };
    },
    async labelFor(selector) {
      return evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return el ? (el.innerText || el.value || el.getAttribute("aria-label") || "").trim().slice(0, 120) : ""; })()`);
    },
    async click(selector, x, y) {
      if (selector) {
        const ok = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.scrollIntoView(); el.click(); return true; })()`);
        if (!ok) throw new BrowserOperatorError("element not found: " + selector, 404);
      } else {
        await page("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
        await page("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
      }
      await new Promise((r) => setTimeout(r, 400));
      return pageInfo();
    },
    async type(selector, text) {
      const ok = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.focus(); return true; })()`);
      if (!ok) throw new BrowserOperatorError("element not found: " + selector, 404);
      await page("Input.insertText", { text });
      return pageInfo();
    },
    async key(key) {
      await page("Input.dispatchKeyEvent", { type: "keyDown", key });
      await page("Input.dispatchKeyEvent", { type: "keyUp", key });
      await new Promise((r) => setTimeout(r, 300));
      return pageInfo();
    },
    async scroll(dy) {
      await evaluate(`window.scrollBy(0, ${Math.max(-5000, Math.min(5000, Math.round(dy) || 0))})`);
      return pageInfo();
    },
    async close() {
      try { ws.close(); } catch { /* gone */ }
      try { proc.kill("SIGTERM"); } catch { /* gone */ }
    },
  };
}
