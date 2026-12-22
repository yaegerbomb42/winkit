/**
 * Server-side provider probing with SSRF hygiene (docs/notes/03, Stage C).
 */
import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { Readable } from "node:stream";
import { adapterFor, type AdapterProfile } from "./adapters";
import { normalizeBaseUrl, type AuthScheme, type WireProtocol } from "./detect";

export type UrlCheck = { ok: true; url: URL; local: boolean; addresses?: string[] } | { ok: false; reason: string };

const METADATA_HOSTS = new Set(["169.254.169.254", "metadata.google.internal", "metadata", "100.100.100.200", "fd00:ec2::254"]);
const TRUTHY = /^(1|true|yes|on)$/i;

/** Hosted deployments must never reach loopback/private/metadata targets, even by DNS rebinding. */
export function hostedMode(env: Record<string, string | undefined> = process.env): boolean {
  return TRUTHY.test(env.WINKIT_HOSTED || "") || TRUTHY.test(env.VERCEL || "");
}

export type ProbeUrlOptions = { hosted?: boolean; allowLocal?: boolean };

function ipv4Kind(ip: string): "loopback" | "private" | "linklocal" | "public" | "blocked" {
  const o = ip.split(".").map(Number);
  if (o[0] === 127) return "loopback";
  if (o[0] === 169 && o[1] === 254) return "linklocal";
  if (o[0] === 10) return "private";
  if (o[0] === 172 && o[1] >= 16 && o[1] <= 31) return "private";
  if (o[0] === 192 && o[1] === 168) return "private";
  if (o[0] === 0 || o[0] >= 224) return "blocked";
  if (o[0] === 100 && o[1] >= 64 && o[1] <= 127) return "private";
  if (o[0] === 198 && (o[1] === 18 || o[1] === 19)) return "private";
  if (o[0] === 192 && o[1] === 0 && o[2] === 0) return "blocked";
  return "public";
}

function ipv6Kind(ip: string): "loopback" | "private" | "linklocal" | "public" | "blocked" {
  const s = ip.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  // Expand to 8 hextets so compressed/hex forms cannot slip past prefix checks.
  // (WHATWG URL normalizes http://[::ffff:127.0.0.1]/ to [::ffff:7f00:1].)
  const dotted = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  let body = s;
  if (dotted) {
    const o = dotted[1].split(".").map(Number);
    body = s.slice(0, -dotted[1].length) + ((o[0] << 8) | o[1]).toString(16) + ":" + ((o[2] << 8) | o[3]).toString(16);
  }
  const halves = body.split("::");
  if (halves.length > 2) return "blocked";
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if (halves.length === 1 && head.length !== 8) return "blocked";
  const parts = [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill("0"), ...tail];
  if (parts.length !== 8 || parts.some((p) => !/^[0-9a-f]{1,4}$/.test(p))) return "blocked";
  const h = parts.map((p) => parseInt(p, 16));
  const embeddedV4 = () => ipv4Kind([h[6] >> 8, h[6] & 255, h[7] >> 8, h[7] & 255].join("."));
  if (h.every((x) => x === 0)) return "blocked"; // ::
  if (h.slice(0, 7).every((x) => x === 0) && h[7] === 1) return "loopback"; // ::1
  // IPv4-mapped ::ffff:a.b.c.d and NAT64 64:ff9b::a.b.c.d embed an IPv4 target.
  if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff) return embeddedV4();
  if (h[0] === 0x64 && h[1] === 0xff9b && h.slice(2, 6).every((x) => x === 0)) return embeddedV4();
  if ((h[0] & 0xffc0) === 0xfe80) return "linklocal"; // fe80::/10
  if ((h[0] & 0xfe00) === 0xfc00) return s === "fd00:ec2::254" ? "blocked" : "private"; // fc00::/7
  if ((h[0] & 0xff00) === 0xff00) return "blocked"; // multicast
  return "public";
}

export const ipKind = (ip: string) => (net.isIP(ip) === 6 ? ipv6Kind(ip) : ipv4Kind(ip));

/** Static checks (no DNS). */
export function checkProbeUrl(raw: string, opts: ProbeUrlOptions = {}): UrlCheck {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "invalid URL" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return { ok: false, reason: "only http(s) URLs are allowed" };
  if (url.username || url.password) return { ok: false, reason: "credentials in URLs are not allowed" };
  // Strip brackets and a trailing root dot: "metadata.google.internal." and
  // "localhost." resolve exactly like their dotless forms.
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  if (METADATA_HOSTS.has(host)) return { ok: false, reason: "cloud metadata endpoints are blocked" };
  const isLoopbackName = host === "localhost" || host.endsWith(".localhost");
  const kind = net.isIP(host) ? ipKind(host) : null;
  if (kind === "blocked" || kind === "linklocal") return { ok: false, reason: "link-local and reserved addresses are blocked" };
  const local = isLoopbackName || host === "host.docker.internal" || kind === "loopback" || kind === "private";
  const hosted = opts.hosted ?? hostedMode();
  const allowLocal = opts.allowLocal ?? !hosted;
  // Hosted mode is a hard boundary: no loopback, private range or container-local alias.
  if (local && !allowLocal) return { ok: false, reason: "local and private network providers are disabled in hosted mode" };
  if (url.protocol === "http:" && !local) return { ok: false, reason: "HTTPS is required for public hosts" };
  return { ok: true, url, local };
}

/** Resolves the hostname and rejects private/metadata targets reached through public-looking names. */
export async function checkProbeUrlResolved(raw: string, opts: ProbeUrlOptions & { lookup?: typeof dns.lookup } = {}): Promise<UrlCheck> {
  const base = checkProbeUrl(raw, opts);
  if (!base.ok) return base;
  const host = base.url.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host)) return { ...base, addresses: [host] };
  let addrs: { address: string }[];
  try {
    addrs = await (opts.lookup ?? dns.lookup)(host, { all: true });
  } catch {
    return { ok: false, reason: "host could not be resolved" };
  }
  if (!addrs.length) return { ok: false, reason: "host could not be resolved" };
  const hosted = opts.hosted ?? hostedMode();
  const kinds = new Set(addrs.map((a) => ipKind(a.address)));
  // A name answering with both public and private addresses is a rebinding smell; reject it.
  if (kinds.has("public") && (kinds.has("private") || kinds.has("loopback"))) return { ok: false, reason: "host resolves to mixed public and private addresses" };
  for (const a of addrs) {
    const kind = ipKind(a.address);
    if (METADATA_HOSTS.has(a.address) || kind === "linklocal" || kind === "blocked") return { ok: false, reason: "host resolves to a blocked address" };
    if (kind === "private" || kind === "loopback") {
      if (hosted) return { ok: false, reason: "host resolves to a private address (blocked in hosted mode)" };
      if (!base.local) return { ok: false, reason: "public host resolves to a private address" };
    }
  }
  return { ...base, addresses: [...new Set(addrs.map((a) => a.address))] };
}

/* ───────────── DNS-pinned provider fetch (anti-rebinding) ─────────────
 * checkProbeUrlResolved validates the DNS answers once; the socket must
 * then go to one of those exact addresses. Fetching by hostname would
 * re-resolve (global fetch does its own lookup), so a TTL-0 second answer
 * could swap in a private/metadata address between check and connect —
 * with the user's provider key in the headers. pinnedProviderFetch never
 * resolves: it connects only to check.addresses, keeps Host + TLS SNI +
 * certificate verification on the original hostname, and returns redirects
 * unfollowed (callers already treat 3xx as failure). Legit local providers
 * (Ollama/LAN, check.local) pin to their validated private/loopback
 * addresses; a public name can never pin to one. No validated address =
 * honest "could not be resolved", never a hostname-fetch fallback. */

export type PinnedFetchDeps = {
  httpRequestImpl?: typeof http.request;
  httpsRequestImpl?: typeof https.request;
};

const PINNED_MAX_ADDRESSES = 8;
// Connect-phase failures where the request provably never reached a server,
// so trying the next validated address cannot duplicate a completion.
const PRE_CONNECT_CODES = new Set(["ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "EADDRNOTAVAIL", "ENOTFOUND", "EAI_AGAIN"]);

function pinnedAddresses(check: Extract<UrlCheck, { ok: true }>): string[] {
  const host = check.url.hostname.replace(/^\[|\]$/g, "");
  const raw = check.addresses?.length ? check.addresses : net.isIP(host) ? [host] : [];
  const addresses = [...new Set(raw)].slice(0, PINNED_MAX_ADDRESSES);
  if (!addresses.length) throw new Error("host could not be resolved");
  const kinds = new Set(addresses.map((a) => ipKind(a)));
  // Re-validate at connect time: a stale/fabricated check must not widen
  // what checkProbeUrlResolved allowed.
  if (kinds.has("public") && (kinds.has("private") || kinds.has("loopback"))) {
    throw new Error("host resolves to mixed public and private addresses");
  }
  for (const address of addresses) {
    const kind = ipKind(address);
    if (METADATA_HOSTS.has(address.toLowerCase()) || kind === "linklocal" || kind === "blocked") {
      throw new Error("host resolves to a blocked metadata/link-local address");
    }
    if ((kind === "private" || kind === "loopback") && !check.local) {
      throw new Error("public host resolves to a private address");
    }
  }
  return addresses;
}

export async function pinnedProviderFetch(
  rawUrl: string,
  init: RequestInit,
  check: UrlCheck,
  deps: PinnedFetchDeps = {},
): Promise<Response> {
  if (!check.ok) throw new Error(check.reason);
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("invalid URL");
  }
  // The request must stay on the exact origin whose addresses were
  // validated; an adapter/redirect hop to another host needs its own check.
  if (url.protocol !== check.url.protocol || url.hostname !== check.url.hostname || url.port !== check.url.port) {
    throw new Error("provider request host does not match the validated host");
  }
  if (url.username || url.password) throw new Error("credentials in URLs are not allowed");
  const method = String(init.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "POST") throw new Error("pinned provider fetch is GET/POST only");
  const body = init.body == null ? undefined : typeof init.body === "string" ? init.body : null;
  if (body === null) throw new Error("pinned provider fetch needs a string body");
  const addresses = pinnedAddresses(check);
  const isHttps = url.protocol === "https:";
  const bareHost = url.hostname.replace(/^\[|\]$/g, "");
  const headers: Record<string, string> = {};
  new Headers(init.headers).forEach((value, key) => {
    if (!["host", "connection", "content-length", "accept-encoding"].includes(key)) headers[key] = value;
  });
  headers.host = url.port ? `${url.hostname}:${url.port}` : url.hostname;
  headers.connection = "close";
  headers["accept-encoding"] = "identity";
  if (body !== undefined) headers["content-length"] = String(Buffer.byteLength(body));
  const signal = init.signal ?? undefined;
  const requestImpl = isHttps ? (deps.httpsRequestImpl ?? https.request) : (deps.httpRequestImpl ?? http.request);

  const attempt = (address: string): Promise<Response> =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason ?? new Error("aborted"));
      const options: http.RequestOptions & { servername?: string; rejectUnauthorized?: boolean; ALPNProtocols?: string[] } = {
        host: address, // pinned socket target — no second DNS resolution
        family: net.isIP(address) === 6 ? 6 : 4,
        port: url.port ? Number(url.port) : isHttps ? 443 : 80,
        path: url.pathname + url.search,
        method,
        headers,
        setHost: false,
        ...(isHttps && !net.isIP(bareHost)
          ? { servername: bareHost, rejectUnauthorized: true, ALPNProtocols: ["http/1.1"] }
          : isHttps
            ? { rejectUnauthorized: true, ALPNProtocols: ["http/1.1"] }
            : {}),
      };
      const req = requestImpl(options, (res) => {
        cleanup();
        const status = res.statusCode ?? 0;
        const flat: Record<string, string> = {};
        for (const [key, value] of Object.entries(res.headers)) {
          if (value != null) flat[key] = Array.isArray(value) ? value.join(", ") : String(value);
        }
        if (status === 204 || status === 205 || status === 304) {
          res.destroy();
          return resolve(new Response(null, { status, headers: flat }));
        }
        if (status < 200 || status > 599) {
          res.destroy();
          return reject(new Error("provider returned an invalid HTTP status"));
        }
        resolve(new Response(Readable.toWeb(res as unknown as Readable) as ReadableStream<Uint8Array>, { status, headers: flat }));
      });
      const onAbort = () => req.destroy(signal?.reason instanceof Error ? signal.reason : new Error("aborted"));
      const cleanup = () => signal?.removeEventListener?.("abort", onAbort);
      signal?.addEventListener?.("abort", onAbort, { once: true });
      req.on("error", (err) => {
        cleanup();
        reject(signal?.aborted && signal.reason ? signal.reason : err);
      });
      req.end(body);
    });

  let lastError: unknown = null;
  for (const address of addresses) {
    try {
      return await attempt(address);
    } catch (err) {
      if (signal?.aborted) throw err;
      lastError = err;
      const code = (err as { code?: string })?.code ?? "";
      // GET is idempotent; POST only retries when the request provably
      // never reached a server (no duplicate completion/billing).
      if (method !== "GET" && !PRE_CONNECT_CODES.has(code)) throw err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("provider unreachable");
}

export type ProbeInput = { baseUrl: string; apiKey?: string; protocol?: string; authScheme?: string; model?: string };
export type ProbeResult = {
  ok: boolean;
  protocol: WireProtocol;
  authScheme: AuthScheme;
  baseUrl: string;
  models: string[];
  method: "models" | "completion" | "none";
  downgraded?: boolean;
  status?: number;
  error?: string;
  latencyMs: number;
};

const PROTOCOLS: WireProtocol[] = ["anthropic", "openai-chat", "openai-responses", "gemini-native"];

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

async function timedFetch(url: string, init: RequestInit, ms = 12_000, fetchImpl: FetchLike = fetch) {
  return fetchImpl(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(ms) });
}

/**
 * Provider baseUrls are user-supplied, so response bodies are untrusted:
 * never buffer one without bound. Reads at most maxBytes, cancelling the
 * stream past the cap. Returns null when the body exceeds the cap.
 */
export const MAX_PROBE_BODY_BYTES = 4 * 1024 * 1024;

/** Best-effort cancel of an unread response body; false if it already errored. */
export async function cancelResponseBody(r: Response): Promise<boolean> {
  if (!r.body) return true;
  return r.body.cancel().then(() => true, () => false);
}

/**
 * Streaming capped body read for untrusted provider responses. Returns null
 * past the cap (stream cancelled), or the bounded prefix when truncate is set
 * (error-detail reads). A declared Content-Length over the cap is refused
 * without pulling the body, unless truncating.
 */
export async function readBodyCapped(
  r: Response,
  maxBytes = MAX_PROBE_BODY_BYTES,
  opts: { truncate?: boolean } = {},
): Promise<string | null> {
  if (!r.body) return "";
  const declared = Number(r.headers.get("content-length"));
  if (!opts.truncate && Number.isFinite(declared) && declared > maxBytes) {
    await cancelResponseBody(r);
    return null;
  }
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        // Best-effort: an already-errored stream needs no cancel; cap verdict stands.
        await reader.cancel().then(() => true, () => false);
        if (!opts.truncate) return null;
        chunks.push(value.subarray(0, Math.max(0, value.byteLength - (total - maxBytes))));
        break;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Best-effort bounded drain: releases the connection; failure to drain
// never changes the caller's verdict (status already judged the ping).
async function drainCapped(r: Response): Promise<boolean> {
  try {
    await readBodyCapped(r);
    return true;
  } catch {
    return false;
  }
}

export async function readJsonCapped(r: Response): Promise<{ json: unknown; oversized: boolean; invalid: boolean }> {
  const text = await readBodyCapped(r).then((t) => t, () => "");
  if (text === null) return { json: null, oversized: true, invalid: false };
  try {
    return { json: JSON.parse(text), oversized: false, invalid: false };
  } catch {
    return { json: null, oversized: false, invalid: true };
  }
}

export async function probeProvider(input: ProbeInput, opts: { fetchImpl?: FetchLike } = {}): Promise<ProbeResult> {
  const t0 = Date.now();
  let protocol: WireProtocol = PROTOCOLS.includes(input.protocol as WireProtocol) ? (input.protocol as WireProtocol) : "openai-chat";
  const authScheme: AuthScheme = (["bearer", "header", "query", "none"] as string[]).includes(input.authScheme ?? "") ? (input.authScheme as AuthScheme) : input.apiKey ? (protocol === "anthropic" || protocol === "gemini-native" ? "header" : "bearer") : "none";
  const baseUrl = normalizeBaseUrl(input.baseUrl || "", protocol);
  const fail = (error: string, status?: number): ProbeResult => ({ ok: false, protocol, authScheme, baseUrl, models: [], method: "none", status, error, latencyMs: Date.now() - t0 });
  const check = await checkProbeUrlResolved(baseUrl);
  if (!check.ok) return fail(check.reason);
  // Default transport pins to the validated addresses; an injected
  // fetchImpl (tests) keeps the old seam.
  const fetchImpl: FetchLike = opts.fetchImpl ?? ((url, init) => pinnedProviderFetch(url, init, check));

  const profile: AdapterProfile = { baseUrl, apiKey: input.apiKey ?? "", authScheme, model: input.model };
  let adapter = adapterFor(protocol);
  let modelsReq = adapter.listModelsRequest(profile);
  // Ollama native listing
  if (/:11434(\/|$)/.test(baseUrl)) modelsReq = { ...modelsReq, url: baseUrl.replace(/\/v1$/, "") + "/api/tags" };
  let status = 0;
  try {
    const r = await timedFetch(modelsReq.url, { method: "GET", headers: modelsReq.headers }, 12_000, fetchImpl);
    status = r.status;
    if (r.ok) {
      const { json: j, oversized } = await readJsonCapped(r);
      if (oversized) return fail("provider returned an oversized model list", r.status);
      const models = /:11434(\/|$)/.test(baseUrl) && j && Array.isArray((j as { models?: unknown[] }).models) ? ((j as { models: { name?: string }[] }).models.map((m) => String(m.name ?? "")).filter(Boolean)) : adapter.parseModels(j);
      if (models.length) return { ok: true, protocol, authScheme, baseUrl, models: models.slice(0, 500), method: "models", status, latencyMs: Date.now() - t0 };
      // A 200 with zero usable models (wrong endpoint/protocol serving some
      // other JSON, malformed body, empty catalog) proves nothing usable.
      // Never report it verified; with a model hint, fall through to the
      // completion probe, which can still prove that model works.
      if (!input.model) return fail("provider returned no usable models; check the endpoint URL and protocol, or pull a model first", r.status);
    }
    if (r.status === 401 || r.status === 403) return fail("credential rejected by provider", r.status);
    if (r.status === 402) return fail("payment required by provider", r.status);
    if (r.status === 429) return fail("rate limited by provider", r.status);
  } catch (e) {
    if ((e as Error).name !== "TimeoutError") status = 0;
  }

  // Fallback: one-token completion.
  const model = input.model || "";
  if (!model) return fail("model listing failed; provide a model id to run a completion probe", status || undefined);
  const attempt = async (proto: WireProtocol) => {
    const a = adapterFor(proto);
    const spec = a.buildRequest(
      { model, system: "", messages: [{ role: "user", content: [{ type: "text", text: "ping" }] }], tools: [], stream: false, maxTokens: 1 },
      { ...profile, baseUrl: normalizeBaseUrl(baseUrl, proto) },
    );
    return timedFetch(spec.url, { method: "POST", headers: spec.headers, body: JSON.stringify(spec.body) }, 20_000, fetchImpl);
  };
  try {
    let r = await attempt(protocol);
    let downgraded = false;
    if (r.status === 404 && protocol === "openai-responses") {
      protocol = "openai-chat";
      adapter = adapterFor(protocol);
      r = await attempt(protocol);
      downgraded = true;
    }
    // Drain (bounded) so the connection is released; status alone judges the ping.
    await drainCapped(r);
    if (r.ok) return { ok: true, protocol, authScheme, baseUrl: normalizeBaseUrl(baseUrl, protocol), models: [model], method: "completion", downgraded, status: r.status, latencyMs: Date.now() - t0 };
    if (r.status === 401 || r.status === 403) return fail("credential rejected by provider", r.status);
    if (r.status === 402) return fail("payment required by provider", r.status);
    if (r.status === 429) return fail("rate limited by provider", r.status);
    return fail("provider returned HTTP " + r.status + (downgraded ? " after downgrade" : ""), r.status);
  } catch (e) {
    void adapter;
    return fail("provider unreachable: " + ((e as Error).name === "TimeoutError" ? "timeout" : "network error"));
  }
}

/* ───────────── model discovery + latency probing ───────────── */

export type ModelProbe = { id: string; ok: boolean; checked: boolean; latencyMs: number; status?: number; error?: string };
export type ModelsProbeResult = {
  ok: boolean;
  baseUrl: string;
  protocol: WireProtocol;
  models: ModelProbe[];
  /** Fastest working model. */
  best?: string;
  latencyMs: number;
  error?: string;
};

export type ModelsProbeInput = ProbeInput & { models?: string[] };
export type ModelsProbeOptions = {
  fetchImpl?: FetchLike;
  /** At most this many models are pinged (listing is cheap, completions are not). */
  maxModels?: number;
  concurrency?: number;
  timeoutMs?: number;
  /** Skip the completion ping and only list models. */
  listOnly?: boolean;
};

/**
 * Probes one configured provider: lists its models, then pings a bounded set with a one-token
 * completion to measure live status and latency. Every network call is injectable for tests and
 * the URL passes the same SSRF checks as probeProvider.
 */
export async function probeProfileModels(input: ModelsProbeInput, opts: ModelsProbeOptions = {}): Promise<ModelsProbeResult> {
  const t0 = Date.now();
  const protocol: WireProtocol = PROTOCOLS.includes(input.protocol as WireProtocol) ? (input.protocol as WireProtocol) : "openai-chat";
  const authScheme: AuthScheme = (["bearer", "header", "query", "none"] as string[]).includes(input.authScheme ?? "") ? (input.authScheme as AuthScheme) : input.apiKey ? (protocol === "anthropic" || protocol === "gemini-native" ? "header" : "bearer") : "none";
  const baseUrl = normalizeBaseUrl(input.baseUrl || "", protocol);
  const fail = (error: string): ModelsProbeResult => ({ ok: false, baseUrl, protocol, models: [], latencyMs: Date.now() - t0, error });
  const check = await checkProbeUrlResolved(baseUrl);
  if (!check.ok) return fail(check.reason);
  const fetchImpl: FetchLike = opts.fetchImpl ?? ((url, init) => pinnedProviderFetch(url, init, check));

  const profile: AdapterProfile = { baseUrl, apiKey: input.apiKey ?? "", authScheme, model: input.model };
  const adapter = adapterFor(protocol);
  const timeoutMs = opts.timeoutMs ?? 20_000;
  let listed: string[] = [];
  try {
    const spec = adapter.listModelsRequest(profile);
    const r = await timedFetch(spec.url, { method: "GET", headers: spec.headers }, Math.min(timeoutMs, 12_000), fetchImpl);
    // An oversized listing is treated like an unsupported one: hinted models still ping.
    if (r.ok) listed = adapter.parseModels((await readJsonCapped(r)).json);
    else if (r.status === 401 || r.status === 403) return fail("credential rejected by provider");
  } catch (e) {
    if ((e as Error).name === "TimeoutError") return fail("provider timed out while listing models");
    // Listing can be unsupported (some gateways); fall through to the provided model hints.
  }
  const hinted = [...(input.models ?? []), input.model ?? ""].filter(Boolean);
  let ids = [...new Set([...listed, ...hinted])];
  const max = Math.max(1, opts.maxModels ?? 12);
  ids = ids.slice(0, max);
  if (!ids.length) return fail("no models found; provide a model id");
  // Listed is not healthy: no completion ping ran, so models are unchecked
  // (ok:false, checked:false) and there is no proven best. Callers must not
  // fold these into routing health.
  if (opts.listOnly) return { ok: true, baseUrl, protocol, models: ids.map((id) => ({ id, ok: false, checked: false, latencyMs: 0, error: "listed, not pinged" })), latencyMs: Date.now() - t0 };

  const results: ModelProbe[] = new Array(ids.length);
  const ping = async (id: string, i: number) => {
    const t = Date.now();
    try {
      const spec = adapter.buildRequest(
        { model: id, system: "", messages: [{ role: "user", content: [{ type: "text", text: "ping" }] }], tools: [], stream: false, maxTokens: 1 },
        profile,
      );
      const r = await timedFetch(spec.url, { method: "POST", headers: spec.headers, body: JSON.stringify(spec.body) }, timeoutMs, fetchImpl);
      const latencyMs = Date.now() - t;
      // Drain the body (bounded) so the connection is released.
      await drainCapped(r);
      results[i] = { id, ok: r.ok, checked: true, latencyMs, status: r.status, error: r.ok ? undefined : "HTTP " + r.status };
    } catch (e) {
      results[i] = { id, ok: false, checked: true, latencyMs: Date.now() - t, error: (e as Error).name === "TimeoutError" ? "timeout" : "network error" };
    }
  };
  const concurrency = Math.max(1, Math.min(opts.concurrency ?? 2, ids.length));
  let next = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (;;) {
        const i = next++;
        if (i >= ids.length) return;
        await ping(ids[i], i);
      }
    }),
  );
  const models = results.filter(Boolean).sort((a, b) => Number(b.ok) - Number(a.ok) || a.latencyMs - b.latencyMs);
  const best = models.find((m) => m.ok)?.id;
  return { ok: models.some((m) => m.ok), baseUrl, protocol, models, best, latencyMs: Date.now() - t0, error: models.some((m) => m.ok) ? undefined : models[0]?.error ?? "no model responded" };
}
