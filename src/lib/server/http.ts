import { createHash } from "node:crypto";
import { countUsers, ownerFor, userFromCookieHeader, type UserRecord } from "./auth";
import { userNamespace, workspaceInNamespace } from "../vps-proxy";

export const jsonResponse = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });

/**
 * Reads a request body as text, enforcing the byte cap while streaming.
 * req.text() would buffer the whole body first, so an oversized (possibly
 * unauthenticated, chunked — no Content-Length to pre-check) request could
 * exhaust memory before any size check ran. Throws "request too large".
 */
export async function readTextCapped(req: Pick<Request, "headers" | "body">, limit: number): Promise<string> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) throw new Error("request too large");
  let text = "";
  if (req.body) {
    const reader = req.body.getReader();
    const decoder = new TextDecoder();
    let received = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > limit) {
          await reader.cancel().catch((cancelErr: unknown) => { void cancelErr; /* stream already errored; cap verdict stands */ });
          throw new Error("request too large");
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } finally {
      try {
        reader.releaseLock();
      } catch (err) {
        // Lock already released (e.g. after cancel); body is fully handled.
        void err;
      }
    }
  }
  return text;
}

/** Best-effort cancel of an unread upstream body; false if it already errored. */
export async function cancelUnreadBody(r: Response): Promise<boolean> {
  if (!r.body) return true;
  return r.body.cancel().then(() => true, () => false);
}

/**
 * Capped JSON read for small upstream acks/state (Slack chat.postMessage,
 * daemon /state): buffering via .json() would pull the whole body, so a compromised or
 * misbehaving upstream could exhaust memory with one reply. Oversized,
 * invalid, or unreadable bodies yield {} — the same verdict callers already
 * gave a parse failure. The stream is cancelled past the cap.
 */
export async function readResponseJsonCapped(r: Response, limit: number): Promise<Record<string, unknown>> {
  // On failure (oversized/invalid stream) release the body explicitly:
  // the declared-length refusal throws before any read or cancel.
  const text = await readTextCapped(r, limit).then((t) => t, async () => {
    await cancelUnreadBody(r);
    return "";
  });
  if (!text.trim()) return {};
  try {
    const j: unknown = JSON.parse(text);
    return j && typeof j === "object" ? (j as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Binary sibling of readTextCapped for proxy routes that must forward the
 * exact bytes: enforces the cap while streaming (declared Content-Length
 * pre-check, then cancel past the cap) instead of req.arrayBuffer(), which
 * buffers an arbitrarily large body whole before any check can run.
 * Throws "request too large".
 */
export async function readBytesCapped(req: Request, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) throw new Error("request too large");
  const chunks: Uint8Array[] = [];
  let received = 0;
  if (req.body) {
    const reader = req.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > limit) {
          await reader.cancel().catch((cancelErr: unknown) => { void cancelErr; /* stream already errored; cap verdict stands */ });
          throw new Error("request too large");
        }
        chunks.push(value);
      }
    } finally {
      try {
        reader.releaseLock();
      } catch (err) {
        // Lock already released (e.g. after cancel); body is fully handled.
        void err;
      }
    }
  }
  const out = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
  return out;
}

export async function readJson(req: Request, limit = 1024 * 1024): Promise<Record<string, unknown>> {
  const text = await readTextCapped(req, limit);
  if (!text.trim()) return {};
  const j = JSON.parse(text);
  return j && typeof j === "object" ? (j as Record<string, unknown>) : {};
}

export function requestIsSecure(req: Request): boolean {
  const proto = req.headers.get("x-forwarded-proto");
  if (proto) return proto.split(",")[0].trim() === "https";
  try {
    return new URL(req.url).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Rejects cross-site state-changing requests. SameSite=Lax cookies already block most CSRF,
 * and this adds an explicit Origin check for browser requests.
 */
export function crossSiteBlocked(req: Request): boolean {
  if (req.method === "GET" || req.method === "HEAD") return false;
  const origin = req.headers.get("origin");
  if (!origin) return false;
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  try {
    return new URL(origin).host !== host;
  } catch {
    return true;
  }
}

export async function currentUser(req: Request): Promise<UserRecord | null> {
  return userFromCookieHeader(req.headers.get("cookie"));
}

/**
 * Resolves the data owner for host-side stores. When accounts exist, unauthenticated callers
 * get 401 unless WINKIT_REQUIRE_LOGIN=0 keeps the single-user "local" owner available.
 */
const TRUTHY = /^(1|true|yes|on)$/i;
const FALSY = /^(0|false|no|off)$/i;

/** "auto" (default) requires login only once accounts exist; explicit 0/1 overrides it. */
export function loginRequirement(): "on" | "off" | "auto" {
  const v = process.env.WINKIT_REQUIRE_LOGIN;
  if (v === undefined || v === "") return "auto";
  if (TRUTHY.test(v)) return "on";
  if (FALSY.test(v)) return "off";
  return "auto";
}

export async function loginRequired(): Promise<boolean> {
  const mode = loginRequirement();
  if (mode === "on") return true;
  if (mode === "off") return false;
  try {
    return (await countUsers()) > 0;
  } catch {
    return false;
  }
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function isLoopbackHostHeader(host: string | null | undefined): boolean {
  const h = String(host || "").trim().toLowerCase();
  if (!h || /[\s/@\\?#]/.test(h)) return false;
  const m = h.match(/^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::(\d{1,5}))?$/);
  if (!m) return false;
  return LOOPBACK_HOSTS.has(m[1]) || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(m[1]);
}

function forwardedClientIsRemote(req: Request): boolean {
  const xff = req.headers.get("x-forwarded-for");
  if (!xff) return false;
  return xff.split(",").map((s) => s.trim().replace(/^::ffff:/, ""))
    .some((ip) => ip && !(ip === "::1" || /^127\./.test(ip)));
}

/**
 * Intended local account flow: a same-machine install (dev launcher or the
 * loopback-bound local service, both set WINKIT_LOCAL_AUTOPAIR=1) is
 * single-user — the OS user already owns the daemon and vault, so provider
 * save/probe must not dead-end at "sign in required" just because an account
 * row exists in ~/.winkit. This only applies in auto login mode, never in
 * hosted mode, and only for a loopback Host with a same-origin browser
 * request and no remote forwarded client. Explicit WINKIT_REQUIRE_LOGIN=1
 * still wins; hosted/public hosts still 401.
 */
export function localSingleUserRequest(req: Request, env: NodeJS.ProcessEnv = process.env): boolean {
  if (loginRequirement() !== "auto") return false;
  if (TRUTHY.test(env.WINKIT_HOSTED || "") || TRUTHY.test(env.VERCEL || "")) return false;
  const localMode = env.NODE_ENV === "development" || TRUTHY.test(env.WINKIT_LOCAL_AUTOPAIR || "")
    || TRUTHY.test(env.WINKIT_LOCAL_SINGLE_USER || "");
  if (!localMode) return false;
  const host = req.headers.get("host") || (() => { try { return new URL(req.url).host; } catch { return ""; } })();
  if (!isLoopbackHostHeader(host) || forwardedClientIsRemote(req)) return false;
  const forwardedHost = req.headers.get("x-forwarded-host");
  if (forwardedHost && !isLoopbackHostHeader(forwardedHost)) return false;
  const origin = req.headers.get("origin");
  if (origin) {
    try { if (new URL(origin).host !== host) return false; } catch { return false; }
  }
  const site = (req.headers.get("sec-fetch-site") || "").toLowerCase();
  if (site === "cross-site" || site === "same-site") return false;
  return true;
}

export async function resolveOwner(req: Request): Promise<{ owner: string; user: UserRecord | null } | { response: Response }> {
  if (crossSiteBlocked(req)) return { response: jsonResponse(403, { error: "cross-site request blocked" }) };
  const user = await currentUser(req);
  if (!user && (await loginRequired()) && !localSingleUserRequest(req)) {
    return { response: jsonResponse(401, { error: "sign in required", hint: "On a local install, open Winkit via http://127.0.0.1:3000 (loopback) — provider keys then save to the local vault without an account." }) };
  }
  return { owner: ownerFor(user), user };
}

/**
 * Client address for rate limiting. X-Forwarded-For is only consulted behind a configured
 * trusted proxy, and the chain is walked from the nearest hop so a client cannot rotate the
 * left-most (spoofable) entry to get a fresh bucket.
 */
export function clientIp(headers: Headers, trustedProxy: string | boolean | string[] = process.env.WINKIT_TRUSTED_PROXY || ""): string {
  const configured = Array.isArray(trustedProxy) ? trustedProxy.join(",") : typeof trustedProxy === "string" ? trustedProxy : trustedProxy ? "all" : "";
  if (!configured.trim()) return "direct";
  const trustedList = new Set(configured.split(",").map((s) => s.trim()).filter(Boolean));
  const alwaysTrusted = trustedProxy === true || trustedList.has("all");
  const trusted = (ip: string) => alwaysTrusted || trustedList.has(ip);
  // X-Real-IP is a separate single-value header, not the tail of the XFF
  // chain: a proxy that appends XFF but passes a client-sent X-Real-IP
  // through would otherwise let the client rotate it for a fresh bucket.
  // Only consult it when there is no XFF chain (single-hop nginx style).
  const forwardedFor = (headers.get("x-forwarded-for") || "").split(",").map((s) => s.trim()).filter(Boolean);
  const chain = forwardedFor.length ? forwardedFor : (headers.get("x-real-ip") || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!chain.length) return "direct";
  for (let i = chain.length - 1; i >= 0; i--) if (!trusted(chain[i])) return chain[i];
  return chain[0];
}

/**
 * Simple in-memory limiter for login attempts.
 *
 * Keys embed an attacker-supplied email (up to the 16 KiB login body), so
 * buckets are keyed by SHA-256 of the key — fixed-size entries, no raw
 * emails retained — and the bucket count is hard-capped. Without the cap,
 * rotating emails grew this map without bound and expired entries were
 * never evicted (measured +54 MB heap for 100k distinct ~1 KB keys).
 * Past the cap, new keys share one overflow bucket (fail closed): flooding
 * cannot evict/reset an existing limited bucket, and new-key guessing is
 * collectively limited until expired buckets are swept. The cap is an
 * estimate far above legit distinct ip|email pairs per window at this scale.
 */
export const LOGIN_ATTEMPT_MAX_BUCKETS = 10_000;
const LOGIN_OVERFLOW_BUCKET = "overflow";
const attempts = new Map<string, { n: number; reset: number }>();
const bucketKey = (key: string) => createHash("sha256").update(key).digest("hex");

export function loginAttemptBucketCount(): number {
  return attempts.size;
}

export function loginLimited(key: string, max = 10, windowMs = 15 * 60_000): boolean {
  const now = Date.now();
  let bucket = bucketKey(key);
  let cur = attempts.get(bucket);
  if (!cur || cur.reset < now) {
    if (!cur && attempts.size >= LOGIN_ATTEMPT_MAX_BUCKETS) {
      for (const [k, v] of attempts) if (v.reset < now) attempts.delete(k);
    }
    if (!cur && attempts.size >= LOGIN_ATTEMPT_MAX_BUCKETS) {
      bucket = LOGIN_OVERFLOW_BUCKET;
      cur = attempts.get(bucket);
      if (cur && cur.reset >= now) {
        cur.n++;
        return cur.n > max;
      }
    }
    attempts.set(bucket, { n: 1, reset: now + windowMs });
    return false;
  }
  cur.n++;
  return cur.n > max;
}
export function loginSucceeded(key: string) {
  attempts.delete(bucketKey(key));
}

/**
 * Filesystem-workspace routes (genomes, swarm) address a workspace by a
 * client-supplied id. Authenticated non-admin accounts may only address
 * their own namespaced workspace (same rule as the swarm coordinator);
 * local single-user installs (no account) and admins are unrestricted.
 * Returns a 403 response when blocked, null when allowed.
 */
export function workspaceNamespaceBlocked(
  user: { id: string; role: string } | null,
  workspaceId: string,
): Response | null {
  if (!user || user.role === "admin") return null;
  if (workspaceInNamespace(workspaceId, userNamespace(user.id))) return null;
  return jsonResponse(403, { error: "this workspace is not part of your account namespace" });
}

/**
 * Host-global operator surfaces (gauntlet scoreboards/runs live in the app
 * host's .winkit, not in any account): local single-user installs and admins
 * only. An authenticated non-admin account gets 403 instead of triggering
 * host work or reading another operator's scoreboards.
 */
export function hostOperatorBlocked(user: { id: string; role: string } | null): Response | null {
  if (!user || user.role === "admin") return null;
  return jsonResponse(403, { error: "this surface is limited to the host operator" });
}
