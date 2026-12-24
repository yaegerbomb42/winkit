// Lane D: apps/winkit dashboard promoted to winkit.live/ (routing/deploy only).
// Root SERVES the dashboard export (no redirect); old root preserved at /welcome/.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { rootDashboardHtml, welcomeHtml, dashboardHtml, DASHBOARD_ROOT_MARKERS } from "../ops/scripts/lib/root-dashboard.mjs";
import { missingRootMarkers, ROOT_UI_MARKERS } from "../ops/scripts/lib/release-core.mjs";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const dash = read("apps/winkit/index.html");
const oldRoot = read("index.html");

test("root serves dashboard export with canonical, assets stay absolute", () => {
  const root = rootDashboardHtml(dash);
  for (const m of DASHBOARD_ROOT_MARKERS) assert.ok(root.includes(m), m);
  assert.ok(root.includes('<link rel="canonical" href="https://winkit.live/"/>'));
  assert.ok(root.includes('property="og:url" content="https://winkit.live/"'));
  assert.ok(root.includes("/apps/winkit/_next/"), "Next assets absolute, work at /");
  assert.ok(!root.includes('http-equiv="refresh"'), "serve, not redirect stub");
  // Idempotent: transforming transformed output does not duplicate canonical.
  assert.equal(rootDashboardHtml(root).match(/rel="canonical"/g).length, 1);
});

test("transform fails closed on wrong source (never serve old UI as dashboard)", () => {
  assert.throws(() => rootDashboardHtml(oldRoot), /dashboard markers/);
  assert.throws(() => welcomeHtml(dash), /welcome markers/);
});

test("old root preserved at /welcome/ with base + own canonical", () => {
  const w = welcomeHtml(oldRoot);
  assert.ok(w.includes('<base href="/"/>'), "relative ./assets resolve from root");
  assert.ok(w.includes('<link rel="canonical" href="https://winkit.live/welcome/"/>'));
  assert.ok(w.includes("Start the work. Walk away."), "SEO/landing content preserved");
  assert.ok(w.includes('href="/apps/winkit/"'), "dashboard link preserved");
});

test("#pair= preserved: dashboard handles hash client-side at any path", () => {
  const ws = read("apps/winkit/src/components/Workspace.tsx");
  assert.match(ws, /location\.hash\.match\(\/pair=/);
  const root = rootDashboardHtml(dash);
  assert.ok(!root.includes("location.replace"), "no client redirect dropping hash");
});

test("release/doctor markers grade dashboard root, old root fails", () => {
  assert.deepEqual(missingRootMarkers(rootDashboardHtml(dash)), []);
  assert.ok(missingRootMarkers(oldRoot).length >= 2);
  assert.ok(ROOT_UI_MARKERS.includes("#08090b"));
});

test("deploy wiring: staging transform + doctor probes + preserved SITE_PATHS", () => {
  const vps = read("ops/scripts/vps.mjs");
  assert.match(vps, /rootDashboardHtml/);
  assert.match(vps, /welcomeHtml/);
  assert.match(vps, /"welcome\/index\.html"/);
  assert.match(vps, /"apps\/winkit\/index\.html"/);
  for (const p of ["privacy", "terms", "security", "docs", "why", "admin", "legal", "assets", "apps", "manifest.webmanifest", "sw.js", "sitemap.xml", "trajectory-run-view.js"])
    assert.ok(vps.includes(`"${p}"`), `SITE_PATHS keeps ${p}`);
  for (const p of ["privacy/index.html", "terms/index.html", "security/index.html", "docs/index.html", "why/index.html", "admin/index.html"])
    assert.ok(existsSync(new URL("../" + p, import.meta.url)), p);
});

test("manifest valid, root scope/start, dashboard theme", () => {
  const m = JSON.parse(read("manifest.webmanifest"));
  assert.equal(m.scope, "./");
  assert.equal(m.start_url, "./");
  assert.equal(m.theme_color, "#08090b");
  assert.equal(m.background_color, "#08090b");
});

test("sitemap generator lists root + welcome + legal", () => {
  const seo = read("ops/scripts/seo-generate.mjs");
  assert.match(seo, /"\/welcome\/"/);
  assert.match(seo, /"\/legal\/privacy\.html"/);
});

test("backend contracts dashboard consumes exist (admin/providers/computer)", () => {
  const daemon = read("server/winkit/public/winkit.mjs");
  for (const route of ["/admin/status", "/admin/providers", "/admin/providers/import", "/admin/providers/configure"])
    assert.ok(daemon.includes(`"${route}"`), route);
  const computer = read("server/winkit/daemon/computer/routes.mjs");
  assert.ok(computer.includes('"/computer/state"'));
  const admin = read("server/winkit/daemon/admin-auth.mjs");
  const defaults = admin.match(/\{ id: "[a-z-]+", label:/g) || [];
  assert.ok(defaults.length >= 12, `chat providers ${defaults.length}`);
  assert.match(admin, /configured:/);
  assert.match(admin, /fingerprint:/);
  const doc = read("docs/dashboard-root.md");
  for (const s of ["/admin/status", "/admin/providers", "/admin/providers/import", "/computer/state", "/welcome/", "#pair="])
    assert.ok(doc.includes(s), `contract doc ${s}`);
});

test("hosted API routing shim: /api and loopback daemon rewrite to /winkit", () => {
  for (const html of [rootDashboardHtml(dash), dashboardHtml(dash)]) {
    assert.ok(html.includes("'/winkit'+u"), "api prefix rewrite");
    assert.ok(html.includes("7777"), "loopback daemon rewrite");
    assert.ok(html.includes("sendBeacon"), "beacon rewrite");
  }
  assert.equal(dashboardHtml(dashboardHtml(dash)).match(/sendBeacon=function/g).length, 1, "idempotent");
  assert.match(read("apps/winkit/src/lib/apiBase.ts"), /\/winkit/);
  assert.match(read("apps/winkit/src/lib/authClient.ts"), /apiPath\("\/api\/auth\/me"\)/);
});
