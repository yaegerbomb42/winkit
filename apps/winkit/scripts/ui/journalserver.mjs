#!/usr/bin/env node
// 92-journalserver — loopback-only live journal analytics server.
//
//   node scripts/ui/journalserver.mjs [--port 7812] [--host 127.0.0.1]
//                                    [--runs-dir ~/.winkit/runs] [--cache-sec 60]
//
// Binds 127.0.0.1 ONLY (non-loopback --host values refused, exit 2). Local dev
// tool with NO authentication by design — any local process can fetch; payloads
// carry names/counts/statuses only (the 74 stats pipeline is privacy-safe by
// construction: no message text, tool inputs, or meta prompts ever leave it).
//
// Sibling of sprint/80-reportserver.mjs: policy, cache, and coalescing patterns
// are deliberately mirrored (documented parity):
//   * Host must be a loopback name WITH the listening port, else 421.
//   * Origin absent or same-origin http://<loopback>:<port>, else 403.
//     (No X-Forwarded-* trust — this server only binds loopback directly.)
//   * GET/HEAD only (405 otherwise).
//   * Allowlisted statics only, decoded-path + NUL checks, sprint-dir guard (404).
//   * /api/stats cache: 60s TTL (--cache-sec), ?fresh=1 busts the READ (an
//     in-flight build is still joined), concurrent requests coalesce onto one
//     subprocess run, failures are never cached and surface as 502 (a stale
//     cache entry is NOT served after a failed rebuild — same as 80).
//
// Routes:
//   GET / , /92-journalreport.html   the analytics page (copy-adapted from 82)
//   GET /92-journalreport.js, /82-statsview.mjs, /03-design.css   (allowlist)
//   GET /api/stats   subprocess `74-journalstats.mjs --json` → {stats, meta:{cachedAt,cacheAgeSec,fresh}}
//   GET /api/runs    lightweight listing from filenames+metas (no journal parsing):
//                    {runsDir, count, runs:[{runId, shortId, workspaceId, status,
//                     hasMeta, metaMalformed, hasJournal, journalBytes, mtime}]}
//   GET /api/health  {ok, uptimeMs, lastStatsAt, cacheAgeSec, runsDir}

import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATS_SCRIPT = path.join(HERE, "..", "journalstats.mjs");
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const LOOPBACK_BINDS = new Map([["127.0.0.1", "127.0.0.1"], ["localhost", "127.0.0.1"], ["::1", "::1"], ["[::1]", "::1"]]);

/* ───────────────────────── security policy (parity with 80) ───────────────────────── */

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

/* ───────────────────────── stats pipeline (subprocess 74) ───────────────────────── */

function runStats(F) {
  return new Promise((resolve, reject) => {
    const args = [STATS_SCRIPT, "--json", "--runs-dir", F.runsDirAbs];
    execFile(process.execPath, args, { maxBuffer: 1 << 26, timeout: 120000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`74-journalstats failed (exit ${err.code}): ${String(stderr || stdout || "").slice(0, 300)}`));
      try { resolve(JSON.parse(stdout)); } catch (e) { reject(new Error(`74-journalstats --json unparseable: ${e.message}`)); }
    });
  });
}

/* ───────────────────────── lightweight run listing (fs only) ───────────────────────── */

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
        } else {
          metaMalformed = true;
        }
      } catch {
        metaMalformed = true; // tolerated: listing continues with unknown status/workspace
      }
    }
    let journalBytes = null;
    let mtime = null;
    if (journals.has(runId)) {
      try {
        const st = await fsp.stat(path.join(F.runsDirAbs, journals.get(runId)));
        journalBytes = st.size;
        mtime = new Date(st.mtimeMs).toISOString();
      } catch { /* raced deletion: keep nulls */ }
    }
    runs.push({
      runId,
      shortId: runId.slice(0, 8),
      workspaceId,
      status,
      hasMeta: metas.has(runId),
      metaMalformed,
      hasJournal: journals.has(runId),
      journalBytes,
      mtime
    });
  }
  return { runsDir: F.runsDirAbs, count: runs.length, runs };
}

/* ───────────────────────── server ───────────────────────── */

const STATIC_ROUTES = new Map([
  ["/", ["journal.html", "text/html; charset=utf-8"]],
  ["/journal.html", ["journal.html", "text/html; charset=utf-8"]],
  ["/journal.js", ["journal.js", "text/javascript; charset=utf-8"]],
  ["/statsview.mjs", ["statsview.mjs", "text/javascript; charset=utf-8"]],
  ["/03-design.css", ["03-design.css", "text/css; charset=utf-8"]],
]);

function withinSprint(abs) {
  const root = path.resolve(HERE);
  return abs === root || abs.startsWith(root + path.sep);
}

export function createJournalServer(F = {}) {
  const cacheSec = Number.isFinite(F.cacheSec) ? F.cacheSec : 60;
  const startedAt = Date.now();
  let cache = null; // {atMs, stats}
  let inFlight = null;

  async function getStats(fresh) {
    const now = Date.now();
    if (!fresh && cache && now - cache.atMs < cacheSec * 1000) {
      return { stats: cache.stats, meta: { cachedAt: new Date(cache.atMs).toISOString(), cacheAgeSec: Math.floor((now - cache.atMs) / 1000), fresh: false } };
    }
    if (!fresh && inFlight) {
      const stats = await inFlight;
      return { stats, meta: { cachedAt: new Date(cache.atMs).toISOString(), cacheAgeSec: Math.max(0, Math.floor((Date.now() - cache.atMs) / 1000)), fresh: false } };
    }
    if (!inFlight) {
      inFlight = runStats(F).then((stats) => {
        cache = { atMs: Date.now(), stats };
        return stats;
      }).finally(() => { inFlight = null; });
    }
    const stats = await inFlight;
    return { stats, meta: { cachedAt: new Date(cache.atMs).toISOString(), cacheAgeSec: 0, fresh: true } };
  }

  function sendJson(req, res, status, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body), "cache-control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : body);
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
      const now = Date.now();
      return sendJson(req, res, 200, {
        ok: true,
        uptimeMs: now - startedAt,
        lastStatsAt: cache ? new Date(cache.atMs).toISOString() : null,
        cacheAgeSec: cache ? Math.floor((now - cache.atMs) / 1000) : null,
        runsDir: F.runsDirAbs
      });
    }

    if (pathname === "/api/stats") {
      try {
        const fresh = url.searchParams.get("fresh") === "1";
        const data = await getStats(fresh);
        return sendJson(req, res, 200, { stats: data.stats, meta: data.meta });
      } catch (e) {
        return sendJson(req, res, 502, { error: `stats failed: ${e.message}` });
      }
    }

    if (pathname === "/api/runs") {
      const listing = await listRuns(F);
      return sendJson(req, res, 200, listing);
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
  return server;
}

/* ───────────────────────── main ───────────────────────── */

const USAGE = `Usage: node scripts/ui/journalserver.mjs [--port 7812] [--host 127.0.0.1] [--runs-dir ~/.winkit/runs] [--cache-sec 60]
Loopback-only. Refuses non-loopback --host values. SIGTERM/SIGINT shut down cleanly.`;

export function parseArgs(argv) {
  const F = { port: 7812, host: "127.0.0.1", runsDir: null, cacheSec: 60, help: false };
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
      case "--cache-sec": {
        const n = Number(take());
        if (!Number.isFinite(n) || n < 0) throw new Error("--cache-sec needs a non-negative number");
        F.cacheSec = n;
        break;
      }
      default: throw new Error(`unknown flag: ${key}`);
    }
  }
  if (pos.length) throw new Error(`unexpected argument(s): ${pos.join(" ")}`);
  const bind = LOOPBACK_BINDS.get(F.host);
  if (!bind) throw Object.assign(new Error(`refusing non-loopback --host "${F.host}" (allowed: 127.0.0.1, localhost, ::1)`), { code: 2 });
  F.bind = bind;
  if (F.runsDir) {
    F.runsDirAbs = path.resolve(F.runsDir);
  } else if (process.env.WINKIT_HOME) {
    F.runsDirAbs = path.join(path.resolve(process.env.WINKIT_HOME), "runs");
  } else {
    F.runsDirAbs = path.join(os.homedir(), ".winkit", "runs");
  }
  return F;
}

const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (IS_MAIN) {
  let F;
  try { F = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`${e.message}\n\n${USAGE}`); process.exit(2); }
  if (F.help) { console.log(USAGE); process.exit(0); }
  const srv = createJournalServer(F);
  srv.listen(F.port, F.bind, () => {
    console.log(`winkit journal server: http://127.0.0.1:${srv.address().port}/ (loopback only, cache ${F.cacheSec}s)`);
    console.log(`runs dir: ${F.runsDirAbs} — Ctrl-C / SIGTERM to stop`);
  });
  const stop = () => srv.close(() => process.exit(0));
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
