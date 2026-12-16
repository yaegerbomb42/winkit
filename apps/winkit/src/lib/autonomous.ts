"use client";

/**
 * 24/7 Autonomous Mode — shared types, config validation, and daemon client.
 * The supervisor itself lives host-side in public/winkit.mjs (AutonomousSupervisor);
 * normalizeAutonomousConfig here mirrors the daemon's clamping exactly.
 */
import { useEffect, useState } from "react";
import { daemonBase, getComputeRoute } from "./daemon";
import { getRuntimePlan, getRuntimePresetId } from "./agent";
import { compileAgentConfig } from "./agentConfigCompiler";
import { mcpServers } from "./catalog";
import { connectorRunHints } from "./connectorsClient";
import { resolveProviderRoute } from "./providers/router";
import { getSettings, providerConfig, type Settings } from "./settings";
import { getSettingsV2 } from "./settingsV2";
import { normalizeDepthLevel, type DepthLevel, type SculptStatus } from "./sculptor";
import { gateCompletionDecision, normalizeMaxRetries, type VerifyGateResult } from "./verifyGate";
import type { GradientStatus } from "./gradient";
import { formatErrorForLog } from "@/lib/errorInfo";

export type AutonomousStatusKind = "idle" | "running" | "cooldown" | "backoff" | "paused" | "complete" | "stopped";
export type AutonomousPauseReason = "stuck" | "daily-cap" | "error" | "needs-input" | null;

export type AutonomousConfig = {
  /** Pause between cycles. Default 15s. */
  cooldownMs: number;
  /** Consecutive no-progress cycles before auto-pausing. Default 3. */
  maxNoProgressCycles: number;
  /** Optional daily token cap; 0 = unlimited. */
  dailyTokenCap: number;
  /** Optional daily spend cap in USD; 0 = unlimited. */
  dailySpendCapUsd: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
  /** Gradient: scoreboard-driven selection pressure (see lib/gradient.ts). */
  gradientEnabled: boolean;
  architectEveryCycles: number;
  plateauCycles: number;
  betsEnabled: boolean;
  betCount: number;
  betTokenCap: number;
  scoreboardTimeoutMs: number;
  telemetryEveryCycles: number;
  focusEveryCycles: number;
};

export const AUTONOMOUS_DEFAULTS: AutonomousConfig = {
  cooldownMs: 15_000,
  maxNoProgressCycles: 3,
  dailyTokenCap: 0,
  dailySpendCapUsd: 0,
  backoffBaseMs: 30_000,
  backoffMaxMs: 15 * 60_000,
  gradientEnabled: true,
  architectEveryCycles: 4,
  plateauCycles: 3,
  betsEnabled: true,
  betCount: 3,
  betTokenCap: 0,
  scoreboardTimeoutMs: 120_000,
  telemetryEveryCycles: 1,
  focusEveryCycles: 3,
};

export type AutonomousStatus = {
  enabled: boolean;
  workspaceId: string;
  objective?: string;
  config?: AutonomousConfig;
  status: AutonomousStatusKind;
  pauseReason?: AutonomousPauseReason;
  cycle: number;
  noProgress?: number;
  usage?: { day: string; tokens: number; costUsd: number };
  totalTokens?: number;
  totalCostUsd?: number;
  startedAt?: string | null;
  lastError?: string;
  updatedAt?: string;
  /** Present when the session runs the coarse-to-fine sculpting engine. */
  mode?: "sculpt";
  sculpt?: SculptStatus;
  /** Spec-Lock verification gate result, when the daemon/coordinator reported one. */
  verification?: Pick<VerifyGateResult, "status" | "attempts" | "maxRetries"> | null;
  /** Gradient scoreboard view (metrics, verdicts, RFC, graveyard, focus, auction, taste). */
  gradient?: GradientStatus | null;
};

export type AutonomousVerifyGateConfig = { enabled: boolean; maxRetries: number };
export const AUTONOMOUS_VERIFY_GATE_DEFAULTS: AutonomousVerifyGateConfig = { enabled: true, maxRetries: 2 };

export function normalizeAutonomousVerifyGate(input: Partial<AutonomousVerifyGateConfig> = {}): AutonomousVerifyGateConfig {
  return {
    enabled: input.enabled !== false,
    maxRetries: normalizeMaxRetries(input.maxRetries, AUTONOMOUS_VERIFY_GATE_DEFAULTS.maxRetries),
  };
}

/**
 * Completion path guard: an autonomous run may only be accepted as complete
 * when the verification gate passed (or the repo has no detectable checks).
 * A daemon-reported "complete" without a gate result is not accepted.
 */
export function autonomousCompletionDecision(
  status: AutonomousStatus | null | undefined,
  gate?: Pick<VerifyGateResult, "status"> | null,
): { canComplete: boolean; reason: string } {
  if (!status || status.status !== "complete") return { canComplete: false, reason: "autonomous run has not reported completion" };
  return gateCompletionDecision(gate ?? status.verification ?? null);
}

export const isAutonomousActive = (s: AutonomousStatus | null | undefined): boolean =>
  !!s && (s.status === "running" || s.status === "cooldown" || s.status === "backoff");

/** Validates/clamps autonomous config. Keep in lockstep with the daemon copy. */
export function normalizeAutonomousConfig(input: Partial<AutonomousConfig> = {}): AutonomousConfig {
  const num = (v: unknown, fallback: number, min: number, max: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  const c = input && typeof input === "object" ? input : {};
  return {
    cooldownMs: Math.round(num(c.cooldownMs, AUTONOMOUS_DEFAULTS.cooldownMs, 0, 60 * 60_000)),
    maxNoProgressCycles: Math.round(num(c.maxNoProgressCycles, AUTONOMOUS_DEFAULTS.maxNoProgressCycles, 1, 100)),
    dailyTokenCap: Math.round(num(c.dailyTokenCap, 0, 0, 1e12)),
    dailySpendCapUsd: num(c.dailySpendCapUsd, 0, 0, 1e6),
    backoffBaseMs: Math.round(num(c.backoffBaseMs, AUTONOMOUS_DEFAULTS.backoffBaseMs, 100, 60 * 60_000)),
    backoffMaxMs: Math.round(num(c.backoffMaxMs, AUTONOMOUS_DEFAULTS.backoffMaxMs, 1000, 6 * 60 * 60_000)),
    gradientEnabled: c.gradientEnabled !== false,
    architectEveryCycles: Math.round(num(c.architectEveryCycles, AUTONOMOUS_DEFAULTS.architectEveryCycles, 1, 50)),
    plateauCycles: Math.round(num(c.plateauCycles, AUTONOMOUS_DEFAULTS.plateauCycles, 1, 50)),
    betsEnabled: c.betsEnabled !== false,
    betCount: Math.round(num(c.betCount, AUTONOMOUS_DEFAULTS.betCount, 2, 5)),
    betTokenCap: Math.round(num(c.betTokenCap, 0, 0, 1e12)),
    scoreboardTimeoutMs: Math.round(num(c.scoreboardTimeoutMs, AUTONOMOUS_DEFAULTS.scoreboardTimeoutMs, 1000, 600_000)),
    telemetryEveryCycles: Math.round(num(c.telemetryEveryCycles, AUTONOMOUS_DEFAULTS.telemetryEveryCycles, 1, 50)),
    focusEveryCycles: Math.round(num(c.focusEveryCycles, AUTONOMOUS_DEFAULTS.focusEveryCycles, 1, 50)),
  };
}

export function autonomousStatusLabel(s: AutonomousStatus | null | undefined): string {
  if (!s || s.status === "idle") return "24/7 off";
  const cycle = `cycle ${s.cycle}`;
  switch (s.status) {
    case "running":
      return `24/7 running · ${cycle}`;
    case "cooldown":
      return `24/7 cooling down · ${cycle} done`;
    case "backoff":
      return `24/7 backing off (provider/VM) · ${cycle}`;
    case "paused":
      return s.pauseReason === "stuck"
        ? `24/7 paused · stuck-loop breaker · ${cycle}`
        : s.pauseReason === "daily-cap"
          ? `24/7 paused · daily cap · ${cycle}`
          : s.pauseReason === "needs-input"
            ? `24/7 needs input · focus supervisor · ${cycle}`
            : `24/7 paused · ${cycle}`;
    case "complete": {
      const decision = autonomousCompletionDecision(s);
      return decision.canComplete
        ? `24/7 complete · verified · ${s.cycle} cycles`
        : `24/7 verification pending · ${s.cycle} cycles`;
    }
    case "stopped":
      return `24/7 stopped · ${s.cycle} cycles`;
  }
}

/* ── per-workspace toggle persistence (browser side; daemon state is authoritative) ── */

const PREF_KEY = (workspaceId: string) => `winkit:autonomous:${workspaceId}`;

export type AutonomousPrefs = { enabled: boolean; config: AutonomousConfig; targetDepth?: DepthLevel; verifyGate?: AutonomousVerifyGateConfig };

export function loadAutonomousPrefs(workspaceId: string): AutonomousPrefs {
  try {
    const raw = localStorage.getItem(PREF_KEY(workspaceId));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AutonomousPrefs>;
      return {
        enabled: !!parsed.enabled,
        config: normalizeAutonomousConfig(parsed.config),
        ...(parsed.targetDepth !== undefined ? { targetDepth: normalizeDepthLevel(parsed.targetDepth) } : {}),
        verifyGate: normalizeAutonomousVerifyGate(parsed.verifyGate),
      };
    }
  } catch (e) { console.warn("[b3:loadAutonomousPrefs]", formatErrorForLog(e)); }
  return { enabled: false, config: { ...AUTONOMOUS_DEFAULTS }, verifyGate: { ...AUTONOMOUS_VERIFY_GATE_DEFAULTS } };
}

export function saveAutonomousPrefs(workspaceId: string, prefs: AutonomousPrefs): void {
  try {
    localStorage.setItem(
      PREF_KEY(workspaceId),
      JSON.stringify({
        enabled: prefs.enabled,
        config: normalizeAutonomousConfig(prefs.config),
        ...(prefs.targetDepth !== undefined ? { targetDepth: normalizeDepthLevel(prefs.targetDepth) } : {}),
        verifyGate: normalizeAutonomousVerifyGate(prefs.verifyGate),
      }),
    );
  } catch (e) { console.warn("[b3:saveAutonomousPrefs]", formatErrorForLog(e)); }
}

/** Polls the daemon's sculpting status; adaptive interval while a session is active. */
export function useAutonomousStatus(activeHint = false): { status: AutonomousStatus | null; setStatus: (s: AutonomousStatus | null) => void; active: boolean } {
  const [status, setStatus] = useState<AutonomousStatus | null>(null);
  const active = activeHint || isAutonomousActive(status);
  useEffect(() => {
    let live = true;
    const poll = async () => {
      const st = await fetchAutonomousStatus(getSettings());
      if (live && st) setStatus(st);
    };
    void poll();
    const id = setInterval(poll, active ? 4000 : 20000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [active]);
  return { status, setStatus, active };
}

/* ── daemon client ── */

const headers = (s: Settings) => ({
  ...(getComputeRoute() === "vps" ? {} : { authorization: `Bearer ${s.daemonToken}` }),
  "content-type": "application/json",
  "x-winkit-workspace": s.workspaceId || "default",
});

async function autonomousRequest(s: Settings, path: string, init?: RequestInit): Promise<AutonomousStatus | null> {
  try {
    const r = await fetch(daemonBase(s) + path, { ...init, headers: headers(s), credentials: "include" });
    if (!r.ok) return null;
    return (await r.json()) as AutonomousStatus;
  } catch {
    return null;
  }
}

export const fetchAutonomousStatus = (s: Settings) => autonomousRequest(s, "/autonomous");

export const stopAutonomous = (s: Settings) => autonomousRequest(s, "/autonomous/stop", { method: "POST", body: "{}" });

/**
 * Builds the run-body template the supervisor reuses for every cycle, mirroring
 * useAgent's send() body. Raw keys are stripped daemon-side before persisting;
 * profile/vault resolution happens host-side per cycle.
 */
export async function buildAutonomousRunBody(s: Settings): Promise<Record<string, unknown>> {
  const currentPlan = getRuntimePlan();
  const presetId = getRuntimePresetId();
  const plan = s.maxContextTokens
    ? compileAgentConfig(currentPlan.attributes, { presetId, maxContextTokens: s.maxContextTokens })
    : currentPlan;
  const hints = await connectorRunHints(s);
  const v2 = getSettingsV2();
  const route = resolveProviderRoute(v2, { presetId, tier: plan.tier.model });
  const providerBody: Record<string, unknown> = { ...providerConfig(s) };
  if (v2.routing) {
    providerBody.routing = {
      strategy: v2.routing.strategy,
      priority: v2.routing.priority,
      fallback: v2.routing.fallback,
      agentOverride: v2.routing.agentOverride ?? null,
    };
  }
  const activeProfile = v2.activeProfileId ? v2.profiles[v2.activeProfileId] : null;
  if (route && v2.profiles[route.profileId]) {
    providerBody.profileId = route.profileId;
    if (route.model) providerBody.model = route.model;
    providerBody.apiKey = "";
  } else if (activeProfile) {
    providerBody.profileId = activeProfile.id;
    providerBody.apiKey = "";
  }
  return {
    provider: providerBody,
    runtimePlan: plan,
    maxContextTokens: plan.memory.maxContextPerTurn,
    env: hints.env,
    mcp: mcpServers({ ...s, mcpCustom: hints.mcpCustom }),
  };
}

/** Runs the Spec-Lock gate against the workspace root via the swarm coordinator API. */
export async function requestAutonomousVerification(s: Settings, objective: string): Promise<VerifyGateResult | null> {
  try {
    const r = await fetch("/api/swarm", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "verify-workspace", workspaceId: s.workspaceId || "default", goal: objective }),
    });
    if (!r.ok) return null;
    const j = (await r.json()) as { gate?: VerifyGateResult };
    return j.gate ?? null;
  } catch {
    return null;
  }
}

export async function startAutonomous(
  s: Settings,
  objective: string,
  config: AutonomousConfig,
  targetDepth?: DepthLevel,
  verifyGate: AutonomousVerifyGateConfig = AUTONOMOUS_VERIFY_GATE_DEFAULTS,
): Promise<AutonomousStatus | null> {
  const runBody = await buildAutonomousRunBody(s);
  return autonomousRequest(s, "/autonomous/start", {
    method: "POST",
    body: JSON.stringify({
      objective,
      mode: "sculpt",
      targetDepth: normalizeDepthLevel(targetDepth),
      config: normalizeAutonomousConfig(config),
      verifyGate: normalizeAutonomousVerifyGate(verifyGate),
      runBody,
    }),
  });
}

export { getSettings };
