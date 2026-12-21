import { randomBytes, randomUUID, createPublicKey, verify } from "node:crypto";
import { RunJournal, digest } from "@/techguide/persistence/journal";
import {
  CapabilityBroker,
  githubJson,
  type CapabilityRequest,
  type ExecutionEvidence,
} from "@/techguide/security/broker";
import { detectExecutionRecipe, githubSlug } from "@/techguide/recipes/repoRecipe";
import { dimensions } from "@/techguide/router/modelRouter";
let store: RunJournal;
const signingKey = randomBytes(32);
const bad = (error: string, status = 400) =>
  Response.json({ error, outcome: "FAILED", summary: error }, { status });
const updates = {
  "Model.Requested": "Inference requested directly from this device.",
  "Model.Received": "Response received. Content is not independently verified.",
  "Model.Unavailable":
    "Model unavailable. Check API keys or Ollama and its allowed origins.",
  "Model.Blocked": "No eligible route. Check keys, access and budget limits.",
  "Control.Paused": "Paused at the next step boundary.",
  "Control.Resumed": "Resumed.",
  "Control.Stopped": "Stopped. Check external work before retry.",
  "Device.Disconnected":
    "No guest paired. Run the companion to launch this recipe.",
  "Device.Requested": "Local launch requested.",
  "Device.Verified": "Local companion reported a successful HTTP health check.",
  "Device.Failed": "Guest launch failed. Inspect the local companion.",
  "Control.Interrupted": "Dispatch interrupted. Reconcile before retry.",
};
export async function POST(req: Request) {
  if (
    !req.headers.get("content-type")?.startsWith("application/json") ||
    Number(req.headers.get("content-length")) > 16000
  )
    return bad("Expected a small JSON request.");
  const body = await req.json().catch((e) => { console.warn("missions/start: invalid JSON body", e); return null; });
  if (!body || typeof body !== "object") return bad("Invalid request");
  const runId = body.runId ?? randomUUID();
  if (
    typeof runId !== "string" ||
    !/^([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/.test(
      runId,
    )
  )
    return bad("Invalid run identifier");
  store ??= new RunJournal(process.env.WINKIT_JOURNAL || "winkit.sqlite");
  const events = () =>
    store.replayFrom(
      runId,
      Number.isSafeInteger(body.lastSeenSeq) && body.lastSeenSeq >= 0
        ? body.lastSeenSeq
        : 0,
    );
  if (body.action === "replay") return Response.json({ events: events() });
  if (body.action === "update") {
    const type = body.type as keyof typeof updates;
    if (typeof type !== "string" || !Object.hasOwn(updates, type))
      return bad("Unknown event");
    const outcome =
      type === "Device.Verified"
        ? "VERIFIED"
        : type === "Device.Failed"
          ? "FAILED"
          : "UNCERTAIN";
    try {
      store.atomic(() => {
        const frames = store.replayFrom(runId);
        if (
          !frames.length ||
          frames.length > 300 ||
          frames.some(
            (f) => f.type === "Tool.Denied" || f.payload.outcome === "FAILED",
          )
        )
          throw Error("Invalid run");
        const launch = frames.find(
          (f) => f.type === "Device.Prepared",
        )?.payload;
        if (type.startsWith("Device.") && !launch)
          throw Error("No inspected target");
        if (type === "Device.Verified") {
          if (
            !frames.some((f) => f.type === "Device.Requested") ||
            frames.some((f) => f.type === "Device.Verified") ||
            !launch ||
            !launch.identity ||
            !Number.isInteger(body.status) ||
            body.status < 200 ||
            body.status >= 300
          )
            throw Error("Invalid receipt");
          const pub = createPublicKey({
            key: Buffer.from(String(launch.identity), "base64"),
            format: "der",
            type: "spki",
          });
          if (
            pub.asymmetricKeyType !== "ed25519" ||
            !verify(
              null,
              Buffer.from(
                JSON.stringify([runId, launch.tree, launch.port, body.status]),
              ),
              pub,
              Buffer.from(body.signature, "base64"),
            )
          )
            throw Error("Untrusted receipt");
        }
        if (
          ["Model.Requested", "Device.Requested"].includes(type) &&
          frames.some((f) => f.type === type)
        )
          throw Error("Already dispatched");
        store.append(runId, type, {
          summary: updates[type],
          actor: "browser",
          outcome,
        });
        store.checkpoint(runId, { outcome });
      });
    } catch {
      return bad("Invalid receipt, run state or duplicate dispatch.", 409);
    }
    return Response.json({ events: events(), outcome });
  }
  const config: Record<string, string> = {};
  for (const [name, choices] of Object.entries(dimensions)) {
    const v = body.config?.[name] ?? choices[0];
    if (!(choices as readonly string[]).includes(v))
      return bad("Invalid configuration");
    config[name] = v;
  }
  const repo = body.repoUrl || "";
  let slug = "";
  if (repo) {
    try {
      slug = githubSlug(repo);
    } catch {
      return bad("Use a public https://github.com/owner/repo URL.");
    }
  }
  const identity =
    typeof body.identity === "string" &&
    /^MCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=$/.test(body.identity)
      ? body.identity
      : "";
  if (
    !slug &&
    !body.hasObjective &&
    !(typeof body.objective === "string" && body.objective.trim())
  )
    return bad("Enter an objective or GitHub URL.");
  const request: CapabilityRequest = {
    id: runId,
    idempotencyKey: runId,
    capability: slug ? "net.fetch" : "ui.control",
    target: slug
      ? `https://api.github.com/repos/${slug}/git/trees/HEAD`
      : "workspace",
    riskTier: slug ? "T1" : "T0",
    payload: {
      config,
      identity,
      objectiveId: digest(body.objective || body.objectiveId || ""),
    },
  };
  const broker = new CapabilityBroker(store, signingKey, process.cwd(), [
    "api.github.com",
  ]);
  const approveEach = config.permissions === "Approve each action" && !!slug;
  if (approveEach && body.approved !== true)
    return bad("Approval required", 403);
  try {
    const result = await broker.execute(request, {
      toolsDisabled: config.permissions === "Disabled",
      approveEach,
      approval: approveEach ? broker.issueApproval(request) : undefined,
      runner: async (target): Promise<ExecutionEvidence> => {
        store.append(runId, "Task.Started", {
          summary: `${config.power} · ${config.effort}`,
          config,
        });
        if (!slug)
          return {
            outcome: "UNCERTAIN",
            summary: "Ready for device-side inference.",
          };
        try {
          const info = await githubJson(target);
          if (
            info.truncated ||
            !Array.isArray(info.tree) ||
            !/^[0-9a-f]{40}$/.test(info.sha)
          )
            throw Error("Incomplete repository tree.");
          const entries: { path: string; sha: string; type: string }[] =
            info.tree.filter((f: { type: string }) => f.type === "blob");
          async function read(name: string) {
            const f = entries.find((x) => x.path === name);
            if (!f || !/^[0-9a-f]{40}$/.test(f.sha)) return "";
            const blob = await githubJson(
              `https://api.github.com/repos/${slug}/git/blobs/${f.sha}`,
            );
            return Buffer.from(blob.content, "base64").toString();
          }
          const pkg = await read("package.json");
          const recipe = detectExecutionRecipe({
            files: entries.map((f) => f.path),
            packageJson: pkg ? JSON.parse(pkg) : undefined,
            requirements: await read("requirements.txt"),
          });
          if (!recipe.supported)
            return { outcome: "FAILED", summary: recipe.reasonIfUnsupported };
          store.append(runId, "Device.Prepared", {
            tree: info.sha,
            port: recipe.defaultPort,
            identity,
            summary: `Inspected ${recipe.recipeId} manifest.`,
          });
          return {
            outcome: "UNCERTAIN",
            summary: `Detected ${recipe.recipeId} · port ${recipe.defaultPort}. Not launched.`,
            recipe: { ...recipe, tree: info.sha },
          };
        } catch (e) {
          return {
            outcome: "FAILED",
            summary:
              e instanceof Error && e.message.startsWith("GitHub HTTP")
                ? e.message
                : "Cannot inspect GitHub tree. Check public access, manifest format and network.",
          };
        }
      },
    });
    return Response.json({
      ...result,
      runId,
      events: events(),
      guestConnected: false,
    });
  } catch {
    return bad(
      "Conflicting or interrupted mission. Reconcile the journal before retry.",
      409,
    );
  }
}
