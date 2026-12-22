import { jsonResponse, loginLimited, readJson, resolveOwner } from "@/lib/server/http";
import { pollGoogleDeviceFlowOnce } from "@/lib/server/oauth-device";

/**
 * Poll Google device sign-in once. Body: { deviceCode, intervalSec? }.
 * 200 pending/slow_down, 200 authorized ({ accessToken, refreshToken,
 * expiresInSec, scopes } returned once to the session that started the
 * flow; store in vault/browser like other provider keys, never logged
 * or persisted server-side), 410 expired, 403 denied, 400 bad code,
 * 501 unconfigured, 502 upstream.
 */
export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  let body: Record<string, unknown>;
  try { body = await readJson(req, 16 * 1024); } catch { return jsonResponse(400, { error: "invalid body" }); }
  const deviceCode = typeof body.deviceCode === "string" ? body.deviceCode : "";
  if (deviceCode.length < 8 || deviceCode.length > 512 || /\s/.test(deviceCode)) {
    return jsonResponse(400, { error: "deviceCode is missing or malformed; start sign-in again", code: "incorrect_device_code" });
  }
  if (loginLimited("oauth-google-poll|" + o.owner, 240)) {
    return jsonResponse(429, { error: "polling too fast; wait and try again", code: "slow_down" });
  }
  const intervalSec = typeof body.intervalSec === "number" ? body.intervalSec : undefined;
  const result = await pollGoogleDeviceFlowOnce({ deviceCode, intervalSec, owner: o.owner });
  switch (result.status) {
    case "authorized": case "pending": case "slow_down": return jsonResponse(200, result);
    case "expired": return jsonResponse(410, { ...result, code: "expired_token" });
    case "denied": return jsonResponse(403, { ...result, code: "access_denied" });
    case "incorrect_device_code": return jsonResponse(400, { ...result, code: "incorrect_device_code" });
    case "reauth_required": return jsonResponse(401, { ...result, code: "reauth_required" });
    case "unconfigured": return jsonResponse(501, { ...result, code: "oauth_not_configured" });
    default: return jsonResponse(502, { error: result.error, code: result.code });
  }
}
