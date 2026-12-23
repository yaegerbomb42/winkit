/**
 * DNS-rebinding-safe fetch: resolve once, validate every answer, then
 * connect to a validated address — the socket target is never
 * re-resolved, so a TTL-0 second answer cannot swap in a private IP
 * between the check and the connect (the TOCTOU web.fetch and the URL
 * watcher had when they checked DNS answers and then called global
 * fetch, which resolves again).
 *
 * TLS still authenticates the original hostname: SNI (servername) and
 * certificate verification use the name, Host carries the name, and
 * only the TCP target is the pinned address. IP-literal URLs skip DNS
 * and are validated as literals (cert checked against the IP SAN).
 *
 * Contract matches what shared/web-tools.mjs webFetch and the watcher
 * consume: (url, { method, headers, body, signal }) ->
 * { status, ok, headers: { get(name) }, body (async iterable, cancel()),
 *   text() }. GET or POST (string/Buffer body, content-length set;
 * POST retries only pre-connect errors across validated addresses so a
 * processed request is never silently replayed), identity encoding,
 * connection: close (no pooled socket can be reused for another host).
 * Redirects are NOT followed here; webFetch re-validates and re-pins
 * every hop through this same function.
 */
import http from "node:http";
import https from "node:https";
import { promises as dnsPromises } from "node:dns";
import {
  validateWebUrl,
  classifyWebHost,
  ipBlockReason,
  isIpLiteralHost,
  resolvedAddressBlockReason,
  parseIPv4,
  parseIPv6,
} from "../../shared/web-tools.mjs";

// Cloud metadata endpoints stay refused even under allowPrivate (an
// operator LAN opt-in must never become a metadata exfil path).
// Compared by parsed address, never string form: an expanded or
// upper-case IPv6 answer (fd00:0ec2:0000:…:0254) is the same endpoint.
const METADATA_V4 = [[169, 254, 169, 254], [100, 100, 100, 200]];
const METADATA_V6 = [[0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0254]];
function isMetadataIp(ip) {
  const v4 = parseIPv4(ip);
  if (v4) return METADATA_V4.some((m) => m.every((n, i) => n === v4[i]));
  const v6 = parseIPv6(ip);
  if (v6) return METADATA_V6.some((m) => m.every((n, i) => n === v6[i]));
  return false;
}
// Reasons an operator-configured private target may still use.
const PRIVATE_OK = new Set(["", "private-ip", "loopback", "shared-address", "site-local", "localhost", "local-hostname", "single-label"]);
const PRE_CONNECT_CODES = new Set(["ECONNREFUSED", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "EAI_AGAIN", "ENOTFOUND"]);

export const PINNED_FETCH_LIMITS = Object.freeze({
  maxAddresses: 8, // connect attempts per request, from the validated set
  maxTextBytes: 8 * 1024 * 1024, // text() fallback cap; streaming callers cap lower
});

const defaultLookup = (hostname) => dnsPromises.lookup(hostname, { all: true, verbatim: true });

function normalizeAnswers(rows) {
  const list = Array.isArray(rows) ? rows : rows == null ? [] : [rows];
  const out = [];
  const seen = new Set();
  for (const row of list) {
    const address = typeof row === "string" ? row : row && row.address;
    if (typeof address !== "string" || !address || seen.has(address)) continue;
    seen.add(address);
    const family = row && (row.family === 4 || row.family === 6)
      ? row.family
      : address.includes(":") ? 6 : 4;
    out.push({ address, family });
  }
  return out;
}

function responseView(res) {
  const status = Number(res.statusCode) || 0;
  const rawHeaders = res.headers || {};
  const body = res;
  if (typeof body.cancel !== "function") body.cancel = () => res.destroy();
  let textPromise = null;
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {
      get(name) {
        const value = rawHeaders[String(name).toLowerCase()];
        if (value == null) return null;
        return Array.isArray(value) ? value.join(", ") : String(value);
      },
    },
    body,
    text() {
      textPromise ??= (async () => {
        const chunks = [];
        let total = 0;
        for await (const chunk of res) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.length;
          if (total > PINNED_FETCH_LIMITS.maxTextBytes) {
            res.destroy();
            throw new Error("pinned fetch response too large");
          }
          chunks.push(buf);
        }
        return Buffer.concat(chunks).toString("utf8");
      })();
      return textPromise;
    },
  };
}

function attempt(requestImpl, options, signal, body = null) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("pinned fetch aborted"));
      return;
    }
    const req = requestImpl(options, (res) => {
      cleanup();
      resolve(responseView(res));
    });
    const onAbort = () => req.destroy(new Error("pinned fetch aborted"));
    const cleanup = () => signal?.removeEventListener?.("abort", onAbort);
    signal?.addEventListener?.("abort", onAbort, { once: true });
    req.on("error", (err) => {
      cleanup();
      reject(err);
    });
    req.end(body ?? undefined);
  });
}


/**
 * Resolve a hostname ONCE and validate every answer, returning the
 * addresses a caller may dial. Any private/invalid/metadata answer
 * poisons the name (whoever controls DNS chooses which answer a
 * re-resolution would use). allowPrivate is for operator-configured
 * targets only; metadata addresses are refused either way. Callers
 * must dial a returned address, never re-resolve the name.
 */
export async function resolveValidatedAddresses(hostname, {
  lookupImpl = defaultLookup,
  allowPrivate = false,
} = {}) {
  const bareHost = String(hostname || "").startsWith("[")
    ? String(hostname).slice(1, -1)
    : String(hostname || "");
  if (isIpLiteralHost(bareHost)) {
    if (isMetadataIp(bareHost)) throw new Error("pinned fetch refused metadata-ip");
    const reason = ipBlockReason(bareHost);
    if (allowPrivate ? !PRIVATE_OK.has(reason) : reason) {
      throw new Error("pinned fetch refused resolved address " + reason);
    }
    return [{ address: bareHost, family: parseIPv6(bareHost) ? 6 : 4 }];
  }
  let rows;
  try {
    rows = await lookupImpl(bareHost);
  } catch {
    throw new Error("pinned fetch could not resolve host");
  }
  const answers = normalizeAnswers(rows);
  if (!answers.length) throw new Error("pinned fetch could not resolve host");
  for (const a of answers) {
    if (isMetadataIp(a.address)) {
      throw new Error("pinned fetch refused resolved address metadata-ip");
    }
    if (allowPrivate && !PRIVATE_OK.has(ipBlockReason(a.address))) {
      throw new Error("pinned fetch refused resolved address " + ipBlockReason(a.address));
    }
  }
  if (!allowPrivate) {
    const reason = resolvedAddressBlockReason(answers.map((a) => a.address));
    if (reason) throw new Error("pinned fetch refused resolved address " + reason);
  }
  return answers;
}

/**
 * Builds a pinned fetch. lookupImpl / *RequestImpl are injectable so
 * tests stay offline; production defaults are node:dns + node:http(s).
 */
export function createPinnedFetch({
  lookupImpl = defaultLookup,
  httpRequestImpl = http.request,
  httpsRequestImpl = https.request,
  maxAddresses = PINNED_FETCH_LIMITS.maxAddresses,
  allowPrivate = false,
} = {}) {
  return async function pinnedFetch(rawUrl, { method = "GET", headers = {}, body = null, signal = null } = {}) {
    const verb = String(method).toUpperCase();
    if (verb !== "GET" && verb !== "POST") throw new Error("pinned fetch is GET or POST only");
    if (body != null && typeof body !== "string" && !Buffer.isBuffer(body) && !(body instanceof Uint8Array)) {
      throw new Error("pinned fetch body must be string or Buffer");
    }
    let url;
    if (allowPrivate) {
      // Operator-configured target (e.g. LAN notify endpoint): private /
      // loopback / local names allowed, metadata hosts+IPs never, and
      // the socket is still pinned to the one validated resolution.
      try { url = new URL(String(rawUrl ?? "")); } catch { throw new Error("pinned fetch refused invalid-url"); }
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("pinned fetch refused unsupported-scheme");
      if (url.username || url.password) throw new Error("pinned fetch refused credentials-in-url");
      const host = classifyWebHost(url.hostname);
      if (!host.ok && !PRIVATE_OK.has(host.reason)) throw new Error("pinned fetch refused " + host.reason);
    } else {
      const checked = validateWebUrl(String(rawUrl ?? ""));
      if (!checked.ok) throw new Error("pinned fetch refused " + checked.reason);
      url = new URL(checked.url);
    }
    const isHttps = url.protocol === "https:";
    const port = url.port ? Number(url.port) : isHttps ? 443 : 80;
    const hostname = url.hostname; // bracketed for IPv6 literals
    const bareHost = hostname.startsWith("[") ? hostname.slice(1, -1) : hostname;
    const literal = isIpLiteralHost(hostname);

    const answers = await resolveValidatedAddresses(bareHost, { lookupImpl, allowPrivate });

    const hostHeader = url.port ? `${hostname}:${url.port}` : hostname;
    const safeHeaders = {};
    for (const [key, value] of Object.entries(headers || {})) {
      const lower = key.toLowerCase();
      if (["host", "connection", "content-length", "transfer-encoding", "accept-encoding"].includes(lower)) continue;
      safeHeaders[lower] = value;
    }
    safeHeaders.host = hostHeader;
    safeHeaders.connection = "close";
    safeHeaders["accept-encoding"] = "identity";
    if (body != null) safeHeaders["content-length"] = String(Buffer.byteLength(body));

    const requestImpl = isHttps ? httpsRequestImpl : httpRequestImpl;
    let lastError = null;
    for (const { address, family } of answers.slice(0, Math.max(1, maxAddresses))) {
      if (signal?.aborted) throw new Error("pinned fetch aborted");
      const options = {
        host: address, // pinned socket target — no second DNS resolution
        family,
        port,
        path: url.pathname + url.search,
        method: verb,
        headers: safeHeaders,
        setHost: false,
        ...(isHttps
          ? {
              // Authenticate the name, not the pinned address.
              servername: literal ? undefined : bareHost,
              rejectUnauthorized: true,
              ALPNProtocols: ["http/1.1"],
            }
          : {}),
      };
      try {
        return await attempt(requestImpl, options, signal, body);
      } catch (err) {
        if (signal?.aborted || /aborted/.test(String(err?.message))) {
          throw new Error("pinned fetch aborted");
        }
        // POST: replay only when the failure is provably pre-connect;
        // anything later may already have been processed by the peer.
        if (verb === "POST" && !PRE_CONNECT_CODES.has(String(err?.code || ""))) throw err;
        lastError = err; // try the next validated address
      }
    }
    throw new Error("pinned fetch failed (" + String(lastError?.code || "connect error") + ")");
  };
}

/** Production pinned fetch (real DNS + sockets). */
export const pinnedFetch = createPinnedFetch();
