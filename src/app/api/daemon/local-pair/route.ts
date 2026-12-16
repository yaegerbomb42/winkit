import { exchangeLocalPairSecret, gateLocalPairRequest, readLocalPairSecret } from "@/lib/server/local-pair";
import { jsonResponse } from "@/lib/server/http";

/** Reports whether silent local pairing is possible for this browser (never returns secrets). */
export async function GET(req: Request) {
  const gate = await gateLocalPairRequest(req);
  if (!gate.ok) return jsonResponse(gate.status, { available: false, reason: gate.reason, ...(gate.status === 401 ? { signInRequired: true } : {}) });
  const secret = readLocalPairSecret();
  if ("error" in secret) return jsonResponse(200, { available: false, reason: secret.error });
  return jsonResponse(200, { available: true });
}

/** Pairs this browser with the local daemon using the host-only secret; returns a scoped session token. */
export async function POST(req: Request) {
  const gate = await gateLocalPairRequest(req);
  if (!gate.ok) return jsonResponse(gate.status, { available: false, reason: gate.reason, ...(gate.status === 401 ? { signInRequired: true } : {}) });
  const secret = readLocalPairSecret();
  if ("error" in secret) return jsonResponse(200, { available: false, reason: secret.error });
  const exchanged = await exchangeLocalPairSecret(secret.secret);
  if ("error" in exchanged) return jsonResponse(200, { available: false, reason: exchanged.error });
  return jsonResponse(200, { available: true, token: exchanged.token });
}
