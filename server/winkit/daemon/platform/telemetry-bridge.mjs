// Maps daemon run-stream events and Claude Code telemetry records into the
// typed platform telemetry schema (shared/telemetry-events.mjs).
//
// Pure: no fs/network. Callers append the returned inputs to TelemetryJournal,
// which validates, redacts, caps and respects the user's enabled toggle.
import { telemetryFromClaudeEvent } from "../runs/claude-code.mjs";

const str = (v, max = 600) => (typeof v === "string" ? v.slice(0, max) : "");

/**
 * Convert one normalized Claude Code telemetry record (daemon/runs/claude-code.mjs)
 * into a telemetry event input, or null when the record has no user-visible
 * action (e.g. intermediate usage counters, which roll into the result event).
 *
 * `ctx` may carry { ts, route } to override the timestamp/route label.
 */
export function claudeRecordToTelemetry(rec, ctx = {}) {
  if (!rec || typeof rec !== "object") return null;
  const ts = Number.isFinite(Number(ctx.ts)) ? Number(ctx.ts) : Number.isFinite(Number(rec.at)) ? Number(rec.at) : Date.now();
  const base = { ts, actor: "agent", tokens: 0, cost: null, files: [], route: str(ctx.route || rec.engine || "claude-code", 80) || null };
  switch (rec.kind) {
    case "session":
      return { ...base, type: "run.started", actor: "system", title: "Session started", detail: str(rec.model, 120), route: str(rec.model, 80) || base.route, status: "running" };
    case "message":
      return { ...base, type: "message", title: "Message", detail: str(rec.text), status: "ok" };
    case "thinking":
      return { ...base, type: "thinking", title: "Thinking", detail: str(rec.text), status: "ok" };
    case "tool":
      return { ...base, type: "tool.call", title: str(rec.tool || "tool", 120), detail: str(rec.summary || rec.toolUseId || ""), status: "ok" };
    case "command":
      return { ...base, type: "command", title: str(rec.tool || "Bash", 120), detail: str(rec.command || " "), status: "ok" };
    case "file":
      return { ...base, type: "file.write", title: str(rec.tool || "Write", 120), detail: str(rec.file || ""), files: rec.file ? [str(rec.file, 512)] : [], status: "ok" };
    case "tool-result":
      return { ...base, type: "tool.result", title: "Tool result", detail: str(rec.text), status: rec.ok === false ? "error" : "ok" };
    case "result": {
      const tokens = (Number(rec.inputTokens) || 0) + (Number(rec.outputTokens) || 0);
      return {
        ...base,
        type: "run.finished",
        actor: "system",
        title: rec.ok === false ? "Run failed" : "Run finished",
        detail: str(rec.text, 300),
        tokens,
        cost: typeof rec.costUsd === "number" && rec.costUsd >= 0 ? rec.costUsd : null,
        status: rec.ok === false ? "failed" : "ok",
      };
    }
    case "walkaway-plan":
      return { ...base, type: "run.started", actor: "system", title: "Walk-away plan set", detail: "No human watching required: check-ins, consequential-only approvals, recovery, verified-or-uncertain delivery.", status: "running" };
    case "checkin":
      return { ...base, type: "notification", actor: "system", title: "Check-in — still working without you", detail: str(rec.summary), status: "running" };
    case "approval-needed":
      return { ...base, type: "approval.requested", title: "Consequential action flagged", detail: str(rec.summary), status: "pending" };
    case "recovery":
      return { ...base, type: "session.resumed", actor: "system", title: "Recovered without a human", detail: str(rec.summary), status: "running" };
    case "delivery":
      return { ...base, type: rec.delivery === "failed" ? "error" : "run.finished", actor: "system",
        title: rec.delivery === "verified" ? "Delivered — verified" : rec.delivery === "unverified" ? "Delivered — unverified" : rec.delivery === "uncertain" ? "Outcome uncertain" : "Not delivered",
        detail: str(rec.summary), files: Array.isArray(rec.filesTouched) ? rec.filesTouched.slice(0, 32) : [],
        status: rec.delivery === "verified" || rec.delivery === "unverified" ? "success" : rec.delivery === "uncertain" ? "uncertain" : "failed" };
    default:
      return null;
  }
}

/**
 * Translate one raw stream-json event from a daemon run (VM or runner) into
 * typed telemetry inputs. Returns [] for events with no user-visible action.
 */
export function runStreamEventToTelemetry(ev, ctx = {}) {
  if (!ev || typeof ev !== "object") return [];
  if (ev.type === "winkit") {
    const ts = Number(ctx.ts) || Date.now();
    const route = str(ctx.route || "daemon", 80);
    const base = { ts, tokens: 0, cost: null, files: [], route };
    if (ev.event === "run:started") {
      return [{ ...base, type: "run.started", actor: "system", title: "Run started", detail: str(ev.mode || ev.isolation || "", 120), status: "running" }];
    }
    if (ev.event === "exit") {
      const ok = ev.code === 0;
      return [{ ...base, type: "run.finished", actor: "system", title: ok ? "Run finished" : "Run failed", detail: ok ? "" : "exit code " + String(ev.code ?? "?"), status: ok ? "ok" : "failed" }];
    }
    if (ev.event === "checkpoint") {
      const changed = Number(ev.filesChanged) || 0;
      return [{ ...base, type: "snapshot.saved", actor: "system", title: "Checkpoint saved", detail: changed + " file(s) changed", status: "ok" }];
    }
    if (ev.event === "connector-action") {
      return [{
        ...base, type: "connector.action", actor: "connector",
        title: str(ev.action || "connector action", 160), detail: str(ev.connector || "", 120),
        status: ev.ok === false ? "failed" : "success",
      }];
    }
    if (ev.event === "approval:pending") {
      return [{
        ...base, type: "approval.requested", actor: "agent",
        title: str(ev.tool || "Approval needed", 160), detail: str(ev.reason || "", 600), status: "pending",
      }];
    }
    if (ev.event === "approval:resolved") {
      return [{
        ...base, type: "approval.resolved", actor: "user",
        title: str(ev.tool || "Approval resolved", 160), detail: str(ev.decision || "", 600),
        status: ev.decision === "deny" || ev.status === "denied" ? "denied" : "success",
      }];
    }
    return [];
  }
  const records = telemetryFromClaudeEvent(ev, { at: Number(ctx.ts) || Date.now(), elapsedMs: 0 });
  const out = [];
  for (const rec of records) {
    const mapped = claudeRecordToTelemetry(rec, ctx);
    if (mapped) out.push(mapped);
  }
  return out;
}
