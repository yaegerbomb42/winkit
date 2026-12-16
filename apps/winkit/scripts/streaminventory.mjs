#!/usr/bin/env node
// Executable inventory of every long-lived response type in public/winkit.mjs.
//
// Scans the daemon source (default ../public/winkit.mjs relative to this file,
// override with argv[2]) for:
//   - text/event-stream sites (SSE): enclosing function/route, lifetime bound
//     (unbounded vs upstream-bounded, detected from reader loops), and whether
//     the 63-sse patch registered the response in liveSseResponses
//   - res.write( streaming loops, grouped by enclosing function
//   - WebSocket upgrade routes (server.on("upgrade"), handleUpgrade, preview/VNC)
// Output: a padded table + short notes. Read-only; pure Node builtins.
//
// Usage: node scripts/streaminventory.mjs [path-to-winkit.mjs]

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

if (IS_MAIN) {
  const HERE = path.dirname(fileURLToPath(import.meta.url));
  const DAEMON = process.argv[2] ? path.resolve(process.argv[2]) : path.join(HERE, "..", "public", "winkit.mjs");
  const src = fs.readFileSync(DAEMON, "utf8");
  const lines = src.split("\n");
  const rel = path.relative(path.resolve(HERE, ".."), DAEMON).split(path.sep).join("/");

  const FN_RE = /^(?:export\s+)?(?:async\s+)?function\s*([A-Za-z_$][\w$]*)\s*\(/;
  const ARROW_FN_RE = /^const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(/;

  function enclosingFunction(idx) {
    for (let i = idx; i >= 0; i--) {
      if (/const server = http\.createServer\(/.test(lines[i])) return { name: "(router)", line: i + 1 };
      const m = lines[i].match(FN_RE) || lines[i].match(ARROW_FN_RE);
      if (m) return { name: m[1], line: i + 1 };
    }
    return { name: "(router)", line: 0 };
  }

  function nearbyRoute(idx, window = 14) {
    for (let i = idx; i >= Math.max(0, idx - window); i--) {
      const m = lines[i].match(/"(\/[^"]*)"/);
      if (m && /(===|startsWith|match|routePath|sub\b|pathname|p ===|subPath)/.test(lines[i])) return m[1];
    }
    return null;
  }

  function spanHas(fromIdx, toIdx, re) {
    for (let i = fromIdx; i <= Math.min(toIdx, lines.length - 1); i++) if (re.test(lines[i])) return true;
    return false;
  }

  /* ── SSE sites ── */
  const sseRows = [];
  lines.forEach((line, idx) => {
    if (!line.includes("text/event-stream")) return;
    const fn = enclosingFunction(idx);
    const route = nearbyRoute(idx);
    const registered = spanHas(idx, idx + 12, /liveSseResponses\.add/);
    const windowEnd = Math.min(lines.length - 1, idx + 140);
    const upstreamBounded = spanHas(idx, windowEnd, /getReader\(\)|reader\.read\(\)|for await \(const .* of r\.body\)/);
    const hasKeepalive = spanHas(idx, Math.min(lines.length - 1, idx + 16), /setInterval\(.*keepalive/);
    sseRows.push({
      type: "SSE",
      route: route || (fn.name === "streamRun" ? "/runs/:id/stream" : fn.name === "streamTranslate" ? "(dead: proxyMessages)" : "(see handler)"),
      at: `${rel}:${idx + 1}`,
      fn: fn.name,
      bound: upstreamBounded ? "upstream" : hasKeepalive ? "unbounded (+keepalive)" : "unbounded",
      covered: registered ? "yes (63)" : "no",
    });
  });

  /* ── res.write( loops grouped by enclosing function ── */
  const writeGroups = new Map();
  lines.forEach((line, idx) => {
    if (!line.includes("res.write(")) return;
    const fn = enclosingFunction(idx);
    if (!writeGroups.has(fn.name)) writeGroups.set(fn.name, { fn: fn.name, fnLine: fn.line, sites: [] });
    writeGroups.get(fn.name).sites.push(idx + 1);
  });
  const writeRows = [...writeGroups.values()]
    .filter((g) => g.fn !== "json")
    .sort((a, b) => b.sites.length - a.sites.length)
    .map((g) => ({
      type: "res.write loop",
      route: `(${g.sites.length} sites: ${g.sites.slice(0, 6).join(",")}${g.sites.length > 6 ? ",…" : ""})`,
      at: `${rel}:${g.fnLine}`,
      fn: g.fn,
      bound: "-",
      covered: g.fn === "streamRun" ? "yes (63)" : "-",
    }));

  /* ── upgrade routes ── */
  function findLine(re, from = 0) {
    for (let i = from; i < lines.length; i++) if (re.test(lines[i])) return i;
    return -1;
  }
  const upgradeRows = [];
  const upgradeIdx = findLine(/server\.on\("upgrade"/);
  if (upgradeIdx >= 0) {
    const vncRouteIdx = findLine(/function vncRoute\(/);
    const handleUpgradeIdx = findLine(/async function handleUpgrade\(/);
    const vncTicketIdx = handleUpgradeIdx >= 0 ? findLine(/tickets\.consume/, handleUpgradeIdx) : -1;
    const previewHandlerIdx = findLine(/export function createPreviewUpgradeHandler/);
    const previewTicketIdx = previewHandlerIdx >= 0 ? findLine(/tickets\.check/, previewHandlerIdx) : -1;
    const previewDetectIdx = previewHandlerIdx >= 0 ? findLine(/listeningPorts\(w\)/, previewHandlerIdx) : -1;
    if (vncRouteIdx >= 0) {
      upgradeRows.push({
        type: "WS upgrade",
        route: "/workspaces/:id/vnc (websockify relay)",
        at: `${rel}:${handleUpgradeIdx + 1}`,
        fn: "handleUpgrade",
        bound: "unbounded (byte pipe)",
        covered: "no",
        note: `route def ${rel}:${vncRouteIdx + 1}; single-use ticket${vncTicketIdx >= 0 ? ` (tickets.consume ${rel}:${vncTicketIdx + 1})` : ""}; needs VM/vncHostPort`,
      });
    }
    if (previewHandlerIdx >= 0) {
      upgradeRows.push({
        type: "WS upgrade",
        route: "preview HMR (previewRoute kind=ws)",
        at: `${rel}:${previewHandlerIdx + 1}`,
        fn: "createPreviewUpgradeHandler",
        bound: "unbounded (byte pipe)",
        covered: "no",
        note: `scoped ticket${previewTicketIdx >= 0 ? ` (tickets.check ${rel}:${previewTicketIdx + 1})` : ""}; needs in-VM listening port${previewDetectIdx >= 0 ? ` (listeningPorts ${rel}:${previewDetectIdx + 1})` : ""}`,
      });
    }
    upgradeRows.push({
      type: "WS upgrade",
      route: "(all other paths)",
      at: `${rel}:${upgradeIdx + 1}`,
      fn: "(server upgrade hook)",
      bound: "-",
      covered: "-",
      note: "rejectUpgrade destroys the socket (404/401/421/503)",
    });
  }

  /* dead-code check for streamTranslate's only caller */
  const proxyMessagesCalls = lines.filter((l) => /proxyMessages\(/.test(l)).length;
  const deadNote = proxyMessagesCalls <= 1 ? `proxyMessages has ${proxyMessagesCalls} call site(s) incl. definition — streamTranslate unreachable today` : `proxyMessages call sites: ${proxyMessagesCalls}`;

  /* ── render ── */
  const rows = [
    ...sseRows.map((r) => ({ ...r, note: r.fn === "streamTranslate" ? deadNote : r.fn === "streamRun" ? "63-covered (register+dispose)" : r.fn === "gatewayMessages" || r.fn === "handleTranslatorRequest" ? "reader loop; cancel-not-yet-registered" : "" })),
    ...upgradeRows,
    ...writeRows,
  ];
  const headers = ["stream type", "route/handler", "at", "bound", "covered-by-63", "notes"];
  const cells = (r) => [r.type, `${r.route} [${r.fn}]`, r.at, r.bound, r.covered, r.note || ""];
  const body = rows.map(cells);
  const widths = headers.map((h, i) => Math.max(h.length, ...body.map((r) => r[i].length)));
  const fmt = (cols) => cols.map((c, i) => String(c).padEnd(widths[i])).join("  ").trimEnd();

  console.log(`stream inventory — ${rel} (${lines.length} lines)`);
  console.log(fmt(headers));
  console.log(fmt(widths.map((w) => "-".repeat(w))));
  for (const r of body) console.log(fmt(r));
  console.log(`\nSSE sites: ${sseRows.length} | upgrade routes: ${upgradeRows.length} | res.write groups (excl json helper): ${writeRows.length}`);
  console.log(`liveSseResponses registrations: ${lines.filter((l) => l.includes("liveSseResponses.add")).length} (expect 2: /events + streamRun)`);
  console.log(`note: ${deadNote}`);

}
