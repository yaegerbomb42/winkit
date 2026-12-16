/**
 * Local (bring-your-own) vs hosted VPS compute routing. Hosted compute is
 * admin-only; non-admin users always run their own daemon/VM.
 *
 * WINKIT_VPS_URL    base URL of the hosted winkit daemon (optional; hosted mode is disabled when unset)
 * WINKIT_VPS_TOKEN  operator/session token for that daemon (server-side only, never sent to the browser)
 * WINKIT_VPS_MAX_SLOTS_PER_USER / WINKIT_VPS_MAX_USERS  slot quota knobs (admin workspace today;
 *                   kept for a possible future paid tier)
 */
import { canUseVps, type ComputeMode, type UserRecord } from "./auth";
import { formatErrorForLog } from "@/lib/errorInfo";

export type VpsConfig = { url: string; token: string; configured: boolean; displayHost: string };

export function vpsConfig(): VpsConfig {
  const url = (process.env.WINKIT_VPS_URL || "").trim().replace(/\/+$/, "");
  const token = process.env.WINKIT_VPS_TOKEN || "";
  let displayHost = url;
  try {
    displayHost = new URL(url).host;
  } catch (e) { console.warn("[b3:url]", formatErrorForLog(e)); }
  return { url, token, configured: !!token && !!url, displayHost };
}

export type QuotaPolicy = { maxSlotsPerUser: number; maxUsers: number };

export function quotaPolicy(): QuotaPolicy {
  const n = (v: string | undefined, d: number) => {
    const x = Number(v);
    return Number.isFinite(x) && x > 0 ? Math.floor(x) : d;
  };
  return { maxSlotsPerUser: n(process.env.WINKIT_VPS_MAX_SLOTS_PER_USER, 1), maxUsers: n(process.env.WINKIT_VPS_MAX_USERS, 10) };
}

type Slot = { key: string; userId: string; acquiredAt: number; lastSeen: number };
const SLOT_TTL_MS = 90 * 60_000;
const g = globalThis as typeof globalThis & { __winkitVpsSlots?: Map<string, Slot> };
const slots = (g.__winkitVpsSlots ??= new Map<string, Slot>());

function sweep() {
  const now = Date.now();
  for (const [k, s] of slots) if (now - s.lastSeen > SLOT_TTL_MS) slots.delete(k);
}

export type SlotResult = { ok: true; slot: string; used: number; limit: number } | { ok: false; reason: string; used: number; limit: number };

/** Reserves a VPS VM slot for a user+workspace. Idempotent for the same key. */
export function acquireVpsSlot(userId: string, workspaceId: string): SlotResult {
  sweep();
  const policy = quotaPolicy();
  const key = userId + ":" + workspaceId;
  const mine = [...slots.values()].filter((s) => s.userId === userId);
  const existing = slots.get(key);
  if (existing) {
    existing.lastSeen = Date.now();
    return { ok: true, slot: key, used: mine.length, limit: policy.maxSlotsPerUser };
  }
  if (mine.length >= policy.maxSlotsPerUser) return { ok: false, reason: "per-user VPS slot quota reached", used: mine.length, limit: policy.maxSlotsPerUser };
  const users = new Set([...slots.values()].map((s) => s.userId));
  if (!users.has(userId) && users.size >= policy.maxUsers) return { ok: false, reason: "hosted VPS capacity reached", used: mine.length, limit: policy.maxSlotsPerUser };
  slots.set(key, { key, userId, acquiredAt: Date.now(), lastSeen: Date.now() });
  return { ok: true, slot: key, used: mine.length + 1, limit: policy.maxSlotsPerUser };
}

export function releaseVpsSlot(userId: string, workspaceId?: string): number {
  let n = 0;
  for (const [k, s] of slots) {
    if (s.userId === userId && (!workspaceId || k === userId + ":" + workspaceId)) {
      slots.delete(k);
      n++;
    }
  }
  return n;
}

export function vpsSlotUsage() {
  sweep();
  const byUser: Record<string, number> = {};
  for (const s of slots.values()) byUser[s.userId] = (byUser[s.userId] ?? 0) + 1;
  return { slots: slots.size, users: Object.keys(byUser).length, byUser, policy: quotaPolicy() };
}

export type ComputeDecision = { mode: ComputeMode; allowed: boolean; reason?: string };

export const HOSTED_ADMIN_ONLY_REASON = "Hosted compute is admin-only — connect your own machine or local VM";

/** Decides where a user's VM compute runs. Non-admin users always run locally (BYO compute). */
export function decideComputeMode(user: UserRecord | null, requested?: ComputeMode | null): ComputeDecision {
  const want = requested ?? user?.computeMode ?? "local";
  if (want !== "vps") return { mode: "local", allowed: true };
  if (!canUseVps(user)) return { mode: "local", allowed: false, reason: HOSTED_ADMIN_ONLY_REASON };
  if (!vpsConfig().configured) return { mode: "local", allowed: false, reason: "hosted VPS is not configured (set WINKIT_VPS_URL and WINKIT_VPS_TOKEN)" };
  return { mode: "vps", allowed: true };
}
