// Root promotion (James 2026-12-23): winkit.live/ SERVES the apps/winkit
// dashboard export as the main dashboard; the previous root (SEO landing +
// workspace shell, CEO2 UI territory — untouched in source) is preserved at
// /welcome/. Pure string transforms applied at deploy staging time only
// (ops/scripts/vps.mjs deploy site), so no UI source file is edited here.
//
// Why serve, not redirect:
// - SEO canonical stays https://winkit.live/ (injected below); a redirect
//   would move canonical equity to /apps/winkit/ and add a hop.
// - #pair=<code> links target /#pair=… and the dashboard reads
//   location.hash client-side (Workspace.tsx), so serving at / keeps pair
//   links working verbatim; no redirect can drop the fragment.
// - PWA manifest scope/start_url are already ./ (root), theme #08090b.
// - Dashboard Next assets are absolute (/apps/winkit/_next/…), so the export
//   runs unchanged at / and /apps/winkit/ keeps working as an alias.
export const DASHBOARD_ROOT_MARKERS = Object.freeze([
  "Agents with their own computer.",
  "#08090b",
  "/apps/winkit/_next/",
]);

const WELCOME_MARKERS = Object.freeze(["Start the work. Walk away."]);

function requireMarkers(html, markers, label) {
  const body = String(html || "");
  const missing = markers.filter((m) => !body.includes(m));
  if (missing.length) throw new Error(`${label} markers missing: ${missing.join(", ")} — refusing to stage wrong surface`);
  return body;
}

function injectAfterHead(html, snippet) {
  const m = html.match(/<head[^>]*>/i);
  if (!m) throw new Error("no <head> to inject into");
  return html.slice(0, m.index + m[0].length) + snippet + html.slice(m.index + m[0].length);
}

/** Dashboard export -> root document (canonical/OG for / only). */
export function rootDashboardHtml(dashboardHtml) {
  let html = requireMarkers(dashboardHtml, DASHBOARD_ROOT_MARKERS, "dashboard");
  if (!/rel="canonical"/.test(html)) {
    html = injectAfterHead(html,
      '<link rel="canonical" href="https://winkit.live/"/>' +
      '<meta property="og:type" content="website"/>' +
      '<meta property="og:url" content="https://winkit.live/"/>' +
      '<meta property="og:title" content="Winkit — Agents with their own computer"/>' +
      '<meta property="og:description" content="Agents with their own computer."/>' +
      '<meta property="og:image" content="https://winkit.live/assets/og-card.png"/>');
  }
  return html;
}

/** Previous root -> /welcome/ document (base href + own canonical). */
export function welcomeHtml(oldRootHtml) {
  let html = requireMarkers(oldRootHtml, WELCOME_MARKERS, "welcome");
  html = html.replace(/<link rel="canonical" href="https:\/\/winkit\.live\/">/,
    '<link rel="canonical" href="https://winkit.live/welcome/"/>');
  html = html.replace(/<meta property="og:url" content="https:\/\/winkit\.live\/">/,
    '<meta property="og:url" content="https://winkit.live/welcome/"/>');
  if (!html.includes('<base href="/"/>')) html = injectAfterHead(html, '<base href="/"/>');
  return html;
}
