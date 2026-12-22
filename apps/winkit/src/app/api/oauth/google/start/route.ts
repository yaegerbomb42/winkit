import { jsonResponse, loginLimited, readJson, resolveOwner } from "@/lib/server/http";
import { startGoogleDeviceFlow } from "@/lib/server/oauth-device";

/**
 * Start Google device sign-in (RFC 8628, limited-input client). Body:
 * { scopes? } — identity scopes only (openid/email/profile, default
 * openid+email). Returns userCode + verificationUri; keep deviceCode in
 * memory only and poll POST /api/oauth/google/poll.
 * Unconfigured (WINKIT_GOOGLE_OAUTH_CLIENT_ID/SECRET unset) is an honest
 * 501 naming both vars + paste-a-token fallback — never a fake start.
 */
export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  let body: Record<string, unknown>;
  try { body = await readJson(req, 16 * 1024); } catch { return jsonResponse(400, { error: "invalid body" }); }
  if (loginLimited("oauth-google-start|" + o.owner, 10)) {
    return jsonResponse(429, { error: "too many sign-in attempts; wait a few minutes and try again" });
  }
  const result = await startGoogleDeviceFlow({ scopes: body.scopes, owner: o.owner });
  switch (result.status) {
    case "started": return jsonResponse(200, result);
    case "unconfigured": return jsonResponse(501, { ...result, code: "oauth_not_configured" });
    case "invalid_scope": return jsonResponse(400, { error: result.error, code: "invalid_scope" });
    default: return jsonResponse(502, { error: result.error, code: result.code });
  }
}
