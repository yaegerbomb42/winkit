import { preParseProviderInput } from "@/lib/providers/detect";
import { probeProvider } from "@/lib/providers/probe";
import { getProfile, getProfileSecret } from "@/lib/server/profiles";
import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";


/**
 * Stage A (deterministic pre-parse) + Stage C (live probe).
 * Body: { input } for paste-to-add, or { baseUrl, protocol, authScheme, model, apiKey | profileId }.
 * Secrets are never echoed back; the response only contains redacted input and placeholders.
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
  let draft: Record<string, unknown> | null = null;
  let apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  let parsed: ReturnType<typeof preParseProviderInput> | null = null;
  if (typeof body.input === "string" && body.input.trim()) {
    parsed = preParseProviderInput(body.input);
    draft = { ...parsed.draft };
    if (!apiKey && parsed.draft.secretRef) apiKey = parsed.secretMap[parsed.draft.secretRef] ?? "";
  }
  // A vaulted profile secret may only ever be sent to that profile's own
  // endpoint. If the secret came from a profile, pin baseUrl/protocol/
  // authScheme to the profile and reject differing caller overrides —
  // otherwise any same-origin caller could exfiltrate every saved key by
  // naming profileId + an attacker baseUrl (SSRF checks don't help: the
  // exfil host is a public HTTPS URL). Caller-chosen targets are only
  // allowed with a caller-supplied apiKey in the same request.
  let pinned: { baseUrl: string; protocol: string; authScheme: string } | null = null;
  if (!apiKey && typeof body.profileId === "string") {
    const p = getProfile(o.owner, body.profileId);
    if (p) {
      apiKey = getProfileSecret(p);
      if (apiKey) pinned = { baseUrl: p.baseUrl, protocol: p.protocol, authScheme: p.authScheme };
    }
  }
  const normUrl = (u: string) => u.trim().replace(/\/+$/, "");
  if (pinned) {
    const overrides: Array<[string, unknown, string]> = [
      ["baseUrl", typeof body.baseUrl === "string" && body.baseUrl ? normUrl(body.baseUrl) : draft?.baseUrl ? normUrl(String(draft.baseUrl)) : "", normUrl(pinned.baseUrl)],
      ["protocol", typeof body.protocol === "string" ? body.protocol : draft?.protocol, pinned.protocol],
      ["authScheme", typeof body.authScheme === "string" ? body.authScheme : draft?.authScheme, pinned.authScheme],
    ];
    for (const [field, given, want] of overrides) {
      if (given && given !== want) {
        return jsonResponse(400, { error: `profile secret is pinned to its saved ${field}; refusing to probe a different target with a vaulted key` });
      }
    }
  }
  const baseUrl = pinned ? pinned.baseUrl : typeof body.baseUrl === "string" && body.baseUrl ? body.baseUrl : String(draft?.baseUrl ?? "");
  const stageA = parsed ? { draft: parsed.draft, confidence: parsed.confidence, redactedInput: parsed.redactedInput, notes: parsed.notes, secretRefs: Object.keys(parsed.secretMap) } : null;
  if (!baseUrl) return jsonResponse(200, { stageA, probe: null, needsExtraction: parsed ? parsed.confidence !== "high" : true });
  if (body.probe === false) return jsonResponse(200, { stageA, probe: null, needsExtraction: parsed ? parsed.confidence !== "high" : false });
  const probe = await probeProvider({
    baseUrl,
    apiKey,
    protocol: pinned ? pinned.protocol : typeof body.protocol === "string" ? body.protocol : (draft?.protocol as string | undefined),
    authScheme: pinned ? pinned.authScheme : typeof body.authScheme === "string" ? body.authScheme : (draft?.authScheme as string | undefined),
    model: typeof body.model === "string" && body.model ? body.model : (draft?.model as string | undefined),
  });
  return jsonResponse(200, { stageA, probe, needsExtraction: parsed ? parsed.confidence !== "high" : false, hasSecret: !!apiKey });
}
