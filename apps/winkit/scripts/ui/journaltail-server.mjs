#!/usr/bin/env node
// 103-journalserver — loopback-only live journal tail server (SSE).
//
//   node scripts/ui/journaltail-server.mjs [--port 7813] [--host 127.0.0.1]
//                                     [--runs-dir ~/.winkit/runs]
//                                     [--poll-ms 250] [--heartbeat-ms 15000]
//
// Binds 127.0.0.1 ONLY (non-loopback --host refused, exit 2). Policy parity with
// sprint/92/99: Host loopback+port else 421; Origin absent/same-origin else 403;
// GET/HEAD only (405). No authentication by design (loopback trust = local-user
// trust; payloads are journal frames the operator already owns on disk).
//
// Routes:
//   GET / , /103-journaltail.html     tail page (run picker + live view)
//   GET /103-journaltail.js, /03-design.css   allowlisted statics (traversal-guarded)
//   GET /api/runs                     fs listing (92 semantics: names/statuses only)
//   GET /api/runs/:id/tail?fromSeq=N  SSE text/event-stream:
//       - immediate `: hello` comment, then replay + live `event: frame` messages
//         with data JSON {seq,type,human,raw,lineNo}
//       - `event: meta` for gap/duplicate/malformed/reset diagnostics
//       - `: heartbeat` comment every --heartbeat-ms (default 15000)
//       - fromSeq is an EXCLUSIVE resume cursor (emit seq > fromSeq; EventSource
//         auto-reconnect replays from the connect-time cursor and the page
//         dedupes by seq, so reconnects neither lose nor repeat rendered frames)
//       - client disconnect unsubscribes immediately (watchers released)
//   GET /api/health                   {ok, uptimeMs, runsDir, subscribers, watchers}

import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { JournalTailer } from "./journaltail.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const LOOPBACK_BINDS = new Map([["127.0.0.1", "127.0.0.1"], ["localhost", "127.0.0.1"], ["::1", "::1"], ["[::1]", "::1"]]);

/* ───────────────────────── security policy (parity with 92/99) ───────────────────────── */

export function parseHostHeader(value) {
  const h = String(value || "").trim().toLowerCase();
  if (!h || /[\s/@\\?#]/.test(h)) return null;
  const m = h.match(/^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::(\d{1,5}))?$/);
  if (!m) return null;
  if (m[2] !== undefined && (Number(m[2]) < 1 || Number(m[2]) > 65535)) return null;
  return { hostname: m[1], port: m[2] !== undefined ? Number(m[2]) : null };
}

export function checkRequestPolicy(req, port) {
  const headers = req.headers || {};
  const parsed = parseHostHeader(headers.host);
  if (!parsed || !LOOPBACK_HOSTS.has(parsed.hostname) || parsed.port !== port) {
    return { ok: false, status: 421, reason: "misdirected host" };
  }
  const origin = headers.origin;
  if (origin !== undefined) {
    const allowed = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://[::1]:${port}`]);
    if (!allowed.has(String(origin))) return { ok: false, status: 403, reason: "origin not allowed" };
  }
  return { ok: true };
}

/* ───────────────────────── lightweight run listing (92 semantics) ───────────────────────── */

async function listRuns(F) {
  let entries;
  try {
    entries = await fsp.readdir(F.runsDirAbs, { withFileTypes: true });
  } catch (e) {
    return { runsDir: F.runsDirAbs, count: 0, runs: [], error: `cannot read runs dir: ${e.message}` };
  }
  const journals = new Map();
  const metas = new Map();
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    if (ent.name.endsWith(".ndjson")) journals.set(ent.name.slice(0, -".ndjson".length), ent.name);
    else if (ent.name.endsWith(".meta.json")) metas.set(ent.name.slice(0, -".meta.json".length), ent.name);
  }
  const ids = [...new Set([...journals.keys(), ...metas.keys()])].sort();
  const runs = [];
  for (const runId of ids) {
    let workspaceId = "unknown";
    let status = null;
    let metaMalformed = false;
    if (metas.has(runId)) {
      try {
        const meta = JSON.parse(await fsp.readFile(path.join(F.runsDirAbs, metas.get(runId)), "utf8"));
        if (meta && typeof meta === "object" && !Array.isArray(meta)) {
          if (typeof meta.workspaceId === "string" && meta.workspaceId) workspaceId = meta.workspaceId;
          if (typeof meta.status === "string" && meta.status) status = meta.status;
        } else metaMalformed = true;
      } catch { metaMalformed = true; }
    }
    let journalBytes = null;
    let mtime = null;
    if (journals.has(runId)) {
      try {
        const st = await fsp.stat(path.join(F.runsDirAbs, journals.get(runId)));
        journalBytes = st.size;
        mtime = new Date(st.mtimeMs).toISOString();
      } catch { /* raced deletion */ }
    }
    runs.push({
      runId, shortId: runId.slice(0, 8), workspaceId, status,
      hasMeta: metas.has(runId), metaMalformed, hasJournal: journals.has(runId),
      journalBytes, mtime
    });
  }
  return { runsDir: F.runsDirAbs, count: runs.length, runs };
}

/* ───────────────────────── server ───────────────────────── */

const STATIC_ROUTES = new Map([
  ["/", ["tail.html", "text/html; charset=utf-8"]],
  ["/tail.html", ["tail.html", "text/html; charset=utf-8"]],
  ["/tail.js", ["tail.js", "text/javascript; charset=utf-8"]],
  ["/03-design.css", ["03-design.css", "text/css; charset=utf-8"]],
]);

function withinSprint(abs) {
  const root = path.resolve(HERE);
  return abs === root || abs.startsWith(root + path.sep);
}

export function createTailServer(F = {}) {
  const heartbeatMs = Number.isFinite(F.heartbeatMs) && F.heartbeatMs > 0 ? F.heartbeatMs : 15000;
  const startedAt = Date.now();
  const tailer = F.tailer || new JournalTailer({ runsDir: F.runsDirAbs, pollMs: F.pollMs });

  function sendJson(req, res, status, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body), "cache-control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : body);
  }

  async function handleTail(req, res, url, runIdRaw) {
    let runId = runIdRaw;
    try { runId = decodeURIComponent(runIdRaw); } catch { /* keep raw; validation below handles it */ }
    if (!runId || runId.includes("/") || runId.includes("\\") || runId.includes("\0")) {
      return sendJson(req, res, 400, { error: "bad run id" });
    }
    const fromRaw = url.searchParams.get("fromSeq");
    let fromSeq = 0;
    if (fromRaw !== null) {
      const n = Number(fromRaw);
      if (!Number.isFinite(n) || n < 0) return sendJson(req, res, 400, { error: "bad fromSeq" });
      fromSeq = Math.floor(n);
    }
    if (req.method === "HEAD") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      return res.end();
    }

    let cleaned = false;
    let sub = null;
    let heartbeat = null;
    let headersSent = false;
    const pending = []; // frames/metas emitted during subscribe-replay, flushed after headers
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (heartbeat) clearInterval(heartbeat);
      if (sub) sub.unsubscribe();
    };
    const writeEvent = (eventName, dataObj) => {
      if (cleaned || res.writableEnded || res.destroyed) return;
      if (!headersSent) { pending.push([eventName, dataObj]); return; }
      try { res.write('event: ' + eventName + '\ndata: ' + JSON.stringify(dataObj) + '\n\n'); } catch { cleanup(); }
    };
    req.on('close', cleanup);
    res.on('close', cleanup);

    try {
      sub = await tailer.subscribe(runId, {
        fromSeq,
        onFrame: (frame) => writeEvent('frame', frame),
        onMeta: (meta) => writeEvent('meta', meta)
      });
    } catch (e) {
      cleanup();
      if (e && e.code === 'BAD_RUN_ID') return sendJson(req, res, 400, { error: e.message });
      if (e && e.code === 'ENOENT_RUN') return sendJson(req, res, 404, { error: e.message });
      return sendJson(req, res, 502, { error: 'tail subscribe failed: ' + (e && e.message ? e.message : e) });
    }
    if (cleaned) return; // client left during subscribe

    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive"
    });
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
    headersSent = true;
    try { res.write(': hello\n\n'); } catch { cleanup(); return; }
    for (const [eventName, dataObj] of pending.splice(0)) writeEvent(eventName, dataObj);
    heartbeat = setInterval(() => {
      if (res.writableEnded || res.destroyed) { cleanup(); return; }
      try { res.write(': heartbeat\n\n'); } catch { cleanup(); }
    }, heartbeatMs);
  }

  const server = http.createServer(async (req, res) => {
    const port = server.address()?.port;
    const check = checkRequestPolicy(req, port);
    if (!check.ok) return sendJson(req, res, check.status, { error: check.reason });
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { allow: "GET, HEAD", "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "method not allowed" }));
    }
    let url;
    try { url = new URL(req.url || "/", "http://x"); } catch { res.writeHead(400); return res.end("bad path"); }
    let pathname;
    try { pathname = decodeURIComponent(url.pathname); } catch { res.writeHead(400); return res.end("bad path"); }
    if (pathname.includes("\0")) { res.writeHead(400); return res.end("bad path"); }

    if (pathname === "/api/health") {
      return sendJson(req, res, 200, {
        ok: true,
        uptimeMs: Date.now() - startedAt,
        runsDir: F.runsDirAbs,
        subscribers: tailer.subscriberCount(),
        watchers: tailer.watcherCount()
      });
    }

    if (pathname === "/api/runs") {
      return sendJson(req, res, 200, await listRuns(F));
    }

    const tailMatch = pathname.match(/^\/api\/runs\/([^/]+)\/tail$/);
    if (tailMatch) {
      return handleTail(req, res, url, tailMatch[1]);
    }

    const route = STATIC_ROUTES.get(pathname);
    if (!route) return sendJson(req, res, 404, { error: "not found" });
    const abs = path.resolve(HERE, route[0]);
    if (!withinSprint(abs)) return sendJson(req, res, 404, { error: "not found" });
    try {
      const body = await fsp.readFile(abs);
      res.writeHead(200, { "content-type": route[1], "content-length": body.length, "cache-control": "no-store" });
      return res.end(req.method === "HEAD" ? undefined : body);
    } catch { return sendJson(req, res, 404, { error: "not found" }); }
  });
  server.tailer = tailer;
  return server;
}

/* ───────────────────────── main ───────────────────────── */

const USAGE = `Usage: node scripts/ui/journaltail-server.mjs [--port 7813] [--host 127.0.0.1] [--runs-dir ~/.winkit/runs] [--poll-ms 250] [--heartbeat-ms 15000]
Loopback-only. Refuses non-loopback --host values. SIGTERM/SIGINT shut down cleanly.`;

export function parseArgs(argv) {
  const F = { port: 7813, host: "127.0.0.1", runsDir: null, pollMs: 250, heartbeatMs: 15000, help: false };
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("-")) { pos.push(a); continue; }
    const eq = a.indexOf("=");
    const key = eq > 0 ? a.slice(0, eq) : a;
    const take = () => { if (eq > 0) return a.slice(eq + 1); if (i + 1 >= argv.length) throw new Error(`missing value for ${key}`); return argv[++i]; };
    switch (key) {
      case "--help": case "-h": F.help = true; break;
      case "--port": {
        const n = Number(take());
        if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error("--port needs an integer 0–65535 (0 = ephemeral)");
        F.port = n;
        break;
      }
      case "--host": F.host = take(); break;
      case "--runs-dir": F.runsDir = take(); break;
      case "--poll-ms": {
        const n = Number(take());
        if (!Number.isFinite(n) || n <= 0) throw new Error("--poll-ms needs a number > 0");
        F.pollMs = n;
        break;
      }
      case "--heartbeat-ms": {
        const n = Number(take());
        if (!Number.isFinite(n) || n <= 0) throw new Error("--heartbeat-ms needs a number > 0");
        F.heartbeatMs = n;
        break;
      }
      default: throw new Error(`unknown flag: ${key}`);
    }
  }
  if (pos.length) throw new Error(`unexpected argument(s): ${pos.join(" ")}`);
  const bind = LOOPBACK_BINDS.get(F.host);
  if (!bind) throw Object.assign(new Error(`refusing non-loopback --host "${F.host}" (allowed: 127.0.0.1, localhost, ::1)`), { code: 2 });
  F.bind = bind;
  F.runsDirAbs = F.runsDir ? path.resolve(F.runsDir)
    : (process.env.WINKIT_HOME ? path.join(path.resolve(process.env.WINKIT_HOME), "runs") : path.join(os.homedir(), ".winkit", "runs"));
  return F;
}

const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (IS_MAIN) {
  let F;
  try { F = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`${e.message}\n\n${USAGE}`); process.exit(2); }
  if (F.help) { console.log(USAGE); process.exit(0); }
  const srv = createTailServer(F);
  srv.listen(F.port, F.bind, () => {
    console.log(`winkit journal tail server: http://127.0.0.1:${srv.address().port}/ (loopback only)`);
    console.log(`runs dir: ${F.runsDirAbs} — Ctrl-C / SIGTERM to stop`);
  });
  const stop = () => {
    // Force-close open SSE connections: plain server.close() waits indefinitely
    // on live event streams (found by the real-proof run hanging on SIGTERM).
    srv.tailer.close().catch(() => {}).finally(() => {
      try { if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections(); } catch { /* gone */ }
      srv.close(() => process.exit(0));
    });
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
