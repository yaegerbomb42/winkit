#!/usr/bin/env node
// winkit-plugins meta-MCP (docs/notes/04). One server, three tools, so plugin actions do not bloat
// the tool schema. Manifests live in /workspace/.winkit/plugins/*.json (or /opt/winkit/plugins).
// Shell actions run with execFile and argv arrays only; arguments are substituted as whole argv
// elements, never interpolated into a shell string.
"use strict";
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const crypto = require("crypto");
const http = require("http");
const net = require("net");

const DIRS = (process.env.WINKIT_PLUGIN_DIRS || "/workspace/.winkit/plugins:/workspace/.winkit/adapters/company:/opt/winkit/plugins").split(":").filter(Boolean);
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ACTION_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

function validateManifest(m, file) {
  if (!m || typeof m !== "object") return "manifest must be an object";
  if (typeof m.id !== "string" || !ID_RE.test(m.id)) return "invalid plugin id in " + file;
  if (m.mcp !== undefined) {
    if (!m.mcp || typeof m.mcp.command !== "string") return "mcp.command must be a string";
    return null;
  }
  if (!m.actions || typeof m.actions !== "object") return "manifest needs actions or mcp";
  for (const [name, a] of Object.entries(m.actions)) {
    if (!ACTION_RE.test(name)) return "invalid action name " + name;
    if (!a || (a.type !== "shell" && a.type !== "cdp_eval")) return "action " + name + " must be shell or cdp_eval";
    if (a.type === "shell") {
      if (!Array.isArray(a.argv) || !a.argv.length || !a.argv.every((x) => typeof x === "string")) return "shell action " + name + " needs argv string array";
      if (/[\/]/.test(a.argv[0]) && !a.argv[0].startsWith("/usr/") && !a.argv[0].startsWith("/opt/") && !a.argv[0].startsWith("/workspace/")) return "shell binary path not allowed for " + name;
    }
    if (a.type === "cdp_eval" && typeof a.expression !== "string") return "cdp_eval action " + name + " needs expression";
  }
  return null;
}


/* ── Adapter sandbox enforcement (mirror of shared/app-adapters.mjs) ──────
 * shared/ is not shipped into the VM, so the scope/gate rules are mirrored
 * here in CJS; tests assert both agree on the escape shapes. Deny by
 * default: a declared sandbox allowlist is exhaustive and a miss is a hard
 * deny (approval cannot widen scope); an undeclared legacy manifest may
 * only touch concrete network/fs targets with explicit human approval.
 * Every invocation appends a redacted audit event (adapter-audit.jsonl).
 */
const RUN_DIR = process.env.WINKIT_RUN_DIR || "/run/winkit";
const APPROVALS_DIR = path.join(RUN_DIR, "approvals");
const APPROVAL_TIMEOUT_MS = Number(process.env.WINKIT_APPROVAL_TIMEOUT_MS || 15 * 60 * 1000);
const WORKSPACE = fs.existsSync("/workspace") ? "/workspace" : process.cwd();
const AUDIT_FILE = process.env.WINKIT_ADAPTER_AUDIT || path.join(WORKSPACE, ".winkit", "adapter-audit.jsonl");
const PRIVATE_HOST_RE = /(^|\.)(localhost|local|internal|intranet|home|lan)$/;
const VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

function canonicalJson(v) {
  if (Array.isArray(v)) return "[" + v.map(canonicalJson).join(",") + "]";
  if (v && typeof v === "object") return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canonicalJson(v[k])).join(",") + "}";
  return JSON.stringify(v) ?? "null";
}
function manifestSignatureOk(m) {
  if (typeof m.signature !== "string") return false;
  const unsigned = Object.assign({}, m); delete unsigned.signature; delete unsigned.file; delete unsigned.source;
  return m.signature === "sha256:" + crypto.createHash("sha256").update(canonicalJson(unsigned)).digest("hex");
}
function normalizeSandbox(m) {
  if (!m.sandbox || typeof m.sandbox !== "object") return { declared: false, network: { egress: "undeclared", hosts: [] }, fs: { read: [], write: [] } };
  const sb = m.sandbox;
  return {
    declared: true,
    network: { egress: ["none", "allowlist", "open"].includes(sb.network && sb.network.egress) ? sb.network.egress : "none", hosts: Array.isArray(sb.network && sb.network.hosts) ? sb.network.hosts : [] },
    fs: { read: Array.isArray(sb.fs && sb.fs.read) ? sb.fs.read : [], write: Array.isArray(sb.fs && sb.fs.write) ? sb.fs.write : [] },
  };
}
function hostAllowed(host, hosts) {
  return hosts.some((h) => h.startsWith("*.") ? host.endsWith(h.slice(1)) && host !== h.slice(2) : host === h);
}
function checkUrl(sandbox, raw) {
  let u;
  try { u = new URL(String(raw)); } catch (e) { return { kind: "network", target: String(raw).slice(0, 200), allowed: false, hard: true, reason: "unparseable URL" }; }
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  const shown = u.protocol + "//" + host + (u.port ? ":" + u.port : "");
  const deny = (reason, hard) => ({ kind: "network", target: shown, allowed: false, hard: hard !== false, reason });
  if (u.protocol !== "https:") return deny("only https egress is allowed (" + u.protocol + ")");
  if (u.username || u.password) return deny("URL credentials are not allowed (host-spoofing shape)");
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":")) return deny("IP-literal hosts are not allowed");
  if (PRIVATE_HOST_RE.test(host) || host === "localhost") return deny("private/loopback host");
  if (!sandbox.declared) return deny("no declared sandbox scope (deny by default)", false);
  if (sandbox.network.egress === "none") return deny("sandbox declares no network egress");
  if (sandbox.network.egress === "open") return { kind: "network", target: shown, allowed: true, hard: false, reason: "open egress declared" };
  return hostAllowed(host, sandbox.network.hosts)
    ? { kind: "network", target: shown, allowed: true, hard: false, reason: "host on allowlist" }
    : deny("host " + host + " not on allowlist");
}
function normalizeScopePath(raw) {
  const p = String(raw == null ? "" : raw);
  if (!p || p.length > 500 || p.includes("\0") || p.includes("\\")) return null;
  if (p === "~" || p.startsWith("~/")) return null;
  let rel = p;
  if (rel === "/workspace") rel = ".";
  else if (rel.startsWith("/workspace/")) rel = rel.slice("/workspace/".length);
  else if (rel.startsWith("/")) return null;
  const parts = [];
  for (const seg of rel.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") return null;
    parts.push(seg);
  }
  return parts.join("/") || ".";
}
const WORKSPACE_ROOTS = [...new Set([WORKSPACE, ...DIRS.map((d) => {
  const parts = d.split(path.sep);
  const i = parts.lastIndexOf(".winkit");
  return i > 0 ? parts.slice(0, i).join(path.sep) || path.sep : null;
}).filter(Boolean)])];
function checkPath(sandbox, raw, access) {
  const shown = String(raw == null ? "" : raw).slice(0, 200);
  let mapped = raw;
  if (typeof raw === "string") {
    for (const root of WORKSPACE_ROOTS) {
      if (raw === root) { mapped = "."; break; }
      if (raw.startsWith(root + "/")) { mapped = raw.slice(root.length + 1); break; }
    }
  }
  const rel = normalizeScopePath(mapped);
  const deny = (reason, hard) => ({ kind: "fs", target: shown, access, allowed: false, hard: hard !== false, reason });
  if (rel === null) return deny("path escapes the workspace or is malformed", sandbox.declared);
  // Symlink escape: an existing path must realpath inside the workspace.
  try {
    const real = fs.realpathSync(path.join(WORKSPACE, rel));
    const root = fs.realpathSync(WORKSPACE);
    if (real !== root && !real.startsWith(root + path.sep)) return deny("path resolves outside the workspace (symlink)");
  } catch (e) { /* not existing yet: lexical check above governs */ }
  if (!sandbox.declared) return { kind: "fs", target: rel, access, allowed: true, hard: false, reason: "workspace-internal path, undeclared sandbox" };
  const lists = access === "write" ? [sandbox.fs.write] : [sandbox.fs.read, sandbox.fs.write];
  const ok = lists.some((list) => list.some((entry) => {
    const e = normalizeScopePath(entry);
    return e !== null && (e === "." || rel === e || rel.startsWith(e + "/"));
  }));
  return ok
    ? { kind: "fs", target: rel, access, allowed: true, hard: false, reason: access + " path on allowlist" }
    : deny(access + " path " + rel + " not on allowlist");
}
function scopeRequestFromArgs(args, access) {
  const urls = [], paths = [], seen = new Set();
  const visit = (v, depth) => {
    if (depth > 6 || urls.length + paths.length > 96) return;
    if (typeof v === "string") {
      for (const m of v.matchAll(/https?:\/\/[^\s"'<>\\)]+/gi)) if (!seen.has(m[0])) { seen.add(m[0]); urls.push(m[0]); }
      const s = v.trim();
      if (!/https?:\/\//i.test(s) && (s.startsWith("/") || s.startsWith("~/") || s.startsWith("../") || /^[\w.-]+(\/[\w.-]+)+$/.test(s))) {
        if (!seen.has(s)) { seen.add(s); paths.push({ path: s, access }); }
      }
      return;
    }
    if (Array.isArray(v)) return v.forEach((x) => visit(x, depth + 1));
    if (v && typeof v === "object") return Object.values(v).forEach((x) => visit(x, depth + 1));
  };
  visit(args, 0);
  return { urls, paths };
}
function scopeDecision(sandbox, request) {
  const checks = [];
  for (const url of request.urls.slice(0, 32)) checks.push(checkUrl(sandbox, url));
  for (const e of request.paths.slice(0, 64)) checks.push(checkPath(sandbox, e.path, e.access));
  const denied = checks.filter((c) => !c.allowed);
  return {
    allowed: denied.length === 0,
    hardDeny: denied.some((c) => c.hard),
    approvable: denied.length > 0 && denied.every((c) => !c.hard),
    checks, reasons: denied.map((c) => c.reason),
  };
}
/** low=auto, medium=notify, high=explicit approval; hard scope deny never executes. */
function riskGate(m, sandbox, scope) {
  const riskTier = ["read", "write", "execute", "destructive_or_external"].includes(m.riskTier) ? m.riskTier : "execute";
  const signed = manifestSignatureOk(m);
  const reasons = [];
  if (scope.hardDeny) return { tier: "high", action: "deny", riskTier, reasons: scope.reasons };
  if (scope.approvable) return { tier: "high", action: "approve", riskTier, reasons: scope.reasons };
  if (riskTier === "destructive_or_external") reasons.push("riskTier destructive_or_external");
  if (sandbox.network.egress === "open") reasons.push("open network egress");
  if ((m.authScope === "company" || m.authScope === "user") && !signed) reasons.push(m.authScope + " authScope on an unsigned adapter");
  if (reasons.length) return { tier: "high", action: "approve", riskTier, reasons };
  if (riskTier === "write" || riskTier === "execute") return { tier: "medium", action: "notify", riskTier, reasons: ["riskTier " + riskTier] };
  if (!sandbox.declared) return { tier: "medium", action: "notify", riskTier, reasons: ["no declared sandbox scope"] };
  return { tier: "low", action: "auto", riskTier, reasons: [] };
}
function auditInvocation(entry) {
  try {
    fs.mkdirSync(path.dirname(AUDIT_FILE), { recursive: true });
    fs.appendFileSync(AUDIT_FILE, JSON.stringify(entry) + "\n", { mode: 0o600 });
  } catch (e) { /* audit persistence must not break invocation */ }
}

/* ── Egress mediation ────────────────────────────────────────────────────
 * Arg inspection cannot see URLs an adapter constructs internally. For
 * shell actions we start a per-invocation allowlist proxy on 127.0.0.1
 * (ephemeral port) and inject HTTP(S)_PROXY into the child env, so
 * proxy-honoring tools (curl/wget/git/most HTTP libs) can only CONNECT
 * to allowlisted https hosts on 443; everything else gets 403 and an
 * adapter-egress audit event. Plain-http absolute-form requests are
 * denied (https-only policy). Honest tail: a child that ignores proxy
 * env and opens raw sockets, or tunnels via DNS, is NOT mediated here —
 * that needs VM network policy (netns/iptables), which this process
 * cannot impose from inside the VM. cdp_eval expressions are scanned
 * for URL literals and denied on non-allowlisted literals; URLs built
 * at runtime in the page remain unmediated (named, not hidden).
 */
function egressDecision(sandbox, host, port) {
  const h = String(host || "").toLowerCase().replace(/\.$/, "");
  if (!h || /[@\s/]/.test(h)) return { allowed: false, reason: "malformed CONNECT host" };
  if (Number(port) !== 443) return { allowed: false, reason: "only port 443 egress is mediated (got " + port + ")" };
  const c = checkUrl(sandbox, "https://" + h + "/");
  return { allowed: c.allowed, reason: c.reason, target: "https://" + h };
}
function startEgressProxy(sandbox, onDecision) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const d = { allowed: false, reason: "plain http egress denied (https CONNECT only)", target: String(req.url || "").slice(0, 200) };
      if (onDecision) onDecision(d);
      res.writeHead(403, { "content-type": "text/plain" }); res.end("adapter egress denied: " + d.reason);
    });
    server.on("connect", (req, clientSocket, head) => {
      const raw = String(req.url || "");
      const i = raw.lastIndexOf(":");
      const host = i > 0 ? raw.slice(0, i) : raw;
      const port = i > 0 ? raw.slice(i + 1) : "443";
      const d = egressDecision(sandbox, host, port);
      if (onDecision) onDecision(d);
      if (!d.allowed) {
        clientSocket.write("HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\n\r\nadapter egress denied: " + d.reason);
        clientSocket.destroy();
        return;
      }
      const upstream = net.connect(443, host, () => {
        clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head && head.length) upstream.write(head);
        upstream.pipe(clientSocket); clientSocket.pipe(upstream);
      });
      upstream.on("error", () => clientSocket.destroy());
      clientSocket.on("error", () => upstream.destroy());
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => resolve({
      port: server.address().port,
      url: "http://127.0.0.1:" + server.address().port,
      close: () => new Promise((r) => server.close(r)),
    }));
  });
}
function cdpLiteralEgress(sandbox, expression) {
  const denied = [];
  for (const m of String(expression || "").matchAll(/https?:\/\/[^\s"'<>\\)`]+/gi)) {
    const c = checkUrl(sandbox, m[0]);
    if (!c.allowed) denied.push({ target: c.target, reason: c.reason });
  }
  return denied;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Explicit human approval via the same /run/winkit/approvals protocol as the pretool hook. */
async function requestApproval(tool, reason, summary) {
  fs.mkdirSync(APPROVALS_DIR, { recursive: true });
  const id = crypto.randomBytes(8).toString("hex");
  const file = path.join(APPROVALS_DIR, id + ".json");
  const record = { id, tool, reason, input: String(summary || "").slice(0, 2000), status: "pending", createdAt: new Date().toISOString() };
  fs.writeFileSync(file + ".tmp", JSON.stringify(record));
  fs.renameSync(file + ".tmp", file);
  const start = Date.now();
  while (Date.now() - start < APPROVAL_TIMEOUT_MS) {
    try {
      const cur = JSON.parse(fs.readFileSync(file, "utf8"));
      if (cur.status === "approved") return { approved: true, id };
      if (cur.status === "denied") return { approved: false, id, note: cur.note };
    } catch (e) {}
    await sleep(300);
  }
  try { fs.writeFileSync(file, JSON.stringify(Object.assign(record, { status: "expired" }))); } catch (e) {}
  return { approved: false, id, note: "approval timed out" };
}
function notifyInvocation(tool, reason, summary) {
  try {
    fs.mkdirSync(APPROVALS_DIR, { recursive: true });
    const id = crypto.randomBytes(8).toString("hex");
    const record = { id, tool, reason, input: String(summary || "").slice(0, 2000), status: "notified", createdAt: new Date().toISOString() };
    fs.writeFileSync(path.join(APPROVALS_DIR, id + ".json"), JSON.stringify(record));
    return id;
  } catch (e) { return null; }
}

function loadPlugins() {
  const plugins = new Map();
  const errors = [];
  for (const dir of DIRS) {
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")); } catch (e) { continue; }
    for (const f of files) {
      const full = path.join(dir, f);
      try {
        const m = JSON.parse(fs.readFileSync(full, "utf8"));
        const problem = validateManifest(m, full);
        if (problem) { errors.push(problem); continue; }
        const isCompany = full.includes(path.join("adapters", "company"));
        // Company adapters must stay signed + versioned at execution too:
        // unsigned, unversioned or tampered manifests fail closed, never downgrade.
        if (isCompany && (!VERSION_RE.test(m.version || "") || !manifestSignatureOk(m))) {
          errors.push(full + ": company adapter requires valid version + signature");
          continue;
        }
        if (m.signature !== undefined && !manifestSignatureOk(m)) {
          errors.push(full + ": adapter signature mismatch");
          continue;
        }
        if (!plugins.has(m.id)) plugins.set(m.id, Object.assign({ file: full, source: isCompany ? "company" : "workspace" }, m));
      } catch (e) {
        errors.push(full + ": " + e.message);
      }
    }
  }
  return { plugins, errors };
}

function listActive() {
  const { plugins, errors } = loadPlugins();
  return {
    plugins: [...plugins.values()].map((p) => ({ id: p.id, name: p.name || p.id, kind: p.mcp ? "mcp" : "declarative", description: p.description || "", match: p.match || {}, actions: p.mcp ? [] : Object.keys(p.actions || {}), version: p.version || "0.0.0", surfaces: Array.isArray(p.surfaces) && p.surfaces.length ? p.surfaces : ["plugin"], riskTier: p.riskTier || "execute", authScope: p.authScope || "workspace", signed: typeof p.signature === "string" && p.signature.startsWith("sha256:") })),
    errors,
  };
}

function describe(id) {
  const p = loadPlugins().plugins.get(String(id));
  if (!p) throw new Error("unknown plugin " + id);
  if (p.mcp) return { id: p.id, kind: "mcp", mcp: { command: p.mcp.command, args: p.mcp.args || [] }, description: p.description || "" };
  const actions = {};
  for (const [n, a] of Object.entries(p.actions)) actions[n] = { type: a.type, description: a.description || "", args: a.args || [] };
  return { id: p.id, kind: "declarative", description: p.description || "", match: p.match || {}, actions };
}

function substituteArgv(argv, args) {
  return argv.map((part) => part.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, k) => {
    if (!args || args[k] === undefined) throw new Error("missing argument " + k);
    return String(args[k]);
  }));
}

async function cdpEval(expression) {
  const port = process.env.WINKIT_CDP_PORT || "9222";
  const list = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
  const page = list.find((t) => t.type === "page");
  if (!page) throw new Error("no Chromium page on CDP");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("CDP websocket failed")); });
  try {
    return await new Promise((res, rej) => {
      ws.onmessage = (m) => { const msg = JSON.parse(String(m.data)); if (msg.id === 1) res(msg.result && msg.result.result ? msg.result.result.value : msg.result); };
      ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } }));
      setTimeout(() => rej(new Error("CDP timeout")), 20000);
    });
  } finally {
    ws.close();
  }
}

async function invoke(id, action, args) {
  const started = Date.now();
  const p = loadPlugins().plugins.get(String(id));
  if (!p) throw new Error("unknown plugin " + id);
  if (p.mcp) throw new Error("plugin " + id + " is a full MCP plugin; call its own tools");
  const a = p.actions[String(action)];
  if (!a) throw new Error("unknown action " + action);
  args = args && typeof args === "object" ? args : {};
  const sandbox = normalizeSandbox(p);
  const access = p.riskTier === "write" || p.riskTier === "destructive_or_external" ? "write" : "read";
  const scope = scopeDecision(sandbox, scopeRequestFromArgs(args, access));
  const gate = riskGate(p, sandbox, scope);
  const surface = a.type === "cdp_eval" ? "dom" : "plugin";
  const provenance = {
    adapterId: p.id, version: p.version || "0.0.0", surface, surfaceSource: "default",
    why: "declared action " + String(action) + " on " + surface + " surface",
    label: p.id + " · " + surface + " (default)",
    gate: { tier: gate.tier, action: gate.action },
    scope: { decision: scope.allowed ? "allow" : "deny", reasons: scope.reasons },
  };
  const audit = (outcome, decidedBy) => auditInvocation({
    t: new Date().toISOString(), type: "winkit", event: "adapter-invoked",
    adapterId: p.id, version: p.version || "0.0.0", action: String(action).slice(0, 64),
    surface, surfaceSource: "default", riskTier: gate.riskTier,
    scope: {
      decision: scope.allowed ? "allow" : "deny", hardDeny: scope.hardDeny,
      reasons: scope.reasons.slice(0, 8),
      targets: scope.checks.slice(0, 16).map((c) => ({ kind: c.kind, target: String(c.target).slice(0, 200), allowed: c.allowed })),
    },
    approval: { tier: gate.tier, action: gate.action, decidedBy },
    outcome, durationMs: Date.now() - started,
    provenance: { source: p.source || "workspace", trust: manifestSignatureOk(p) ? "signed" : "unsigned" },
  });
  if (gate.action === "deny") {
    audit("denied-scope", "policy");
    return { ok: false, code: 403, error: "adapter scope denied: " + scope.reasons.join("; "), adapter: provenance };
  }
  if (gate.action === "approve") {
    const r = await requestApproval("plugin_invoke:" + p.id + ":" + String(action),
      "adapter " + p.id + " (" + gate.tier + " risk): " + gate.reasons.join("; "),
      JSON.stringify({ adapter: p.id, action: String(action), targets: scope.checks.map((c) => c.target) }));
    if (!r.approved) {
      audit("denied-approval", "human");
      return { ok: false, code: 403, error: "adapter invocation not approved" + (r.note ? ": " + r.note : ""), adapter: provenance };
    }
    provenance.approvalId = r.id;
  } else if (gate.action === "notify") {
    provenance.notificationId = notifyInvocation("plugin_invoke:" + p.id + ":" + String(action),
      "adapter " + p.id + " (" + gate.tier + " risk): " + gate.reasons.join("; "),
      JSON.stringify({ adapter: p.id, action: String(action) }));
  }
  const decidedBy = gate.action === "approve" ? "human" : "policy";
  try {
    let result;
    if (a.type === "shell") {
      const argv = substituteArgv(a.argv, args);
      const proxy = await startEgressProxy(sandbox, (d) => auditInvocation({
        t: new Date().toISOString(), type: "winkit", event: "adapter-egress",
        adapterId: p.id, action: String(action).slice(0, 64), surface,
        scope: { decision: d.allowed ? "allow" : "deny", reasons: [d.reason], targets: [{ kind: "network", target: String(d.target || "").slice(0, 200), allowed: d.allowed }] },
        approval: { tier: gate.tier, action: gate.action, decidedBy },
        outcome: d.allowed ? "egress-allowed" : "egress-denied",
        provenance: { source: p.source || "workspace", trust: manifestSignatureOk(p) ? "signed" : "unsigned" },
      }));
      provenance.egress = { mediation: "proxy-env", proxy: proxy.url };
      try {
        result = await new Promise((resolve) => {
          execFile(argv[0], argv.slice(1), {
            cwd: WORKSPACE, timeout: Math.min(120000, a.timeoutMs || 30000), maxBuffer: 1 << 22, shell: false,
            env: Object.assign({}, process.env, {
              HTTP_PROXY: proxy.url, HTTPS_PROXY: proxy.url, http_proxy: proxy.url, https_proxy: proxy.url,
              NO_PROXY: "", no_proxy: "", WINKIT_ADAPTER_EGRESS: "allowlist-proxy",
            }),
          }, (err, stdout, stderr) => {
            resolve({ ok: !err, code: err && typeof err.code === "number" ? err.code : err ? 1 : 0, stdout: String(stdout).slice(-20000), stderr: String(stderr).slice(-4000) });
          });
        });
      } finally { await proxy.close(); }
    } else {
      const expr = substituteArgv([a.expression], args)[0];
      const denied = cdpLiteralEgress(sandbox, expr);
      if (denied.length) {
        audit("denied-egress-literal", decidedBy);
        return { ok: false, code: 403, error: "adapter egress denied: " + denied.map((d) => d.target + " (" + d.reason + ")").join("; "), adapter: provenance };
      }
      provenance.egress = { mediation: "cdp-literal-scan" };
      result = { ok: true, value: await cdpEval(expr) };
    }
    audit(result.ok ? "ok" : "error", decidedBy);
    return Object.assign(result, { adapter: provenance });
  } catch (e) {
    audit("error", decidedBy);
    throw e;
  }
}

const TOOLS = [
  { name: "plugin_list_active", description: "List installed winkit plugins (Tier 0 app adapters).", inputSchema: { type: "object", properties: {} } },
  { name: "plugin_describe", description: "Describe a plugin's actions and arguments.", inputSchema: { type: "object", properties: { plugin_id: { type: "string" } }, required: ["plugin_id"] } },
  { name: "plugin_invoke", description: "Invoke a plugin action by id. Prefer plugins over shell, DOM or vision when one matches the app.", inputSchema: { type: "object", properties: { plugin_id: { type: "string" }, action: { type: "string" }, args: { type: "object" } }, required: ["plugin_id", "action"] } },
];

// MCP protocol revisions these servers implement; unknown/newer requests get the newest supported one.
const SUPPORTED_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
function negotiateProtocolVersion(requested) {
  return typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[SUPPORTED_PROTOCOL_VERSIONS.length - 1];
}
const out = (m) => process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: "2.0" }, m)) + "\n");
async function handle(msg) {
  if (msg.id === undefined || msg.id === null) return;
  const id = msg.id;
  if (msg.method === "initialize") return out({ id, result: { protocolVersion: negotiateProtocolVersion(msg.params && msg.params.protocolVersion), capabilities: { tools: {} }, serverInfo: { name: "winkit-plugins", version: "1.0.0" } } });
  if (msg.method === "tools/list") return out({ id, result: { tools: TOOLS } });
  if (msg.method === "ping") return out({ id, result: {} });
  if (msg.method === "tools/call") {
    const p = msg.params || {};
    const a = p.arguments || {};
    try {
      let r;
      if (p.name === "plugin_list_active") r = listActive();
      else if (p.name === "plugin_describe") r = describe(a.plugin_id);
      else if (p.name === "plugin_invoke") r = await invoke(a.plugin_id, a.action, a.args);
      else throw new Error("unknown tool " + p.name);
      return out({ id, result: { content: [{ type: "text", text: JSON.stringify(r) }], isError: r && r.ok === false } });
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

module.exports = { validateManifest, substituteArgv, loadPlugins, negotiateProtocolVersion, invoke, normalizeSandbox, scopeDecision, scopeRequestFromArgs, riskGate, manifestSignatureOk, egressDecision, startEgressProxy, cdpLiteralEgress };
