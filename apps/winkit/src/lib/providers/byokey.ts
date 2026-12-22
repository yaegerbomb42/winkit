/**
 * BYO-key two-click lane: paste a key → provider auto-detected → validated
 * with one cheap call → stored vault-first → same first-task flow as the
 * Ollama lane. This module is the isomorphic half (detect + error mapping);
 * the host half (probe + vault save) lives in src/lib/server/byokey.ts.
 *
 * Secrets: candidates carry the raw key in memory only, exactly like
 * ignition's ParsedKey. Nothing here logs or renders a key, and every
 * user-facing string is built without interpolating the secret (see
 * redactSecret for scrubbing provider-echoed text).
 */

import { parsePastedKeys } from "../ignition";
import {
  normalizeBaseUrl,
  preParseProviderInput,
  providerDefaults,
  retiredProviderForUrl,
  type AuthScheme,
  type BuiltInProviderId,
  type WireProtocol,
} from "./detect";

export type ByoCandidate = {
  providerId: BuiltInProviderId;
  label: string;
  /** In memory only; handed once to the host vault save path. */
  apiKey: string;
  baseUrl: string;
  protocol: WireProtocol;
  authScheme: AuthScheme;
  model: string;
  confidence: "high" | "medium" | "low";
  source: "env" | "prefix" | "url" | "explicit";
  /** True when the key format alone can't name a provider (needs an endpoint). */
  needsEndpoint: boolean;
};

export type ByoErrorKind =
  | "verified"
  | "invalid-format"
  | "unknown-provider"
  | "invalid-key"
  | "payment-required"
  | "rate-limited"
  | "model-not-found"
  | "no-models"
  | "unreachable"
  | "provider-error";

export type ByoErrorInfo = {
  kind: ByoErrorKind;
  /** One calm sentence: what happened. Never contains the secret. */
  title: string;
  /** The one next step. */
  action: string;
  verdict: "Verified" | "Invalid" | "Unchecked";
  /** Whether the key may still be saved (429/unreachable: plausibly valid). */
  save: boolean;
};

export type ByoDetectResult = {
  candidates: ByoCandidate[];
  /** Set when nothing connectable was found; candidates is then empty. */
  error: ByoErrorInfo | null;
};

export type ByoDetectOptions = {
  /** Endpoint URL supplied separately (UI field) — wins over a pasted URL. */
  endpoint?: string;
  model?: string;
  /** Explicit provider pick (catalog entry); the paste is then just the key. */
  providerId?: string;
};

const KEY_SHAPES =
  /\b(?:sk-ant-[A-Za-z0-9_-]{8,}|sk-or-v1-[A-Za-z0-9_-]{8,}|sk-proj-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|gsk_[A-Za-z0-9]{8,}|xai-[A-Za-z0-9]{8,}|csk-[A-Za-z0-9_-]{8,}|nvapi-[A-Za-z0-9_-]{8,}|fw_[A-Za-z0-9_-]{8,}|vck_[A-Za-z0-9_-]{8,}|Bearer\s+\S+)/g;

/** Scrub a secret (and anything key-shaped) out of provider-echoed text. */
export function redactSecret(text: string, secret?: string): string {
  let out = String(text ?? "");
  if (secret) out = out.split(secret).join("[redacted]");
  return out.replace(KEY_SHAPES, "[redacted]");
}

const invalidFormat = (action: string): ByoErrorInfo => ({
  kind: "invalid-format",
  title: "That doesn't look like an API key.",
  action,
  verdict: "Invalid",
  save: false,
});

/** Known prefixes pasted too short to be real (truncated copy). */
const TRUNCATED_RE = /^(sk-ant-|sk-or-v1-|sk-proj-|AIza|gsk_|xai-|csk-|nvapi-|fw_|vck_)/;

function candidate(
  providerId: BuiltInProviderId,
  apiKey: string,
  source: ByoCandidate["source"],
  confidence: ByoCandidate["confidence"],
  overrides: Partial<Pick<ByoCandidate, "baseUrl" | "protocol" | "authScheme" | "model">> = {},
): ByoCandidate {
  const d = providerDefaults(providerId);
  const baseUrl = normalizeBaseUrl(overrides.baseUrl || d.baseUrl, overrides.protocol || d.protocol);
  return {
    providerId,
    label: d.label,
    apiKey,
    baseUrl,
    protocol: overrides.protocol || d.protocol,
    authScheme: overrides.authScheme || (d.authScheme === "none" ? "bearer" : d.authScheme),
    model: overrides.model || d.model,
    confidence,
    source,
    needsEndpoint: (providerId === "custom" && !baseUrl) || baseUrl.includes("{account_id}"),
  };
}

/**
 * Detect connectable provider(s) from whatever was pasted: a bare key, a
 * .env blob (possibly several keys), a curl example, or key + endpoint URL
 * (the only way to name providers whose keys have no distinctive prefix —
 * Mistral, Together, Cohere, DeepSeek's ambiguous sk-…). Pure and total:
 * garbage yields a clean invalid-format error, never a throw.
 */
export function detectByoKeys(input: string, opts: ByoDetectOptions = {}): ByoDetectResult {
  const text = String(input ?? "").trim();
  const endpoint = (opts.endpoint ?? "").trim();
  if (!text) {
    return { candidates: [], error: invalidFormat("Paste your API key — the provider is detected automatically.") };
  }

  // Explicit catalog pick: the paste is the key, the pick names the provider.
  if (opts.providerId) {
    const d = providerDefaults(opts.providerId);
    const key = text.split(/\s+/)[0];
    if (d.authScheme !== "none" && (key.length < 12 || /\s/.test(text))) {
      return { candidates: [], error: invalidFormat(`Paste the full ${d.label} key${d.keyHint ? ` (starts with ${d.keyHint})` : ""} and try again.`) };
    }
    const c = candidate(d.id, key, "explicit", "high", {
      baseUrl: endpoint || undefined,
      model: opts.model?.trim() || undefined,
    });
    if (c.needsEndpoint || (d.id === "custom" && !c.model)) {
      return {
        candidates: [],
        error: {
          kind: "unknown-provider",
          title: "A custom provider needs its endpoint URL and a model id.",
          action: "Add the base URL (https://…) and model, then connect again.",
          verdict: "Invalid",
          save: false,
        },
      };
    }
    return { candidates: [c], error: null };
  }

  const retired = retiredProviderForUrl(endpoint || text.match(/https?:\/\/[^\s"'<>]+/i)?.[0] || "");
  if (retired) {
    return {
      candidates: [],
      error: {
        kind: "unknown-provider",
        title: `${retired.label} is retired.`,
        action: retired.note,
        verdict: "Invalid",
        save: false,
      },
    };
  }
  const pre = preParseProviderInput(text);
  const pastedUrl = /https?:\/\/[^\s"'<>]+/i.test(text) ? pre.draft.baseUrl : "";
  const url = endpoint || pastedUrl;
  const parsed = parsePastedKeys(text);

  // Endpoint present: it names the provider for an otherwise ambiguous key.
  // (Env-var names still win — DEEPSEEK_API_KEY= beats a stray URL.)
  if (url && parsed.length <= 1) {
    const fromUrl = preParseProviderInput(url);
    const key = parsed[0]?.apiKey || Object.values(pre.secretMap)[0] || "";
    if (key && parsed[0]?.source !== "env") {
      const providerId = fromUrl.draft.providerId;
      return {
        candidates: [
          candidate(providerId, key, "url", providerId === "custom" ? "medium" : "high", {
            baseUrl: url,
            protocol: fromUrl.draft.protocol,
            model: opts.model?.trim() || pre.draft.model || undefined,
          }),
        ],
        error: null,
      };
    }
  }

  if (!parsed.length) {
    const token = text.split(/\s+/)[0];
    if (TRUNCATED_RE.test(token)) {
      return {
        candidates: [],
        error: invalidFormat("That key looks truncated — copy the whole key from your provider dashboard and paste it again."),
      };
    }
    return {
      candidates: [],
      error: invalidFormat("Paste the key itself (not the docs page), or a line like GROQ_API_KEY=… from a .env file."),
    };
  }

  const candidates = parsed.map((k) =>
    candidate(k.providerId, k.apiKey, k.source === "local" ? "prefix" : k.source, k.confidence, {
      // A separately supplied endpoint resolves a single candidate (e.g. a
      // Cloudflare token whose catalog base is an {account_id} template).
      baseUrl: endpoint && parsed.length === 1 ? endpoint : undefined,
      model: opts.model?.trim() || undefined,
    }),
  );
  const connectable = candidates.filter((c) => !c.needsEndpoint);
  if (!connectable.length) {
    const needsAccountId = candidates.some((c) => c.baseUrl.includes("{account_id}"));
    return {
      candidates,
      error: {
        kind: "unknown-provider",
        title: needsAccountId
          ? "That token also needs your Cloudflare account id."
          : "That key's format doesn't name a provider we recognize.",
        action: needsAccountId
          ? "Pick Cloudflare from the provider list and paste the account id too — it goes in the URL path. Nothing was saved."
          : "Add the provider's endpoint URL (e.g. https://api.mistral.ai/v1) and connect again — or pick the provider from the list.",
        verdict: "Invalid",
        save: false,
      },
    };
  }
  return { candidates: connectable, error: null };
}

/**
 * Map a validation outcome to clean copy + a save decision.
 * 401/403 → key rejected, never saved. 402 → no credit, never saved (a
 * saved-but-broke profile only fails later, confusingly). 429 → key
 * plausibly valid, saved as Unchecked so the user needn't re-paste.
 * Unreachable/5xx → saved Unchecked (existing Winkit philosophy).
 */
export function classifyProbeFailure(
  outcome: { status?: number; error?: string | null },
  providerLabel = "The provider",
  secret?: string,
): ByoErrorInfo {
  const status = outcome.status ?? 0;
  const raw = redactSecret(String(outcome.error ?? ""), secret);
  if (status === 401 || status === 403 || /credential rejected|invalid.*(api.?key|key|token)|unauthorized|authentication|incorrect api key/i.test(raw)) {
    return {
      kind: "invalid-key",
      title: `${providerLabel} rejected that key.`,
      action: "Check for a truncated paste, or create a fresh key in the provider dashboard and paste it again. Nothing was saved.",
      verdict: "Invalid",
      save: false,
    };
  }
  if (status === 402 || /payment required|insufficient.*(balance|credit|funds)|billing/i.test(raw)) {
    return {
      kind: "payment-required",
      title: `${providerLabel} says this account has no credit.`,
      action: "Add credit (or enable billing) in the provider dashboard, then paste the key again — or use the local Ollama lane, which is free. Nothing was saved.",
      verdict: "Invalid",
      save: false,
    };
  }
  if (status === 429 || /rate.?limit|too many requests/i.test(raw)) {
    return {
      kind: "rate-limited",
      title: `${providerLabel} is rate-limiting right now, so the key couldn't be fully verified.`,
      action: "The key is saved — wait a minute before the first task, or add a second provider and Winkit will fail over.",
      verdict: "Unchecked",
      save: true,
    };
  }
  if (/no usable models/i.test(raw)) {
    return {
      kind: "no-models",
      title: `${providerLabel} answered, but returned no usable models.`,
      action: "Check the endpoint URL and protocol — or, for a local server, pull a model first — then connect again. Nothing was saved.",
      verdict: "Invalid",
      save: false,
    };
  }
  if (status === 404 || /model.*(not found|does not exist|unknown)|unknown model/i.test(raw)) {
    return {
      kind: "model-not-found",
      title: "The key works, but that model id doesn't exist on this provider.",
      action: "Pick one of the provider's listed models — ids are provider-specific.",
      verdict: "Unchecked",
      save: true,
    };
  }
  if (!status || /unreachable|timed? ?out|network|fetch failed|econnrefused|enotfound|socket|could not be resolved/i.test(raw)) {
    return {
      kind: "unreachable",
      title: `Couldn't reach ${providerLabel} to verify the key.`,
      action: "The key is saved as Unchecked — check your connection and test it from Settings, or just run a task and see.",
      verdict: "Unchecked",
      save: true,
    };
  }
  return {
    kind: "provider-error",
    title: `${providerLabel} returned an error${status ? ` (HTTP ${status})` : ""} during verification.`,
    action: "The key is saved as Unchecked — test it from Settings, or paste a different key.",
    verdict: "Unchecked",
    save: true,
  };
}

export const verifiedByoInfo = (providerLabel: string, modelCount: number): ByoErrorInfo => ({
  kind: "verified",
  title: `${providerLabel} verified${modelCount ? ` · ${modelCount} models available` : ""}.`,
  action: "You're ready — pick a first task.",
  verdict: "Verified",
  save: true,
});
