import crypto from "node:crypto";
import { ingestEvents, isDatabaseConfigured, RUN_STATUSES, setRunStatus, type IncomingEvent, type RunStatus } from "@/lib/server/persistence";
import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";
import { formatErrorForLog } from "@/lib/errorInfo";


type Ctx = { params: Promise<{ id: string }> };

function webhookAuthorized(req: Request): boolean {
  const expected = process.env.WINKIT_WEBHOOK_TOKEN;
  if (!expected) return false;
  const h = req.headers.get("authorization") || "";
  const token = h.replace(/^Bearer\s+/i, "");
  const a = crypto.createHash("sha256").update(token).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return !!token && crypto.timingSafeEqual(a, b);
}

/** Dual-path ingestion from the daemon webhook and the browser write-behind flusher. */
export async function POST(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  let owner: string;
  if (webhookAuthorized(req)) {
    owner = req.headers.get("x-winkit-owner") || "local";
  } else {
    const o = await resolveOwner(req);
    if ("response" in o) return o.response;
    owner = o.owner;
  }
  if (!isDatabaseConfigured) return jsonResponse(503, { mode: "offline" });
  let body: Record<string, unknown>;
  try {
    body = await readJson(req, 16 * 1024 * 1024);
  } catch {
    return jsonResponse(400, { error: "invalid body" });
  }
  if (typeof body.runId !== "string") return jsonResponse(400, { error: "runId is required" });
  const events: IncomingEvent[] = Array.isArray(body.events)
    ? (body.events as Record<string, unknown>[]).map((e) => ({
        seq: Number(e.seq),
        kind: typeof e.kind === "string" ? e.kind : typeof e.type === "string" ? e.type : "event",
        tag: typeof e.tag === "string" ? e.tag : undefined,
        text: typeof e.text === "string" ? e.text : undefined,
        detail: typeof e.detail === "string" ? e.detail : undefined,
        err: !!e.err,
        payload: e.payload ?? e,
      }))
    : [];
  const run = body.run && typeof body.run === "object" ? (body.run as Record<string, unknown>) : undefined;
  try {
    const result = await ingestEvents(owner, id, {
      runId: body.runId,
      events,
      run,
      contexts: Array.isArray(body.contexts) ? (body.contexts as { kind: string; label: string }[]) : undefined,
      checkpoints: Array.isArray(body.checkpoints) ? (body.checkpoints as { label?: string }[]) : undefined,
      claudeSessionId: typeof body.claudeSessionId === "string" ? body.claudeSessionId : undefined,
    });
    if (!result) return jsonResponse(404, { error: "session not found" });
    return jsonResponse(200, result);
  } catch (e) {
    if ((e as Error).message === "invalid runId") return jsonResponse(400, { error: "invalid runId" });
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}

/** Reconciles a stale "running" run (e.g. the daemon no longer knows it). */
export async function PATCH(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  if (!isDatabaseConfigured) return jsonResponse(503, { mode: "offline" });
  const body = await readJson(req, 16 * 1024).catch(() => ({}) as Record<string, unknown>);
  if (typeof body.runId !== "string" || !RUN_STATUSES.includes(body.status as RunStatus)) return jsonResponse(400, { error: "runId and a valid status are required" });
  const r = await setRunStatus(o.owner, id, body.runId, body.status as RunStatus).catch((e) => { console.warn("[b3:PATCH]", formatErrorForLog(e)); return null; });
  if (!r) return jsonResponse(404, { error: "run not found" });
  return jsonResponse(200, { run: r });
}
