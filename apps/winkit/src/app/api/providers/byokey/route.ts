import { connectByoKey } from "@/lib/server/byokey";
import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";

/**
 * BYO-key two-click connect. Body: { input, endpoint?, model?, providerId? }
 * where input is whatever the user pasted (bare key, .env blob, curl
 * example, key + endpoint URL). Detect → cheap validation probe →
 * vault-first save → activate, in one request; the key crosses the wire
 * once and is never echoed or logged. 401/402 keys are rejected unsaved
 * with next-step copy; 429/unreachable keys save as Unchecked.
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
  const input = typeof body.input === "string" ? body.input : typeof body.apiKey === "string" ? body.apiKey : "";
  if (!input.trim()) return jsonResponse(400, { error: "paste an API key first" });
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 500) : undefined);
  const result = await connectByoKey(o.owner, input, {
    endpoint: str(body.endpoint) ?? str(body.baseUrl),
    model: str(body.model),
    providerId: str(body.providerId),
  });
  if (result.error) return jsonResponse(422, result);
  const anySaved = result.results.some((r) => r.saved);
  return jsonResponse(anySaved ? 200 : 422, result);
}
