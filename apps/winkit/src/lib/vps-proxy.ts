/**
 * Pure helpers for the hosted-VPS proxy (src/app/api/compute/vps/[...path]/route.ts).
 *
 * Kept out of the route file because Next.js only allows HTTP-method and route-config exports
 * from route.ts. Everything here is deterministic and unit-tested in tests/vps-proxy.test.mjs.
 */

/** Paths the browser may reach on the hosted daemon through the proxy. */
export const ALLOWED = /^\/(ping|state|telemetry|compute\/capabilities|vm\/(start|stop|reset|resources)|run|run\/stop|runs(\/[A-Za-z0-9-]{1,80}(\/(stream|stop|status))?)?|workspace\/(diff|rollback|checkpoint|fork-restore|files(\/download)?)|mcp\/(install|lock|tools)|hitl(\/(takeover|resume|mode))?|approvals(\/resolve)?|contexts(\/compact)?|connectors(\/test)?|channels\/telegram\/(start|stop|status|identity)|plugins|events|platform\/(telemetry(\/(toggle|replay|shares(\/[A-Za-z0-9_-]{1,40})?|share))?|approvals(\/[0-9a-f]{16}(\/(resolve|dispatch|reauthorize))?)?|connectors(\/[a-z0-9_-]{1,40}(\/(connect-plan|connect|risk))?)?)|extensions(\/(plan|[a-z0-9][a-z0-9._-]{0,63}(\/(install|enable|disable|uninstall))?)?)?|workspaces\/[a-z0-9][a-z0-9_-]{1,47}(\/.*)?)$/;

export const WORKSPACE_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;

/** Per-account workspace namespace on the shared daemon (mirrors the forwarded header). */
export function userNamespace(userId: string): string {
  return ("u" + String(userId || "").replace(/[^a-z0-9]/gi, "").slice(-12) + "-").toLowerCase();
}

/** True when an already-namespaced workspace id belongs to the namespace. */
export function workspaceInNamespace(id: unknown, namespace: string | null | undefined): boolean {
  if (!namespace) return true;
  return typeof id === "string" && id.startsWith(namespace);
}

/**
 * Pure upstream path builder. Route params are already decoded once by Next.js: re-encoding them
 * exactly once avoids the double-decode traversal bug. Encoded dots/separators are refused rather
 * than decoded again by a downstream layer.
 */
export function buildUpstreamPath(segments: readonly string[]): string | null {
  if (!Array.isArray(segments) || !segments.length) return null;
  const out: string[] = [];
  for (const seg of segments) {
    if (typeof seg !== "string" || !seg) return null;
    if (seg === "." || seg === ".." || /[\/\\\0]/.test(seg)) return null;
    if (/%2e|%2f|%5c|%00/i.test(seg)) return null;
    out.push(encodeURIComponent(seg));
  }
  return "/" + out.join("/");
}

/** Route allowlist plus workspace ownership for /workspaces/<id>. */
export function proxyPathAllowed(sub: string, namespace: string | null = null): boolean {
  if (typeof sub !== "string" || !ALLOWED.test(sub)) return false;
  if (sub.split("/").some((seg) => seg === "." || seg === "..")) return false;
  const m = sub.match(/^\/workspaces\/([^/]+)(?:\/|$)/);
  if (!m) return true;
  let id = m[1];
  try {
    id = decodeURIComponent(id);
  } catch {
    return false;
  }
  return workspaceInNamespace(id, namespace);
}

/**
 * Workspace ids carried in the query or body must already be namespaced to the caller: a bare id
 * ("default") would address another tenant's workspace on the shared daemon.
 */
export function foreignWorkspaceId(id: unknown, namespace: string | null): boolean {
  if (namespace === null || namespace === undefined) return false;
  if (id === undefined || id === null || id === "") return false;
  return !workspaceInNamespace(id, namespace);
}

/**
 * Forwarded-origin headers for the daemon's Host validation. A portless HTTPS Host header is
 * legitimate behind a reverse proxy, so the effective (public) port is described explicitly.
 */
export function forwardedHostHeaders(target: URL): Record<string, string> {
  const port = target.port || (target.protocol === "https:" ? "443" : "80");
  return { "x-forwarded-proto": target.protocol.replace(":", ""), "x-forwarded-host": target.host, "x-forwarded-port": port };
}
