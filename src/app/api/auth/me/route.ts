import { canUseVps, countUsers, signupAllowed, toPublicUser } from "@/lib/server/auth";
import { currentUser, jsonResponse } from "@/lib/server/http";
import { vpsConfig } from "@/lib/server/compute";


export async function GET(req: Request) {
  const user = await currentUser(req);
  const vps = vpsConfig();
  return jsonResponse(200, {
    user: user ? toPublicUser(user) : null,
    vpsAllowed: canUseVps(user),
    signupAllowed: signupAllowed(),
    accountsExist: (await countUsers()) > 0,
    compute: { vpsConfigured: vps.configured, vpsHost: vps.displayHost, mode: user?.computeMode ?? "local" },
  });
}
