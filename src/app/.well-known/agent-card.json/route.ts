import { capabilityAgentCard } from "../../../../shared/capability-store.mjs";

/** A2A-style agent card for the Capability Store endpoint (adapted from Astra). */
export function GET(req: Request) {
  const url = new URL(req.url);
  const proto = req.headers.get("x-forwarded-proto") || url.protocol.replace(":", "");
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || url.host;
  return Response.json(capabilityAgentCard(proto + "://" + host));
}
