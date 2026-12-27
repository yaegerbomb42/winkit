"use client";

/**
 * The three dials. Each one changes something real:
 *  - budget, time: hard rails the daemon enforces (daemon/loop/governor.mjs)
 *  - effort: the compiled runtime plan (reasoning, turns, checks, model tier)
 */
import { useSyncExternalStore } from "react";
import type { AttributeName, CompiledRuntimePlan } from "./agentConfigCompiler";
import type { Autonomy } from "./market";
import { readLocal, writeLocal } from "@/lib/report";

export type Effort = "quick" | "standard" | "deep" | "max";
/** `autonomy` is set only once the person picked one; until then the daemon's default for them applies. */
export type RunLimits = { effort: Effort; minutes: number; usd: number; autonomy?: Autonomy };

export const EFFORTS: { id: Effort; label: string; hint: string; lane: string; attrs: Partial<Record<AttributeName, number>> }[] = [
  { id: "quick", label: "Quick", hint: "One pass, little checking", lane: "fast", attrs: { Speed: 92, Effort: 20, Verification: 30, Quality: 50, "Tool Depth": 38 } },
  { id: "standard", label: "Standard", hint: "Does the job and tests it", lane: "balanced", attrs: { Autonomy: 78 } },
  { id: "deep", label: "Deep", hint: "Thinks longer, checks everything", lane: "thorough", attrs: { Speed: 30, Effort: 92, Verification: 90, Quality: 92, Rigor: 88, "Tool Depth": 88, Autonomy: 84 } },
  { id: "max", label: "Max", hint: "Also reviews its own work", lane: "max", attrs: { Speed: 10, Effort: 100, Verification: 100, Quality: 100, Rigor: 100, "Tool Depth": 100, "Context Breadth": 90, Autonomy: 90 } },
];
export const MINUTES = [5, 15, 30, 60, 180, 480, 720] as const;
export const USD = [0, 1, 5, 20, 100] as const;

export const DEFAULT_LIMITS: RunLimits = { effort: "standard", minutes: 30, usd: 0 };
export const effortOf = (id: Effort) => EFFORTS.find((e) => e.id === id) ?? EFFORTS[1];
export const timeLabel = (m: number) => (m < 60 ? `${m} min` : m === 60 ? "1 hour" : `${m / 60} hours`);
export const usdLabel = (n: number) => (n === 0 ? "Free only" : `$${n}`);

const KEY = "winkit.limits.v1";
let cache: RunLimits = DEFAULT_LIMITS;
let loaded = false;
const listeners = new Set<() => void>();

export function parseLimits(raw: string | null): RunLimits {
  try {
    const j = JSON.parse(raw || "{}") as Partial<RunLimits>;
    return {
      effort: EFFORTS.some((e) => e.id === j.effort) ? (j.effort as Effort) : DEFAULT_LIMITS.effort,
      minutes: (MINUTES as readonly number[]).includes(j.minutes as number) ? (j.minutes as number) : DEFAULT_LIMITS.minutes,
      usd: (USD as readonly number[]).includes(j.usd as number) ? (j.usd as number) : DEFAULT_LIMITS.usd,
      ...(["read-only", "external-ask", "full"].includes(j.autonomy as string) ? { autonomy: j.autonomy } : {}),
    };
  } catch {
    return DEFAULT_LIMITS;
  }
}

export function getLimits(): RunLimits {
  if (!loaded && typeof window !== "undefined") {
    loaded = true;
    cache = parseLimits(readLocal(KEY));
  }
  return cache;
}

export function setLimits(patch: Partial<RunLimits>) {
  cache = { ...getLimits(), ...patch };
  writeLocal(KEY, JSON.stringify(cache));
  listeners.forEach((l) => l());
  applyEffort();
}

export const useLimits = (): RunLimits =>
  useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, getLimits, () => DEFAULT_LIMITS);

/** Feeds the runtime-plan compiler through the bridge every other control uses. */
export function applyEffort() {
  if (typeof window === "undefined") return;
  const e = effortOf(getLimits().effort);
  window.dispatchEvent(new CustomEvent("agent-config-change", { detail: { presetId: "effort-" + e.id, attrs: e.attrs } }));
}

/**
 * Rails sent with a run. Rebuilt and clamped by the daemon. Autonomy is explicit
 * because the task classifier may read "make me a page" as a question and arm the
 * run read-only, which ends it at the first edit; approvals still guard risky steps.
 */
export const pathForRun = (l: RunLimits) => ({ lane: effortOf(l.effort).lane, capUsd: l.usd, deadlineSec: l.minutes * 60, autonomy: l.autonomy ?? "external-ask", askVia: "approvals", onTimeout: "best" });

/** The clock ends a run, not a turn count sized for a short chat. */
export function planForTime(plan: CompiledRuntimePlan, l: RunLimits): CompiledRuntimePlan {
  const maxTurns = Math.min(2000, Math.max(plan.limits.maxTurns, l.minutes * 8));
  return { ...plan, limits: { ...plan.limits, maxTurns } };
}

const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|host\.docker\.internal)(:|\/|$)/;
export const isFreeRoute = (baseUrl: string, model: string) =>
  LOCAL.test(baseUrl) || (/^https:\/\/openrouter\.ai\//.test(baseUrl) && /(^openrouter\/free$|:free$)/.test(model));
