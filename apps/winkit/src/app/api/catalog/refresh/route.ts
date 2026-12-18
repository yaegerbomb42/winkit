import { revalidateTag } from "next/cache";
import { CATALOG_TAG, getAggregatedCatalog } from "@/lib/catalog-cache";
import { crossSiteBlocked, currentUser, jsonResponse, loginRequired } from "@/lib/server/http";


const COOLDOWN_MS = 15_000;
const g = globalThis as typeof globalThis & { __winkitCatalogRefreshAt?: number };

/** On-demand catalog revalidation. Same-origin only; sign-in required whenever login is required. */
export async function POST(req: Request) {
  if (crossSiteBlocked(req)) return jsonResponse(403, { error: "cross-site request blocked" });
  // loginRequired() also covers "auto" (accounts exist, env unset) — the old
  // env-only check let anonymous callers trigger registry revalidation there.
  if (await loginRequired()) {
    const user = await currentUser(req);
    if (!user) return jsonResponse(401, { error: "sign in required" });
  }
  const now = Date.now();
  const last = g.__winkitCatalogRefreshAt ?? 0;
  if (now - last < COOLDOWN_MS) return jsonResponse(429, { error: "refresh cooling down", retryAfterMs: COOLDOWN_MS - (now - last) });
  g.__winkitCatalogRefreshAt = now;
  revalidateTag(CATALOG_TAG, { expire: 0 });
  const snapshot = await getAggregatedCatalog();
  return jsonResponse(200, { ok: true, etag: snapshot.etag, generatedAt: snapshot.generatedAt, count: snapshot.entries.length, sources: snapshot.sources });
}
