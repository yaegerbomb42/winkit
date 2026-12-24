import { execFile, spawn } from "node:child_process";
import { parseListeningPorts, type PreviewWsTarget } from "@/lib/preview";
import { vpsConfig } from "@/lib/server/compute";
import { cancelUnreadBody, readResponseJsonCapped } from "@/lib/server/http";
import { exchangeLocalPairSecret, localDaemonPort, readLocalPairSecret } from "@/lib/server/local-pair";
import { WORKSPACE_ID_RE, userNamespace } from "@/lib/vps-proxy";

/**
 * Server-side bridge from /api/preview/* into the workspace VM.
 *
 * Primary transport is the daemon's preview bridge (public/winkit.mjs):
 * the daemon detects listening dev-server ports inside the container and
 * reverse-proxies via an in-VM TCP relay, which also carries WebSocket/HMR
 * upgrades behind a short-lived workspace+port ticket. The app server
 * authenticates to the daemon server-side only — hosted VPS token when
 * configured, otherwise the loopback local-pair exchange — and the browser
 * only ever talks to same-origin /api/preview/* for HTTP.
 *
 * If the daemon bridge is unreachable (old daemon, no local-pair secret),
 * traffic falls back to the previous docker-exec shim (HTTP only, no HMR).
 * Either way the workspace id is owner-scoped before it names anything,
 * and the proxy target is always 127.0.0.1:<detected-port> inside the
 * caller's own container.
 */

export function scopedWorkspaceId(requested: string, userId: string | null): string | null {
  if (!WORKSPACE_ID_RE.test(requested)) return null;
  if (!userId) return requested;
  const namespace = userNamespace(userId);
  const bare = requested.startsWith(namespace) ? requested.slice(namespace.length) : requested;
  if (!WORKSPACE_ID_RE.test(bare)) return null;
  const scoped = (namespace + bare).slice(0, 48);
  return WORKSPACE_ID_RE.test(scoped) ? scoped : null;
}

export const containerName = (scopedWorkspaceId: string) => `winkit-vm-${scopedWorkspaceId}`;

export type PreviewTransport = "daemon" | "docker";

/* ───────────────────────── daemon transport ───────────────────────── */

type DaemonTarget = { base: string; token: string; local: boolean };
let cachedLocalToken: { token: string; at: number } | null = null;
const LOCAL_TOKEN_CACHE_MS = 10 * 60_000;

/**
 * Where the app server reaches the daemon preview bridge, or null when no
 * server-side daemon credential is available (docker-exec fallback then).
 * Hosted: WINKIT_VPS_URL/TOKEN. Local: loopback daemon + local-pair secret
 * exchange (same host-only secret the browser auto-pair uses; the resulting
 * session is unbound, but callers here always pass an owner-scoped
 * workspace id validated by the route's resolveOwner check).
 */
async function daemonTarget(): Promise<DaemonTarget | null> {
  const vps = vpsConfig();
  if (vps.configured) return { base: vps.url, token: vps.token, local: false };
  const base = `http://127.0.0.1:${localDaemonPort()}`;
  if (cachedLocalToken && Date.now() - cachedLocalToken.at < LOCAL_TOKEN_CACHE_MS) {
    return { base, token: cachedLocalToken.token, local: true };
  }
  const secret = readLocalPairSecret();
  if ("error" in secret) return null;
  const exchanged = await exchangeLocalPairSecret(secret.secret);
  if ("error" in exchanged) return null;
  cachedLocalToken = { token: exchanged.token, at: Date.now() };
  return { base, token: exchanged.token, local: true };
}

async function daemonFetch(target: DaemonTarget, path: string, init: RequestInit = {}): Promise<Response> {
  const r = await fetch(target.base + path, {
    ...init,
    headers: { ...(init.headers as Record<string, string> | undefined), authorization: "Bearer " + target.token },
    redirect: "manual",
    signal: AbortSignal.timeout(35_000),
  });
  if ((r.status === 401 || r.status === 403) && target.local) cachedLocalToken = null;
  return r;
}


/**
 * Daemon JSON replies on this bridge (ticket, port list, error) are tiny
 * by contract. Reading them via the Response json method would buffer an
 * unbounded body from a compromised/broken daemon before any check; cap
 * while streaming instead (caps are estimates with generous headroom).
 * Oversized/invalid yields {} — the same verdict a parse failure gave.
 */
export const MAX_DAEMON_TICKET_BYTES = 64 * 1024;
export const MAX_DAEMON_PORTS_BYTES = 256 * 1024;
export const readDaemonJson = (r: Response, limit: number) => readResponseJsonCapped(r, limit);
/** Cancel a daemon response body we are not going to read. */
export const cancelDaemonBody = (r: Response) => cancelUnreadBody(r);

/**
 * WS relay target for HMR injection into proxied HTML, or null when the
 * daemon bridge is not in use. The ticket is scoped to workspace+port and
 * expires in minutes; it only reaches that one dev-server port.
 */
export async function previewWsTarget(scoped: string, port: number): Promise<PreviewWsTarget | null> {
  const target = await daemonTarget().catch(() => null);
  if (!target) return null;
  try {
    const r = await daemonFetch(target, `/workspaces/${encodeURIComponent(scoped)}/preview/ticket`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ port }),
    });
    if (!r.ok) { await cancelDaemonBody(r); return null; }
    const j = (await readDaemonJson(r, MAX_DAEMON_TICKET_BYTES)) as { ticket?: string; wsPath?: string };
    if (!j.ticket || !j.wsPath) return null;
    const wsBase = target.base.replace(/^http/, "ws");
    return { url: wsBase + j.wsPath, ticket: j.ticket };
  } catch {
    return null;
  }
}

/* ───────────────────────── docker-exec fallback ───────────────────────── */

function dockerExec(container: string, args: string[], timeoutMs: number): Promise<{ ok: boolean; stdout: string; error?: string }> {
  return new Promise((resolve) => {
    execFile("docker", ["exec", container, ...args], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) {
        const msg = String((err as NodeJS.ErrnoException).code === "ENOENT" ? "docker is not available on the app server" : err.message || err);
        resolve({ ok: false, stdout: String(stdout || ""), error: msg.slice(0, 300) });
      } else resolve({ ok: true, stdout: String(stdout || "") });
    });
  });
}

const portCache = new Map<string, { at: number; ports: number[]; transport: PreviewTransport }>();
const PORT_CACHE_MS = 3000;

/**
 * LISTENing TCP ports inside the workspace VM (briefly cached), via the
 * daemon bridge when reachable, else docker exec. The returned transport
 * tells the proxy route which path to send traffic over.
 */
export async function listeningPorts(scoped: string): Promise<{ ports: number[]; error?: string; transport: PreviewTransport }> {
  const hit = portCache.get(scoped);
  if (hit && Date.now() - hit.at < PORT_CACHE_MS) return { ports: hit.ports, transport: hit.transport };

  const target = await daemonTarget().catch(() => null);
  if (target) {
    try {
      const r = await daemonFetch(target, `/workspaces/${encodeURIComponent(scoped)}/preview/ports`);
      if (r.ok) {
        const j = (await readDaemonJson(r, MAX_DAEMON_PORTS_BYTES)) as { ports?: { port: number }[]; unavailable?: string };
        if (j.unavailable) return { ports: [], error: j.unavailable, transport: "daemon" };
        // Daemon returns previewable dev ports only; the route re-validates
        // against this set, which is exactly the SSRF boundary we want.
        const ports = (j.ports || []).map((p) => p.port).filter((p) => Number.isInteger(p));
        portCache.set(scoped, { at: Date.now(), ports, transport: "daemon" });
        return { ports, transport: "daemon" };
      }
      // 404 = old daemon without the preview bridge; fall through to docker.
      if (r.status === 404) await cancelDaemonBody(r);
      if (r.status !== 404) {
        const j = (await readDaemonJson(r, MAX_DAEMON_TICKET_BYTES)) as { error?: string };
        return { ports: [], error: j.error || `daemon preview unavailable (${r.status})`, transport: "daemon" };
      }
    } catch {
      // Daemon unreachable — docker-exec fallback below.
    }
  }

  const r = await dockerExec(containerName(scoped), ["sh", "-c", "cat /proc/net/tcp; cat /proc/net/tcp6 2>/dev/null; true"], 8000);
  if (!r.ok) return { ports: [], error: r.error || "could not inspect the VM", transport: "docker" };
  const ports = parseListeningPorts(r.stdout);
  portCache.set(scoped, { at: Date.now(), ports, transport: "docker" });
  return { ports, transport: "docker" };
}

/**
 * Fixed in-VM HTTP shim (docker-exec fallback): argv = port, method,
 * path+query, headers JSON; request body on stdin. Stdout: one JSON line
 * {status, headers} then the raw response body. Talks only to 127.0.0.1
 * inside the container.
 */
const PROXY_SHIM = `
import sys, json, http.client
port = int(sys.argv[1]); method = sys.argv[2]; path = sys.argv[3]
headers = json.loads(sys.argv[4]) if len(sys.argv) > 4 else {}
body = sys.stdin.buffer.read()
conn = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
try:
    conn.request(method, path, body=body if body else None, headers=headers)
    resp = conn.getresponse()
    data = resp.read()
    sys.stdout.buffer.write(json.dumps({"status": resp.status, "headers": resp.getheaders()}).encode() + b"\\n" + data)
except Exception as e:
    sys.stdout.buffer.write(json.dumps({"status": 502, "headers": [["content-type", "text/plain"]]}).encode() + b"\\n" + ("preview upstream error: " + str(e)).encode())
finally:
    conn.close()
`;

export const MAX_PROXY_BYTES = 25 * 1024 * 1024;

/** True when a declared Content-Length already exceeds the cap (no read needed). */
export function declaredOversized(headers: Headers, maxBytes: number): boolean {
  const declared = Number(headers.get("content-length"));
  return Number.isFinite(declared) && declared > maxBytes;
}

/**
 * Read a body stream with a hard byte cap, cancelling the source as soon
 * as the cap is exceeded. Returns null when oversized. Buffering whole
 * first (arrayBuffer()) would pull and hold an unbounded body before any
 * size check — the daemon caps preview requests at the same 25 MiB while
 * streaming, and the docker transport below caps its response the same way.
 */
export async function readStreamCapped(body: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<Buffer | null> {
  if (!body) return Buffer.alloc(0);
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().then(() => true, () => false);
        return null;
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    try {
      reader.releaseLock();
    } catch (e) {
      // Lock already released after cancel; nothing to clean up.
      void e;
    }
  }
  return Buffer.concat(chunks);
}

export type ProxiedResponse = { status: number; headers: [string, string][]; body: Buffer };

function proxyViaDocker(
  container: string,
  port: number,
  method: string,
  pathWithQuery: string,
  headers: Record<string, string>,
  body: Buffer,
): Promise<ProxiedResponse> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "docker",
      ["exec", "-i", container, "python3", "-c", PROXY_SHIM, String(port), method, pathWithQuery, JSON.stringify(headers)],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill("SIGKILL");
        reject(new Error("preview request timed out"));
      }
    }, 35_000);
    child.stdout.on("data", (c: Buffer) => {
      total += c.length;
      if (total > MAX_PROXY_BYTES) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          child.kill("SIGKILL");
          reject(new Error("preview response too large"));
        }
        return;
      }
      chunks.push(c);
    });
    child.on("error", (e) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(e);
      }
    });
    child.on("close", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const buf = Buffer.concat(chunks);
      const nl = buf.indexOf(0x0a);
      if (nl < 0) return reject(new Error("preview upstream unavailable"));
      try {
        const head = JSON.parse(buf.subarray(0, nl).toString("utf8")) as { status: number; headers: [string, string][] };
        resolve({ status: head.status, headers: head.headers || [], body: buf.subarray(nl + 1) });
      } catch {
        reject(new Error("preview upstream unavailable"));
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(body);
  });
}

async function proxyViaDaemon(
  scoped: string,
  port: number,
  method: string,
  pathWithQuery: string,
  headers: Record<string, string>,
  body: Buffer,
): Promise<ProxiedResponse> {
  const target = await daemonTarget();
  if (!target) throw new Error("preview upstream unavailable");
  const { host: _host, ...forward } = headers;
  const r = await daemonFetch(target, `/workspaces/${encodeURIComponent(scoped)}/preview/proxy/${port}${pathWithQuery}`, {
    method,
    headers: forward,
    body: method === "GET" || method === "HEAD" ? undefined : new Uint8Array(body),
  });
  if (declaredOversized(r.headers, MAX_PROXY_BYTES)) {
    await r.body?.cancel().then(() => true, () => false);
    throw new Error("preview response too large");
  }
  const buf = await readStreamCapped(r.body, MAX_PROXY_BYTES);
  if (!buf) throw new Error("preview response too large");
  const responseHeaders: [string, string][] = [];
  r.headers.forEach((v, k) => responseHeaders.push([k, v]));
  return { status: r.status, headers: responseHeaders, body: buf };
}

/**
 * Proxies one HTTP request to the dev server. Uses the transport that port
 * detection succeeded over, so a daemon-detected port is never sent down
 * the docker path (or vice versa).
 */
export function proxyIntoVm(
  scoped: string,
  transport: PreviewTransport,
  port: number,
  method: string,
  pathWithQuery: string,
  headers: Record<string, string>,
  body: Buffer,
): Promise<ProxiedResponse> {
  if (transport === "daemon") return proxyViaDaemon(scoped, port, method, pathWithQuery, headers, body);
  return proxyViaDocker(containerName(scoped), port, method, pathWithQuery, headers, body);
}
