/**
 * Server-side provider probing with SSRF hygiene (docs/notes/03, Stage C).
 */
import dns from "node:dns/promises";
import net from "node:net";
import { adapterFor, type AdapterProfile } from "./adapters";
import { normalizeBaseUrl, type AuthScheme, type WireProtocol } from "./detect";
import { formatErrorForLog } from "@/lib/errorInfo";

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
  const s = ip.toLowerCase();
  if (s === "::1") return "loopback";
  if (s.startsWith("fe80:")) return "linklocal";
  if (s.startsWith("fc") || s.startsWith("fd")) return s === "fd00:ec2::254" ? "blocked" : "private";
  const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return ipv4Kind(mapped[1]);
  if (s === "::") return "blocked";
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
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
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
  if (net.isIP(host)) return base;
  let addrs: { address: string }[];
  try {
    addrs = await (opts.lookup ?? dns.lookup)(host, { all: true });
  } catch {
    return { ok: false, reason: "host could not be resolved" };
  }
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
  return { ...base, addresses: addrs.map((a) => a.address) };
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

export async function probeProvider(input: ProbeInput): Promise<ProbeResult> {
  const t0 = Date.now();
  let protocol: WireProtocol = PROTOCOLS.includes(input.protocol as WireProtocol) ? (input.protocol as WireProtocol) : "openai-chat";
  const authScheme: AuthScheme = (["bearer", "header", "query", "none"] as string[]).includes(input.authScheme ?? "") ? (input.authScheme as AuthScheme) : input.apiKey ? (protocol === "anthropic" || protocol === "gemini-native" ? "header" : "bearer") : "none";
  const baseUrl = normalizeBaseUrl(input.baseUrl || "", protocol);
  const fail = (error: string, status?: number): ProbeResult => ({ ok: false, protocol, authScheme, baseUrl, models: [], method: "none", status, error, latencyMs: Date.now() - t0 });
  const check = await checkProbeUrlResolved(baseUrl);
  if (!check.ok) return fail(check.reason);

  const profile: AdapterProfile = { baseUrl, apiKey: input.apiKey ?? "", authScheme, model: input.model };
  let adapter = adapterFor(protocol);
  let modelsReq = adapter.listModelsRequest(profile);
  // Ollama native listing
  if (/:11434(\/|$)/.test(baseUrl)) modelsReq = { ...modelsReq, url: baseUrl.replace(/\/v1$/, "") + "/api/tags" };
  let status = 0;
  try {
    const r = await timedFetch(modelsReq.url, { method: "GET", headers: modelsReq.headers });
    status = r.status;
    if (r.ok) {
      const j = await r.json().catch((e) => { console.warn("[b3:fail]", formatErrorForLog(e)); return null; });
      const models = /:11434(\/|$)/.test(baseUrl) && j && Array.isArray((j as { models?: unknown[] }).models) ? ((j as { models: { name?: string }[] }).models.map((m) => String(m.name ?? "")).filter(Boolean)) : adapter.parseModels(j);
      return { ok: true, protocol, authScheme, baseUrl, models: models.slice(0, 500), method: "models", status, latencyMs: Date.now() - t0 };
    }
    if (r.status === 401 || r.status === 403) return fail("credential rejected by provider", r.status);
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
    return timedFetch(spec.url, { method: "POST", headers: spec.headers, body: JSON.stringify(spec.body) }, 20_000);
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
    if (r.ok) return { ok: true, protocol, authScheme, baseUrl: normalizeBaseUrl(baseUrl, protocol), models: [model], method: "completion", downgraded, status: r.status, latencyMs: Date.now() - t0 };
    if (r.status === 401 || r.status === 403) return fail("credential rejected by provider", r.status);
    return fail("provider returned HTTP " + r.status + (downgraded ? " after downgrade" : ""), r.status);
  } catch (e) {
    void adapter;
    return fail("provider unreachable: " + ((e as Error).name === "TimeoutError" ? "timeout" : "network error"));
  }
}

/* ───────────── model discovery + latency probing ───────────── */

export type ModelProbe = { id: string; ok: boolean; latencyMs: number; status?: number; error?: string };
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
  const fetchImpl = opts.fetchImpl ?? fetch;
  const protocol: WireProtocol = PROTOCOLS.includes(input.protocol as WireProtocol) ? (input.protocol as WireProtocol) : "openai-chat";
  const authScheme: AuthScheme = (["bearer", "header", "query", "none"] as string[]).includes(input.authScheme ?? "") ? (input.authScheme as AuthScheme) : input.apiKey ? (protocol === "anthropic" || protocol === "gemini-native" ? "header" : "bearer") : "none";
  const baseUrl = normalizeBaseUrl(input.baseUrl || "", protocol);
  const fail = (error: string): ModelsProbeResult => ({ ok: false, baseUrl, protocol, models: [], latencyMs: Date.now() - t0, error });
  const check = await checkProbeUrlResolved(baseUrl);
  if (!check.ok) return fail(check.reason);

  const profile: AdapterProfile = { baseUrl, apiKey: input.apiKey ?? "", authScheme, model: input.model };
  const adapter = adapterFor(protocol);
  const timeoutMs = opts.timeoutMs ?? 20_000;
  let listed: string[] = [];
  try {
    const spec = adapter.listModelsRequest(profile);
    const r = await timedFetch(spec.url, { method: "GET", headers: spec.headers }, Math.min(timeoutMs, 12_000), fetchImpl);
    if (r.ok) listed = adapter.parseModels(await r.json().catch((e) => { console.warn("[b3:fail]", formatErrorForLog(e)); return null; }));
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
  if (opts.listOnly) return { ok: true, baseUrl, protocol, models: ids.map((id) => ({ id, ok: true, latencyMs: 0 })), best: ids[0], latencyMs: Date.now() - t0 };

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
      // Drain the body so the connection is released.
      await r.text().catch(() => "");
      results[i] = { id, ok: r.ok, latencyMs, status: r.status, error: r.ok ? undefined : "HTTP " + r.status };
    } catch (e) {
      results[i] = { id, ok: false, latencyMs: Date.now() - t, error: (e as Error).name === "TimeoutError" ? "timeout" : "network error" };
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
