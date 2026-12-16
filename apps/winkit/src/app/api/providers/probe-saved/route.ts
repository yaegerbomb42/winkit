import { probeProfileModels, type ModelsProbeResult } from "@/lib/providers/probe";
import { getProfile, getProfileSecret, listProfiles, upsertProfile } from "@/lib/server/profiles";
import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";
import { formatErrorForLog } from "@/lib/errorInfo";

/**
 * Probes saved provider profiles with their vaulted keys and discovers working models with live
 * status + latency. Body: { id?: string, ids?: string[], listOnly?: boolean, maxModels?: number }.
 * Omit ids to probe every profile of the owner. Secrets never leave the host.
 */
export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  let body: Record<string, unknown>;
  try {
    body = await readJson(req, 64 * 1024);
  } catch {
    return jsonResponse(400, { error: "invalid body" });
  }
  const ids = Array.isArray(body.ids)
    ? body.ids.filter((x): x is string => typeof x === "string").slice(0, 20)
    : typeof body.id === "string" && body.id
      ? [body.id]
      : listProfiles(o.owner).map((p) => p.id);
  const results: Record<string, ModelsProbeResult> = {};
  for (const id of ids) {
    const p = getProfile(o.owner, id);
    if (!p) continue;
    const probe = await probeProfileModels(
      { baseUrl: p.baseUrl, apiKey: getProfileSecret(p), protocol: p.protocol, authScheme: p.authScheme, model: p.model, models: p.models },
      { listOnly: body.listOnly === true, maxModels: typeof body.maxModels === "number" ? Math.max(1, Math.min(40, body.maxModels)) : 8 },
    );
    results[id] = probe;
    // Persist discovered models (union) so the selector can offer them later; never re-enable a
    // model the user switched off.
    if (probe.models.length) {
      const discovered = probe.models.map((m) => m.id);
      const models = [...new Set([...p.models, ...discovered])].slice(0, 500);
      try {
        upsertProfile(o.owner, { id, models, modelStates: p.modelStates });
      } catch (e) { console.warn("[b3:POST]", formatErrorForLog(e)); }
    }
  }
  return jsonResponse(200, { results });
}
