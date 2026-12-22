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
 * consume: (url, { method, headers, signal }) ->
 * { status, ok, headers: { get(name) }, body (async iterable, cancel()),
 *   text() }. GET only, identity encoding (no transparent gzip),
 * connection: close (no pooled socket can be reused for another host).
 * Redirects are NOT followed here; webFetch re-validates and re-pins
 * every hop through this same function.
 */
import http from "node:http";
import https from "node:https";
import { promises as dnsPromises } from "node:dns";
import {
  validateWebUrl,
  isIpLiteralHost,
  resolvedAddressBlockReason,
  parseIPv6,
} from "../../shared/web-tools.mjs";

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

function attempt(requestImpl, options, signal) {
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
    req.end();
  });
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
} = {}) {
  return async function pinnedFetch(rawUrl, { method = "GET", headers = {}, signal = null } = {}) {
    if (String(method).toUpperCase() !== "GET") throw new Error("pinned fetch is GET only");
    const checked = validateWebUrl(String(rawUrl ?? ""));
    if (!checked.ok) throw new Error("pinned fetch refused " + checked.reason);
    const url = new URL(checked.url);
    const isHttps = url.protocol === "https:";
    const port = url.port ? Number(url.port) : isHttps ? 443 : 80;
    const hostname = url.hostname; // bracketed for IPv6 literals
    const bareHost = hostname.startsWith("[") ? hostname.slice(1, -1) : hostname;
    const literal = isIpLiteralHost(hostname);

    let answers;
    if (literal) {
      answers = [{ address: bareHost, family: parseIPv6(bareHost) ? 6 : 4 }];
    } else {
      let rows;
      try {
        rows = await lookupImpl(bareHost);
      } catch {
        throw new Error("pinned fetch could not resolve host");
      }
      answers = normalizeAnswers(rows);
      if (!answers.length) throw new Error("pinned fetch could not resolve host");
      // Any private/invalid answer poisons the name: the attacker who
      // controls DNS chooses which answer a re-resolution would use.
      const reason = resolvedAddressBlockReason(answers.map((a) => a.address));
      if (reason) throw new Error("pinned fetch refused resolved address " + reason);
    }

    const hostHeader = url.port ? `${hostname}:${url.port}` : hostname;
    const safeHeaders = {};
    for (const [key, value] of Object.entries(headers || {})) {
      const lower = key.toLowerCase();
      if (["host", "connection", "content-length", "accept-encoding"].includes(lower)) continue;
      safeHeaders[lower] = value;
    }
    safeHeaders.host = hostHeader;
    safeHeaders.connection = "close";
    safeHeaders["accept-encoding"] = "identity";

    const requestImpl = isHttps ? httpsRequestImpl : httpRequestImpl;
    let lastError = null;
    for (const { address, family } of answers.slice(0, Math.max(1, maxAddresses))) {
      if (signal?.aborted) throw new Error("pinned fetch aborted");
      const options = {
        host: address, // pinned socket target — no second DNS resolution
        family,
        port,
        path: url.pathname + url.search,
        method: "GET",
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
        return await attempt(requestImpl, options, signal);
      } catch (err) {
        if (signal?.aborted || /aborted/.test(String(err?.message))) {
          throw new Error("pinned fetch aborted");
        }
        lastError = err; // try the next validated address
      }
    }
    throw new Error("pinned fetch failed (" + String(lastError?.code || "connect error") + ")");
  };
}

/** Production pinned fetch (real DNS + sockets). */
export const pinnedFetch = createPinnedFetch();
