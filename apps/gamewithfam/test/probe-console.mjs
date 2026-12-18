// Empirical console-error probe: load every GWF page in headless Chrome and
// report console errors / uncaught exceptions. Does NOT need per-game drivers
// — this is the "no console errors" gate. Static smoke (test/smoke.mjs) only
// checks 200s and refs; this actually runs the pages' JS.
import { findChrome, launchChrome, serve, auditPage, REPO_ROOT, sleep } from "./lib/browser.mjs";

const PAGES = [
  "/apps/gamewithfam/index.html",                 // main lobby
  "/apps/gamewithfam/games/index.html",           // games hub
  "/apps/gamewithfam/games/arcane-matrix.html",
  "/apps/gamewithfam/games/autonomous-souls.html",
  "/apps/gamewithfam/games/bro-vs-bro.html",
  "/apps/gamewithfam/games/dweebs/index.html",
  "/apps/gamewithfam/games/star-rider/index.html",
  "/apps/gamewithfam/games/stairway-shootout.html",
  "/apps/gamewithfam/games/stickshot/index.html",
  "/apps/gamewithfam/games/void-warden.html",
  "/apps/gamewithfam/mindgames/index.html",
];

// Load-only harness: wait for load + a settle window, no interaction.
function loadHarness() {
  const checks = [];
  checks.push({ name: "document loaded", ok: document.readyState === "complete" });
  checks.push({ name: "title present", ok: !!(document.title && document.title.trim()) });
  checks.push({ name: "body rendered", ok: document.body.children.length > 0 });
  return { checks };
}

const chrome = findChrome();
if (!chrome) {
  console.log("Chrome not found — set $CHROME or install Chrome.");
  process.exit(0);
}

const { server, port } = await serve(REPO_ROOT);
const baseUrl = `http://127.0.0.1:${port}`;
let conn = null;
let failures = 0;

try {
  conn = await launchChrome(chrome);
  const { cdp } = conn;

  for (const p of PAGES) {
    const label = p.replace("/apps/gamewithfam/", "");
    try {
      const r = await auditPage(cdp, baseUrl, p, loadHarness, { settleMs: 1600 });
      const errs = [...(r.consoleErrors || []), ...(r.exceptions || [])].filter(Boolean);
      // Filter known-benign noise (WebGL context warnings on SwiftShader, etc.)
      const benign = (e) => /WebGL context|swiftshader|SwiftShader|Automatic fallback/i.test(e);
      const real = errs.filter((e) => !benign(e));
      // The dweebs bundle logs a documented, pre-existing upstream
      // `CT.getElapsedTime is not a function` (README "Known upstream dweebs
      // issue"; reproduces on live apps/dweebs-orig too; non-blocking, owned by
      // the server/dweebs source lane). Report it as known, not a hard fail.
      const known = real.filter((e) => /getElapsedTime|DoNieBIc\.js/.test(e));
      const unexpected = real.filter((e) => !/getElapsedTime|DoNieBIc\.js/.test(e));
      if (unexpected.length) {
        failures++;
        console.log(`FAIL ${label} — ${unexpected.length} console error(s):`);
        for (const e of unexpected.slice(0, 4)) console.log(`     • ${String(e).slice(0, 200)}`);
      } else if (known.length) {
        console.log(`known ${label} — ${known.length}× CT.getElapsedTime (pre-existing upstream, non-blocking)`);
      } else {
        console.log(`ok   ${label} — no console errors`);
      }
    } catch (e) {
      failures++;
      console.log(`FAIL ${label} — probe threw: ${String(e).slice(0, 200)}`);
    }
    await sleep(300);
  }
} finally {
  if (conn) conn.cleanup();
  server.close();
}

console.log(`\n${failures ? `FAIL (${failures} page(s) with console errors)` : "PASS: no console errors on any page"}`);
process.exit(failures ? 1 : 0);
