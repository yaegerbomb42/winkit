import { providerDefaults } from "@/lib/providers/detect";
import { listProfiles, upsertProfile } from "@/lib/server/profiles";
import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";


/**
 * One-time v1 -> v2 migration: moves legacy localStorage keys into the host vault.
 * Body: { keys: { [providerId]: apiKey }, configs?: { [providerId]: { baseUrl?, model? } }, active?: providerId }
 * Response lists created profiles (without secrets) so the browser can strip plaintext keys.
 */
export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  let body: Record<string, unknown>;
  try {
    body = await readJson(req, 256 * 1024);
  } catch {
    return jsonResponse(400, { error: "invalid body" });
  }
  const keys = body.keys && typeof body.keys === "object" ? (body.keys as Record<string, unknown>) : {};
  const configs = body.configs && typeof body.configs === "object" ? (body.configs as Record<string, { baseUrl?: string; model?: string }>) : {};
  const existing = listProfiles(o.owner);
  const migrated: { providerId: string; profileId: string }[] = [];
  for (const [providerId, raw] of Object.entries(keys)) {
    const key = typeof raw === "string" ? raw.trim() : "";
    const cfg = configs[providerId] ?? {};
    if (!key && providerId !== "ollama" && providerId !== "lmstudio" && providerId !== "custom") continue;
    const d = providerDefaults(providerId);
    // Re-running migration must update the profile for this provider, never duplicate it.
    const already = existing.find((p) => p.providerId === providerId);
    if (already && !key) continue;
    const baseUrl = cfg.baseUrl || already?.baseUrl || d.baseUrl || (d.protocol === "anthropic" ? "https://api.anthropic.com" : "");
    if (!baseUrl) continue;
    const profile = upsertProfile(o.owner, {
      id: already?.id,
      label: already?.label || d.label,
      providerId,
      protocol: already?.protocol || d.protocol,
      authScheme: key ? d.authScheme : already?.authScheme || "none",
      baseUrl,
      model: cfg.model || already?.model || d.model,
      models: already?.models?.length ? already.models : d.models,
      apiKey: key || undefined,
    });
    migrated.push({ providerId, profileId: profile.id });
  }
  return jsonResponse(200, { migrated, profiles: listProfiles(o.owner), stripLocalKeys: true });
}
