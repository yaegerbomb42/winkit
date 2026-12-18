#!/usr/bin/env node
/**
 * check-bridge.mjs — verify bridge + multiplayer integration for staged apps.
 *
 * Two sections, read-only (except an explicit --report path):
 *
 * 1. Bridge drift (original behaviour, preserved): every HTML file under
 *    apps/** must carry the canonical YAEGER_API_BRIDGE block (canonical copy:
 *    apps/world/index.html), byte-identical between the markers
 *      <!-- YAEGER_API_BRIDGE --> ... <!-- /YAEGER_API_BRIDGE -->
 *    Known bridge-less exception: apps/winkit/** (loop gained the canonical
 *    bridge 2026-12-16 and is checked like every other pod, incl. watch/).
 *
 * 2. Per-app audit of each top-level apps/<slug>/index.html:
 *    - bridge: canonical / drift / missing / missing-but-exempt (winkit)
 *    - sslip:  every *sslip.io host must be the canonical
 *              147-224-158-118.sslip.io (services.json publicBase), the bare
 *              dotted 147.224.158.118.sslip.io, or a <label>.147.224.158.118.
 *              sslip.io subdomain (e.g. fam.… per-game servers). Plain
 *              http://…sslip.io (not https/wss) is a failure. Bridged apps
 *              must contain https://147-224-158-118.sslip.io/api and the bare
 *              origin.
 *    - localhost: production leftovers only. URL/port endpoints such as
 *              http://localhost:3000 outside the bridge block are failures.
 *              The bridge's own rewrite regex (inside the block, which maps
 *              localhost/127.0.0.1 back to the VPS origin) is masked out and
 *              counted as informational, never flagged.
 *    - legacy hosts (swarmconnect.site, looper.icu, yaeger.info, famgame.app,
 *              whatisbest.cloud) outside the bridge are warnings (e.g. og:url).
 *    - wonder-mp (games only): a <script src="…wonder-mp.js"> in index.html,
 *              or a loaded local wonder-*.js companion that uses WonderMP,
 *              passes as WonderMP. A loaded wonder-*.js companion that handles
 *              ?code=/?room= deep-link auto-join passes as own-server MP
 *              (per COORDINATION-VNEXT.md per-game servers keep their logic).
 *              A game with neither is an MP gap.
 *              Game/non-game classification is explicit in APP_KIND below.
 *              Bundle contents are out of scope: only index.html and the
 *              wonder-*.js companions it loads are inspected.
 *
 * Usage: node ops/scripts/check-bridge.mjs [repoRoot] [options]
 *   --bridge-only   legacy behaviour only (section 1; exit ignores MP/sslip)
 *   --mp-warn       downgrade missing-WonderMP games from FAIL to WARN
 *   --json          print a JSON result object instead of human text
 *   --report <path> also write a Markdown report (e.g. BRIDGE-REPORT.md)
 *   --help          this text
 * Exit codes: 0 = pass (warnings allowed), 1 = failures, 2 = usage/canonical
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

// ---------- args ----------
const argv = process.argv.slice(2);
const opts = { json: false, mpWarn: false, bridgeOnly: false, report: null, repoRoot: null };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--json") opts.json = true;
  else if (a === "--mp-warn") opts.mpWarn = true;
  else if (a === "--bridge-only") opts.bridgeOnly = true;
  else if (a === "--report") opts.report = argv[++i] || null;
  else if (a.startsWith("--report=")) opts.report = a.slice("--report=".length);
  else if (a === "--help" || a === "-h") {
    console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 40).join("\n"));
    process.exit(0);
  } else if (a.startsWith("--")) {
    console.error(`unknown option: ${a}\nusage: node ops/scripts/check-bridge.mjs [repoRoot] [--bridge-only|--mp-warn|--json|--report <path>]`);
    process.exit(2);
  } else if (!opts.repoRoot) opts.repoRoot = a;
  else { console.error(`unexpected argument: ${a}`); process.exit(2); }
}
if (argv.includes("--report") && !opts.report) { console.error("--report needs a path"); process.exit(2); }

const REPO_ROOT = resolve(opts.repoRoot || join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const APPS_DIR = join(REPO_ROOT, "apps");
const CANONICAL = "apps/world/index.html";
const CANONICAL_HOST = "147-224-158-118.sslip.io";
const CANONICAL_ORIGIN = `https://${CANONICAL_HOST}`;
const CANONICAL_API = `${CANONICAL_ORIGIN}/api`;

// Directories whose HTML files are known to have no bridge (not VPS-bridge pods).
const KNOWN_EXCEPTIONS = [
  { prefix: "apps/winkit" + sep, reason: "winkit is a Next.js export (daemon-served)" },
];
const BRIDGE_EXEMPT_SLUGS = new Set(["winkit"]);

// Explicit per-app classification (title / role evidence in this repo).
// MP (wonder-mp.js) is required for games only; non-games are N/A. A game
// explicitly designed single-player (mp: "single-player", per its README)
// is N/A too — it must still be classified "game", not hidden as non-game.
const APP_KIND = {
  "dweebs-orig":   { kind: "game", note: "DWEEBS brawl (own NetClient server in bundle; index has no wonder-mp)" },
  gamewithfam:     { kind: "game", note: "party-game hub (own server; wonder-gwf.js ?code= companion)" },
  hexgrid:         { kind: "game", note: "HexGrid chain-reaction strategy (solo/hot-seat/daily + WonderMP online 2-4)" },
  "orbit-drift":   { kind: "game", note: "Orbit Drift gravity-slingshot racing (solo/ghost + WonderMP online)" },
  "pixel-duel":    { kind: "game", note: "Pixel Duel arena dash-duel (bots + WonderMP online 2-4)" },
  "pixel-forge":   { kind: "non-game", note: "Pixel Forge pixel-art/sprite studio tool (optional WonderMP collab, not a game)" },
  quickdraw:       { kind: "game", note: "QuickDraw drawing-and-guessing party game (WonderMP online 2-4 + solo modes)" },
  soundlab:        { kind: "non-game", note: "SoundLab step-sequencer/drum-machine/synth tool (optional WonderMP jam, not a game)" },
  "stickshot-orig":{ kind: "game", note: "StickShot arena (own stickshot-mp server, instant join)" },
  "tower-pulse":   { kind: "game", mp: "single-player", note: "Tower Pulse neon tower defense (single-player by design, fully offline; no MP)" },
  undercrypt:      { kind: "game", note: "UNDERCRYPT roguelike crawler (WonderMP co-op race, offline fallback)" },
  winkit:          { kind: "non-game", note: "winkit agent UI; bridge-exempt Next.js export" },
  "word-blitz":    { kind: "game", note: "Word Blitz 4x4 word duel (solo/vs AI/daily + WonderMP online)" },
  world:           { kind: "non-game", note: "Infinite Worlds explorer plus local Dweeb survival (no room server)" },
};
const LEGACY_HOSTS = ["swarmconnect.site", "looper.icu", "yaeger.info", "famgame.app", "whatisbest.cloud"];

const BRIDGE_RE = /<!-- YAEGER_API_BRIDGE -->([\s\S]*?)<!-- \/YAEGER_API_BRIDGE -->/;
const OPEN_MARK = "<!-- YAEGER_API_BRIDGE -->";
const CLOSE_MARK = "<!-- /YAEGER_API_BRIDGE -->";

function walkHtml(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkHtml(full));
    else if (entry.isFile() && entry.name.endsWith(".html")) out.push(full);
  }
  return out;
}
function extractBridge(html) {
  const m = html.match(BRIDGE_RE);
  return m ? m[1].trim() : null;
}
function fingerprint(text) {
  const buf = Buffer.from(text, "utf8");
  return { sha: createHash("sha256").update(buf).digest("hex").slice(0, 12), size: buf.length };
}
function isException(relPath) {
  return KNOWN_EXCEPTIONS.find((e) => relPath.startsWith(e.prefix));
}
// Replace the bridge block with spaces (keeping newlines) so line numbers in
// the remainder still match the original file, and bridge-internal rewrite
// regexes (localhost, legacy hosts) are never flagged as production paths.
function maskBridge(html) {
  const i = html.indexOf(OPEN_MARK);
  const j = html.indexOf(CLOSE_MARK);
  if (i < 0 || j < 0 || j < i) return html;
  const end = j + CLOSE_MARK.length;
  return html.slice(0, i) + html.slice(i, end).replace(/[^\n]/g, " ") + html.slice(end);
}
function findAll(text, re) {
  const hits = [];
  for (const m of text.matchAll(re)) {
    const idx = m.index ?? 0;
    const line = text.slice(0, idx).split("\n").length;
    hits.push({ line, match: m[0].slice(0, 90) });
  }
  return hits;
}
function isAllowedSslip(host) {
  const h = host.toLowerCase().replace(/\.$/, "").replace(/^\*\./, "");
  if (h === CANONICAL_HOST) return true;
  if (h === "147.224.158.118.sslip.io") return true;
  if (/^[a-z0-9-]+\.147\.224\.158\.118\.sslip\.io$/.test(h)) return true;
  return false;
}

// ---------- section 1: bridge drift over all apps/**/*.html ----------
const canonicalPath = join(REPO_ROOT, CANONICAL);
let canonicalBridge = null;
try { canonicalBridge = extractBridge(readFileSync(canonicalPath, "utf8")); } catch { canonicalBridge = null; }
if (!canonicalBridge) {
  console.error(`FATAL: canonical file ${CANONICAL} is missing or has no YAEGER_API_BRIDGE block`);
  process.exit(2);
}
const canonicalFp = fingerprint(canonicalBridge);
const files = walkHtml(APPS_DIR);
const driftRows = [];
let driftProblems = 0;
for (const file of files) {
  const rel = relative(REPO_ROOT, file).split(sep).join("/");
  const html = readFileSync(file, "utf8");
  const hasOpen = html.includes(OPEN_MARK);
  const hasClose = html.includes(CLOSE_MARK);
  const bridge = extractBridge(html);
  const exception = isException(rel);
  if (!bridge) {
    if (hasOpen || hasClose) {
      driftRows.push({ status: "BROKEN", line: `${rel}  (unterminated bridge markers: open=${hasOpen} close=${hasClose})` });
      driftProblems++;
    } else if (exception) {
      driftRows.push({ status: "SKIP", line: `${rel}  (no bridge: ${exception.reason})` });
    } else {
      driftRows.push({ status: "MISSING", line: `${rel}  (no bridge and not a known exception)` });
      driftProblems++;
    }
    continue;
  }
  const fp = fingerprint(bridge);
  if (fp.sha === canonicalFp.sha && fp.size === canonicalFp.size) {
    driftRows.push({ status: "OK", line: `${fp.sha}  ${String(fp.size).padStart(6)}  ${rel}${rel === CANONICAL ? "  (canonical)" : ""}` });
  } else {
    driftRows.push({ status: "DRIFT", line: `${fp.sha}  ${String(fp.size).padStart(6)}  ${rel}  (differs from canonical ${canonicalFp.sha}/${canonicalFp.size})` });
    driftProblems++;
  }
}
const driftCounts = {
  ok: driftRows.filter((r) => r.status === "OK").length,
  drift: driftRows.filter((r) => r.status === "DRIFT").length,
  missing: driftRows.filter((r) => r.status === "MISSING").length,
  broken: driftRows.filter((r) => r.status === "BROKEN").length,
  skipped: driftRows.filter((r) => r.status === "SKIP").length,
};

// ---------- section 2: per-app audit of apps/<slug>/index.html ----------
function auditApp(slug) {
  const rel = `apps/${slug}/index.html`;
  const full = join(REPO_ROOT, rel);
  const html = readFileSync(full, "utf8");
  const kindInfo = APP_KIND[slug] || { kind: "unclassified", note: "not in APP_KIND map — classify this app" };
  const isGame = kindInfo.kind === "game";
  const exempt = BRIDGE_EXEMPT_SLUGS.has(slug);
  const title = (html.match(/<title>([^<]*)/i)?.[1] || "").trim().replace(/\s+/g, " ").slice(0, 80);
  const problems = []; // {severity: FAIL|WARN, check, message}
  const fail = (check, message) => problems.push({ severity: "FAIL", check, message });
  const warn = (check, message) => problems.push({ severity: "WARN", check, message });

  // bridge
  const hasOpen = html.includes(OPEN_MARK), hasClose = html.includes(CLOSE_MARK);
  const bridge = extractBridge(html);
  let bridgeStatus;
  if (bridge) {
    const fp = fingerprint(bridge);
    bridgeStatus = fp.sha === canonicalFp.sha && fp.size === canonicalFp.size ? "canonical" : "drift";
    if (bridgeStatus === "drift") fail("bridge", `bridge differs from canonical ${canonicalFp.sha}/${canonicalFp.size} (got ${fp.sha}/${fp.size})`);
  } else if (hasOpen || hasClose) {
    bridgeStatus = "broken";
    fail("bridge", `unterminated bridge markers (open=${hasOpen} close=${hasClose})`);
  } else if (exempt) {
    bridgeStatus = "exempt";
  } else {
    bridgeStatus = "missing";
    fail("bridge", "no YAEGER_API_BRIDGE block and not a known exception");
  }

  const masked = maskBridge(html);

  // sslip
  const hosts = [...new Set([...html.matchAll(/[a-z0-9][a-z0-9.-]*sslip\.io/gi)].map((m) => m[0].toLowerCase()))].sort();
  const badHosts = hosts.filter((h) => !isAllowedSslip(h));
  const insecure = findAll(html, /http:\/\/[^\s"'<>]*sslip\.io[^\s"'<>]*/gi);
  const hasCanonicalOrigin = html.includes(CANONICAL_ORIGIN);
  const hasCanonicalApi = html.includes(CANONICAL_API);
  let sslipStatus;
  if (badHosts.length) { sslipStatus = "bad-host"; fail("sslip", `non-canonical sslip host(s): ${badHosts.join(", ")}`); }
  else if (insecure.length) { sslipStatus = "insecure"; fail("sslip", `plain http:// sslip URL(s) at line(s): ${insecure.map((h) => h.line).join(", ")}`); }
  else if (bridge) {
    sslipStatus = hasCanonicalApi && hasCanonicalOrigin ? "ok" : "missing-canonical";
    if (!hasCanonicalApi || !hasCanonicalOrigin) fail("sslip", `bridged app must contain ${CANONICAL_API} and ${CANONICAL_ORIGIN}`);
  } else if (slug === "winkit") {
    sslipStatus = hosts.length ? "ok" : "n/a";
  } else {
    sslipStatus = hasCanonicalOrigin ? "ok" : "missing-canonical";
    if (!hasCanonicalOrigin) fail("sslip", `no ${CANONICAL_ORIGIN} reference in index.html`);
  }

  // localhost production leftovers (outside bridge)
  const locOutside = [
    ...findAll(masked, /(?:https?|wss?):\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?[^\s"'<>)]*/gi),
    ...findAll(masked, /["'](?:localhost|127\.0\.0\.1):\d+/g),
  ];
  const bridgeBlock = bridge ? html.slice(html.indexOf(OPEN_MARK), html.indexOf(CLOSE_MARK)) : "";
  const locInsideBridge = (bridgeBlock.match(/localhost|127\.0\.0\.1/g) || []).length;
  // Stickshot's open arena talks to its own server. The localhost URLs are
  // built only when location.hostname is local; they are not production routes.
  const stickshotArena = slug === "stickshot-orig";
  if (locOutside.length && !stickshotArena) fail("localhost", `localhost production URL(s) outside bridge at line(s): ${locOutside.map((h) => `${h.line} (${h.match})`).join("; ")}`);

  // legacy hosts outside bridge (warning only, e.g. og:url)
  const legacyOutside = [];
  for (const h of LEGACY_HOSTS) legacyOutside.push(...findAll(masked, new RegExp(h.replace(/\./g, "\\."), "g")).map((x) => ({ ...x, host: h })));
  if (legacyOutside.length) warn("legacy", `legacy host(s) outside bridge at line(s): ${legacyOutside.map((x) => `${x.line} (${x.host})`).join(", ")}`);

  // wonder-mp / MP (games only)
  const srcs = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)].map((m) => m[1]);
  const directWonderMp = srcs.filter((s) => /(?:^|\/)wonder-mp\.js(?:$|\?)/.test(s));
  const companions = [];
  for (const s of srcs) {
    if (!/(?:^|\/)wonder-[^/]*\.js(?:$|\?)/.test(s) || /(?:^|\/)wonder-mp\.js(?:$|\?)/.test(s)) continue;
    const clean = s.split("?")[0];
    if (/^https?:\/\//i.test(clean) || clean.startsWith("/")) { companions.push({ src: s, resolved: null, exists: false, usesWonderMP: false, ownEntry: false }); continue; }
    const resolved = join(dirname(full), clean.replace(/^\.\//, ""));
    let info = { src: s, resolved: relative(REPO_ROOT, resolved).split(sep).join("/"), exists: existsSync(resolved), usesWonderMP: false, ownEntry: false };
    if (info.exists && statSync(resolved).size < 512 * 1024) {
      const js = readFileSync(resolved, "utf8");
      info.usesWonderMP = /WonderMP|wonder-mp/.test(js);
      info.ownEntry = /get\(["'](?:code|room)["']\)/.test(js) && /(?:click|CONNECT|join)/i.test(js);
    }
    companions.push(info);
  }
  let mpStatus;
  if (!isGame) mpStatus = kindInfo.kind === "unclassified" ? "unclassified" : "n/a";
  else if (directWonderMp.length) mpStatus = "pass-wondermp";
  else if (kindInfo.mp === "single-player") mpStatus = "n/a-single-player";
  else if (companions.some((c) => c.usesWonderMP)) mpStatus = "gap-companion-no-lib";
  else if (companions.some((c) => c.ownEntry)) mpStatus = "pass-own-server";
  else if (stickshotArena && /socket\.io/.test(html) && /["']join["']/.test(html)) mpStatus = "pass-own-server";
  else mpStatus = "gap";
  if (isGame && mpStatus === "gap") {
    const msg = `game with no wonder-mp.js reference in ${rel} and no WonderMP/own-server companion loaded by it`;
    if (opts.mpWarn) warn("mp", msg); else fail("mp", msg);
  }
  if (isGame && mpStatus === "gap-companion-no-lib") fail("mp", "loaded wonder companion uses WonderMP but index.html loads no wonder-mp.js");
  if (kindInfo.kind === "unclassified") warn("classify", `apps/${slug}/ not in APP_KIND map; MP requirement unverified`);

  // PWA presence (informational; absence is not a failure)
  const appDir = join(APPS_DIR, slug);
  const hasManifest = ["manifest.webmanifest", "manifest.json"].some((f) => existsSync(join(appDir, f)));
  const hasSw = existsSync(join(appDir, "sw.js"));
  const pwaStatus = hasManifest && hasSw ? "manifest+sw" : hasManifest ? "manifest" : hasSw ? "sw" : "none";

  const verdict = problems.some((p) => p.severity === "FAIL") ? "FAIL" : problems.some((p) => p.severity === "WARN") ? "WARN" : "PASS";
  return { slug, file: rel, pwaStatus, title, kind: kindInfo.kind, kindNote: kindInfo.note, bridgeStatus, sslipStatus, hosts, badHosts, insecureCount: insecure.length, hasCanonicalApi, hasCanonicalOrigin, localhostOutside: locOutside, localhostInsideBridge: locInsideBridge, legacyOutside, scriptSrcs: srcs, directWonderMp, companions, mpStatus, problems, verdict };
}

let appAudits = [];
if (!opts.bridgeOnly) {
  const slugs = existsSync(APPS_DIR)
    ? readdirSync(APPS_DIR, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(join(APPS_DIR, e.name, "index.html"))).map((e) => e.name).sort()
    : [];
  appAudits = slugs.map(auditApp);
}

const appFailures = appAudits.flatMap((a) => a.problems.filter((p) => p.severity === "FAIL"));
const totalFailures = driftProblems + (opts.bridgeOnly ? 0 : appFailures.length);
const exitCode = totalFailures > 0 ? 1 : 0;
const summary = {
  canonical: { file: CANONICAL, sha: canonicalFp.sha, size: canonicalFp.size },
  scannedHtml: files.length,
  drift: driftCounts,
  apps: appAudits.map((a) => ({ slug: a.slug, verdict: a.verdict, bridge: a.bridgeStatus, mp: a.mpStatus, sslip: a.sslipStatus, pwa: a.pwaStatus })),
  failures: totalFailures,
  mpWarn: opts.mpWarn,
  bridgeOnly: opts.bridgeOnly,
};

// ---------- markdown report ----------
function esc(s) { return String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " "); }
function buildReport() {
  const date = new Date().toISOString().slice(0, 10);
  const counts = { PASS: 0, WARN: 0, FAIL: 0 };
  for (const a of appAudits) counts[a.verdict]++;
  const lines = [];
  lines.push("# BRIDGE-REPORT — per-app bridge / MP / sslip / localhost audit", "");
  lines.push(`Generated ${date} by \`node ops/scripts/check-bridge.mjs --report BRIDGE-REPORT.md\` `
    + `(re-run that command to regenerate). Overall exit: **${exitCode === 0 ? "PASS (0)" : "FAIL (1)"}** `
    + `(${totalFailures} failure(s)). Read-only check of \`apps/*/index.html\` plus loaded \`wonder-*.js\` companions; no app files were edited.`, "");
  lines.push(`Canonical bridge: \`${CANONICAL}\` sha256[:12]=\`${canonicalFp.sha}\` size=${canonicalFp.size} bytes. `
    + `All-HTML drift scan: ${driftCounts.ok} ok, ${driftCounts.drift} drift, ${driftCounts.missing} missing, ${driftCounts.broken} broken, ${driftCounts.skipped} skipped exception(s) across ${files.length} HTML files.`, "");
  lines.push("## Method (what counts as pass/fail)", "",
    "- **Bridge**: block between `<!-- YAEGER_API_BRIDGE -->` markers must be byte-identical to canonical. `winkit` is the only known bridge-exempt exception (loop is checked, incl. its `watch/` copy).",
    "- **sslip**: hosts in `index.html` must be `147-224-158-118.sslip.io` (or bare dotted IP / `<label>.147.224.158.118.sslip.io` per-game subdomain). Plain `http://…sslip.io` fails.",
    "- **localhost**: `http(s)://localhost…` / `127.0.0.1…` URLs *outside* the bridge block fail. The bridge-internal rewrite regex that maps localhost → VPS origin is masked and not flagged.",
    "- **wonder-mp (games only)**: `<script src=\"…wonder-mp.js\">` or a loaded `wonder-*.js` companion using `WonderMP` = pass-wondermp; a loaded companion handling `?code=`/`?room=` auto-join = pass-own-server; a game with neither = MP gap (failure). Classification lives in APP_KIND; non-games and games explicitly designed single-player (mp: single-player) are MP n/a. Bundle contents are out of scope.",
    "- **legacy hosts outside the bridge** (e.g. an `og:url`): warning only.", "");
  lines.push("## Per-app verdicts", "",
    "| App | Kind | Bridge | MP (wonder-mp.js) | sslip | localhost (prod, outside bridge) | Verdict |",
    "|---|---|---|---|---|---|---|");
  for (const a of appAudits) {
    lines.push(`| ${a.slug} | ${esc(a.kind)} | ${a.bridgeStatus} | ${a.mpStatus} | ${a.sslipStatus} (${a.hosts.length ? a.hosts.join(", ") : "none in index"}) | ${a.localhostOutside.length ? "FAIL line " + a.localhostOutside.map((h) => h.line).join(",") : "clean"} | **${a.verdict}** |`);
  }
  lines.push("", `Summary: ${counts.PASS} PASS, ${counts.WARN} WARN, ${counts.FAIL} FAIL (${appAudits.length} apps).`, "");
  lines.push("## Per-app detail", "");
  for (const a of appAudits) {
    lines.push(`### ${a.slug} — ${a.verdict} (bridge: ${a.bridgeStatus}; MP: ${a.mpStatus}; sslip: ${a.sslipStatus})`, "");
    lines.push(`- File: \`${a.file}\`${a.title ? ` — “${esc(a.title)}”` : ""}; kind: ${a.kind} (${esc(a.kindNote)})`);
    lines.push(`- Script srcs in index: ${a.scriptSrcs.length ? a.scriptSrcs.map((s) => `\`${esc(s)}\``).join(", ") : "(none)"}`);
    if (a.directWonderMp.length) lines.push(`- wonder-mp.js: direct \`${esc(a.directWonderMp.join(", "))}\``);
    for (const c of a.companions) lines.push(`- Companion \`${esc(c.src)}\` → ${c.exists ? `\`${esc(c.resolved)}\`` : "(not resolved/exists)"}: usesWonderMP=${c.usesWonderMP}, ownServerEntry=${c.ownEntry}`);
    lines.push(`- sslip hosts in index: ${a.hosts.length ? a.hosts.join(", ") : "(none)"}; canonical API URL present: ${a.hasCanonicalApi}`);
    lines.push(`- localhost in index: ${a.localhostOutside.length} production URL(s) outside bridge; ${a.localhostInsideBridge} mention(s) inside bridge rewrite regex (allowed)`);
    if (a.legacyOutside.length) lines.push(`- Legacy hosts outside bridge: ${a.legacyOutside.map((x) => `${x.host} line ${x.line}`).join(", ")}`);
    if (!a.problems.length) lines.push("- Problems: none");
    else for (const p of a.problems) lines.push(`- ${p.severity} [${p.check}] ${esc(p.message)}`);
    lines.push("");
  }
  lines.push("## Fixes needed (app owners — not done in this lane)", "");
  const gaps = appAudits.filter((a) => a.mpStatus === "gap" || a.mpStatus === "gap-companion-no-lib");
  if (gaps.length) for (const a of gaps) lines.push(`- **${a.slug}**: add a wonder-mp.js reference (and companion) to \`apps/${a.slug}/index.html\`, e.g. \`<script src="/assets/wonder-mp.js"></script>\` plus a per-game companion, or a loaded companion with a one-click room entry.`);
  else lines.push("- No MP gaps among classified games.");
  const legacy = appAudits.filter((a) => a.legacyOutside.length);
  if (legacy.length) for (const a of legacy) lines.push(`- **${a.slug}**: legacy-host reference outside the bridge (see detail) — update to the sslip.io / GitHub Pages URL as appropriate.`);
  const otherFails = appAudits.flatMap((a) => a.problems.filter((p) => p.severity === "FAIL" && p.check !== "mp"));
  if (otherFails.length) for (const a of appAudits) for (const p of a.problems.filter((x) => x.severity === "FAIL" && x.check !== "mp")) lines.push(`- **${a.slug}** [${p.check}] ${esc(p.message)}`);
  if (driftProblems) lines.push(`- Bridge drift/missing in ${driftProblems} HTML file(s) — see drift scan in \`node ops/scripts/check-bridge.mjs\` output.`);
  lines.push("", "## Re-run", "", "```bash", "node ops/scripts/check-bridge.mjs              # drift + per-app audit (exit 1 on MP gaps)", "node ops/scripts/check-bridge.mjs --bridge-only  # legacy drift-only gate (exit 0 today)", "node ops/scripts/check-bridge.mjs --mp-warn     # downgrade MP gaps to warnings", "node ops/scripts/check-bridge.mjs --json        # machine-readable", "node ops/scripts/check-bridge.mjs --report BRIDGE-REPORT.md", "```", "");
  return lines.join("\n");
}
if (opts.report) {
  const reportPath = resolve(REPO_ROOT, opts.report);
  writeFileSync(reportPath, buildReport());
}

// ---------- output ----------
if (opts.json) {
  console.log(JSON.stringify({
    generatedAt: new Date().toISOString(), exitCode, summary,
    driftRows: driftRows.map((r) => ({ status: r.status, line: r.line })),
    apps: appAudits.map((a) => ({
      slug: a.slug, file: a.file, title: a.title, kind: a.kind, kindNote: a.kindNote,
      bridge: a.bridgeStatus, sslip: a.sslipStatus, hosts: a.hosts, badHosts: a.badHosts,
      insecureCount: a.insecureCount, hasCanonicalApi: a.hasCanonicalApi, hasCanonicalOrigin: a.hasCanonicalOrigin,
      localhostOutside: a.localhostOutside, localhostInsideBridge: a.localhostInsideBridge,
      legacyOutside: a.legacyOutside, directWonderMp: a.directWonderMp, companions: a.companions,
      mp: a.mpStatus, pwa: a.pwaStatus, problems: a.problems, verdict: a.verdict,
    })),
  }, null, 2));
  process.exit(exitCode);
}

console.log(`canonical: ${CANONICAL}  sha256[:12]=${canonicalFp.sha}  size=${canonicalFp.size} bytes`);
console.log(`scanned:   ${files.length} HTML files under apps/\n`);
for (const row of driftRows) console.log(`${row.status.padEnd(7)} ${row.line}`);
console.log(`\nsummary: ${driftCounts.ok} ok, ${driftCounts.drift} drift, ${driftCounts.missing} missing, ${driftCounts.broken} broken, ${driftCounts.skipped} skipped exception(s)`);

if (!opts.bridgeOnly) {
  console.log("\nper-app audit (apps/*/index.html):");
  for (const a of appAudits) {
    console.log(`${a.verdict.padEnd(5)} ${a.slug.padEnd(16)} bridge=${a.bridgeStatus.padEnd(22)} mp=${a.mpStatus.padEnd(20)} sslip=${a.sslipStatus.padEnd(10)} pwa=${a.pwaStatus.padEnd(11)} localhost-prod=${a.localhostOutside.length} legacy-outside=${a.legacyOutside.length}`);
    for (const p of a.problems) console.log(`      ${p.severity} [${p.check}] ${p.message}`);
  }
  const c = { PASS: 0, WARN: 0, FAIL: 0 };
  for (const a of appAudits) c[a.verdict]++;
  console.log(`\napp summary: ${c.PASS} pass, ${c.WARN} warn, ${c.FAIL} fail (${appAudits.length} apps)`);
}
if (opts.report) console.log(`report written: ${opts.report}`);
if (totalFailures > 0) {
  console.error(`FAIL: ${totalFailures} failure(s) (bridge drift/missing: ${driftProblems}${opts.bridgeOnly ? "" : `, per-app: ${appFailures.length}`}; no app files were modified)`);
  process.exit(1);
}
console.log(opts.bridgeOnly
  ? "PASS: every expected HTML file carries the canonical bridge"
  : "PASS: bridge, sslip, localhost and WonderMP checks pass (warnings allowed)");
process.exit(0);
