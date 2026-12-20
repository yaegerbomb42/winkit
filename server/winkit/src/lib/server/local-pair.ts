/**
 * Same-host local dev auto-pairing.
 *
 * The local daemon writes a host-only secret to ~/.winkit/local-pair (mode 0600). When the Next.js
 * server runs on that same machine (npm run dev), it can read the secret and exchange it with the
 * loopback daemon for a scoped session token, so the browser pairs without typing a code.
 *
 * This is only offered when ALL of these hold:
 *  - the app is running in dev (or WINKIT_LOCAL_AUTOPAIR=1 is set explicitly),
 *  - the browser opened the app via a loopback host (localhost / 127.0.0.1 / [::1]),
 *  - the request is same-origin (no cross-site Origin / Sec-Fetch-Site),
 *  - outside `next dev`, the caller is signed in (unless no accounts exist yet),
 *  - the secret file exists, is a regular file (not a symlink), owned by this user, mode 0600.
 * Otherwise the route reports { available: false } and the manual pairing flow is used.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { countUsers } from "./auth";
import { crossSiteBlocked, currentUser } from "./http";
import { readBodyCapped } from "../providers/probe";

export const LOCAL_PAIR_FILE = "local-pair";

export function winkitHomeDir(): string {
  return path.resolve(process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit"));
}

export function localDaemonPort(): number {
  const n = Number(process.env.WINKIT_DAEMON_PORT || process.env.WINKIT_PORT || 7777);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : 7777;
}

export function localAutoPairEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.WINKIT_LOCAL_AUTOPAIR === "0") return false;
  return env.NODE_ENV === "development" || env.WINKIT_LOCAL_AUTOPAIR === "1";
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** True when a Host header names a loopback address (any port). */
export function isLoopbackHostHeader(host: string | null | undefined): boolean {
  const h = String(host || "").trim().toLowerCase();
  if (!h || /[\s/@\\?#]/.test(h)) return false;
  const m = h.match(/^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::(\d{1,5}))?$/);
  if (!m) return false;
  const name = m[1];
  if (LOOPBACK_HOSTS.has(name)) return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(name);
}

function forwardedClientIsRemote(req: Request): boolean {
  const xff = req.headers.get("x-forwarded-for");
  if (!xff) return false;
  // Next.js fills x-forwarded-for with the socket peer when the client did not send one.
  return xff
    .split(",")
    .map((s) => s.trim().replace(/^::ffff:/, ""))
    .some((ip) => ip && !(ip === "::1" || /^127\./.test(ip)));
}

export type LocalPairGate = { ok: true } | { ok: false; status: number; available: false; reason: string };

/** Request-level checks that do not touch the filesystem. */
export async function gateLocalPairRequest(req: Request): Promise<LocalPairGate> {
  if (!localAutoPairEnabled()) return { ok: false, status: 200, available: false, reason: "local auto-pair is only available in local dev" };
  const host = req.headers.get("host") || (() => { try { return new URL(req.url).host; } catch { return ""; } })();
  if (!isLoopbackHostHeader(host) || forwardedClientIsRemote(req)) return { ok: false, status: 200, available: false, reason: "local auto-pair only works when the app is opened on this machine" };
  if (crossSiteBlocked(req)) return { ok: false, status: 403, available: false, reason: "cross-site request blocked" };
  const origin = req.headers.get("origin");
  if (origin) {
    try {
      if (new URL(origin).host !== host) return { ok: false, status: 403, available: false, reason: "cross-site request blocked" };
    } catch {
      return { ok: false, status: 403, available: false, reason: "cross-site request blocked" };
    }
  }
  const site = (req.headers.get("sec-fetch-site") || "").toLowerCase();
  if (site === "cross-site" || site === "same-site") return { ok: false, status: 403, available: false, reason: "cross-site request blocked" };
  // `next dev` on this machine is the local single-user dev mode: the OS user already owns the daemon.
  // Outside dev (explicit WINKIT_LOCAL_AUTOPAIR=1), require a signed-in account when accounts exist.
  if (process.env.NODE_ENV !== "development") {
    const user = await currentUser(req);
    if (!user && (await countUsers()) > 0) return { ok: false, status: 401, available: false, reason: "sign in to pair with the local daemon" };
  }
  return { ok: true };
}

/** Reads the daemon's host-only secret, refusing symlinks, foreign owners and loose permissions. */
export function readLocalPairSecret(home = winkitHomeDir()): { secret: string } | { error: string } {
  const file = path.join(home, LOCAL_PAIR_FILE);
  let st: fs.Stats;
  try {
    st = fs.lstatSync(file);
  } catch {
    return { error: "local daemon is not running (no auto-pair secret)" };
  }
  if (st.isSymbolicLink() || !st.isFile()) return { error: "auto-pair secret is not a regular file" };
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) return { error: "auto-pair secret is owned by another user" };
  if (process.platform !== "win32" && (st.mode & 0o077) !== 0) return { error: "auto-pair secret permissions are too open" };
  let secret = "";
  try {
    secret = fs.readFileSync(file, "utf8").trim();
  } catch {
    return { error: "could not read auto-pair secret" };
  }
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(secret)) return { error: "auto-pair secret is malformed" };
  return { secret };
}

/** Exchanges the host-only secret with the loopback daemon for a scoped browser session token. */
export async function exchangeLocalPairSecret(secret: string, port = localDaemonPort()): Promise<{ token: string } | { error: string; unreachable?: boolean }> {
  let r: Response;
  try {
    r = await fetch("http://127.0.0.1:" + port + "/auth/local-pair", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret }),
      signal: AbortSignal.timeout(4000),
    });
  } catch {
    return { error: "local daemon unreachable", unreachable: true };
  }
  // Capped streaming read (64 KiB estimate: token/error only) — a broken or
  // hostile loopback responder must not buffer unbounded bytes into the server.
  const text = await readBodyCapped(r, 64 * 1024).then((t) => t, () => null);
  let j: { token?: string; error?: string } = {};
  if (text) {
    try { j = JSON.parse(text) as { token?: string; error?: string }; }
    catch (err) { void err; /* invalid JSON: same verdict as the old parse-failure path */ }
  }
  if (!r.ok || !j.token) return { error: j.error || "local auto-pair failed (" + r.status + ")" };
  return { token: j.token };
}
