import { forkSessionAtStep } from "@/lib/checkpointFork";
import { jsonResponse, readJson } from "@/lib/server/http";
import { createChildSession, gate, loadTimelineBundle, newRunId } from "../../_shared";

type Ctx = { params: Promise<{ sessionId: string }> };

/**
 * POST /api/timeline/<sessionId>/fork { stepIndex, newPrompt?, providerOverride?, modelOverride? }
 *
 * Creates the child session (copied history up to the step, own workspace id,
 * parentSessionId/forkedFromStep lineage) and returns it ready to run. The
 * workspace restore target sha comes from the persisted checkpoint record,
 * never the caller; snapshots live in the daemon, so restore.status is
 * "pending-daemon" and the browser/daemon materializes targetSha into the
 * child's workspace via the daemon's POST /workspace/fork-restore (the fork
 * response carries the parent/child workspace ids; /fork/restore
 * re-authorizes the same instruction from the record on retry). Parent
 * history and checkpoints are untouched.
 */
export async function POST(req: Request, ctx: Ctx) {
  const g = await gate(req);
  if ("response" in g) return g.response;
  const body = await readJson(req, 64 * 1024).catch(() => ({}) as Record<string, unknown>);
  const stepIndex = Number(body.stepIndex ?? body.step);
  if (!Number.isInteger(stepIndex) || stepIndex < 0) return jsonResponse(400, { error: "stepIndex is required" });
  const { sessionId } = await ctx.params;
  const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
  try {
    const result = await forkSessionAtStep(
      sessionId,
      stepIndex,
      {
        newPrompt: str(body.newPrompt, 8000),
        providerOverride: str(body.providerOverride, 200),
        modelOverride: str(body.modelOverride, 200),
        title: str(body.title, 200),
      },
      {
        loadBundle: async (id) => {
          const bundle = await loadTimelineBundle(g.owner, id);
          if (!bundle) return null;
          return {
            session: {
              id: bundle.sessionRow.id,
              title: bundle.sessionRow.title,
              workspaceId: bundle.sessionRow.workspaceId,
              providerProfileId: bundle.sessionRow.providerProfileId,
              claudeSessionId: null,
              createdAt: "",
              updatedAt: "",
              archivedAt: null,
            },
            runs: bundle.runs.map((r) => ({
              id: r.id,
              sessionId: id,
              status: (r.status ?? "completed") as "completed",
              prompt: r.prompt ?? "",
              configSnapshot: r.configSnapshot ?? null,
              stats: r.stats ?? null,
              lastSeq: 0,
              startedAt: r.startedAt ?? "",
              endedAt: r.endedAt ?? null,
            })),
            events: bundle.events.map((e) => ({ runId: e.runId, seq: e.seq, kind: e.kind ?? "event", payload: e.payload })),
            contexts: bundle.contexts.map((c) => ({
              id: "",
              sessionId: id,
              kind: c.kind as "repo" | "file" | "image",
              label: c.label,
              source: c.source as "attached" | "agent",
            })),
            checkpoints: bundle.checkpoints.map((c) => ({
              id: "",
              sessionId: id,
              runId: c.runId,
              label: c.label,
              gitRef: c.gitRef,
              createdAt: "",
            })),
          };
        },
        createChild: (plan) => createChildSession(g.owner, plan),
        newRunId,
      },
    );
    if (!result) return jsonResponse(404, { error: "session or step not found" });
    return jsonResponse(201, { mode: "postgres", sessionId: result.sessionId, fork: result });
  } catch {
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}
