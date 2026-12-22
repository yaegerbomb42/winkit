/* Winkit entity graph: providers, models, contexts, tools, connectors,
   skills and trajectory (runs/steps/checkpoints) as one traversable
   nodes+edges graph, built from real local state + the provider catalog.
   Pure and dependency-free: runs in the browser (window.WinkitGraph) and
   in Node (module.exports) for tests. No network, no storage, and it
   never receives key values — callers pass connected/validated booleans.
   Every label/detail is secret-redacted at build time, and the shareable
   artifact is an allowlisted, capped, re-redacted neighborhood that can
   travel in a #graph= link with nothing uploaded. Imported artifacts are
   untrusted input: schema-checked, re-redacted, dangling edges dropped. */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.WinkitGraph = api;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  const KINDS = ["agent", "provider", "model", "context", "tool", "connector", "skill", "run", "step", "checkpoint"];
  const KIND_SET = new Set(KINDS);
  const LIMITS = {
    providers: 2000, models: 20000, extensions: 1000, contexts: 200,
    runs: 50, stepsPerRun: 80, stepsTotal: 400,
    label: 160, detail: 320, id: 240,
    shareNodes: 300, shareEdges: 600, shareCode: 400000,
  };

  const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
  const str = (v, cap) => String(v == null ? "" : v).slice(0, cap || LIMITS.label);
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

  /* Secret shapes mirrored from the trajectory-share redactor in
     index.html (kept standalone so Node tests exercise the real thing).
     Anything that looks like a credential becomes [redacted]; host home
     paths lose the username. */
  function secretPatterns() {
    return [
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
      /\bsk-ant-[A-Za-z0-9_-]{8,}/g,
      /\bsk-or-v1-[A-Za-z0-9_-]{8,}/g,
      /\bsk-proj-[A-Za-z0-9_-]{8,}/g,
      /\bsk-[A-Za-z0-9_-]{16,}/g,
      /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}/g,
      /\bwhsec_[A-Za-z0-9]{16,}/g,
      /\bgsk_[A-Za-z0-9]{20,}/g,
      /\bAIza[0-9A-Za-z_-]{20,}/g,
      /\bhf_[A-Za-z0-9]{20,}/g,
      /\bnpm_[A-Za-z0-9]{20,}/g,
      /\bxai-[A-Za-z0-9]{20,}/g,
      /\bgh[pousr]_[A-Za-z0-9]{16,}/g,
      /\bgithub_pat_[A-Za-z0-9_]{16,}/g,
      /\bAKIA[0-9A-Z]{16}\b/g,
      /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
      /\b(?:wks|wkt|wkr)_[A-Za-z0-9_-]{16,}/g,
      /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
      /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g,
      /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/]+/g,
      /https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\/[A-Za-z0-9/_-]+/g,
      /\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/gi,
      /(\bAuthorization\s*:\s*(?:Basic|Bearer|Token)\s+)[A-Za-z0-9._~+/-]+=*/gi,
      /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+(?::[^\s/@]*)?(@)/gi,
      /([?&](?:api[_-]?key|key|token|secret|password|auth)=)[^&\s"']+/gi,
      /((?:^|[\s{,;"'])(?:[A-Za-z0-9_-]*?(?:api[_-]?key|secret|password|passwd|access[_-]?token|auth[_-]?token|refresh[_-]?token|client[_-]?secret|token|auth|cookie|session[_-]?id))["']?\s*[:=]\s*["']?)[^\s"',}]+/gi,
    ];
  }
  const REDACT_TRIGGER = /sk-|sk_|rk_|pk_|whsec|gsk_|AIza|hf_|npm_|xai-|gh[pousr]_|github_pat|AKIA|xox|wk[srt]_|eyJ|hooks\.slack|webhooks|bearer|authorization|:\/\/|api[_-]?key|secret|password|passwd|token|auth|cookie|session|BEGIN|\/home\/|\/Users\/|\/root\b|:\\Users\\|\d{8,10}:/i;
  function redactText(value) {
    let out = String(value == null ? "" : value);
    if (!REDACT_TRIGGER.test(out)) return out; // fast path: catalog labels
    for (const re of secretPatterns()) {
      out = out.replace(re, (m, prefix, at) => (prefix ? prefix + "[redacted]" + (at === "@" ? "@" : "") : "[redacted]"));
    }
    out = out.replace(/\/(?:home|Users)\/[^/\s"']+/g, "~");
    out = out.replace(/\/root(?=\/|$)/g, "~");
    out = out.replace(/[A-Za-z]:\\Users\\[^\\\s"']+/g, "~");
    return out;
  }
  const clean = (v, cap) => redactText(str(v, (cap || LIMITS.label) * 2)).slice(0, cap || LIMITS.label);

  function metaIsSecretKey(key) {
    const words = String(key)
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
      .toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    if (!words.length) return true;
    if (words.length === 1 && ["token", "auth", "vault", "apikey", "key"].includes(words[0])) return true;
    const nouns = new Set(["secret", "secrets", "password", "passwd", "authorization", "cookie", "credential", "credentials", "bearer"]);
    if (words.some((w) => nouns.has(w))) return true;
    if (words[words.length - 1] === "token") return true;
    for (let i = 0; i + 1 < words.length; i++) {
      if (words[i + 1] === "key" && ["api", "private", "access"].includes(words[i])) return true;
    }
    return false;
  }
  /* Only primitive, non-secret meta survives — in built graphs and in
     imported artifacts alike. */
  function cleanMeta(meta) {
    const out = {};
    if (!isObj(meta)) return out;
    for (const [k, v] of Object.entries(meta)) {
      if (metaIsSecretKey(k)) continue;
      if (typeof v === "boolean" || num(v) !== null) out[k] = v;
      else if (typeof v === "string" && v) out[k] = clean(v, 200);
    }
    return out;
  }

  function buildGraph(input) {
    const src = isObj(input) ? input : {};
    const nodes = new Map();
    const edges = new Map();
    const truncated = { providers: false, models: false, extensions: false, contexts: false, runs: false, steps: false };

    function addNode(id, kind, label, detail, meta) {
      id = str(id, LIMITS.id);
      if (!id || !KIND_SET.has(kind)) return null;
      const prev = nodes.get(id);
      if (prev) {
        // Merge duplicates (built-in + catalog): truthy state wins,
        // first non-empty label/detail wins.
        prev.meta = cleanMeta(Object.assign({}, meta, prev.meta));
        for (const [k, v] of Object.entries(cleanMeta(meta))) if (v === true) prev.meta[k] = true;
        if (!prev.detail && detail) prev.detail = clean(detail, LIMITS.detail);
        return prev;
      }
      const node = { id, kind, label: clean(label || id, LIMITS.label), detail: clean(detail || "", LIMITS.detail), meta: cleanMeta(meta) };
      nodes.set(id, node);
      return node;
    }
    function addEdge(from, to, rel) {
      if (!nodes.has(from) || !nodes.has(to) || from === to) return;
      const key = from + "\n" + to + "\n" + rel;
      if (!edges.has(key)) edges.set(key, { from, to, rel: str(rel, 40) });
    }

    addNode("agent:winkit", "agent", "Winkit — one agent",
      "Routes your models, plugs your contexts, manages tools/connectors/skills, journals every trajectory step.",
      { contextMode: str(src.contextMode, 40), memoryMode: str(src.memoryMode, 40) });

    /* Providers + models (built-ins, connected customs, full catalog). */
    const providers = Array.isArray(src.providers) ? src.providers : [];
    if (providers.length > LIMITS.providers) truncated.providers = true;
    let modelCount = 0;
    for (const p of providers.slice(0, LIMITS.providers)) {
      if (!isObj(p) || !p.id) continue;
      const pid = "provider:" + str(p.id, 120);
      addNode(pid, "provider", p.name || p.id,
        p.tagline || (p.connected ? "Connected on this browser" : "In the catalog — not connected"),
        { connected: !!p.connected, validated: !!p.validated, primary: !!p.primary, local: !!p.local });
      if (p.connected || p.primary) addEdge("agent:winkit", pid, "routes-to");
      const models = Array.isArray(p.models) ? p.models : [];
      for (const m of models) {
        if (!isObj(m) || !m.id) continue;
        if (modelCount >= LIMITS.models) { truncated.models = true; break; }
        const mid = "model:" + str(p.id, 120) + "/" + str(m.id, 160);
        if (!nodes.has(mid)) modelCount++;
        const price = m.in === 0 && m.out === 0 ? "free" : (num(m.in) !== null ? "$" + m.in + "/$" + m.out + " per 1M" : "");
        addNode(mid, "model", m.name || m.id,
          [str(p.name || p.id, 60), m.ctx ? Math.round(m.ctx / 1000) + "k context" : "", price].filter(Boolean).join(" · "),
          { provider: str(p.id, 120), model: str(m.id, 160), ctx: num(m.ctx), free: !!m.free || price === "free", selected: !!m.selected });
        addEdge(pid, mid, "offers");
        if (m.selected) addEdge("agent:winkit", mid, "selected");
      }
    }

    /* Tools / connectors / skills from the extension registry. */
    const extensions = Array.isArray(src.extensions) ? src.extensions : [];
    if (extensions.length > LIMITS.extensions) truncated.extensions = true;
    const extNodeId = new Map();
    for (const e of extensions.slice(0, LIMITS.extensions)) {
      if (!isObj(e) || !e.id) continue;
      const kind = e.kind === "connector" ? "connector" : e.kind === "skill" ? "skill" : "tool";
      const id = kind + ":" + str(e.id, 120);
      extNodeId.set(String(e.id), id);
      const state = isObj(e.state) ? e.state : {};
      const health = isObj(e.health) ? e.health : {};
      addNode(id, kind, e.name || e.id, e.description || "",
        { subtype: str(e.kind, 40), version: str(e.version, 40),
          installed: !!state.installed, enabled: !!state.enabled, planned: !!state.planned,
          health: str(health.status, 40),
          approvalScopes: Array.isArray(e.scopes) ? e.scopes.filter((s) => s && s.approval === "required").length : 0 });
      if (state.installed && state.enabled) addEdge("agent:winkit", id, "uses");
      else if (state.planned) addEdge("agent:winkit", id, "plans");
    }
    for (const e of extensions.slice(0, LIMITS.extensions)) {
      if (!isObj(e) || !e.id || !Array.isArray(e.needs)) continue;
      for (const need of e.needs) {
        const to = extNodeId.get(String(need));
        if (to) addEdge(extNodeId.get(String(e.id)), to, "needs");
        // unknown dependency: dropped, never a phantom node
      }
    }

    /* Context plugs (daemon multi-context telemetry when paired). */
    const contexts = Array.isArray(src.contexts) ? src.contexts : [];
    if (contexts.length > LIMITS.contexts) truncated.contexts = true;
    for (const c of contexts.slice(0, LIMITS.contexts)) {
      if (!isObj(c) || !c.id) continue;
      const id = "context:" + str(c.id, 120);
      addNode(id, "context", c.id,
        [str(c.kind, 40), c.pages != null ? c.pages + " pages" : "",
         c.residentTokens != null ? c.residentTokens + " resident tokens" : ""].filter(Boolean).join(" · "),
        { subtype: str(c.kind, 40), enabled: c.enabled !== false, pages: num(c.pages),
          residentTokens: num(c.residentTokens), budgetTokens: num(c.budgetTokens), priority: num(c.priority) });
      addEdge("agent:winkit", id, c.enabled === false ? "unplugged" : "plugs");
    }
    if (!contexts.length && src.contextMode) {
      const id = "context:mode-" + str(src.contextMode, 20);
      addNode(id, "context", src.contextMode + " contexts",
        "Run-config context mode. Pair a daemon to see live context plugs and resident tokens — nothing is estimated here.",
        { subtype: "mode", enabled: true });
      addEdge("agent:winkit", id, "plugs");
    }

    /* Trajectory: runs, their steps, checkpoints, and the route taken. */
    const runs = Array.isArray(src.runs) ? src.runs : [];
    if (runs.length > LIMITS.runs) truncated.runs = true;
    let stepTotal = 0;
    for (const r of runs.slice(0, LIMITS.runs)) {
      if (!isObj(r) || !r.id) continue;
      const rid = "run:" + str(r.id, 120);
      addNode(rid, "run", str(r.task, 120) || "Run " + r.id,
        [str(r.status, 40), str(r.engine, 80), str(r.model, 80), str(r.verification, 40)].filter(Boolean).join(" · "),
        { status: str(r.status, 40), verification: str(r.verification, 40),
          startedAt: num(r.startedAt), elapsedMs: num(r.elapsedMs) });
      addEdge("agent:winkit", rid, "ran");
      const cp = isObj(r.checkpoint) ? r.checkpoint : null;
      const providerId = str(r.providerId || (cp && cp.providerId), 120);
      const modelId = str(r.model || (cp && cp.model), 160);
      if (providerId) {
        const pid = "provider:" + providerId;
        if (!nodes.has(pid)) addNode(pid, "provider", providerId, "Route recorded on a saved run", { connected: false });
        addEdge(rid, pid, "routed-via");
        if (modelId) {
          const mid = "model:" + providerId + "/" + modelId;
          if (!nodes.has(mid)) addNode(mid, "model", modelId, "Route recorded on a saved run", { provider: providerId, model: modelId });
          addEdge(pid, mid, "offers");
          addEdge(rid, mid, "ran-on");
        }
      }
      if (cp) {
        const cid = "checkpoint:" + str(r.id, 120);
        addNode(cid, "checkpoint", "Checkpoint · step " + (Math.max(0, Math.trunc(Number(cp.step) || 0))),
          (Array.isArray(cp.notes) ? cp.notes.length : 0) + " saved note(s); resume continues from here without re-executing completed steps.",
          { step: Math.max(0, Math.trunc(Number(cp.step) || 0)) });
        addEdge(rid, cid, "checkpointed");
      }
      const journal = Array.isArray(r.journal) ? r.journal : [];
      const kept = journal.slice(-LIMITS.stepsPerRun);
      if (kept.length < journal.length) truncated.steps = true;
      let prevStep = null;
      kept.forEach((e, i) => {
        if (!isObj(e) || stepTotal >= LIMITS.stepsTotal) { if (stepTotal >= LIMITS.stepsTotal) truncated.steps = true; return; }
        stepTotal++;
        const seq = Number.isFinite(Number(e.seq)) && Number(e.seq) > 0 ? Math.trunc(Number(e.seq)) : journal.length - kept.length + i + 1;
        const sid = "step:" + str(r.id, 120) + "/" + seq;
        addNode(sid, "step", str(e.kind, 60) || "step", str(e.text, LIMITS.detail),
          { seq, atMs: num(e.atMs) });
        addEdge(rid, sid, "has-step");
        if (prevStep) addEdge(prevStep, sid, "next");
        prevStep = sid;
      });
    }

    const nodeList = [...nodes.values()];
    const byKind = {};
    for (const n of nodeList) byKind[n.kind] = (byKind[n.kind] || 0) + 1;
    return {
      nodes: nodeList,
      edges: [...edges.values()],
      counts: { byKind, totalNodes: nodeList.length, totalEdges: edges.size },
      truncated,
    };
  }

  const indexCache = new WeakMap();
  function indexGraph(graph) {
    if (graph && indexCache.has(graph)) return indexCache.get(graph);
    const byId = new Map();
    for (const n of (graph && graph.nodes) || []) byId.set(n.id, n);
    const out = new Map(), into = new Map();
    for (const e of (graph && graph.edges) || []) {
      if (!byId.has(e.from) || !byId.has(e.to)) continue;
      if (!out.has(e.from)) out.set(e.from, []);
      if (!into.has(e.to)) into.set(e.to, []);
      out.get(e.from).push(e);
      into.get(e.to).push(e);
    }
    const idx = { byId, out, into };
    if (graph) indexCache.set(graph, idx);
    return idx;
  }

  function prominence(n) {
    const m = n.meta || {};
    return (m.primary ? 8 : 0) + (m.connected ? 6 : 0) + (m.selected ? 6 : 0) +
      (m.enabled && m.installed ? 5 : 0) + (n.kind === "agent" ? 4 : 0) +
      (n.kind === "run" ? 3 : 0) + (m.free ? 1 : 0);
  }

  function searchGraph(graph, query, opts) {
    const o = isObj(opts) ? opts : {};
    const limit = Math.max(1, Math.min(200, Math.trunc(Number(o.limit) || 40)));
    const q = String(query || "").toLowerCase().trim();
    const scored = [];
    for (const n of (graph && graph.nodes) || []) {
      if (o.kind && n.kind !== o.kind) continue;
      let score = prominence(n);
      if (q) {
        const label = n.label.toLowerCase(), id = n.id.toLowerCase(), detail = (n.detail || "").toLowerCase();
        if (label === q) score += 100;
        else if (label.startsWith(q)) score += 60;
        else if (label.includes(q)) score += 40;
        else if (id.includes(q)) score += 30;
        else if (detail.includes(q)) score += 10;
        else continue;
      }
      scored.push([score, n]);
    }
    scored.sort((a, b) => b[0] - a[0] || KINDS.indexOf(a[1].kind) - KINDS.indexOf(b[1].kind) ||
      a[1].label.localeCompare(b[1].label));
    return scored.slice(0, limit).map(([, n]) => n);
  }

  function neighbors(graph, id) {
    const { byId, out, into } = indexGraph(graph);
    const node = byId.get(id) || null;
    if (!node) return { node: null, out: [], in: [] };
    const map = (list, pick) => (list || []).map((e) => ({ edge: e, node: byId.get(pick(e)) }))
      .sort((a, b) => a.edge.rel.localeCompare(b.edge.rel) || a.node.label.localeCompare(b.node.label));
    return { node, out: map(out.get(id), (e) => e.to), in: map(into.get(id), (e) => e.from) };
  }

  function traverse(graph, startId, depth, cap) {
    const maxDepth = Math.max(0, Math.min(6, Math.trunc(Number(depth) || 0)));
    const maxNodes = Math.max(1, Math.min(1000, Math.trunc(Number(cap) || LIMITS.shareNodes)));
    const { byId, out, into } = indexGraph(graph);
    if (!byId.has(startId)) return { nodes: [], edges: [], depthById: {}, truncated: false };
    const depthById = { [startId]: 0 };
    const queue = [startId];
    let truncated = false;
    while (queue.length) {
      const id = queue.shift();
      const d = depthById[id];
      if (d >= maxDepth) continue;
      const next = [...(out.get(id) || []).map((e) => e.to), ...(into.get(id) || []).map((e) => e.from)];
      for (const nid of next) {
        if (depthById[nid] !== undefined) continue;
        if (Object.keys(depthById).length >= maxNodes) { truncated = true; continue; }
        depthById[nid] = d + 1;
        queue.push(nid);
      }
    }
    const ids = new Set(Object.keys(depthById));
    return {
      nodes: [...ids].map((id) => byId.get(id)),
      edges: ((graph && graph.edges) || []).filter((e) => ids.has(e.from) && ids.has(e.to)),
      depthById, truncated,
    };
  }

  /* Shareable artifact: the focus node's neighborhood, allowlisted and
     capped. Re-redaction happens here AND on import, so a hand-crafted
     artifact cannot smuggle a secret into someone else's browser. */
  function sanitizeArtifact(raw) {
    if (!isObj(raw) || raw.kind !== "graph-artifact" || raw.version !== 1 || !Array.isArray(raw.nodes)) {
      throw new Error("not a Winkit graph artifact");
    }
    const seen = new Set();
    const idMap = new Map(); // raw id -> redacted id (ids export too)
    const nodes = [];
    for (const n of raw.nodes.slice(0, LIMITS.shareNodes)) {
      if (!isObj(n) || typeof n.id !== "string" || !n.id || n.id.length > LIMITS.id) continue;
      if (!KIND_SET.has(n.kind) || idMap.has(n.id)) continue;
      const id = clean(n.id, LIMITS.id);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      idMap.set(n.id, id);
      nodes.push({ id, kind: n.kind, label: clean(n.label || n.id, LIMITS.label),
        detail: clean(n.detail || "", LIMITS.detail), meta: cleanMeta(n.meta) });
    }
    if (!nodes.length) throw new Error("not a Winkit graph artifact");
    const edgeSeen = new Set();
    const edges = [];
    for (const e of (Array.isArray(raw.edges) ? raw.edges : []).slice(0, LIMITS.shareEdges)) {
      if (!isObj(e) || !idMap.has(e.from) || !idMap.has(e.to)) continue;
      const from = idMap.get(e.from), to = idMap.get(e.to);
      if (from === to) continue;
      const rel = clean(e.rel || "linked", 40) || "linked";
      const key = from + "\n" + to + "\n" + rel;
      if (edgeSeen.has(key)) continue;
      edgeSeen.add(key);
      edges.push({ from, to, rel });
    }
    const focus = idMap.has(raw.focus) ? idMap.get(raw.focus) : nodes[0].id;
    return {
      app: "winkit", kind: "graph-artifact", version: 1, redacted: true,
      exportedAt: clean(raw.exportedAt || "", 40),
      title: clean(raw.title || "Winkit graph", 120),
      focus, nodes, edges,
      truncated: !!raw.truncated || (Array.isArray(raw.nodes) && raw.nodes.length > LIMITS.shareNodes),
    };
  }

  function buildShareArtifact(graph, opts) {
    const o = isObj(opts) ? opts : {};
    const focusId = o.focusId && (graph.nodes || []).some((n) => n.id === o.focusId) ? o.focusId : "agent:winkit";
    const walk = traverse(graph, focusId, o.depth == null ? 2 : o.depth, LIMITS.shareNodes);
    return sanitizeArtifact({
      kind: "graph-artifact", version: 1,
      exportedAt: o.exportedAt || new Date().toISOString(),
      title: o.title || "Winkit graph · " + focusId,
      focus: focusId,
      nodes: walk.nodes, edges: walk.edges.slice(0, LIMITS.shareEdges),
      truncated: walk.truncated || walk.edges.length > LIMITS.shareEdges,
    });
  }

  function encodeShare(artifact) {
    const bytes = new TextEncoder().encode(JSON.stringify(sanitizeArtifact(artifact)));
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function decodeShare(text) {
    const raw = String(text || "").trim();
    const at = raw.indexOf("#graph=");
    const body = (at >= 0 ? raw.slice(at + 7) : raw.replace(/^#?graph=/, "")).split("&")[0].trim();
    if (!body || body.length > LIMITS.shareCode || !/^[A-Za-z0-9_-]+$/.test(body)) {
      throw new Error("not a Winkit graph link");
    }
    let parsed;
    try {
      const b64 = body.replace(/-/g, "+").replace(/_/g, "/");
      const bin = atob(b64 + "=".repeat((4 - b64.length % 4) % 4));
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      parsed = JSON.parse(new TextDecoder().decode(bytes));
    } catch { throw new Error("not a Winkit graph link"); }
    try { return sanitizeArtifact(parsed); }
    catch { throw new Error("not a Winkit graph link"); }
  }

  function artifactToGraph(artifact) {
    const a = sanitizeArtifact(artifact);
    const byKind = {};
    for (const n of a.nodes) byKind[n.kind] = (byKind[n.kind] || 0) + 1;
    return { nodes: a.nodes, edges: a.edges,
      counts: { byKind, totalNodes: a.nodes.length, totalEdges: a.edges.length },
      truncated: { artifact: a.truncated } };
  }

  return { KINDS, LIMITS, redactText, buildGraph, searchGraph, neighbors, traverse,
    buildShareArtifact, encodeShare, decodeShare, artifactToGraph };
});
