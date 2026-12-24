import { previewProxyUrl, rewriteHtmlForPreview, validateProxyTarget } from "@/lib/preview";
import { jsonResponse, resolveOwner } from "@/lib/server/http";
import { MAX_PROXY_BYTES, declaredOversized, listeningPorts, previewWsTarget, proxyIntoVm, readStreamCapped, scopedWorkspaceId } from "../../../../_vm";

/**
 * /api/preview/proxy/<workspaceId>/<port>/<path...> — same-origin reverse
 * proxy to a dev server inside the caller's workspace VM, transported over
 * the daemon preview bridge (docker-exec fallback). The workspace id
 * is in the path so subresources resolved against the injected <base> stay
 * scoped to the same workspace.
 *
 * SSRF boundaries: the port must be previewable AND currently LISTENing in
 * the caller's own container (re-detected server-side), the path is rebuilt
 * segment-by-segment with traversal refused, and the upstream is always
 * 127.0.0.1:<port> inside that container — no host is ever user-supplied.
 * Cross-site embedding is refused via Sec-Fetch-Site, and the response is
 * framed for an opaque-origin sandboxed iframe (CSP / X-Frame-Options from
 * the dev server are dropped, cookies are not forwarded either way).
 */

const REQUEST_HEADERS = ["accept", "accept-language", "content-type", "range", "if-none-match", "if-modified-since"];
const DROP_RESPONSE = new Set([
  "connection",
  "keep-alive",
  "transfer-encoding",
  "content-length",
  "content-encoding",
  "content-security-policy",
  "content-security-policy-report-only",
  "x-frame-options",
  "set-cookie",
]);

async function handle(req: Request, ctx: { params: Promise<{ workspace: string; port: string; path?: string[] }> }) {
  const owner = await resolveOwner(req);
  if ("response" in owner) return owner.response;
  const fetchSite = req.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return jsonResponse(403, { error: "cross-site preview requests are blocked" });
  }
  const { workspace, port: portRaw, path: segments } = await ctx.params;
  const scoped = scopedWorkspaceId(workspace || "default", owner.user?.id ?? null);
  if (!scoped) return jsonResponse(400, { error: "invalid workspace id" });

  const { ports: detected, error, transport } = await listeningPorts(scoped);
  if (error) return jsonResponse(502, { error: "preview unavailable: " + error });
  const target = validateProxyTarget(portRaw, segments, detected);
  if (!target) return jsonResponse(404, { error: "no dev server listening on that port in your VM" });

  const headers: Record<string, string> = { host: `127.0.0.1:${target.port}` };
  for (const name of REQUEST_HEADERS) {
    const v = req.headers.get(name);
    if (v) headers[name] = v;
  }
  // Cap while streaming at the daemon's own 25 MiB preview-request limit:
  // arrayBuffer() would buffer an unbounded body before the daemon's 413.
  let body: Buffer = Buffer.alloc(0);
  if (req.method !== "GET" && req.method !== "HEAD") {
    if (declaredOversized(req.headers, MAX_PROXY_BYTES)) return jsonResponse(413, { error: "preview request too large" });
    const capped = await readStreamCapped(req.body, MAX_PROXY_BYTES);
    if (!capped) return jsonResponse(413, { error: "preview request too large" });
    body = capped;
  }
  const url = new URL(req.url);
  const pathWithQuery = target.path + url.search;

  let upstream;
  try {
    upstream = await proxyIntoVm(scoped, transport, target.port, req.method, pathWithQuery, headers, body);
  } catch (e) {
    return jsonResponse(502, { error: (e as Error).message || "preview upstream unavailable" });
  }

  const prefix = previewProxyUrl(workspace, target.port);
  const out = new Headers();
  let contentType = "";
  for (const [k, v] of upstream.headers) {
    const name = k.toLowerCase();
    if (DROP_RESPONSE.has(name)) continue;
    if (name === "content-type") contentType = v;
    if (name === "location" && v.startsWith("/") && !v.startsWith("//")) {
      out.set(k, prefix + v.slice(1));
      continue;
    }
    out.append(k, v);
  }
  out.set("cache-control", "no-store");
  // The preview iframe has an opaque origin; its fetches back through this
  // proxy are CORS requests and must be allowed explicitly.
  out.set("access-control-allow-origin", "*");

  let responseBody: Buffer = upstream.body;
  if (req.method !== "HEAD" && /text\/html/i.test(contentType) && responseBody.length <= 5 * 1024 * 1024) {
    // Daemon transport can carry HMR websockets: inject the ticket-gated
    // WS relay target so the dev server's HMR client reconnects through it.
    const wsTarget = transport === "daemon" ? await previewWsTarget(scoped, target.port) : null;
    responseBody = Buffer.from(rewriteHtmlForPreview(responseBody.toString("utf8"), prefix, wsTarget), "utf8");
  }
  return new Response(new Uint8Array(responseBody), { status: upstream.status, headers: out });
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
export const HEAD = handle;
