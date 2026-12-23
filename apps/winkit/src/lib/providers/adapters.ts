/**
 * Normalized provider adapters (docs/notes/03).
 *
 * Claude Code in the VM speaks the Anthropic Messages API. The host gateway converts each
 * Anthropic request into a CanonicalRequest, lets the selected ProviderAdapter build the
 * upstream request, converts the upstream response/stream into CanonicalStreamEvents, and
 * re-encodes those as Anthropic SSE (encodeAnthropicSSE).
 */

import type { AuthScheme, WireProtocol } from "./detect";

export type CanonicalImage = { mediaType: string; data: string };

export type CanonicalContent =
  | { type: "text"; text: string }
  | { type: "image"; image: CanonicalImage }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; toolUseId: string; text: string; images: CanonicalImage[]; isError?: boolean };

export type CanonicalMessage = { role: "user" | "assistant"; content: CanonicalContent[] };

export type CanonicalTool = { name: string; description?: string; inputSchema: Record<string, unknown> };

export type CanonicalRequest = {
  model: string;
  system: string;
  messages: CanonicalMessage[];
  tools: CanonicalTool[];
  toolChoice?: "auto" | "any" | "none" | { name: string };
  stream: boolean;
  maxTokens: number;
  temperature?: number;
  topP?: number;
  stopSequences?: string[];
  thinking?: { enabled: boolean; budgetTokens: number; effort?: "low" | "medium" | "high" };
  seed?: number | null;
};

export type CanonicalStopReason = "end_turn" | "max_tokens" | "tool_use" | "stop_sequence" | "content_filter";

export type CanonicalStreamEvent =
  | { type: "start"; id?: string; inputTokens?: number }
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool_start"; index: number; id: string; name: string }
  | { type: "tool_delta"; index: number; json: string }
  | { type: "tool_end"; index: number }
  | { type: "usage"; inputTokens?: number; outputTokens?: number; cacheReadTokens?: number }
  | { type: "stop"; reason: CanonicalStopReason }
  | { type: "error"; message: string };

export type HttpRequestSpec = { url: string; method: "POST" | "GET"; headers: Record<string, string>; body?: unknown };

export type AdapterProfile = {
  baseUrl: string;
  apiKey: string;
  authScheme: AuthScheme;
  model?: string;
};

export interface ProviderAdapter {
  protocol: WireProtocol;
  buildRequest(req: CanonicalRequest, profile: AdapterProfile): HttpRequestSpec;
  listModelsRequest(profile: AdapterProfile): HttpRequestSpec;
  parseModels(json: unknown): string[];
  /** Creates a stateful parser that turns upstream SSE payloads (data lines) into canonical events. */
  createStreamParser(): { push(data: string): CanonicalStreamEvent[]; end(): CanonicalStreamEvent[] };
  parseResponse(json: unknown): CanonicalStreamEvent[];
}

/* ───────────── Anthropic request -> canonical ───────────── */

type AnyRec = Record<string, unknown>;
const rec = (v: unknown): AnyRec => (v && typeof v === "object" ? (v as AnyRec) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

function imageFromSource(source: unknown): CanonicalImage | null {
  const s = rec(source);
  if (s.type === "base64" && typeof s.data === "string") return { mediaType: str(s.media_type) || "image/png", data: s.data };
  if (s.type === "url" && typeof s.url === "string") {
    const m = s.url.match(/^data:([^;]+);base64,(.*)$/);
    if (m) return { mediaType: m[1], data: m[2] };
  }
  return null;
}

export function fromAnthropicRequest(body: unknown, defaults: { maxTokens?: number } = {}): CanonicalRequest {
  const b = rec(body);
  const system = typeof b.system === "string" ? b.system : arr(b.system).map((x) => str(rec(x).text)).filter(Boolean).join("\n\n");
  const messages: CanonicalMessage[] = [];
  for (const m of arr(b.messages)) {
    const mm = rec(m);
    const role = mm.role === "assistant" ? "assistant" : "user";
    const blocks = typeof mm.content === "string" ? [{ type: "text", text: mm.content }] : arr(mm.content);
    const content: CanonicalContent[] = [];
    for (const raw of blocks) {
      const x = rec(raw);
      if (x.type === "text" && typeof x.text === "string") content.push({ type: "text", text: x.text });
      else if (x.type === "image") {
        const img = imageFromSource(x.source);
        if (img) content.push({ type: "image", image: img });
      } else if (x.type === "tool_use") content.push({ type: "tool_use", id: str(x.id), name: str(x.name), input: x.input ?? {} });
      else if (x.type === "tool_result") {
        let text = "";
        const images: CanonicalImage[] = [];
        if (typeof x.content === "string") text = x.content;
        else
          for (const c of arr(x.content)) {
            const cc = rec(c);
            if (cc.type === "text") text += (text ? "\n" : "") + str(cc.text);
            else if (cc.type === "image") {
              const img = imageFromSource(cc.source);
              if (img) images.push(img);
            }
          }
        content.push({ type: "tool_result", toolUseId: str(x.tool_use_id), text, images, isError: !!x.is_error });
      }
    }
    messages.push({ role, content });
  }
  const tools: CanonicalTool[] = arr(b.tools)
    .filter((t) => rec(t).input_schema)
    .map((t) => ({ name: str(rec(t).name), description: str(rec(t).description) || undefined, inputSchema: rec(rec(t).input_schema) }));
  const tc = rec(b.tool_choice);
  const toolChoice: CanonicalRequest["toolChoice"] =
    tc.type === "any" ? "any" : tc.type === "none" ? "none" : tc.type === "tool" ? { name: str(tc.name) } : tc.type === "auto" ? "auto" : undefined;
  const thinking = rec(b.thinking);
  return {
    model: str(b.model),
    system,
    messages,
    tools,
    toolChoice,
    stream: !!b.stream,
    maxTokens: Number(b.max_tokens) || defaults.maxTokens || 8192,
    temperature: typeof b.temperature === "number" ? b.temperature : undefined,
    topP: typeof b.top_p === "number" ? b.top_p : undefined,
    stopSequences: Array.isArray(b.stop_sequences) ? (b.stop_sequences as string[]) : undefined,
    thinking: thinking.type === "enabled" ? { enabled: true, budgetTokens: Number(thinking.budget_tokens) || 4096 } : undefined,
  };
}

/* ───────────── helpers ───────────── */

const trimSlash = (u: string) => u.replace(/\/+$/, "");
const dataUrl = (img: CanonicalImage) => "data:" + img.mediaType + ";base64," + img.data;

function authHeaders(profile: AdapterProfile, style: "anthropic" | "bearer" | "google"): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json" };
  if (!profile.apiKey || profile.authScheme === "none" || profile.authScheme === "query") return h;
  if (profile.authScheme === "header") {
    h[style === "google" ? "x-goog-api-key" : "x-api-key"] = profile.apiKey;
    return h;
  }
  if (style === "anthropic") h["x-api-key"] = profile.apiKey;
  else h.authorization = "Bearer " + profile.apiKey;
  return h;
}

function withQueryKey(url: string, profile: AdapterProfile): string {
  if (profile.authScheme !== "query" || !profile.apiKey) return url;
  return url + (url.includes("?") ? "&" : "?") + "key=" + encodeURIComponent(profile.apiKey);
}

const safeJson = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

const stopFromOpenAI = (r: unknown): CanonicalStopReason => (r === "tool_calls" || r === "function_call" ? "tool_use" : r === "length" ? "max_tokens" : r === "content_filter" ? "content_filter" : "end_turn");

const isReasoningModel = (m: string) => /(^|\/)(o\d|gpt-5)/.test(m || "");

/**
 * Chooses max_completion_tokens vs max_tokens from the wire protocol and model capability rather
 * than the upstream hostname: OpenAI reasoning models (o-series, gpt-5) reject max_tokens on chat.
 */
export function usesMaxCompletionTokens(protocol: string, model: string): boolean {
  return (protocol || "openai-chat") === "openai-chat" && isReasoningModel(model);
}

/** Reasoning models reject explicit sampling parameters on OpenAI-family wires. */
export function supportsSamplingParams(protocol: string, model: string): boolean {
  if (protocol === "gemini-native" || protocol === "anthropic") return true;
  return !isReasoningModel(model);
}

/** Extracts reasoning text from string, object ({ text } / { content }) or array deltas. */
export function reasoningText(v: unknown): string {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map(reasoningText).join("");
  if (v && typeof v === "object") {
    const o = v as AnyRec;
    return reasoningText(o.text ?? o.content ?? o.reasoning ?? "");
  }
  return "";
}

/**
 * Upstream usage counts are untrusted (user-configured baseUrls/proxies):
 * a negative or absurd count must never reach receipts, ledgers or the
 * Anthropic-format usage we emit. Implausible reads as 0 = unmeasured,
 * never as a fabricated number. Cap is an estimate with wide headroom
 * (largest context windows are ~10M tokens; one turn cannot use 100M).
 */
export const MAX_USAGE_TOKENS = 100_000_000;
export function usageTokens(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n <= MAX_USAGE_TOKENS ? Math.floor(n) : 0;
}

/** Cached prompt tokens reported by OpenAI-compatible (and similar) usage objects. */
export function cachedTokensFromUsage(u: unknown): number {
  const o = rec(u);
  const v = rec(o.prompt_tokens_details).cached_tokens ?? rec(o.input_tokens_details).cached_tokens ?? o.cache_read_input_tokens ?? o.cached_tokens ?? o.prompt_cache_hit_tokens;
  return usageTokens(v);
}

/** An upstream error delivered inside an HTTP 200 body/SSE frame. */
export function upstreamErrorMessage(j: unknown): string {
  const o = rec(j);
  if (o.error) {
    const e = o.error;
    if (typeof e === "string") return e;
    const er = rec(e);
    return str(er.message) || str(er.msg) || str(er.type) || str(er.code) || "upstream error";
  }
  if (o.type === "error") return str(o.message) || "upstream error";
  return "";
}

const GEMINI_FILTERED = new Set(["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION"]);

/** Maps tool_use ids to tool names so tool results can carry names where protocols need them. */
function toolNames(req: CanonicalRequest): Map<string, string> {
  const m = new Map<string, string>();
  for (const msg of req.messages) for (const c of msg.content) if (c.type === "tool_use") m.set(c.id, c.name);
  return m;
}

/* ───────────── request hardening (ported from claude-cc-bridge) ───────────── */

/**
 * Recursively strips JSON-schema keys strict upstream validators reject ($schema) while leaving
 * every other keyword, including nested properties/definitions/$defs, intact.
 */
export function cleanJsonSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(cleanJsonSchema);
  if (!schema || typeof schema !== "object") return schema;
  const out: AnyRec = {};
  for (const [k, v] of Object.entries(schema as AnyRec)) {
    if (k === "$schema") continue;
    out[k] =
      (k === "properties" || k === "definitions" || k === "$defs") && v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v as AnyRec).map(([pk, pv]) => [pk, cleanJsonSchema(pv)]))
        : cleanJsonSchema(v);
  }
  return out;
}

/** Cleans a tool schema and normalizes `{ type: "object" }` to `properties: {}` (Gemini/Mercury require it). */
export function normalizeToolSchema(schema: unknown): AnyRec {
  const out = rec(cleanJsonSchema(schema));
  if (out.type === "object" && !out.properties) out.properties = {};
  return out;
}

/* ───────────── gemini schema sanitizing ───────────── */

// Gemini v1beta accepts only the OpenAPI 3.0 Schema subset documented on
// FunctionDeclaration.parameters; anything else (additionalProperties, $defs,
// pattern, exclusiveMinimum, ...) fails the whole request with INVALID_ARGUMENT.
const GEMINI_SCHEMA_TYPES = new Set(["string", "number", "integer", "boolean", "array", "object"]);
const GEMINI_FORMATS: Record<string, Set<string>> = {
  string: new Set(["enum", "date-time"]),
  number: new Set(["float", "double"]),
  integer: new Set(["int32", "int64"]),
};

/** Resolves a local JSON pointer ("#/$defs/x", "#/definitions/x", ...) against the root schema. */
function resolveLocalRef(root: unknown, ref: string): unknown {
  if (!ref.startsWith("#")) return undefined;
  let cur: unknown = root;
  for (const raw of ref.slice(1).split("/").filter((p) => p.length > 0)) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(cur)) cur = cur[Number(key)];
    else if (cur && typeof cur === "object") cur = (cur as AnyRec)[key];
    else return undefined;
    if (cur === undefined) return undefined;
  }
  return cur;
}

const nullOnlyType = (t: unknown): boolean =>
  t === "null" || (Array.isArray(t) && t.length > 0 && t.every((x) => x === "null"));

/**
 * Recursively projects a JSON Schema onto the Gemini v1beta Schema subset: drops unsupported
 * keywords, turns union types into `nullable`, inlines local $refs (cycle-safe), maps
 * const/oneOf, and keeps properties/required consistent so Gemini never sees an empty
 * OBJECT or a required name that does not exist.
 */
export function cleanGeminiSchema(schema: unknown, root: unknown = schema, seen: Set<string> = new Set(), depth = 0): AnyRec {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return {};
  if (depth > 24) return { type: "object" };
  const src = schema as AnyRec;
  if (typeof src.$ref === "string") {
    const ref = src.$ref;
    const target = resolveLocalRef(root, ref);
    if (target === undefined || seen.has(ref)) return { type: "object" };
    const next = new Set(seen);
    next.add(ref);
    const out = cleanGeminiSchema(target, root, next, depth + 1);
    if (typeof src.description === "string" && !out.description) out.description = src.description;
    return out;
  }

  const out: AnyRec = {};

  // oneOf/anyOf: Gemini only has anyOf. A nullable union collapses to its non-null branch.
  const union = Array.isArray(src.anyOf) ? src.anyOf : Array.isArray(src.oneOf) ? src.oneOf : null;
  if (union) {
    const nonNull = union.filter((v) => !(v && typeof v === "object" && nullOnlyType((v as AnyRec).type)));
    const hadNull = nonNull.length !== union.length;
    if (nonNull.length === 1) {
      const base = cleanGeminiSchema(nonNull[0], root, seen, depth + 1);
      if (hadNull) base.nullable = true;
      if (typeof src.description === "string" && !base.description) base.description = src.description;
      return base;
    }
    const variants = nonNull.map((v) => cleanGeminiSchema(v, root, seen, depth + 1)).filter((v) => Object.keys(v).length > 0);
    if (variants.length) out.anyOf = variants;
    if (hadNull || !variants.length) out.nullable = true;
    if (!variants.length) out.type = "string";
  }

  // type: Gemini has no union types; ["string","null"] becomes string + nullable.
  let type = "";
  if (Array.isArray(src.type)) {
    const nonNull = src.type.filter((t) => t !== "null");
    if (nonNull.length !== src.type.length || nonNull.length === 0) out.nullable = true;
    type = String(nonNull[0] ?? "string");
  } else if (typeof src.type === "string") {
    type = src.type;
  }
  if (type === "null") {
    type = "string";
    out.nullable = true;
  }
  if (GEMINI_SCHEMA_TYPES.has(type)) out.type = type;

  // format: only values the Schema protobuf documents for that type.
  if (typeof src.format === "string" && out.type && GEMINI_FORMATS[String(out.type)]?.has(src.format)) out.format = src.format;

  if (typeof src.title === "string") out.title = src.title;
  if (typeof src.description === "string") out.description = src.description;
  if (src.nullable === true) out.nullable = true;

  // const: only string constants survive, as a single-value enum.
  if (typeof src.const === "string") {
    out.type = "string";
    out.enum = [src.const];
  }

  if (Array.isArray(src.enum)) {
    const values = src.enum.filter((v) => v !== null);
    if (values.length) {
      out.enum = values;
      if (!out.type) {
        const first = values[0];
        out.type = typeof first === "number" ? (Number.isInteger(first) ? "integer" : "number") : typeof first === "boolean" ? "boolean" : "string";
      }
    }
  }

  for (const key of ["minimum", "maximum"]) {
    const v = src[key];
    if (typeof v === "number" && Number.isFinite(v)) out[key] = v;
  }
  for (const key of ["minItems", "maxItems"]) {
    const v = src[key];
    if (typeof v === "number" && Number.isInteger(v)) out[key] = v;
  }

  if (src.properties && typeof src.properties === "object" && !Array.isArray(src.properties)) {
    const props: AnyRec = {};
    for (const [name, prop] of Object.entries(src.properties as AnyRec)) props[name] = cleanGeminiSchema(prop, root, seen, depth + 1);
    if (Object.keys(props).length && (!out.type || out.type === "object")) {
      out.type = "object";
      out.properties = props;
    }
  }

  if (Array.isArray(src.required)) {
    const props = rec(out.properties);
    const required = src.required.filter((k): k is string => typeof k === "string" && Object.prototype.hasOwnProperty.call(props, k));
    if (required.length) out.required = required;
  }

  const items = Array.isArray(src.items) ? src.items[0] : src.items;
  if (items !== undefined && (!out.type || out.type === "array")) {
    out.type = out.type ?? "array";
    out.items = cleanGeminiSchema(items, root, seen, depth + 1);
  }
  if (out.type === "array" && !out.items) out.items = { type: "string" };

  return out;
}

/** Gemini function parameters: the cleaned schema, `{}` when nothing is representable. */
export function cleanGeminiToolParameters(schema: unknown): AnyRec {
  const out = cleanGeminiSchema(schema);
  return out && typeof out === "object" ? out : {};
}

/** Collapses adjacent text blocks inside one message so merged turns read as one paragraph. */
function coalesceTextBlocks(content: CanonicalContent[]): CanonicalContent[] {
  const out: CanonicalContent[] = [];
  for (const c of content) {
    const prev = out[out.length - 1];
    if (c.type === "text" && prev && prev.type === "text") out[out.length - 1] = { type: "text", text: prev.text + (prev.text && c.text ? "\n\n" : "") + c.text };
    else out.push(c);
  }
  return out;
}

/**
 * Merges consecutive same-role turns. Anthropic allows a user turn after a tool_result (Claude Code
 * sends tool results and follow-up text separately); OpenAI-style wires expect alternating roles.
 * Assistant turns are only merged into a previous assistant message without tool calls, matching
 * claude-cc-bridge.
 */
export function mergeConsecutiveMessages(messages: CanonicalMessage[]): CanonicalMessage[] {
  const out: CanonicalMessage[] = [];
  for (const m of messages) {
    const p = out[out.length - 1];
    if (p && p.role === m.role) {
      const prevHasToolUse = p.content.some((c) => c.type === "tool_use");
      if (m.role === "user" || !prevHasToolUse) {
        p.content = coalesceTextBlocks([...p.content, ...m.content]);
        continue;
      }
    }
    out.push({ role: m.role, content: coalesceTextBlocks([...m.content]) });
  }
  return out;
}

/**
 * Drops trailing assistant prefill turns (Gemini and Mercury reject them) and guarantees the
 * conversation ends with a user turn, appending "Continue." when nothing remains.
 */
export function stripTrailingAssistantPrefill(messages: CanonicalMessage[]): CanonicalMessage[] {
  const out = [...messages];
  const hasToolUse = (m: CanonicalMessage) => m.content.some((c) => c.type === "tool_use");
  while (out.length && out[out.length - 1].role === "assistant" && !hasToolUse(out[out.length - 1])) out.pop();
  if (!out.length || out[out.length - 1].role === "assistant") out.push({ role: "user", content: [{ type: "text", text: "Continue." }] });
  return out;
}

/** Normalizes a canonical request before it is encoded for a non-Anthropic wire. */
export function hardenCanonicalRequest(req: CanonicalRequest): CanonicalRequest {
  return { ...req, messages: stripTrailingAssistantPrefill(mergeConsecutiveMessages(req.messages)) };
}

/** True when any turn carries an image (or image-bearing tool result). */
export function requestHasImages(req: CanonicalRequest): boolean {
  return req.messages.some((m) => m.content.some((c) => c.type === "image" || (c.type === "tool_result" && c.images.length > 0)));
}

/* ───────────── anthropic (pass-through) ───────────── */

export const anthropicAdapter: ProviderAdapter = {
  protocol: "anthropic",
  buildRequest(req, profile) {
    const body: AnyRec = {
      model: req.model || profile.model,
      max_tokens: req.maxTokens,
      stream: req.stream,
      messages: req.messages.map((m) => ({
        role: m.role,
        content: m.content.map((c) => {
          if (c.type === "text") return { type: "text", text: c.text };
          if (c.type === "image") return { type: "image", source: { type: "base64", media_type: c.image.mediaType, data: c.image.data } };
          if (c.type === "tool_use") return { type: "tool_use", id: c.id, name: c.name, input: c.input };
          return {
            type: "tool_result",
            tool_use_id: c.toolUseId,
            is_error: c.isError || undefined,
            content: [...(c.text ? [{ type: "text", text: c.text }] : []), ...c.images.map((i) => ({ type: "image", source: { type: "base64", media_type: i.mediaType, data: i.data } }))],
          };
        }),
      })),
    };
    if (req.system) body.system = req.system;
    if (req.tools.length) body.tools = req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
    if (req.toolChoice) body.tool_choice = typeof req.toolChoice === "object" ? { type: "tool", name: req.toolChoice.name } : { type: req.toolChoice };
    if (req.thinking?.enabled) {
      body.thinking = { type: "enabled", budget_tokens: req.thinking.budgetTokens };
      body.max_tokens = Math.max(req.maxTokens, req.thinking.budgetTokens + 1024);
    } else {
      if (req.temperature !== undefined) body.temperature = req.temperature;
      if (req.topP !== undefined) body.top_p = req.topP;
    }
    if (req.stopSequences?.length) body.stop_sequences = req.stopSequences;
    let base = trimSlash(profile.baseUrl || "https://api.anthropic.com");
    base = base.replace(/\/v1$/i, "");
    return { url: withQueryKey(base + "/v1/messages", profile), method: "POST", headers: { ...authHeaders(profile, "anthropic"), "anthropic-version": "2023-06-01" }, body };
  },
  listModelsRequest(profile) {
    let base = trimSlash(profile.baseUrl || "https://api.anthropic.com").replace(/\/v1$/i, "");
    return { url: withQueryKey(base + "/v1/models", profile), method: "GET", headers: { ...authHeaders(profile, "anthropic"), "anthropic-version": "2023-06-01" } };
  },
  parseModels(json) {
    return arr(rec(json).data).map((m) => str(rec(m).id)).filter(Boolean);
  },
  createStreamParser() {
    const toolBlocks = new Set<number>();
    let sawTerminal = false;
    return {
      push(data) {
        const j = rec(safeJson(data));
        const upstreamError = upstreamErrorMessage(j);
        if (upstreamError) { sawTerminal = true; return [{ type: "error", message: upstreamError }]; }
        const out: CanonicalStreamEvent[] = [];
        if (j.type === "message_start") {
          const msg = rec(j.message);
          out.push({ type: "start", id: str(msg.id), inputTokens: usageTokens(rec(msg.usage).input_tokens) });
        } else if (j.type === "content_block_start") {
          const cb = rec(j.content_block);
          if (cb.type === "tool_use") { toolBlocks.add(Number(j.index) || 0); out.push({ type: "tool_start", index: Number(j.index) || 0, id: str(cb.id), name: str(cb.name) }); }
          else if (cb.type === "text" && cb.text) out.push({ type: "text", text: str(cb.text) });
        } else if (j.type === "content_block_delta") {
          const d = rec(j.delta);
          if (d.type === "text_delta") out.push({ type: "text", text: str(d.text) });
          else if (d.type === "thinking_delta") out.push({ type: "thinking", text: str(d.thinking) });
          else if (d.type === "input_json_delta") out.push({ type: "tool_delta", index: Number(j.index) || 0, json: str(d.partial_json) });
        } else if (j.type === "content_block_stop") {
          if (toolBlocks.delete(Number(j.index) || 0)) out.push({ type: "tool_end", index: Number(j.index) || 0 });
        } else if (j.type === "message_delta") {
          const u = rec(j.usage);
          if (u.output_tokens !== undefined) out.push({ type: "usage", outputTokens: usageTokens(u.output_tokens) });
          const sr = rec(j.delta).stop_reason;
          if (sr) { sawTerminal = true; out.push({ type: "stop", reason: sr === "tool_use" ? "tool_use" : sr === "max_tokens" ? "max_tokens" : sr === "stop_sequence" ? "stop_sequence" : sr === "refusal" ? "content_filter" : "end_turn" }); }
        } else if (j.type === "message_stop") sawTerminal = true;
        return out;
      },
      end: () => (sawTerminal ? [] : [{ type: "error", message: "upstream stream ended before completion (truncated)" }]),
    };
  },
  parseResponse(json) {
    const j = rec(json);
    const upstreamError = upstreamErrorMessage(j);
    if (upstreamError) return [{ type: "error", message: upstreamError }];
    const out: CanonicalStreamEvent[] = [{ type: "start", id: str(j.id), inputTokens: usageTokens(rec(j.usage).input_tokens) }];
    let idx = 0;
    for (const raw of arr(j.content)) {
      const c = rec(raw);
      if (c.type === "text") out.push({ type: "text", text: str(c.text) });
      else if (c.type === "thinking") out.push({ type: "thinking", text: str(c.thinking) });
      else if (c.type === "tool_use") {
        out.push({ type: "tool_start", index: idx, id: str(c.id), name: str(c.name) });
        out.push({ type: "tool_delta", index: idx, json: JSON.stringify(c.input ?? {}) });
        out.push({ type: "tool_end", index: idx });
        idx++;
      }
    }
    out.push({ type: "usage", outputTokens: usageTokens(rec(j.usage).output_tokens) });
    const sr = j.stop_reason;
    out.push({ type: "stop", reason: sr === "tool_use" ? "tool_use" : sr === "max_tokens" ? "max_tokens" : sr === "refusal" ? "content_filter" : "end_turn" });
    return out;
  },
};

/* ───────────── openai chat completions ───────────── */

export const openaiChatAdapter: ProviderAdapter = {
  protocol: "openai-chat",
  buildRequest(rawReq, profile) {
    const req = hardenCanonicalRequest(rawReq);
    const messages: AnyRec[] = [];
    if (req.system) messages.push({ role: "system", content: req.system });
    for (const m of req.messages) {
      if (m.role === "assistant") {
        const text = m.content.filter((c) => c.type === "text").map((c) => (c as { text: string }).text).join("");
        const calls = m.content.filter((c) => c.type === "tool_use").map((c) => {
          const t = c as { id: string; name: string; input: unknown };
          return { id: t.id, type: "function", function: { name: t.name, arguments: JSON.stringify(t.input ?? {}) } };
        });
        const msg: AnyRec = { role: "assistant", content: text || (calls.length ? null : "") };
        if (calls.length) msg.tool_calls = calls;
        messages.push(msg);
        continue;
      }
      const trailing: AnyRec[] = [];
      for (const c of m.content) {
        if (c.type === "tool_result") {
          messages.push({ role: "tool", tool_call_id: c.toolUseId, content: (c.isError ? "Error: " : "") + (c.text || (c.images.length ? "(image below)" : "(no output)")) });
          for (const img of c.images) trailing.push({ type: "image_url", image_url: { url: dataUrl(img) } });
        } else if (c.type === "text" && c.text) trailing.push({ type: "text", text: c.text });
        else if (c.type === "image") trailing.push({ type: "image_url", image_url: { url: dataUrl(c.image) } });
      }
      if (trailing.length) messages.push({ role: "user", content: trailing.every((p) => p.type === "text") ? trailing.map((p) => p.text).join("\n\n") : trailing });
    }
    const model = req.model || profile.model || "";
    const body: AnyRec = { model, messages, stream: req.stream };
    if (usesMaxCompletionTokens("openai-chat", model)) body.max_completion_tokens = req.maxTokens;
    else body.max_tokens = req.maxTokens;
    if (req.stream) body.stream_options = { include_usage: true };
    const reasoningModel = !supportsSamplingParams("openai-chat", model);
    if (req.temperature !== undefined && !reasoningModel) body.temperature = req.temperature;
    if (req.topP !== undefined && !reasoningModel) body.top_p = req.topP;
    if (req.thinking?.enabled && reasoningModel && req.thinking.effort) body.reasoning_effort = req.thinking.effort;
    if (req.stopSequences?.length) body.stop = req.stopSequences.slice(0, 4);
    if (req.seed !== undefined && req.seed !== null) body.seed = req.seed;
    if (req.tools.length) {
      body.tools = req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description ?? "", parameters: normalizeToolSchema(t.inputSchema) } }));
      if (req.toolChoice) body.tool_choice = req.toolChoice === "any" ? "required" : typeof req.toolChoice === "object" ? { type: "function", function: { name: req.toolChoice.name } } : req.toolChoice;
    }
    return { url: withQueryKey(trimSlash(profile.baseUrl) + "/chat/completions", profile), method: "POST", headers: authHeaders(profile, "bearer"), body };
  },
  listModelsRequest(profile) {
    return { url: withQueryKey(trimSlash(profile.baseUrl) + "/models", profile), method: "GET", headers: authHeaders(profile, "bearer") };
  },
  parseModels(json) {
    const j = rec(json);
    return arr(j.data ?? j.models).map((m) => str(rec(m).id ?? rec(m).name)).filter(Boolean);
  },
  createStreamParser() {
    type ToolState = { id: string; name: string; started: boolean; buffered: string[] };
    const tools = new Map<number, ToolState>();
    let finish: unknown = null;
    let sawTool = false;
    let sawRefusal = false;
    let sawAny = false;
    let sawError = false;
    const flushTools = (out: CanonicalStreamEvent[]) => {
      for (const [k, t] of tools) {
        if (t.started) continue;
        t.started = true;
        out.push({ type: "tool_start", index: k, id: t.id, name: t.name });
        for (const json of t.buffered) out.push({ type: "tool_delta", index: k, json });
        t.buffered = [];
      }
    };
    return {
      push(data) {
        if (data.trim() === "[DONE]") { sawAny = true; return []; }
        const j = rec(safeJson(data));
        const upstreamError = upstreamErrorMessage(j);
        if (upstreamError) { sawError = true; return [{ type: "error", message: upstreamError }]; }
        if (Object.keys(j).length) sawAny = true;
        const out: CanonicalStreamEvent[] = [];
        const usage = rec(j.usage);
        if (usage.prompt_tokens !== undefined || usage.completion_tokens !== undefined) out.push({ type: "usage", inputTokens: usageTokens(usage.prompt_tokens), outputTokens: usageTokens(usage.completion_tokens), cacheReadTokens: cachedTokensFromUsage(usage) });
        const ch = rec(arr(j.choices)[0]);
        const d = rec(ch.delta);
        const reasoning = reasoningText(d.reasoning_content ?? d.reasoning ?? d.reasoning_details);
        if (reasoning) out.push({ type: "thinking", text: reasoning });
        if (typeof d.content === "string" && d.content) out.push({ type: "text", text: d.content });
        if (typeof d.refusal === "string" && d.refusal) { sawRefusal = true; out.push({ type: "text", text: d.refusal }); }
        for (const raw of arr(d.tool_calls)) {
          const tc = rec(raw);
          const k = tc.index === undefined ? 0 : Number(tc.index);
          const fn = rec(tc.function);
          let t = tools.get(k);
          if (!t || (tc.id && t.id !== tc.id && t.started)) {
            t = { id: str(tc.id) || "call_" + k, name: "", started: false, buffered: [] };
            tools.set(k, t);
            sawTool = true;
          }
          if (tc.id && !t.started) t.id = str(tc.id);
          // Compat providers may split the tool name across deltas; hold
          // tool_start (and buffer argument deltas) until a delta arrives
          // without a name fragment, finish_reason, or end().
          if (typeof fn.name === "string" && fn.name) t.name += fn.name;
          else if (!t.started && t.name) flushTools(out);
          if (typeof fn.arguments === "string" && fn.arguments) {
            if (t.started) out.push({ type: "tool_delta", index: k, json: fn.arguments });
            else t.buffered.push(fn.arguments);
          }
        }
        if (ch.finish_reason) { finish = ch.finish_reason; flushTools(out); }
        return out;
      },
      end() {
        if (sawError) return [];
        if (!sawAny) return [{ type: "error", message: "upstream stream ended before completion (truncated)" }];
        const out: CanonicalStreamEvent[] = [];
        flushTools(out);
        out.push({ type: "stop", reason: sawTool ? "tool_use" : sawRefusal ? "content_filter" : stopFromOpenAI(finish) });
        return out;
      },
    };
  },
  parseResponse(json) {
    const j = rec(json);
    const upstreamError = upstreamErrorMessage(j);
    if (upstreamError) return [{ type: "error", message: upstreamError }];
    const ch = rec(arr(j.choices)[0]);
    const m = rec(ch.message);
    const out: CanonicalStreamEvent[] = [{ type: "start", id: str(j.id) }];
    const reasoning = reasoningText(m.reasoning_content ?? m.reasoning ?? m.reasoning_details);
    if (reasoning) out.push({ type: "thinking", text: reasoning });
    if (typeof m.content === "string" && m.content) out.push({ type: "text", text: m.content });
    const refusal = typeof m.refusal === "string" && m.refusal ? m.refusal : "";
    if (refusal) out.push({ type: "text", text: refusal });
    let i = 0;
    for (const raw of arr(m.tool_calls)) {
      const tc = rec(raw);
      const fn = rec(tc.function);
      out.push({ type: "tool_start", index: i, id: str(tc.id) || "call_" + i, name: str(fn.name) });
      out.push({ type: "tool_delta", index: i, json: str(fn.arguments) || "{}" });
      out.push({ type: "tool_end", index: i });
      i++;
    }
    const u = rec(j.usage);
    out.push({ type: "usage", inputTokens: usageTokens(u.prompt_tokens), outputTokens: usageTokens(u.completion_tokens), cacheReadTokens: cachedTokensFromUsage(u) });
    out.push({ type: "stop", reason: i ? "tool_use" : refusal ? "content_filter" : stopFromOpenAI(ch.finish_reason) });
    return out;
  },
};

/* ───────────── openai responses ───────────── */

export const openaiResponsesAdapter: ProviderAdapter = {
  protocol: "openai-responses",
  buildRequest(rawReq, profile) {
    const req = hardenCanonicalRequest(rawReq);
    const input: AnyRec[] = [];
    for (const m of req.messages) {
      const parts: AnyRec[] = [];
      const flush = () => {
        if (parts.length) input.push({ role: m.role, content: parts.splice(0) });
      };
      for (const c of m.content) {
        if (c.type === "text" && c.text) parts.push({ type: m.role === "assistant" ? "output_text" : "input_text", text: c.text });
        else if (c.type === "image" && m.role === "user") parts.push({ type: "input_image", image_url: dataUrl(c.image) });
        else if (c.type === "tool_use") {
          flush();
          input.push({ type: "function_call", call_id: c.id, name: c.name, arguments: JSON.stringify(c.input ?? {}) });
        } else if (c.type === "tool_result") {
          flush();
          input.push({ type: "function_call_output", call_id: c.toolUseId, output: (c.isError ? "Error: " : "") + (c.text || "(no output)") });
          for (const img of c.images) parts.push({ type: "input_image", image_url: dataUrl(img) });
        }
      }
      flush();
    }
    const model = req.model || profile.model || "";
    const body: AnyRec = { model, input, stream: req.stream, max_output_tokens: req.maxTokens, store: false };
    if (req.system) body.instructions = req.system;
    const reasoningModel = !supportsSamplingParams("openai-responses", model);
    if (req.thinking?.enabled && reasoningModel) body.reasoning = { effort: req.thinking.effort ?? "medium", summary: "auto" };
    else {
      if (req.temperature !== undefined && !reasoningModel) body.temperature = req.temperature;
      if (req.topP !== undefined && !reasoningModel) body.top_p = req.topP;
    }
    if (req.tools.length) {
      body.tools = req.tools.map((t) => ({ type: "function", name: t.name, description: t.description ?? "", parameters: normalizeToolSchema(t.inputSchema) }));
      if (req.toolChoice) body.tool_choice = req.toolChoice === "any" ? "required" : typeof req.toolChoice === "object" ? { type: "function", name: req.toolChoice.name } : req.toolChoice;
    }
    return { url: withQueryKey(trimSlash(profile.baseUrl) + "/responses", profile), method: "POST", headers: authHeaders(profile, "bearer"), body };
  },
  listModelsRequest(profile) {
    return { url: withQueryKey(trimSlash(profile.baseUrl) + "/models", profile), method: "GET", headers: authHeaders(profile, "bearer") };
  },
  parseModels(json) {
    return arr(rec(json).data).map((m) => str(rec(m).id)).filter(Boolean);
  },
  createStreamParser() {
    const indexByItem = new Map<string, number>();
    let next = 0;
    let sawTool = false;
    let sawRefusal = false;
    let incomplete = false;
    let sawTerminal = false;
    return {
      push(data) {
        const j = rec(safeJson(data));
        const upstreamError = upstreamErrorMessage(j);
        if (upstreamError && j.type !== "response.failed") { sawTerminal = true; return [{ type: "error", message: upstreamError }]; }
        const out: CanonicalStreamEvent[] = [];
        switch (j.type) {
          case "response.created":
            out.push({ type: "start", id: str(rec(j.response).id) });
            break;
          case "response.output_text.delta":
            if (j.delta) out.push({ type: "text", text: str(j.delta) });
            break;
          case "response.refusal.delta":
            if (j.delta) { sawRefusal = true; out.push({ type: "text", text: str(j.delta) }); }
            break;
          case "response.reasoning_summary_text.delta":
          case "response.reasoning_text.delta":
            if (j.delta) out.push({ type: "thinking", text: str(j.delta) });
            break;
          case "response.output_item.added": {
            const item = rec(j.item);
            if (item.type === "function_call") {
              const idx = next++;
              indexByItem.set(str(item.id), idx);
              sawTool = true;
              out.push({ type: "tool_start", index: idx, id: str(item.call_id) || str(item.id), name: str(item.name) });
              if (item.arguments) out.push({ type: "tool_delta", index: idx, json: str(item.arguments) });
            }
            break;
          }
          case "response.function_call_arguments.delta": {
            const idx = indexByItem.get(str(j.item_id));
            if (idx !== undefined && j.delta) out.push({ type: "tool_delta", index: idx, json: str(j.delta) });
            break;
          }
          case "response.output_item.done": {
            const idx = indexByItem.get(str(rec(j.item).id));
            if (idx !== undefined) out.push({ type: "tool_end", index: idx });
            break;
          }
          case "response.completed":
          case "response.incomplete": {
            const r = rec(j.response);
            const u = rec(r.usage);
            if (j.type === "response.incomplete") incomplete = true;
            out.push({ type: "usage", inputTokens: usageTokens(u.input_tokens), outputTokens: usageTokens(u.output_tokens), cacheReadTokens: cachedTokensFromUsage(u) });
            const filtered = rec(r.incomplete_details).reason === "content_filter";
            sawTerminal = true;
            out.push({ type: "stop", reason: sawTool ? "tool_use" : sawRefusal || (incomplete && filtered) ? "content_filter" : incomplete ? "max_tokens" : "end_turn" });
            break;
          }
          case "error":
          case "response.failed":
            sawTerminal = true;
            out.push({ type: "error", message: upstreamErrorMessage(j) || str(rec(rec(j.response).error).message) || "upstream response failed" });
            break;
        }
        return out;
      },
      end: () => (sawTerminal ? [] : [{ type: "error", message: "upstream stream ended before completion (truncated)" }]),
    };
  },
  parseResponse(json) {
    const j = rec(json);
    const upstreamError = upstreamErrorMessage(j) ||
      (j.status === "failed" ? str(rec(j.error).message) || "upstream response failed" : "");
    if (upstreamError) return [{ type: "error", message: upstreamError }];
    const out: CanonicalStreamEvent[] = [{ type: "start", id: str(j.id) }];
    let i = 0;
    let sawRefusal = false;
    for (const raw of arr(j.output)) {
      const item = rec(raw);
      if (item.type === "message") {
        for (const c of arr(item.content)) {
          if (rec(c).type === "output_text") out.push({ type: "text", text: str(rec(c).text) });
          else if (rec(c).type === "refusal" && str(rec(c).refusal)) { sawRefusal = true; out.push({ type: "text", text: str(rec(c).refusal) }); }
        }
      } else if (item.type === "reasoning") {
        for (const c of arr(item.summary)) out.push({ type: "thinking", text: str(rec(c).text) });
      } else if (item.type === "function_call") {
        out.push({ type: "tool_start", index: i, id: str(item.call_id) || str(item.id), name: str(item.name) });
        out.push({ type: "tool_delta", index: i, json: str(item.arguments) || "{}" });
        out.push({ type: "tool_end", index: i });
        i++;
      }
    }
    const u = rec(j.usage);
    out.push({ type: "usage", inputTokens: usageTokens(u.input_tokens), outputTokens: usageTokens(u.output_tokens) });
    out.push({ type: "stop", reason: i ? "tool_use" : sawRefusal || rec(j.incomplete_details).reason === "content_filter" ? "content_filter" : j.status === "incomplete" ? "max_tokens" : "end_turn" });
    return out;
  },
};

/* ───────────── gemini native ───────────── */

export const geminiNativeAdapter: ProviderAdapter = {
  protocol: "gemini-native",
  buildRequest(rawReq, profile) {
    const req = hardenCanonicalRequest(rawReq);
    const names = toolNames(req);
    const plainArgs = (v: unknown): AnyRec => (v && typeof v === "object" && !Array.isArray(v) ? (v as AnyRec) : {});
    const contents: AnyRec[] = [];
    for (const m of req.messages) {
      const parts: AnyRec[] = [];
      for (const c of m.content) {
        if (c.type === "text" && c.text) parts.push({ text: c.text });
        else if (c.type === "image" && c.image.data) parts.push({ inlineData: { mimeType: c.image.mediaType, data: c.image.data } });
        else if (c.type === "tool_use") parts.push({ functionCall: { name: c.name, args: plainArgs(c.input) } });
        else if (c.type === "tool_result") {
          parts.push({ functionResponse: { name: names.get(c.toolUseId) ?? "tool", response: { [c.isError ? "error" : "result"]: c.text || "(no output)" } } });
          for (const img of c.images) if (img.data) parts.push({ inlineData: { mimeType: img.mediaType, data: img.data } });
        }
      }
      if (parts.length) contents.push({ role: m.role === "assistant" ? "model" : "user", parts });
    }
    if (!contents.length) contents.push({ role: "user", parts: [{ text: "Continue." }] });
    const gen: AnyRec = { maxOutputTokens: req.maxTokens };
    if (req.thinking?.enabled) gen.thinkingConfig = { thinkingBudget: req.thinking.budgetTokens, includeThoughts: true };
    else {
      if (req.temperature !== undefined) gen.temperature = req.temperature;
      if (req.topP !== undefined) gen.topP = req.topP;
    }
    if (req.stopSequences?.length) gen.stopSequences = req.stopSequences;
    const body: AnyRec = { contents, generationConfig: gen };
    if (req.system) body.systemInstruction = { parts: [{ text: req.system }] };
    if (req.tools.length) {
      body.tools = [{
        functionDeclarations: req.tools.map((t) => {
          const declaration: AnyRec = { name: t.name, description: t.description ?? "" };
          const parameters = cleanGeminiToolParameters(t.inputSchema);
          // Gemini rejects `parameters` for an OBJECT schema with no properties (and an
          // empty Schema carries no information), so leave the field off entirely.
          const emptyObject = parameters.type === "object" && Object.keys(rec(parameters.properties)).length === 0;
          if (Object.keys(parameters).length && !emptyObject) declaration.parameters = parameters;
          return declaration;
        }),
      }];
      if (req.toolChoice) {
        const fcc: AnyRec = { mode: req.toolChoice === "none" ? "NONE" : req.toolChoice === "any" ? "ANY" : "AUTO" };
        if (typeof req.toolChoice === "object") fcc.allowedFunctionNames = [req.toolChoice.name];
        body.toolConfig = { functionCallingConfig: fcc };
      }
    }
    let base = trimSlash(profile.baseUrl || "https://generativelanguage.googleapis.com/v1beta");
    if (!/\/v1(beta)?$/.test(base)) base += "/v1beta";
    const model = (req.model || profile.model || "").replace(/^models\//, "");
    const action = req.stream ? ":streamGenerateContent?alt=sse" : ":generateContent";
    return { url: withQueryKey(base + "/models/" + encodeURIComponent(model) + action, profile), method: "POST", headers: authHeaders(profile, "google"), body };
  },
  listModelsRequest(profile) {
    let base = trimSlash(profile.baseUrl || "https://generativelanguage.googleapis.com/v1beta");
    if (!/\/v1(beta)?$/.test(base)) base += "/v1beta";
    return { url: withQueryKey(base + "/models", profile), method: "GET", headers: authHeaders(profile, "google") };
  },
  parseModels(json) {
    return arr(rec(json).models).map((m) => str(rec(m).name).replace(/^models\//, "")).filter(Boolean);
  },
  createStreamParser() {
    let toolIndex = 0;
    let sawTool = false;
    let blocked = false;
    let finish = "";
    let usage: CanonicalStreamEvent | null = null;
    let sawAny = false;
    let sawError = false;
    return {
      push(data) {
        const j = rec(safeJson(data));
        const upstreamError = upstreamErrorMessage(j);
        if (upstreamError) { sawError = true; return [{ type: "error", message: upstreamError }]; }
        if (Object.keys(j).length) sawAny = true;
        const out: CanonicalStreamEvent[] = [];
        const blockReason = str(rec(j.promptFeedback).blockReason);
        if (blockReason && blockReason !== "BLOCK_REASON_UNSPECIFIED") blocked = true;
        const cand = rec(arr(j.candidates)[0]);
        for (const raw of arr(rec(cand.content).parts)) {
          const p = rec(raw);
          if (typeof p.text === "string" && p.text) out.push(p.thought ? { type: "thinking", text: p.text } : { type: "text", text: p.text });
          const fc = rec(p.functionCall);
          if (p.functionCall) {
            const idx = toolIndex++;
            sawTool = true;
            out.push({ type: "tool_start", index: idx, id: str(fc.id) || "call_" + idx + "_" + Math.random().toString(36).slice(2, 8), name: str(fc.name) });
            out.push({ type: "tool_delta", index: idx, json: JSON.stringify(fc.args ?? {}) });
            out.push({ type: "tool_end", index: idx });
          }
        }
        if (cand.finishReason) finish = str(cand.finishReason);
        const u = rec(j.usageMetadata);
        if (u.promptTokenCount !== undefined || u.candidatesTokenCount !== undefined) usage = { type: "usage", inputTokens: usageTokens(u.promptTokenCount), outputTokens: (usageTokens(u.candidatesTokenCount)) + (usageTokens(u.thoughtsTokenCount)), cacheReadTokens: usageTokens(u.cachedContentTokenCount) };
        return out;
      },
      end() {
        if (sawError) return [];
        if (!sawAny) return [{ type: "error", message: "upstream stream ended before completion (truncated)" }];
        const out: CanonicalStreamEvent[] = [];
        if (usage) out.push(usage);
        out.push({ type: "stop", reason: sawTool ? "tool_use" : blocked || GEMINI_FILTERED.has(finish) ? "content_filter" : finish === "MAX_TOKENS" ? "max_tokens" : "end_turn" });
        return out;
      },
    };
  },
  parseResponse(json) {
    const parser = this.createStreamParser();
    return [...parser.push(JSON.stringify(json)), ...parser.end()];
  },
};

export const ADAPTERS: Record<WireProtocol, ProviderAdapter> = {
  anthropic: anthropicAdapter,
  "openai-chat": openaiChatAdapter,
  "openai-responses": openaiResponsesAdapter,
  "gemini-native": geminiNativeAdapter,
};

export const adapterFor = (protocol: string): ProviderAdapter => ADAPTERS[(protocol as WireProtocol) in ADAPTERS ? (protocol as WireProtocol) : "openai-chat"];

/* ───────────── canonical events -> Anthropic ───────────── */

export type AnthropicSSE = { event: string; data: AnyRec };

/**
 * Stateful encoder producing Anthropic SSE events. Thinking is surfaced as text (Claude Code
 * does not need upstream thought signatures to continue a tool loop through this gateway).
 */
export function createAnthropicSSEEncoder(model: string) {
  const rid = () => Math.random().toString(36).slice(2, 14);
  let started = false;
  let blockIndex = -1;
  let open: "text" | "tool" | null = null;
  let openTool: number | null = null;
  const toolBlocks = new Map<number, number>();
  // Parallel tool calls arrive interleaved; Anthropic SSE blocks are sequential, so deltas for a
  // tool that is not currently open are buffered and flushed when that tool's block is emitted.
  const toolState = new Map<number, { id: string; name: string; pending: string[]; started: boolean; ended: boolean }>();
  const toolQueue: number[] = [];
  let sawTool = false;
  let inputTokens = 0;
  let outputTokens = 0;
  let stop: CanonicalStopReason | null = null;
  let textChars = 0;
  let cacheReadTokens = 0;
  let error = "";

  const start = (out: AnthropicSSE[]) => {
    if (started) return;
    started = true;
    out.push({ event: "message_start", data: { type: "message_start", message: { id: "msg_" + rid(), type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: inputTokens, output_tokens: 0 } } } });
  };
  const close = (out: AnthropicSSE[]) => {
    if (!open) return;
    out.push({ event: "content_block_stop", data: { type: "content_block_stop", index: blockIndex } });
    open = null;
    openTool = null;
  };
  const rawDelta = (out: AnthropicSSE[], index: number, json: string) => {
    const idx = toolBlocks.get(index);
    if (idx === undefined) return;
    out.push({ event: "content_block_delta", data: { type: "content_block_delta", index: idx, delta: { type: "input_json_delta", partial_json: json } } });
  };
  const openToolBlock = (out: AnthropicSSE[], index: number) => {
    const st = toolState.get(index);
    if (!st) return;
    close(out);
    blockIndex++;
    open = "tool";
    openTool = index;
    toolBlocks.set(index, blockIndex);
    out.push({ event: "content_block_start", data: { type: "content_block_start", index: blockIndex, content_block: { type: "tool_use", id: st.id, name: st.name, input: {} } } });
  };
  /** Drains buffered deltas for the open tool, then opens the next queued tool when possible. */
  const pump = (out: AnthropicSSE[]) => {
    if (open === "tool" && openTool !== null) {
      const finished = openTool;
      const cur = toolState.get(finished);
      if (cur) {
        for (const json of cur.pending.splice(0)) rawDelta(out, finished, json);
        if (!cur.ended) return;
      }
      close(out);
      const at = toolQueue.indexOf(finished);
      if (at >= 0) toolQueue.splice(at, 1);
    }
    while (toolQueue.length) {
      const next = toolQueue[0];
      const st = toolState.get(next);
      if (!st || !st.started) {
        toolQueue.shift();
        continue;
      }
      if (open !== "tool" || openTool !== next) openToolBlock(out, next);
      for (const json of st.pending.splice(0)) rawDelta(out, next, json);
      if (!st.ended) return;
      close(out);
      toolQueue.shift();
    }
  };
  const ensureTool = (index: number, id = "call_" + index, name = "") => {
    let st = toolState.get(index);
    if (!st || st.ended) {
      st = { id, name, pending: [], started: true, ended: false };
      toolState.set(index, st);
      toolQueue.push(index);
    }
    if (id && id !== "call_" + index) st.id = id;
    if (name) st.name = name;
    return st;
  };

  return {
    push(events: CanonicalStreamEvent[]): AnthropicSSE[] {
      const out: AnthropicSSE[] = [];
      for (const ev of events) {
        if (ev.type === "start") {
          if (usageTokens(ev.inputTokens)) inputTokens = usageTokens(ev.inputTokens);
          start(out);
          continue;
        }
        start(out);
        if (ev.type === "text" || ev.type === "thinking") {
          if (open !== "text") {
            close(out);
            blockIndex++;
            open = "text";
            out.push({ event: "content_block_start", data: { type: "content_block_start", index: blockIndex, content_block: { type: "text", text: "" } } });
          }
          textChars += ev.text.length;
          out.push({ event: "content_block_delta", data: { type: "content_block_delta", index: blockIndex, delta: { type: "text_delta", text: ev.text } } });
        } else if (ev.type === "tool_start") {
          sawTool = true;
          ensureTool(ev.index, ev.id, ev.name);
          pump(out);
        } else if (ev.type === "tool_delta") {
          const st = ensureTool(ev.index);
          st.pending.push(ev.json);
          pump(out);
        } else if (ev.type === "tool_end") {
          const st = toolState.get(ev.index);
          if (st) {
            st.ended = true;
            pump(out);
          }
        } else if (ev.type === "usage") {
          if (usageTokens(ev.inputTokens)) inputTokens = usageTokens(ev.inputTokens);
          if (usageTokens(ev.outputTokens)) outputTokens = usageTokens(ev.outputTokens);
          if (usageTokens(ev.cacheReadTokens)) cacheReadTokens = usageTokens(ev.cacheReadTokens);
        } else if (ev.type === "stop") {
          stop = ev.reason;
        } else if (ev.type === "error" && !error) {
          error = ev.message || "upstream error";
          close(out);
          out.push({ event: "error", data: { type: "error", error: { type: "api_error", message: error } } });
        }
      }
      return out;
    },
    get errored(): boolean {
      return !!error;
    },
    end(): AnthropicSSE[] {
      const out: AnthropicSSE[] = [];
      // An upstream error already terminated the stream: never follow it with a normal message_stop.
      if (error) return out;
      start(out);
      // Flush any tool calls still buffered behind the one that was open.
      for (const st of toolState.values()) st.ended = true;
      pump(out);
      close(out);
      if (blockIndex < 0) {
        out.push({ event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } });
        out.push({ event: "content_block_stop", data: { type: "content_block_stop", index: 0 } });
      }
      const reason = sawTool ? "tool_use" : stop ?? "end_turn";
      const usage: AnyRec = { input_tokens: inputTokens, output_tokens: outputTokens || Math.ceil(textChars / 4) };
      if (cacheReadTokens) usage.cache_read_input_tokens = cacheReadTokens;
      out.push({ event: "message_delta", data: { type: "message_delta", delta: { stop_reason: reason, stop_sequence: null }, usage } });
      out.push({ event: "message_stop", data: { type: "message_stop" } });
      return out;
    },
  };
}

export function encodeAnthropicSSE(events: AnthropicSSE[]): string {
  return events.map((e) => "event: " + e.event + "\ndata: " + JSON.stringify(e.data) + "\n\n").join("");
}

/** Non-streaming Anthropic message assembled from canonical events. */
export function canonicalToAnthropicMessage(events: CanonicalStreamEvent[], model: string): AnyRec {
  const content: AnyRec[] = [];
  const tools = new Map<number, { id: string; name: string; json: string }>();
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let error = "";
  let stop: CanonicalStopReason = "end_turn";
  for (const ev of events) {
    if (ev.type === "error") error = error || ev.message || "upstream error";
    else if (ev.type === "start" && usageTokens(ev.inputTokens)) inputTokens = usageTokens(ev.inputTokens);
    else if (ev.type === "text" || ev.type === "thinking") {
      const last = content[content.length - 1];
      if (last && last.type === "text") last.text = str(last.text) + ev.text;
      else content.push({ type: "text", text: ev.text });
    } else if (ev.type === "tool_start") {
      const t = { id: ev.id, name: ev.name, json: "" };
      tools.set(ev.index, t);
      content.push({ type: "tool_use", id: t.id, name: t.name, input: {}, __t: t } as AnyRec);
    } else if (ev.type === "tool_delta") {
      const t = tools.get(ev.index);
      if (t) t.json += ev.json;
    } else if (ev.type === "usage") {
      if (usageTokens(ev.inputTokens)) inputTokens = usageTokens(ev.inputTokens);
      if (usageTokens(ev.outputTokens)) outputTokens = usageTokens(ev.outputTokens);
      if (usageTokens(ev.cacheReadTokens)) cacheReadTokens = usageTokens(ev.cacheReadTokens);
    } else if (ev.type === "stop") stop = ev.reason;
  }
  if (error) return { type: "error", error: { type: "api_error", message: error } };
  for (const c of content) {
    const t = c.__t as { json: string } | undefined;
    if (t) {
      c.input = safeJson(t.json || "{}") ?? {};
      delete c.__t;
    }
  }
  if (!content.length) content.push({ type: "text", text: "" });
  return {
    id: "msg_" + Math.random().toString(36).slice(2, 14),
    type: "message",
    role: "assistant",
    model,
    content,
    stop_reason: tools.size ? "tool_use" : stop,
    stop_sequence: null,
    usage: cacheReadTokens ? { input_tokens: inputTokens, output_tokens: outputTokens, cache_read_input_tokens: cacheReadTokens } : { input_tokens: inputTokens, output_tokens: outputTokens },
  };
}
