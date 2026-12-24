/**
 * Mini-skydive computer stage model (James overnight queue).
 * Clean-room pattern (watch -> dive in -> hand back); no copied code.
 * Pure: control/frame facts in, render model out. Watching never sends
 * input and says so; latency is the measured daemon-check round-trip
 * only — input latency is explicitly not measured, never invented.
 */

export type StageMode = "none" | "connecting" | "watching" | "controlling";

export function stageMode(input: {
  hasScreen: boolean;
  frameLoaded: boolean;
  humanControl: boolean;
}): { mode: StageMode; chip: string; hint: string; inputReachesScreen: boolean } {
  if (!input.hasScreen)
    return { mode: "none", chip: "", hint: "", inputReachesScreen: false };
  if (!input.frameLoaded)
    return {
      mode: "connecting",
      chip: "Connecting…",
      hint: "The screen appears when the first frame arrives.",
      inputReachesScreen: false,
    };
  if (input.humanControl)
    return {
      mode: "controlling",
      chip: "You have control",
      hint: "Input goes to the screen. Hand back when done — the agent re-observes before acting.",
      inputReachesScreen: true,
    };
  return {
    mode: "watching",
    chip: "Agent is driving",
    hint: "Watching — your clicks aren't sent. Dive in to take control.",
    inputReachesScreen: false,
  };
}

export type LatencySample = { ms: number; at: number };

/** Median daemon-check round-trip from fresh samples; null when unproven. */
export function latencyChip(
  samples: LatencySample[] | null | undefined,
  now: number,
): { medianMs: number; label: string; note: string } | null {
  if (!Array.isArray(samples)) return null;
  const fresh = samples
    .filter((s) => s && Number.isFinite(s.ms) && s.ms >= 0 && Number.isFinite(s.at) && now - s.at >= 0 && now - s.at <= 30_000)
    .slice(-5)
    .map((s) => s.ms)
    .sort((a, b) => a - b);
  if (fresh.length === 0) return null;
  const medianMs = Math.round(fresh[Math.floor(fresh.length / 2)]);
  return {
    medianMs,
    label: `daemon check ~${medianMs} ms`,
    note: "Measured daemon-check round-trip; input latency not measured.",
  };
}

/** Pointer position as clamped percent of the stage; null on bad geometry. */
export function pointerPct(
  x: number, y: number, width: number, height: number,
): { x: number; y: number } | null {
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  const clamp = (v: number) => Math.min(100, Math.max(0, v));
  return { x: clamp((x / width) * 100), y: clamp((y / height) * 100) };
}

export type Ripple = { id: number; x: number; y: number; at: number };

/** Drop expired ripples, cap the live set so clicks never pile up. */
export function pruneRipples(
  ripples: Ripple[] | null | undefined,
  now: number,
  ttlMs = 650,
): Ripple[] {
  if (!Array.isArray(ripples)) return [];
  return ripples.filter((r) => r && now - r.at >= 0 && now - r.at <= ttlMs).slice(-6);
}
