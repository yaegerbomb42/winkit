import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";
import { createMemories, createMemoryDetailed, isDatabaseConfigured, listMemories, parseMemoryInput } from "./store";

const offline = () => jsonResponse(503, { mode: "offline", error: "DATABASE_URL is not configured; using local storage" });

/** GET /api/memory?q=&bucket=&pinned=1&limit= — the owner's cross-session memories. */
export async function GET(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  if (!isDatabaseConfigured) return offline();
  const url = new URL(req.url);
  try {
    const memories = await listMemories(o.owner, {
      q: url.searchParams.get("q") ?? "",
      bucket: url.searchParams.get("bucket") ?? "",
      pinned: url.searchParams.get("pinned") === "1",
      includeSuperseded: url.searchParams.get("includeSuperseded") === "1",
      limit: Number(url.searchParams.get("limit") ?? 200),
    });
    return jsonResponse(200, { mode: "postgres", memories });
  } catch {
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}

/** POST /api/memory — creates one memory, or a batch via { memories: [...] }. */
export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  if (!isDatabaseConfigured) return offline();
  const body = await readJson(req, 256 * 1024).catch(() => ({}) as Record<string, unknown>);
  const raw = Array.isArray(body.memories) ? body.memories : [body];
  const inputs = raw
    .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
    .map(parseMemoryInput)
    .filter((x) => x !== null);
  if (!inputs.length) return jsonResponse(400, { error: "a valid bucket and text are required" });
  try {
    if (inputs.length === 1 && !Array.isArray(body.memories)) {
      const result = await createMemoryDetailed(o.owner, inputs[0]);
      return jsonResponse(result.action === "create" || result.action === "supersede" ? 201 : 200, {
        mode: "postgres",
        memory: result.memory,
        memories: result.memory ? [result.memory] : [],
        action: result.action,
        reason: result.reason,
        superseded: result.superseded,
        added: result.action === "create" || result.action === "supersede" ? 1 : 0,
        skipped: result.action === "duplicate" || result.action === "blocked" ? 1 : 0,
      });
    }
    const result = await createMemories(o.owner, inputs);
    return jsonResponse(201, {
      mode: "postgres",
      memory: result.memories[0] ?? null,
      memories: result.memories,
      added: result.added,
      skipped: result.skipped,
      superseded: result.superseded,
    });
  } catch (e) {
    if ((e as { code?: string }).code === "23505") return jsonResponse(409, { error: "duplicate memory" });
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}
