/**
 * Minimal Local VM settings model, shared by ComputePanel / ComputeModeToggle
 * and the tests. Pure shaping only — applying still goes through the existing
 * settings store + daemon compute paths (pickComputeSettings/updateVmResources).
 */

import { normalizeVmPersistence, type VmPersistence } from "@/lib/vmPersistence";

export type ResourceKind = "cpu" | "ram" | "disk";

/** Segmented slider stops per resource; filtered to the host ceiling at render. */
export const RESOURCE_STOPS: Record<ResourceKind, number[]> = {
  cpu: [1, 2, 4, 6, 8, 12, 16],
  ram: [2, 4, 6, 8, 12, 16, 24, 32],
  disk: [10, 20, 40, 60, 80, 120],
};

export const RESOURCE_MIN: Record<ResourceKind, number> = { cpu: 1, ram: 2, disk: 5 };

export function clampResource(kind: ResourceKind, value: number, max?: number | null): number {
  const floor = RESOURCE_MIN[kind];
  const v = Number.isFinite(value) ? value : floor;
  const capped = max && max > floor ? Math.min(v, max) : v;
  return Math.max(floor, capped);
}

/** Stops available under a host ceiling; the ceiling itself is always reachable. */
export function sliderStops(kind: ResourceKind, max?: number | null): number[] {
  const stops = RESOURCE_STOPS[kind].filter((n) => !max || n <= max);
  if (max && max > RESOURCE_MIN[kind] && !stops.includes(max)) stops.push(max);
  return stops.length ? stops : [RESOURCE_MIN[kind]];
}

/** Index of the stop nearest to a (possibly off-stop, e.g. preset) value. */
export function nearestStopIndex(stops: number[], value: number): number {
  let best = 0;
  for (let i = 1; i < stops.length; i++) {
    if (Math.abs(stops[i] - value) < Math.abs(stops[best] - value)) best = i;
  }
  return best;
}

export type ResourcePatch = { computeAuto: false; cpus?: number; memGb?: number; diskGb?: number };

/** Settings patch for a slider move: manual sizing, value clamped to the ceiling. */
export function resourcePatch(kind: ResourceKind, value: number, max?: number | null): ResourcePatch {
  const v = clampResource(kind, value, max);
  if (kind === "cpu") return { computeAuto: false, cpus: v };
  if (kind === "ram") return { computeAuto: false, memGb: v };
  return { computeAuto: false, diskGb: v };
}

export const PERSISTENCE_OPTIONS: { id: VmPersistence; label: string }[] = [
  { id: "persistent", label: "Persistent" },
  { id: "reset", label: "Fresh per task" },
];

export function persistencePatch(value: unknown): { vmPersistence: VmPersistence } {
  return { vmPersistence: normalizeVmPersistence(value) };
}

/** The hosted toggle exists only for admins; regular users never see it. */
export function hostedToggleVisible(vpsAllowed: boolean): boolean {
  return vpsAllowed === true;
}

export type ConnectionDot = { tone: "live" | "warn" | "off"; label: string };

export function connectionDot(link: string): ConnectionDot {
  if (link === "online") return { tone: "live", label: "Connected" };
  if (link === "connecting" || link === "pairing") return { tone: "warn", label: "Connecting" };
  return { tone: "off", label: "Offline" };
}
