/**
 * Host half of the BYO-key two-click lane: detect → validate with one cheap
 * probe (models list; one-token completion only as the existing fallback) →
 * save vault-first → activate. One call replaces the old client-side
 * probe-then-save-anyway sequence, so a rejected (401) or broke (402) key
 * is never persisted, and the raw key crosses the wire exactly once.
 *
 * The secret is never logged, echoed, or included in any result — provider
 * error text is scrubbed with redactSecret before it can reach a response.
 */
import {
  classifyProbeFailure,
  detectByoKeys,
  redactSecret,
  verifiedByoInfo,
  type ByoDetectOptions,
  type ByoErrorInfo,
} from "../providers/byokey";
import { probeProvider, type ProbeInput, type ProbeResult } from "../providers/probe";
import {
  activeProfileId,
  listProfiles,
  setActiveProfile,
  upsertProfile,
  type PublicProfile,
} from "./profiles";

export type ByoConnectResult = {
  providerId: string;
  label: string;
  status: "verified" | "saved-unchecked" | "rejected";
  saved: boolean;
  modelCount: number;
  info: ByoErrorInfo;
  profile?: PublicProfile;
};

export type ByoConnectResponse = {
  results: ByoConnectResult[];
  /** First saved profile becomes active; null when nothing was saved. */
  activeProfileId: string | null;
  /** Set when the paste itself was unusable (no candidate detected). */
  error: ByoErrorInfo | null;
};

export type ByoConnectDeps = {
  /** Injectable for tests — the cheap validation call, mocked. */
  probe?: (input: ProbeInput) => Promise<ProbeResult>;
};

export async function connectByoKey(
  owner: string,
  input: string,
  opts: ByoDetectOptions = {},
  deps: ByoConnectDeps = {},
): Promise<ByoConnectResponse> {
  const detected = detectByoKeys(input, opts);
  if (!detected.candidates.length || detected.error) {
    return { results: [], activeProfileId: null, error: detected.error };
  }
  const probe = deps.probe ?? ((i: ProbeInput) => probeProvider(i));
  const results: ByoConnectResult[] = [];
  let firstSavedId: string | null = null;

  for (const c of detected.candidates) {
    let outcome: ProbeResult;
    try {
      outcome = await probe({
        baseUrl: c.baseUrl,
        apiKey: c.apiKey,
        protocol: c.protocol,
        authScheme: c.authScheme,
        model: c.model || undefined,
      });
    } catch (e) {
      outcome = {
        ok: false,
        protocol: c.protocol,
        authScheme: c.authScheme,
        baseUrl: c.baseUrl,
        models: [],
        method: "none",
        error: redactSecret(e instanceof Error ? e.message : "probe failed", c.apiKey),
        latencyMs: 0,
      };
    }

    if (!outcome.ok) {
      const info = classifyProbeFailure(
        { status: outcome.status, error: outcome.error },
        c.label,
        c.apiKey,
      );
      if (!info.save) {
        results.push({ providerId: c.providerId, label: c.label, status: "rejected", saved: false, modelCount: 0, info });
        continue;
      }
      const profile = saveCandidate(owner, c, outcome);
      firstSavedId ??= profile.id;
      results.push({ providerId: c.providerId, label: c.label, status: "saved-unchecked", saved: true, modelCount: outcome.models.length, info, profile });
      continue;
    }

    const profile = saveCandidate(owner, c, outcome);
    firstSavedId ??= profile.id;
    results.push({
      providerId: c.providerId,
      label: c.label,
      status: "verified",
      saved: true,
      modelCount: outcome.models.length,
      info: verifiedByoInfo(c.label, outcome.models.length),
      profile,
    });
  }

  if (firstSavedId) setActiveProfile(owner, firstSavedId);
  return { results, activeProfileId: firstSavedId ?? activeProfileId(owner), error: null };
}

/** Vault-first upsert (see profiles.ts); reconnecting updates, never duplicates. */
function saveCandidate(
  owner: string,
  c: ReturnType<typeof detectByoKeys>["candidates"][number],
  outcome: ProbeResult,
): PublicProfile {
  const baseUrl = outcome.baseUrl || c.baseUrl;
  const existing = listProfiles(owner).find(
    (p) => p.providerId === c.providerId && p.baseUrl.replace(/\/+$/, "") === baseUrl.replace(/\/+$/, ""),
  );
  const models = outcome.models.length ? outcome.models : existing?.models ?? [];
  return upsertProfile(owner, {
    ...(existing ? { id: existing.id } : {}),
    providerId: c.providerId,
    protocol: outcome.protocol,
    authScheme: outcome.authScheme,
    baseUrl,
    model: c.model && (!models.length || models.includes(c.model)) ? c.model : models[0] || c.model,
    models,
    label: existing?.label || c.label,
    apiKey: c.apiKey,
  });
}
