/**
 * Free/low-cost model routing for Campaign Studio.
 *
 * Uses Winkit's model router over the user's stored provider profiles, keeps
 * only free or low-cost routes, and never touches paid Anthropic models. The
 * API key is read from the SecretVault server-side and only ever goes into the
 * upstream request headers.
 */
import { adapterFor, supportsSamplingParams, type AdapterProfile, type CanonicalRequest } from "@/lib/providers/adapters";
import type { WireProtocol } from "@/lib/providers/detect";
import { checkProbeUrlResolved, pinnedProviderFetch, readBodyCapped, readJsonCapped } from "@/lib/providers/probe";
import { priceForModel, tierRoute } from "@/lib/modelRouter";
import { DEFAULT_ROUTING, EMPTY_SETTINGS_V2, type ModelRef, type ProviderProfile, type SettingsV2 } from "@/lib/providers/router";
import { activeProfileId, getProfile, getProfileSecret, listProfiles, type PublicProfile } from "@/lib/server/profiles";

export type CampaignModelAttempt = { profileId: string; provider: string; model: string; ok: boolean; status?: number; error?: string };

export type CampaignModelCall = { system: string; prompt: string; maxTokens?: number; temperature?: number; timeoutMs?: number };

export type CampaignModelResult =
  | { ok: true; text: string; usage: { inputTokens: number; outputTokens: number }; profileId: string; provider: string; model: string; latencyMs: number; attempts: CampaignModelAttempt[] }
  | { ok: false; error: string; status?: number; attempts: CampaignModelAttempt[] };

/** Hard ceiling for the "low-cost" lane, in USD per million output tokens. */
export const LOW_COST_MAX_OUTPUT_USD = 2.5;

const PAID_ANTHROPIC_PROVIDER = /anthropic|claude/i;
const PAID_ANTHROPIC_MODEL = /claude|opus|sonnet|haiku/i;
const LOCAL_ENDPOINT = /localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|:11434|ollama|lmstudio|llama\.cpp|vllm/i;

/**
 * True when a route is free or cheap enough for campaign generation:
 * local endpoints and explicitly free models always qualify, otherwise the
 * router's price table must put output tokens at or under the ceiling.
 * Anthropic/Claude routes are excluded even when a price would qualify.
 */
export function isFreeOrLowCost(profile: Pick<PublicProfile, "providerId" | "baseUrl">, model: string, maxOutputUsd = LOW_COST_MAX_OUTPUT_USD): boolean {
  const m = String(model ?? "");
  if (!m) return false;
  if (PAID_ANTHROPIC_PROVIDER.test(profile.providerId) || PAID_ANTHROPIC_MODEL.test(m)) return false;
  if (LOCAL_ENDPOINT.test(profile.baseUrl)) return true;
  if (/(?::free\b|[-_]free\b|\bfree\b)/i.test(m)) return true;
  return priceForModel(m).output <= maxOutputUsd;
}

function toProviderProfile(p: PublicProfile): ProviderProfile {
  return {
    id: p.id,
    label: p.label,
    providerId: p.providerId,
    protocol: p.protocol as WireProtocol,
    authScheme: p.authScheme,
    baseUrl: p.baseUrl,
    model: p.model,
    models: p.models,
    tierModels: p.tierModels,
    credentialMeta: { hasSecret: true, fingerprint: null },
    enabled: p.enabled,
    modelStates: p.modelStates,
  };
}

function settingsFor(owner: string, profiles: PublicProfile[]): SettingsV2 {
  return {
    ...EMPTY_SETTINGS_V2,
    activeProfileId: activeProfileId(owner),
    profiles: Object.fromEntries(profiles.map((p) => [p.id, toProviderProfile(p)])),
    routing: DEFAULT_ROUTING,
  };
}

export type CampaignModelCandidate = { ref: ModelRef; profile: PublicProfile; model: string };

/**
 * Ordered free/low-cost candidates. The smart router's cheapest-first
 * "compactor" chain heads the list; disabled models and paid Anthropic routes
 * are filtered out, then everything is re-sorted by price.
 */
export function campaignModelCandidates(owner: string): CampaignModelCandidate[] {
  const profiles = listProfiles(owner).filter((p) => p.enabled);
  if (!profiles.length) return [];
  const settings = settingsFor(owner, profiles);
  const route = tierRoute(settings, "compactor", { now: Date.now() });
  const out: CampaignModelCandidate[] = [];
  const seen = new Set<string>();
  const push = (profile: PublicProfile, model: string) => {
    if (!model || profile.modelStates?.[model] === false) return;
    if (!isFreeOrLowCost(profile, model)) return;
    const key = profile.id + "::" + model;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ ref: { profileId: profile.id, model }, profile, model });
  };
  for (const ref of route?.candidates ?? []) {
    const profile = profiles.find((p) => p.id === ref.profileId);
    if (!profile) continue;
    push(profile, ref.model || profile.model || profile.models[0] || "");
  }
  // The router only sees enabled models; if nothing survived the cost filter,
  // scan the remaining active pairs so a free local model can still serve.
  if (!out.length) for (const p of profiles) for (const m of p.models.length ? p.models : [p.model]) push(p, m);
  return out
    .map((c) => ({ c, price: priceForModel(c.model) }))
    .sort((a, b) => a.price.output - b.price.output || a.price.input - b.price.input || a.c.profile.label.localeCompare(b.c.profile.label))
    .map((x) => x.c);
}

function usageFromEvents(events: { type: string; inputTokens?: number; outputTokens?: number }[]): { inputTokens: number; outputTokens: number } {
  let inputTokens = 0;
  let outputTokens = 0;
  for (const e of events) {
    if (typeof e.inputTokens === "number") inputTokens = Math.max(inputTokens, e.inputTokens);
    if (typeof e.outputTokens === "number") outputTokens = Math.max(outputTokens, e.outputTokens);
  }
  return { inputTokens, outputTokens };
}

/**
 * Tries up to three free/low-cost candidates in order. Retries only on
 * rate-limit/server/network/auth failures; a 4xx that names a bad request
 * moves on to the next provider rather than looping the same one.
 */
export async function callCampaignModel(owner: string, call: CampaignModelCall): Promise<CampaignModelResult> {
  const candidates = campaignModelCandidates(owner).slice(0, 3);
  const attempts: CampaignModelAttempt[] = [];
  if (!candidates.length) {
    return { ok: false, status: 409, error: "No free/low-cost provider is configured. Add one in Settings → Providers, or generate with the built-in template engine.", attempts };
  }
  const maxTokens = Math.max(64, Math.min(4000, Math.floor(call.maxTokens ?? 900)));
  for (const cand of candidates) {
    const { model } = cand;
    const profile = getProfile(owner, cand.profile.id);
    if (!profile) continue;
    const label: CampaignModelAttempt = { profileId: profile.id, provider: profile.providerId, model, ok: false };
    const check = await checkProbeUrlResolved(profile.baseUrl);
    if (!check.ok) {
      attempts.push({ ...label, error: check.reason });
      continue;
    }
    const apiKey = getProfileSecret(profile);
    if (!apiKey && profile.authScheme !== "none") {
      attempts.push({ ...label, status: 401, error: "credential missing from the vault" });
      continue;
    }
    const adapter = adapterFor(profile.protocol);
    const canonical: CanonicalRequest = {
      model,
      system: call.system,
      messages: [{ role: "user", content: [{ type: "text", text: call.prompt }] }],
      tools: [],
      stream: false,
      maxTokens,
      temperature: supportsSamplingParams(profile.protocol, model) ? (call.temperature ?? 0.8) : undefined,
    };
    const ap: AdapterProfile = { baseUrl: profile.baseUrl, apiKey, authScheme: profile.authScheme, model };
    const spec = adapter.buildRequest(canonical, ap);
    const t0 = Date.now();
    try {
      const r = await pinnedProviderFetch(spec.url, { method: "POST", headers: spec.headers, body: JSON.stringify(spec.body), redirect: "manual", signal: AbortSignal.timeout(call.timeoutMs ?? 45_000) }, check);
      if (!r.ok) {
        // Bounded prefix only: never buffer a whole untrusted error body to slice 300 chars.
        const rawDetail = (await readBodyCapped(r, 8192, { truncate: true }).then((t) => t ?? "", () => ""));
        const detail = (apiKey ? rawDetail.split(apiKey).join("[redacted]") : rawDetail).slice(0, 300);
        attempts.push({ ...label, status: r.status, error: `HTTP ${r.status}${detail ? ": " + detail.replace(/\s+/g, " ") : ""}` });
        continue;
      }
      // Provider baseUrl is user-configured: cap the body (4 MiB, as probe/validate).
      const { json, oversized } = await readJsonCapped(r);
      if (oversized) {
        attempts.push({ ...label, status: r.status, error: "oversized response from provider" });
        continue;
      }
      const events = adapter.parseResponse(json);
      const text = events.filter((e) => e.type === "text").map((e) => (e as { text: string }).text).join("").trim();
      const usage = usageFromEvents(events as { type: string; inputTokens?: number; outputTokens?: number }[]);
      if (!text) {
        attempts.push({ ...label, error: "empty response" });
        continue;
      }
      attempts.push({ ...label, ok: true, status: 200 });
      return { ok: true, text, usage, profileId: profile.id, provider: profile.providerId, model, latencyMs: Date.now() - t0, attempts };
    } catch (e) {
      const err = e as Error;
      attempts.push({ ...label, error: err?.name === "TimeoutError" ? "timeout" : "network error" });
    }
  }
  const last = attempts.at(-1);
  return { ok: false, status: last?.status && last.status >= 400 && last.status < 500 ? last.status : 502, error: attempts.at(-1)?.error || "all free/low-cost candidates failed", attempts };
}
