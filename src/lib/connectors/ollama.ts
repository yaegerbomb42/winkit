/**
 * Local Ollama discovery (isomorphic, dependency-free).
 *
 * Ollama is a first-class local provider: Winkit talks to its native API
 * (`/api/tags`, `/api/show`) to find installed models, detect capabilities
 * (vision, tools, thinking, embeddings) and read each model's context window.
 * Model ids are always Ollama-native (`qwen2.5-coder:7b`, `hf.co/user/repo:Q4`) and
 * are never rewritten into a cloud-provider slug.
 *
 * When Ollama is not running, discovery resolves to `{ online: false }` instead
 * of throwing, so the settings UI can show a quiet offline state.
 */

export const OLLAMA_DEFAULT_HOST = "http://127.0.0.1:11434";
export const OLLAMA_PROVIDER_ID = "ollama";
export const OLLAMA_PROFILE_LABEL = "Ollama (Local)";

/** Canonical native host: the URL origin only. Userinfo, path, query and fragment never survive normalization. */
export function normalizeOllamaHost(raw?: string): string {
  const host = String(raw ?? "").trim();
  if (!host) return OLLAMA_DEFAULT_HOST;
  const withScheme = /^https?:\/\//i.test(host) ? host : "http://" + host;
  try {
    return new URL(withScheme).origin;
  } catch {
    return OLLAMA_DEFAULT_HOST;
  }
}

const OLLAMA_METADATA_HOSTS = new Set(["169.254.169.254", "metadata.google.internal", "metadata", "100.100.100.200", "fd00:ec2::254"]);

export type OllamaHostCheck = { ok: true; host: string } | { ok: false; reason: string };

function ollamaIpv4(hostname: string): number[] | null {
  const m = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  return o.some((n) => !Number.isInteger(n) || n < 0 || n > 255) ? null : o;
}

function ollamaIpv4Blocked(o: number[]): boolean {
  if ((o[0] === 169 && o[1] === 254) || o[0] === 0 || o[0] >= 224) return true;
  if (o[0] === 192 && o[1] === 0 && o[2] === 0) return true;
  return false;
}

function ollamaIpv4Local(o: number[]): boolean {
  return (
    o[0] === 127 ||
    o[0] === 10 ||
    (o[0] === 172 && o[1] >= 16 && o[1] <= 31) ||
    (o[0] === 192 && o[1] === 168) ||
    (o[0] === 100 && o[1] >= 64 && o[1] <= 127) ||
    (o[0] === 198 && (o[1] === 18 || o[1] === 19))
  );
}

/**
 * Pure syntactic SSRF policy for an Ollama host (no DNS — the route additionally
 * runs the resolving check in providers/probe). Metadata/link-local/reserved
 * literals are blocked and plaintext HTTP is only allowed to local targets.
 * The raw input is never echoed in the reason (it may carry credentials).
 */
export function checkOllamaHost(raw?: string): OllamaHostCheck {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return { ok: true, host: OLLAMA_DEFAULT_HOST };
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : "http://" + trimmed;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return { ok: false, reason: "invalid Ollama host URL" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason: "only http(s) Ollama hosts are allowed" };
  if (url.username || url.password) return { ok: false, reason: "credentials in Ollama host URLs are not allowed" };
  if (url.search || url.hash) return { ok: false, reason: "Ollama host URLs must not carry a query or fragment" };
  const path = url.pathname.replace(/\/+$/, "");
  if (path !== "" && path !== "/v1" && path !== "/api") return { ok: false, reason: "Ollama host must be an origin (optional /v1 or /api suffix)" };
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  if (!hostname) return { ok: false, reason: "invalid Ollama host URL" };
  if (OLLAMA_METADATA_HOSTS.has(hostname)) return { ok: false, reason: "cloud metadata endpoints are blocked" };
  if (/^(fe8|fe9|fea|feb)/i.test(hostname) || /^ff/i.test(hostname) || hostname === "::") return { ok: false, reason: "link-local and reserved addresses are blocked" };
  const v4 = ollamaIpv4(hostname);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname) && !v4) return { ok: false, reason: "invalid Ollama host URL" };
  if (v4 && ollamaIpv4Blocked(v4)) return { ok: false, reason: "link-local and reserved addresses are blocked" };
  const mapped = hostname.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mapped) {
    const hi = parseInt(mapped[1], 16);
    const lo = parseInt(mapped[2], 16);
    const embedded = ollamaIpv4([hi >> 8, hi & 255, lo >> 8, lo & 255].join("."));
    if (embedded && ollamaIpv4Blocked(embedded)) return { ok: false, reason: "link-local and reserved addresses are blocked" };
  }
  const local =
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "host.docker.internal" ||
    hostname === "::1" ||
    (v4 !== null && ollamaIpv4Local(v4));
  if (url.protocol === "http:" && !local) return { ok: false, reason: "HTTPS is required for public Ollama hosts" };
  return { ok: true, host: url.origin };
}

/** OpenAI-compatible base URL used by the openai-chat adapter. */
export function ollamaOpenAiBase(host?: string): string {
  return normalizeOllamaHost(host) + "/v1";
}

/** Native host for a stored profile base URL (`http://host:11434/v1` -> `http://host:11434`). */
export function ollamaNativeHost(baseUrl: string): string {
  return normalizeOllamaHost(baseUrl);
}

export function isOllamaBaseUrl(url: string): boolean {
  try {
    const u = new URL(String(url ?? ""));
    const hostname = u.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
    const local = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "host.docker.internal";
    return local && u.port === "11434";
  } catch {
    return false;
  }
}

/**
 * Strictly native model id. Ollama names are kept verbatim; only an explicit
 * `ollama/` routing prefix is removed so a pasted slug can never be forwarded
 * to a cloud provider.
 */
export function nativeOllamaModelId(raw: string): string {
  const id = String(raw ?? "").trim();
  if (!id) return "";
  return id.replace(/^ollama\//i, "");
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const asString = (v: unknown): string => (typeof v === "string" ? v : "");
const asNumber = (v: unknown): number => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/* ───────────── /api/tags ───────────── */

export type OllamaTagEntry = {
  /** Native Ollama id, exactly as reported (never slugged). */
  id: string;
  name: string;
  sizeBytes: number;
  digest: string;
  modifiedAt: string;
  family: string;
  parameterSize: string;
  quantization: string;
};

export function parseOllamaTags(json: unknown): OllamaTagEntry[] {
  const raw = isRecord(json) && Array.isArray(json.models) ? json.models : [];
  const out: OllamaTagEntry[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = nativeOllamaModelId(asString(item.name) || asString(item.model));
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const details = isRecord(item.details) ? item.details : {};
    out.push({
      id,
      name: id,
      sizeBytes: asNumber(item.size),
      digest: asString(item.digest),
      modifiedAt: asString(item.modified_at),
      family: asString(details.family),
      parameterSize: asString(details.parameter_size),
      quantization: asString(details.quantization_level),
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/* ───────────── /api/show ───────────── */

export type OllamaCapabilities = {
  completion: boolean;
  vision: boolean;
  tools: boolean;
  thinking: boolean;
  embedding: boolean;
  /** Model context window in tokens (0 when unknown). */
  contextWindow: number;
  family: string;
  parameterSize: string;
  quantization: string;
};

/** Families known to accept images even on older Ollama builds without `capabilities`. */
const VISION_FAMILY_HINTS = /llava|vision|bakllava|moondream|minicpm-v|qwen.*vl|gemma3|pixtral|molmo|internvl|llama4/i;

/**
 * Normalizes an `/api/show` response. Modern Ollama reports a `capabilities`
 * array; context length lives in `model_info` (`<arch>.context_length`), with
 * the `parameters` string (`num_ctx N`) as a fallback.
 */
export function parseOllamaShow(json: unknown): OllamaCapabilities {
  const j = isRecord(json) ? json : {};
  const caps = new Set((Array.isArray(j.capabilities) ? j.capabilities : []).map((c) => asString(c).toLowerCase()));
  const details = isRecord(j.details) ? j.details : {};
  const family = asString(details.family) || asString(j.family);
  const info = isRecord(j.model_info) ? j.model_info : {};

  let contextWindow = 0;
  for (const [key, value] of Object.entries(info)) {
    if (!/context_length$/i.test(key)) continue;
    contextWindow = Math.max(contextWindow, asNumber(value));
  }
  if (!contextWindow) {
    const params = asString(j.parameters);
    const m = params.match(/(?:^|\n)\s*num_ctx\s+(\d+)/);
    if (m) contextWindow = asNumber(m[1]);
    else if (isRecord(j.parameters)) contextWindow = asNumber((j.parameters as Record<string, unknown>).num_ctx);
  }

  const vision = caps.has("vision") || (!caps.size && VISION_FAMILY_HINTS.test(family));
  return {
    completion: caps.size ? caps.has("completion") : true,
    vision,
    tools: caps.has("tools"),
    thinking: caps.has("thinking"),
    embedding: caps.has("embedding"),
    contextWindow,
    family,
    parameterSize: asString(details.parameter_size),
    quantization: asString(details.quantization_level),
  };
}

/** Reported-capability descriptor for the shared resolver (source: "reported"). */
export function ollamaCapabilityMeta(caps: OllamaCapabilities) {
  return {
    vision: caps.vision,
    nativeComputerUse: false,
    toolCalling: caps.tools,
    structuredOutput: caps.tools,
    ...(caps.contextWindow > 0 ? { contextWindow: caps.contextWindow } : {}),
  };
}

export const EMPTY_OLLAMA_CAPABILITIES: OllamaCapabilities = {
  completion: true,
  vision: false,
  tools: false,
  thinking: false,
  embedding: false,
  contextWindow: 0,
  family: "",
  parameterSize: "",
  quantization: "",
};

/** Short UI chips for a model's capabilities. */
export function ollamaCapabilityChips(caps: OllamaCapabilities): string[] {
  const chips: string[] = [];
  if (caps.vision) chips.push("vision");
  if (caps.tools) chips.push("tools");
  if (caps.thinking) chips.push("thinking");
  if (caps.embedding) chips.push("embedding");
  if (caps.contextWindow) chips.push(Math.round(caps.contextWindow / 1000) + "k ctx");
  if (caps.parameterSize) chips.push(caps.parameterSize);
  if (caps.quantization) chips.push(caps.quantization);
  return chips;
}

/* ───────────── discovery ───────────── */

export type OllamaModel = OllamaTagEntry & { capabilities: OllamaCapabilities };

export type OllamaDiscovery = {
  host: string;
  online: boolean;
  models: OllamaModel[];
  error?: string;
  latencyMs: number;
  checkedAt: string;
};

export type DiscoverOllamaOptions = {
  host?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Caps capability lookups (each is one /api/show call). */
  maxModels?: number;
  concurrency?: number;
  /** Skip /api/show when only the installed list matters. */
  includeCapabilities?: boolean;
  now?: () => number;
};

/** Bodies larger than this are treated as malformed. The cap is enforced
 * while streaming: checking the length after r.text() would buffer an
 * unbounded body whole first (measured 67,174,400 bytes pulled from a
 * 64 MiB stream before the old post-hoc check ran). */
const MAX_OLLAMA_BODY_BYTES = 2_000_000;

/** Best-effort stream cancel; failure never changes the oversized verdict. */
async function cancelOllamaBody(cancel: () => Promise<void>): Promise<boolean> {
  try {
    await cancel();
    return true;
  } catch {
    return false;
  }
}

/** Read a response body with the byte cap enforced while streaming.
 * Returns null when the body exceeds the cap (stream cancelled past it). */
async function readOllamaBodyCapped(r: Response): Promise<string | null> {
  const declared = Number(r.headers?.get?.("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_OLLAMA_BODY_BYTES) {
    await cancelOllamaBody(() => r.body!.cancel());
    return null;
  }
  if (!r.body?.getReader) {
    // Non-streaming fakes/legacy fetch: cap still checked on the result.
    const text = await r.text().catch(() => "");
    return text.length > MAX_OLLAMA_BODY_BYTES ? null : text;
  }
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_OLLAMA_BODY_BYTES) {
      await cancelOllamaBody(() => reader.cancel());
      return null;
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) { buf.set(chunk, at); at += chunk.byteLength; }
  return new TextDecoder().decode(buf);
}

async function readJsonResponse(fetchImpl: typeof fetch, url: string, init: RequestInit, timeoutMs: number): Promise<{ ok: boolean; status: number; body: unknown; malformed?: boolean }> {
  // Redirects are never followed: a hostile or misconfigured Ollama endpoint must
  // not be able to bounce discovery onto metadata or other internal targets.
  const r = await fetchImpl(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
  if (typeof (r as Response).text === "function") {
    const text = await readOllamaBodyCapped(r).catch(() => "");
    if (text === null) return { ok: false, status: r.status, body: null, malformed: true };
    if (!text) return { ok: r.ok, status: r.status, body: null, malformed: r.ok };
    try {
      return { ok: r.ok, status: r.status, body: JSON.parse(text) as unknown };
    } catch {
      return { ok: r.ok, status: r.status, body: null, malformed: true };
    }
  }
  const body = await r.json().catch(() => null);
  return { ok: r.ok, status: r.status, body, malformed: r.ok && body === null };
}

/**
 * Lists installed Ollama models with capabilities and context windows.
 * Never throws: an unreachable host yields `{ online: false, models: [] }`.
 */
export async function discoverOllama(opts: DiscoverOllamaOptions = {}): Promise<OllamaDiscovery> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? Math.min(30_000, Math.max(500, opts.timeoutMs as number)) : 4000;
  const now = opts.now ?? Date.now;
  const t0 = now();
  const checkedAt = new Date(t0).toISOString();
  const checked = checkOllamaHost(opts.host);
  const host = checked.ok ? checked.host : normalizeOllamaHost(opts.host);
  const offline = (error: string): OllamaDiscovery => ({ host, online: false, models: [], error, latencyMs: Math.max(0, now() - t0), checkedAt });
  if (!checked.ok) return offline("Invalid Ollama host: " + checked.reason);

  let tags: OllamaTagEntry[];
  try {
    const r = await readJsonResponse(fetchImpl, host + "/api/tags", { method: "GET" }, timeoutMs);
    if (!r.ok) return offline(r.malformed && r.status < 300 && r.status >= 200 ? "Ollama returned a malformed response" : r.status === 404 ? "Ollama is running but /api/tags is unavailable" : "Ollama returned HTTP " + r.status);
    if (r.malformed || !isRecord(r.body) || !Array.isArray(r.body.models)) return offline("Ollama returned a malformed response");
    tags = parseOllamaTags(r.body);
  } catch {
    return offline("Ollama is not running at " + host);
  }

  const caps = new Map<string, OllamaCapabilities>();
  if (opts.includeCapabilities !== false && tags.length) {
    const queue = tags.slice(0, Math.max(1, opts.maxModels ?? 60)).map((m) => m.id);
    let next = 0;
    const worker = async () => {
      for (;;) {
        const i = next++;
        if (i >= queue.length) return;
        const id = queue[i];
        try {
          const r = await readJsonResponse(fetchImpl, host + "/api/show", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: id }) }, timeoutMs);
          if (r.ok && !r.malformed) caps.set(id, parseOllamaShow(r.body));
        } catch {
          /* one model's metadata failing must not fail discovery */
        }
      }
    };
    const workers = Math.max(1, Math.min(opts.concurrency ?? 4, queue.length));
    await Promise.all(Array.from({ length: workers }, worker));
  }

  const models = tags.map((m) => ({ ...m, capabilities: caps.get(m.id) ?? { ...EMPTY_OLLAMA_CAPABILITIES } }));
  return { host, online: true, models, latencyMs: Math.max(0, now() - t0), checkedAt };
}

/* ───────────── provider profile payload ───────────── */

export type OllamaProfilePayload = {
  providerId: typeof OLLAMA_PROVIDER_ID;
  protocol: "openai-chat";
  authScheme: "none";
  baseUrl: string;
  model: string;
  models: string[];
  label: string;
  activate: boolean;
};

/**
 * Payload for the existing provider-profile API. Only native ids that Ollama
 * itself reported should be passed in; the helper dedupes and keeps their order.
 */
export function ollamaProfilePayload(input: { host?: string; models: string[]; model?: string; activate?: boolean }): OllamaProfilePayload {
  const models = [...new Set(input.models.map(nativeOllamaModelId).filter(Boolean))];
  const wanted = nativeOllamaModelId(input.model ?? "");
  const model = wanted && models.includes(wanted) ? wanted : models[0] ?? "";
  return {
    providerId: OLLAMA_PROVIDER_ID,
    protocol: "openai-chat",
    authScheme: "none",
    baseUrl: ollamaOpenAiBase(input.host),
    model,
    models,
    label: OLLAMA_PROFILE_LABEL,
    activate: input.activate !== false,
  };
}

/** Chat-capable models (embeddings cannot serve a conversation). */
export function ollamaChatModels(discovery: OllamaDiscovery): OllamaModel[] {
  return discovery.models.filter((m) => !m.capabilities.embedding);
}

/* ───────────── catalog / recommendation / fallback (shared) ───────────── */

/**
 * Model catalog by RAM/VRAM tier, hardware recommendation, fallback ladder
 * and measured-capability tiering live in shared/ollama-catalog.mjs so the
 * setup UI, helper installer, daemon and routing engine share one contract.
 * Tool-calling reliability numbers come only from
 * shared/ollama-tool-harness.mjs runs — never from catalog size.
 */
export {
  OLLAMA_CATALOG, catalogEntry, sizeClass, fitLevel, recommendOllamaModel,
  fallbackLadder, classifyOllamaFailure, planOllamaFallback,
  routingTierForOllamaModel, ollamaCapabilityScore,
  type OllamaCatalogEntry, type HardwareProfile, type FitLevel, type MeasuredScore,
} from "../../../shared/ollama-catalog.mjs";
export { HELPER_OLLAMA_CATALOG, recommendModel, recommendVmSize } from "../../../shared/ollama-catalog.mjs";
export type { OllamaCatalogModel, ModelRecommendation, VmPreset } from "../../../shared/ollama-catalog.mjs";
