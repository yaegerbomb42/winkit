#!/usr/bin/env node
// 80-reportserver — loopback-only live server for the winkit store report page.
//
//   node scripts/ui/reportserver.mjs [--port 7811] [--host 127.0.0.1] [--home ~/.winkit]
//                                   [--dest <root> …] [--extra-root <dir> …] [--cache-sec 60]
//
// Binds 127.0.0.1 ONLY (non-loopback --host values are refused). This is a local dev
// tool with NO authentication by design — see sprint/80-reportserver.md threat model:
// any local process can fetch; payloads contain paths/sizes/counts/flags only,
// never file contents or secret values.
//
// Inventory pipeline: sprint/60-stores.mjs and sprint/68-storehealth.mjs both
// self-execute on import (CLI-on-import), so this server shell-runs
// `60-stores.mjs --json` and applies 68's snapshot transform in-process
// (documented duplication of toSnapshot). The page (80-report.html) does the
// view-model work client-side via ./70-report.mjs.
//
// Routes:
//   GET / , /80-report.html, /80-report.js, /70-report.mjs, /03-design.css   (allowlisted statics)
//   GET /api/snapshot   {snapshot, inventory, meta:{cachedAt,cacheAgeSec,fresh}}  (60s cache, ?fresh=1 busts,
//                        concurrent requests coalesce onto one in-flight inventory)
//   GET /api/health     {ok,uptimeMs,lastSnapshotAt,cacheAgeSec,storesScanned}
// Security (daemon-spirit, stricter loopback variant): Host must be loopback name with the
// listening port (421 otherwise); Origin absent or same-origin http://<loopback>:<port> (403 otherwise).

import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STORES_SCRIPT = path.join(HERE, "..", "stores.mjs");
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const LOOPBACK_BINDS = new Map([["127.0.0.1", "127.0.0.1"], ["localhost", "127.0.0.1"], ["::1", "::1"], ["[::1]", "::1"]]);

/* ───────────────────────── security policy ───────────────────────── */

export function parseHostHeader(value) {
  const h = String(value || "").trim().toLowerCase();
  if (!h || /[\s/@\\?#]/.test(h)) return null;
  const m = h.match(/^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::(\d{1,5}))?$/);
  if (!m) return null;
  if (m[2] !== undefined && (Number(m[2]) < 1 || Number(m[2]) > 65535)) return null;
  return { hostname: m[1], port: m[2] !== undefined ? Number(m[2]) : null };
}

/** Same-origin loopback policy. Unlike the daemon there is NO X-Forwarded-* trust:
 *  this server only ever binds loopback directly, so forwarded headers are ignored. */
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

/* ───────────────────────── inventory pipeline (60 + 68 transform) ───────────────────────── */

function runInventory(F) {
  return new Promise((resolve, reject) => {
    const args = [STORES_SCRIPT, "--json", "--home", F.homeAbs];
    for (const d of F.dests || []) args.push("--dest", d);
    for (const d of F.extraRoots || []) args.push("--extra-root", d);
    execFile(process.execPath, args, { maxBuffer: 1 << 26, timeout: 120000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`60-stores inventory failed (exit ${err.code}): ${String(stderr || stdout || "").slice(0, 300)}`));
      try { resolve(JSON.parse(stdout)); } catch (e) { reject(new Error(`60-stores --json unparseable: ${e.message}`)); }
    });
  });
}

/** 68's snapshot transform (toSnapshot), replicated in-process — see header note. */
function toSnapshot(inv) {
  const stores = inv.stores.map((s) => ({
    kind: s.kind, path: s.path, bytes: s.bytes, manifests: s.manifestCount, blobs: s.blobs,
    credentialBearing: s.credentialBearing, encrypted: s.encryption === "encrypted-bundle",
    encryption: s.encryption, newestManifestAt: s.newestManifestAt,
  })).sort((a, b) => a.kind.localeCompare(b.kind) || a.path.localeCompare(b.path));
  return {
    tool: "68-storehealth", version: 1, takenAt: inv.generatedAt,
    home: inv.home, destRootsSearched: inv.destRootsSearched, extraRootsSearched: inv.extraRootsSearched,
    stores,
    rollup: {
      totalBackupBytes: inv.rollup.totalBackupBytes,
      riskList: inv.rollup.unencryptedCredentialBearing.map((r) => `${r.kind}:${r.path}`).sort(),
    },
  };
}

async function buildSnapshotPayload(F) {
  const inv = await runInventory(F);
  return { snapshot: toSnapshot(inv), inventory: inv, storesScanned: inv.stores.length };
}

/* ───────────────────────── server ───────────────────────── */

const STATIC_ROUTES = new Map([
  ["/", ["report.html", "text/html; charset=utf-8"]],
  ["/report.html", ["report.html", "text/html; charset=utf-8"]],
  ["/report.js", ["report.js", "text/javascript; charset=utf-8"]],
  ["/reportview.mjs", ["reportview.mjs", "text/javascript; charset=utf-8"]],
  ["/03-design.css", ["03-design.css", "text/css; charset=utf-8"]],
]);

function withinSprint(abs) {
  const root = path.resolve(HERE);
  return abs === root || abs.startsWith(root + path.sep);
}

export function createReportServer(F = {}) {
  const cacheSec = Number.isFinite(F.cacheSec) ? F.cacheSec : 60;
  const startedAt = Date.now();
  let cache = null; // {atMs, payload:{snapshot,inventory,storesScanned}}
  let inFlight = null;

  async function getSnapshot(fresh) {
    const now = Date.now();
    if (!fresh && cache && now - cache.atMs < cacheSec * 1000) {
      return { ...cache.payload, meta: { cachedAt: new Date(cache.atMs).toISOString(), cacheAgeSec: Math.floor((now - cache.atMs) / 1000), fresh: false } };
    }
    if (!fresh && inFlight) {
      const payload = await inFlight;
      return { ...payload, meta: { cachedAt: new Date(cache.atMs).toISOString(), cacheAgeSec: Math.max(0, Math.floor((Date.now() - cache.atMs) / 1000)), fresh: false } };
    }
    if (!inFlight) {
      inFlight = buildSnapshotPayload(F).then((payload) => {
        cache = { atMs: Date.now(), payload };
        return payload;
      }).finally(() => { inFlight = null; });
    }
    const payload = await inFlight;
    return { ...payload, meta: { cachedAt: new Date(cache.atMs).toISOString(), cacheAgeSec: 0, fresh: true } };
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
        lastSnapshotAt: cache ? new Date(cache.atMs).toISOString() : null,
        cacheAgeSec: cache ? Math.floor((now - cache.atMs) / 1000) : null,
        storesScanned: cache ? cache.payload.storesScanned : 0,
      });
    }

    if (pathname === "/api/snapshot") {
      try {
        const fresh = url.searchParams.get("fresh") === "1";
        const data = await getSnapshot(fresh);
        return sendJson(req, res, 200, { snapshot: data.snapshot, inventory: data.inventory, meta: data.meta });
      } catch (e) {
        return sendJson(req, res, 502, { error: `inventory failed: ${e.message}` });
      }
    }

    const route = STATIC_ROUTES.get(pathname);
    if (!route) return sendJson(req, res, 404, { error: "not found" });
    const abs = path.resolve(HERE, route[0]);
    if (!withinSprint(abs)) return sendJson(req, res, 404, { error: "not found" });
    try {
      const body = await fsp.readFile(abs); // read per request: local dev, always fresh
      res.writeHead(200, { "content-type": route[1], "content-length": body.length, "cache-control": "no-store" });
      return res.end(req.method === "HEAD" ? undefined : body);
    } catch { return sendJson(req, res, 404, { error: "not found" }); }
  });
  return server;
}

/* ───────────────────────── main ───────────────────────── */

const USAGE = `Usage: node scripts/ui/reportserver.mjs [--port 7811] [--host 127.0.0.1] [--home ~/.winkit] [--dest <root> …] [--extra-root <dir> …] [--cache-sec 60]
Loopback-only. Refuses non-loopback --host values. SIGTERM/SIGINT shut down cleanly.`;

function parseArgs(argv) {
  const F = { port: 7811, host: "127.0.0.1", home: null, dests: [], extraRoots: [], cacheSec: 60, help: false };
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
      case "--home": F.home = take(); break;
      case "--dest": case "--dest-root": F.dests.push(path.resolve(take())); break;
      case "--extra-root": F.extraRoots.push(path.resolve(take())); break;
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
  F.homeAbs = path.resolve(F.home || process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit"));
  return F;
}

const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (IS_MAIN) {
  let F;
  try { F = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`${e.message}\n\n${USAGE}`); process.exit(e.code === 2 ? 2 : 2); }
  if (F.help) { console.log(USAGE); process.exit(0); }
  const srv = createReportServer(F);
  srv.listen(F.port, F.bind, () => {
    console.log(`winkit report server: http://127.0.0.1:${srv.address().port}/ (loopback only, cache ${F.cacheSec}s)`);
    console.log(`inventory home: ${F.homeAbs} — Ctrl-C / SIGTERM to stop`);
  });
  const stop = (sig) => srv.close(() => process.exit(0));
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
