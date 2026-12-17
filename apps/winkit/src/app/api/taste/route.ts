import { buildHandoffPacket, shouldHandoff, type PromptTurn } from "@/lib/contextEngine";
import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";
import { legacyTasteSignalToCore, topTasteRules, type LegacyTasteSignalKind } from "@/lib/tasteLedger";
import type { GraveyardEntry, WatchdogAlert } from "@/lib/focusWatchdog";
import {
  addGraveyardEntry,
  addWatchdogAlert,
  createTasteRule,
  isDatabaseConfigured,
  listAlerts,
  listGraveyard,
  listTasteRules,
  listTasteSignals,
  parseTasteRule,
  parseTasteSignal,
  recordTasteSignal,
} from "./store";

const offline = () => jsonResponse(503, { mode: "offline", error: "DATABASE_URL is not configured; using local storage" });

/** GET /api/taste?workspace= — taste rules, recent signals, watchdog graveyard + alerts. */
export async function GET(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  if (!isDatabaseConfigured) return offline();
  const url = new URL(req.url);
  const workspace = url.searchParams.get("workspace") ?? "default";
  try {
    const [rules, signals, graveyard, alerts] = await Promise.all([
      listTasteRules(o.owner, workspace, url.searchParams.get("includeSuperseded") === "1"),
      listTasteSignals(o.owner, workspace, 100),
      listGraveyard(o.owner, workspace),
      listAlerts(o.owner, workspace),
    ]);
    return jsonResponse(200, { mode: "postgres", rules, signals, graveyard, alerts });
  } catch {
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}

/**
 * POST /api/taste — one of:
 *   { signal }                      record implicit feedback + re-distill rules
 *   { rule }                        create a manual taste rule
 *   { graveyard } / { alert }       persist a watchdog dead end / alert
 *   { action: "handoff", goal, turns?, summaries?, facts?, budget? }
 *                                   build a fresh-slate handoff packet
 *   { kind, subject }               legacy thin-ledger signal (mapped to core)
 */
export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  const body = await readJson(req, 512 * 1024).catch(() => ({}) as Record<string, unknown>);

  // Handoff building is pure: it works with or without Postgres, enriched
  // with stored taste rules + graveyard constraints when available.
  if (body.action === "handoff") {
    const goal = typeof body.goal === "string" ? body.goal.slice(0, 2000) : "";
    if (!goal) return jsonResponse(400, { error: "goal is required for a handoff" });
    const workspace = typeof body.workspaceId === "string" ? body.workspaceId : "default";
    let tasteRules: string[] = [];
    let graveyard: string[] = [];
    if (isDatabaseConfigured) {
      try {
        const [rules, grave] = await Promise.all([listTasteRules(o.owner, workspace), listGraveyard(o.owner, workspace)]);
        tasteRules = topTasteRules(rules, goal).map((r) => r.text);
        graveyard = grave.map((g) => `${g.approach} — ${g.whyKilled}`);
      } catch {}
    }
    const turns = (Array.isArray(body.turns) ? body.turns : [])
      .filter((t): t is Record<string, unknown> => !!t && typeof t === "object")
      .slice(-200)
      .map((t, i): PromptTurn => ({
        id: typeof t.id === "string" ? t.id : `t${i}`,
        role: t.role === "user" || t.role === "assistant" || t.role === "system" ? t.role : "tool",
        text: String(t.text ?? "").slice(0, 8000),
        ...(typeof t.filePath === "string" ? { filePath: t.filePath } : {}),
      }));
    const packet = buildHandoffPacket({
      goal,
      turns,
      summaries: Array.isArray(body.summaries) ? body.summaries.map(String).slice(0, 20) : [],
      facts: Array.isArray(body.facts) ? body.facts.map(String).slice(0, 50) : [],
      tasteRules,
      graveyard,
      activePaths: Array.isArray(body.activePaths) ? body.activePaths.map(String).slice(0, 24) : [],
      budget: Number(body.budget) || undefined,
    });
    const trigger = shouldHandoff({
      manual: body.manual !== false,
      verdict: typeof body.verdict === "string" ? body.verdict : null,
      usedTokens: Number(body.usedTokens) || undefined,
      budget: Number(body.contextBudget) || undefined,
      phaseChanged: body.phaseChanged === true,
    });
    return jsonResponse(200, { mode: isDatabaseConfigured ? "postgres" : "offline", packet, trigger });
  }

  if (!isDatabaseConfigured) return offline();
  try {
    // Legacy adapter: thin-ledger { kind: "reverted"|..., subject } maps
    // onto a core signal and records through the same distillation path.
    const legacyKinds = ["reverted", "canceled", "shortened", "retry", "accepted"];
    if (typeof body.kind === "string" && legacyKinds.includes(body.kind) && typeof body.subject === "string" && body.subject.trim()) {
      const core = legacyTasteSignalToCore({
        kind: body.kind as LegacyTasteSignalKind,
        subject: body.subject,
        sessionId: typeof body.sessionId === "string" ? body.sessionId.slice(0, 120) : null,
      });
      const signal = core ? parseTasteSignal({ ...core, workspaceId: body.workspaceId }) : null;
      if (!signal) return jsonResponse(400, { error: "valid kind and subject required" });
      const result = await recordTasteSignal(o.owner, signal);
      return jsonResponse(200, { mode: "postgres", action: "recorded", signal: result.signal, rules: result.rules, pending: result.pending });
    }
    if (body.signal && typeof body.signal === "object") {
      const signal = parseTasteSignal(body.signal as Record<string, unknown>);
      if (!signal) return jsonResponse(400, { error: "a valid signal kind and topic are required" });
      const result = await recordTasteSignal(o.owner, signal);
      return jsonResponse(201, { mode: "postgres", signal: result.signal, rules: result.rules, pending: result.pending });
    }
    if (body.rule && typeof body.rule === "object") {
      const rule = parseTasteRule(body.rule as Record<string, unknown>);
      if (!rule) return jsonResponse(400, { error: "rule text is required" });
      return jsonResponse(201, { mode: "postgres", rule: await createTasteRule(o.owner, rule) });
    }
    if (body.graveyard && typeof body.graveyard === "object") {
      const entry = body.graveyard as GraveyardEntry;
      if (!entry.id || !entry.approachFingerprint) return jsonResponse(400, { error: "graveyard id and approachFingerprint are required" });
      return jsonResponse(201, { mode: "postgres", graveyard: await addGraveyardEntry(o.owner, entry) });
    }
    if (body.alert && typeof body.alert === "object") {
      const alert = body.alert as WatchdogAlert;
      if (!alert.id || !alert.verdict) return jsonResponse(400, { error: "alert id and verdict are required" });
      return jsonResponse(201, { mode: "postgres", alert: await addWatchdogAlert(o.owner, alert) });
    }
    return jsonResponse(400, { error: "expected { signal }, { rule }, { graveyard }, { alert }, or { action: \"handoff\" }" });
  } catch {
    return jsonResponse(503, { mode: "offline", error: "database unavailable" });
  }
}
