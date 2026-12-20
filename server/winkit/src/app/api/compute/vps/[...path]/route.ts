import { acquireVpsSlot, decideComputeMode, vpsConfig } from "@/lib/server/compute";
import { crossSiteBlocked, currentUser, jsonResponse, readBytesCapped } from "@/lib/server/http";
import { WORKSPACE_ID_RE, buildUpstreamPath, foreignWorkspaceId, forwardedHostHeaders, proxyPathAllowed, userNamespace } from "@/lib/vps-proxy";


// Parity with the preview proxy cap (25 MiB): run payloads with attachments
// fit, but an oversized body is refused while streaming instead of being
// buffered whole by req.arrayBuffer() before any check could run.
const MAX_PROXY_BODY_BYTES = 25 * 1024 * 1024;

const HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "host", "content-length", "cookie", "authorization", "accept-encoding", "origin", "referer"]);

async function forward(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  if (crossSiteBlocked(req)) return jsonResponse(403, { error: "cross-site request blocked" });
  const user = await currentUser(req);
  const decision = decideComputeMode(user, "vps");
  if (decision.mode !== "vps") return jsonResponse(decision.allowed ? 400 : 403, { error: decision.reason ?? "hosted compute unavailable" });
  const { path } = await ctx.params;
  const sub = buildUpstreamPath(path);
  if (!sub) return jsonResponse(400, { error: "invalid path" });
  const namespace = user ? userNamespace(user.id) : null;
  if (!proxyPathAllowed(sub, namespace)) return jsonResponse(404, { error: "not found" });

  const url = new URL(req.url);
  for (const key of ["workspace", "workspaceId"]) {
    for (const value of url.searchParams.getAll(key)) {
      if (foreignWorkspaceId(value, namespace)) return jsonResponse(403, { error: "workspace does not belong to this account" });
    }
  }

  const requested = req.headers.get("x-winkit-workspace") || "default";
  if (!WORKSPACE_ID_RE.test(requested)) return jsonResponse(400, { error: "invalid workspace id" });
  const bare = namespace && requested.startsWith(namespace) ? requested.slice(namespace.length) : requested;
  if (!WORKSPACE_ID_RE.test(bare)) return jsonResponse(400, { error: "invalid workspace id" });
  const scopedWorkspace = ((namespace ?? "") + bare).slice(0, 48);
  if (!WORKSPACE_ID_RE.test(scopedWorkspace)) return jsonResponse(400, { error: "invalid workspace id" });

  if (user && /^\/(vm\/start|run|runs)$/.test(sub) && req.method === "POST") {
    const slot = acquireVpsSlot(user.id, bare);
    if (!slot.ok) return jsonResponse(429, { error: slot.reason, used: slot.used, limit: slot.limit });
  }

  let body: Uint8Array<ArrayBuffer> | undefined;
  if (req.method !== "GET" && req.method !== "HEAD") {
    try {
      body = await readBytesCapped(req, MAX_PROXY_BODY_BYTES);
    } catch (err) {
      if (err instanceof Error && err.message === "request too large") return jsonResponse(413, { error: "payload too large" });
      throw err;
    }
  }
  if (body && body.byteLength && /json/i.test(req.headers.get("content-type") || "")) {
    try {
      const parsed = JSON.parse(new TextDecoder().decode(body)) as Record<string, unknown> | null;
      if (parsed && typeof parsed === "object") {
        for (const key of ["workspaceId", "workspace", "parentWorkspaceId"]) {
          if (foreignWorkspaceId(parsed[key], namespace)) return jsonResponse(403, { error: "workspace does not belong to this account" });
        }
      }
    } catch {}
  }

  const headers = new Headers();
  req.headers.forEach((v, k) => {
    if (!HOP.has(k) && !k.startsWith("x-winkit-")) headers.set(k, v);
  });
  const vps = vpsConfig();
  headers.set("authorization", "Bearer " + vps.token);
  if (namespace) headers.set("x-winkit-workspace", scopedWorkspace);
  for (const [k, v] of Object.entries(forwardedHostHeaders(new URL(vps.url)))) headers.set(k, v);
  let upstream: Response;
  try {
    upstream = await fetch(vps.url + sub + url.search, { method: req.method, headers, body, redirect: "manual", signal: req.signal });
  } catch {
    return jsonResponse(502, { error: "hosted VPS unreachable" });
  }
  const out = new Headers();
  upstream.headers.forEach((v, k) => {
    if (!HOP.has(k) && k !== "content-encoding" && k !== "set-cookie") out.set(k, v);
  });
  out.set("cache-control", "no-store");
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

export const GET = forward;
export const POST = forward;
export const DELETE = forward;
