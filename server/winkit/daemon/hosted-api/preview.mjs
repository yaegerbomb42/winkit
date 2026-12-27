import { err, seg } from "./store.mjs";
// Ports/proxy need VM internals: injected by winkit.mjs mount deps
// (previewPorts/previewProxy). Without deps, honest unavailable — never fake.
const safeWs = (v) => (typeof v === "string" && /^[a-z0-9][a-z0-9_-]{1,47}$/i.test(v) ? v : null);
export async function handle({ method, pathname, query, body, owner, headers }, deps = {}) {
  if (pathname === "/api/preview/ports" && method === "GET") {
    const workspaceId = safeWs(query.get("workspaceId") || "default");
    if (!workspaceId) return err(400, "invalid workspace id");
    if (!deps.previewPorts) return { status: 200, body: { ports: [], unavailable: "preview bridge not wired" } };
    const r = await deps.previewPorts(owner, workspaceId);
    if (r?.error) return { status: 200, body: { ports: [], unavailable: r.error } };
    return { status: 200, body: { ports: r?.ports || [] } };
  }
  if (pathname.startsWith("/api/preview/proxy/")) {
    const workspace = seg(pathname, 3), port = seg(pathname, 4);
    const rest = "/" + pathname.split("/").filter(Boolean).slice(5).join("/");
    const fetchSite = headers?.["sec-fetch-site"];
    if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") return err(403, "cross-site preview requests are blocked");
    if (!safeWs(workspace)) return err(400, "invalid workspace id");
    if (!/^\d{2,5}$/.test(port) || Number(port) < 1024 || Number(port) > 65535) return err(404, "no dev server listening on that port in your VM");
    if (!deps.previewProxy) return err(502, "preview unavailable: bridge not wired");
    return deps.previewProxy(owner, workspace, Number(port), rest, method, body, query);
  }
  return null;
}
