import { SESSION_COOKIE, destroySession } from "@/lib/server/auth";
import { crossSiteBlocked, jsonResponse, requestIsSecure } from "@/lib/server/http";


export async function POST(req: Request) {
  if (crossSiteBlocked(req)) return jsonResponse(403, { error: "cross-site request blocked" });
  await destroySession(req.headers.get("cookie"));
  return jsonResponse(200, { ok: true }, { "set-cookie": SESSION_COOKIE + "=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0" + (requestIsSecure(req) ? "; Secure" : "") });
}
