import { jsonResponse, loginLimited, readJson, resolveOwner } from "@/lib/server/http";
import { revokeGoogleToken } from "@/lib/server/oauth-device";

/**
 * Revoke a Google access/refresh token. Body: { token }. 200
 * { status:"revoked" }, 501 unconfigured, 502 upstream (revoke at
 * myaccount.google.com/permissions). Token never echoed or logged.
 */
export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  let body: Record<string, unknown>;
  try { body = await readJson(req, 16 * 1024); } catch { return jsonResponse(400, { error: "invalid body" }); }
  if (loginLimited("oauth-google-revoke|" + o.owner, 60)) {
    return jsonResponse(429, { error: "too many revoke attempts; wait and try again" });
  }
  const token = typeof body.token === "string" ? body.token : "";
  const result = await revokeGoogleToken({ token });
  switch (result.status) {
    case "revoked": return jsonResponse(200, result);
    case "unconfigured": return jsonResponse(501, { ...result, code: "oauth_not_configured" });
    default: return jsonResponse(502, { error: result.error, code: result.code });
  }
}
