import { adapterFor, fromAnthropicRequest, type AdapterProfile } from "@/lib/providers/adapters";
import { EXTRACTED_PROVIDER_JSON_SCHEMA, providerDefaults } from "@/lib/providers/detect";
import { cancelResponseBody, checkProbeUrlResolved, pinnedProviderFetch, readJsonCapped } from "@/lib/providers/probe";
import { activeProfileId, getProfile, getProfileSecret, listProfileSecrets } from "@/lib/server/profiles";
import { redactPreservingPlaceholders, scrubExactSecrets } from "../../../../../shared/redact.mjs";
import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";


const PROTOCOLS = ["anthropic", "openai-chat", "openai-responses", "gemini-native"];
const AUTHS = ["bearer", "header", "query", "none"];

function parseJsonObject(text: string): Record<string, unknown> | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    return j && typeof j === "object" ? j : null;
  } catch {
    return null;
  }
}

/**
 * Stage B: secret-redacted LLM extraction. The browser sends only redactedInput (secrets replaced
 * by {{SECRET_n}}); the host calls the active profile's provider using the vault credential.
 */
export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const body = await readJson(req, 64 * 1024).catch(() => ({}) as Record<string, unknown>);
  const rawRedacted = typeof body.redactedInput === "string" ? body.redactedInput.slice(0, 20_000) : "";
  if (!rawRedacted.trim()) return jsonResponse(400, { error: "redactedInput is required" });
  // Never trust the client's redaction: it has no vault access and its shape
  // list drifts. Sweep through the shared redactor and remove the owner's
  // own vaulted keys by exact value before anything reaches the provider
  // (which may be a different third party than the pasted key's owner).
  const redacted = scrubExactSecrets(redactPreservingPlaceholders(rawRedacted), listProfileSecrets(o.owner));
  const id = typeof body.profileId === "string" ? body.profileId : activeProfileId(o.owner);
  const profile = id ? getProfile(o.owner, id) : null;
  if (!profile) return jsonResponse(409, { error: "no provider profile available for extraction" });
  const apiKey = getProfileSecret(profile);
  const check = await checkProbeUrlResolved(profile.baseUrl);
  if (!check.ok) return jsonResponse(400, { error: check.reason });

  const system =
    "Extract LLM provider connection settings from the text. Secrets are replaced by placeholders like {{SECRET_0}}; copy the placeholder into secretRef. " +
    "Respond with JSON only, matching this schema: " + JSON.stringify(EXTRACTED_PROVIDER_JSON_SCHEMA);
  const adapter = adapterFor(profile.protocol);
  const ap: AdapterProfile = { baseUrl: profile.baseUrl, apiKey, authScheme: profile.authScheme, model: profile.model };
  const canonical = fromAnthropicRequest({ model: profile.model, max_tokens: 400, system, messages: [{ role: "user", content: redacted }], stream: false });
  const spec = adapter.buildRequest({ ...canonical, temperature: 0 }, ap);
  let text = "";
  try {
    const r = await pinnedProviderFetch(spec.url, { method: "POST", headers: spec.headers, body: JSON.stringify(spec.body), redirect: "manual", signal: AbortSignal.timeout(30_000) }, check);
    if (!r.ok) {
      await cancelResponseBody(r);
      return jsonResponse(502, { error: "extraction model returned HTTP " + r.status });
    }
    // Provider baseUrl is user-configured: cap the body (4 MiB, as probe/validate).
    const { json, oversized, invalid } = await readJsonCapped(r);
    if (oversized) return jsonResponse(502, { error: "extraction model returned an oversized response" });
    if (invalid) return jsonResponse(502, { error: "extraction model unreachable" });
    const events = adapter.parseResponse(json);
    text = events.filter((e) => e.type === "text").map((e) => (e as { text: string }).text).join("");
  } catch {
    return jsonResponse(502, { error: "extraction model unreachable" });
  }
  const j = parseJsonObject(text);
  if (!j) return jsonResponse(422, { error: "extraction did not return JSON" });
  const providerId = typeof j.providerId === "string" ? j.providerId : "custom";
  const d = providerDefaults(providerId);
  const draft = {
    providerId,
    protocol: PROTOCOLS.includes(String(j.protocol)) ? j.protocol : d.protocol,
    authScheme: AUTHS.includes(String(j.authScheme)) ? j.authScheme : d.authScheme,
    baseUrl: typeof j.baseUrl === "string" && j.baseUrl ? j.baseUrl : d.baseUrl,
    model: typeof j.model === "string" ? j.model : d.model,
    secretRef: typeof j.secretRef === "string" && /^\{\{SECRET_\d+\}\}$/.test(j.secretRef) ? j.secretRef : "",
    label: typeof j.label === "string" ? j.label.slice(0, 80) : d.label,
  };
  return jsonResponse(200, { draft });
}
