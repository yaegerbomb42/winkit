import { probeProfileModels, type ModelsProbeResult } from "@/lib/providers/probe";
import { getProfile, getProfileSecret, listProfiles, upsertProfile } from "@/lib/server/profiles";
import { coalesceProbe, dedupeProbeIds, normalizeMaxModels } from "@/lib/server/probe-saved";
import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";

/**
 * Probes saved provider profiles with their vaulted keys and discovers working models with live
 * status + latency. Body: { id?: string, ids?: string[], listOnly?: boolean, maxModels?: number }.
 * Omit ids to probe every profile of the owner. Secrets never leave the host.
 *
 * Spend guards: duplicate ids probe once (the 20 cap counts unique ids, so
 * repeats cannot crowd distinct profiles out), and concurrent identical
 * requests share one in-flight probe instead of each pinging the provider
 * on the user's key. The coalesce key carries the profile's updatedAt —
 * rotating a secret bumps it — so a rotated key never receives a
 * pre-rotation result. Settled probes evict: an explicit refresh re-probes.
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
  const listOnly = body.listOnly === true;
  const maxModels = normalizeMaxModels(body.maxModels);
  const ids = dedupeProbeIds(
    Array.isArray(body.ids)
      ? body.ids.filter((x): x is string => typeof x === "string")
      : typeof body.id === "string" && body.id
        ? [body.id]
        : listProfiles(o.owner).map((p) => p.id),
  );
  const results: Record<string, ModelsProbeResult> = {};
  for (const id of ids) {
    const p = getProfile(o.owner, id);
    if (!p) continue;
    const key = [o.owner, id, p.updatedAt, listOnly, maxModels].join("|");
    results[id] = await coalesceProbe(key, async () => {
      const probe = await probeProfileModels(
        { baseUrl: p.baseUrl, apiKey: getProfileSecret(p), protocol: p.protocol, authScheme: p.authScheme, model: p.model, models: p.models },
        { listOnly, maxModels },
      );
      // Persist discovered models (union) so the selector can offer them later; never re-enable a
      // model the user switched off. Inside the coalesced unit so concurrent
      // waiters share one probe + one persist, not one probe + N writes.
      if (!probe.models.length) return probe;
      const discovered = probe.models.map((m) => m.id);
      const models = [...new Set([...p.models, ...discovered])].slice(0, 500);
      try {
        upsertProfile(o.owner, { id, models, modelStates: p.modelStates });
        return probe;
      } catch (e) {
        // Probe verdict stands, but the discovered models did not persist —
        // say so instead of silently leaving the selector stale.
        const detail = e instanceof Error ? e.message.slice(0, 200) : "unknown error";
        return { ...probe, error: [probe.error, `discovered models could not be saved (${detail})`].filter(Boolean).join("; ") };
      }
    });
  }
  return jsonResponse(200, { results });
}
