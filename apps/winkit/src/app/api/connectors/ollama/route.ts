import { discoverOllama, ollamaChatModels, ollamaNativeHost, ollamaProfilePayload, type OllamaDiscovery } from "@/lib/connectors/ollama";
import { checkProbeUrlResolved, pinnedProviderFetch, type UrlCheck } from "@/lib/providers/probe";
import { deleteProfile, listProfiles, setActiveProfile, upsertProfile } from "@/lib/server/profiles";
import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";

/**
 * Local Ollama discovery + registration.
 *
 * GET    /api/connectors/ollama?host=        → installed models with capabilities/context window
 * POST   /api/connectors/ollama { host?, models?, activate? } → registers native model ids in the
 *        "Ollama (Local)" provider profile (openai-chat on <host>/v1, no auth)
 * DELETE /api/connectors/ollama              → removes local Ollama profiles
 *
 * Only model ids Ollama itself reported are ever registered, so a native
 * `qwen2.5-coder:7b` can never be forwarded to a cloud provider as a slug.
 */

async function resolveHost(raw: unknown): Promise<{ host: string; check: Extract<UrlCheck, { ok: true }> } | { error: string }> {
  const host = String(raw ?? "").trim() || "http://127.0.0.1:11434";
  const check = await checkProbeUrlResolved(host).catch(() => ({ ok: false as const, reason: "invalid host" }));
  if (!check.ok) return { error: check.reason };
  return { host: check.url.origin, check };
}

const publicDiscovery = (d: OllamaDiscovery) => ({
  host: d.host,
  online: d.online,
  latencyMs: d.latencyMs,
  checkedAt: d.checkedAt,
  ...(d.error ? { error: d.error } : {}),
  models: d.models.map((m) => ({ id: m.id, name: m.name, sizeBytes: m.sizeBytes, modifiedAt: m.modifiedAt, capabilities: m.capabilities })),
});

export async function GET(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const resolved = await resolveHost(new URL(req.url).searchParams.get("host"));
  if ("error" in resolved) return jsonResponse(400, { error: resolved.error });
  return jsonResponse(200, publicDiscovery(await discoverOllama({ host: resolved.host, fetchImpl: ((url: string, init: RequestInit) => pinnedProviderFetch(url, init, resolved.check)) as typeof fetch })));
}

export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const body = await readJson(req, 64 * 1024).catch(() => ({}) as Record<string, unknown>);
  const resolved = await resolveHost(body.host);
  if ("error" in resolved) return jsonResponse(400, { error: resolved.error });

  const discovery = await discoverOllama({ host: resolved.host, fetchImpl: ((url: string, init: RequestInit) => pinnedProviderFetch(url, init, resolved.check)) as typeof fetch });
  if (!discovery.online) {
    // Graceful offline: nothing is registered and the UI shows a quiet status.
    return jsonResponse(200, { ...publicDiscovery(discovery), registered: [], profile: null });
  }

  const installed = ollamaChatModels(discovery);
  const requested = Array.isArray(body.models) ? body.models.filter((m): m is string => typeof m === "string") : [];
  // Strictly intersect with what Ollama reported: arbitrary (cloud-slug) ids are never registered.
  const chosen = requested.length ? installed.filter((m) => requested.includes(m.id)) : installed;
  if (!chosen.length) return jsonResponse(422, { error: installed.length ? "none of the requested models are installed in Ollama" : "no chat-capable models are installed in Ollama" });

  const existing = listProfiles(o.owner).find((p) => p.providerId === "ollama" && ollamaNativeHost(p.baseUrl) === discovery.host);
  const payload = ollamaProfilePayload({ host: discovery.host, models: chosen.map((m) => m.id), model: existing?.model, activate: body.activate !== false });
  const profile = upsertProfile(o.owner, { ...payload, ...(existing ? { id: existing.id } : {}) });
  if (body.activate !== false) setActiveProfile(o.owner, profile.id);
  return jsonResponse(200, { ...publicDiscovery(discovery), registered: payload.models, profile });
}

export async function DELETE(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const hostParam = new URL(req.url).searchParams.get("host");
  const host = hostParam ? ollamaNativeHost(hostParam) : "";
  const targets = listProfiles(o.owner).filter((p) => p.providerId === "ollama" && (!host || ollamaNativeHost(p.baseUrl) === host));
  let removed = 0;
  for (const p of targets) if (deleteProfile(o.owner, p.id)) removed++;
  return jsonResponse(200, { removed, profiles: listProfiles(o.owner).filter((p) => p.providerId === "ollama") });
}
