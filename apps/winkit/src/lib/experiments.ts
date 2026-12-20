/**
 * Landing A/B/C (product sprint): sticky variant assignment + copy.
 * Assignment is deterministic from the metrics anon id (shared/experiments.mjs
 * registry is the source of truth for variants/kill criteria) and cached in
 * localStorage so a returning visitor keeps their variant even if the anon
 * id rotates. Vote is separate from assignment: voting records which pitch
 * resonates; conversion is measured on the assigned variant.
 */
import { metricsAnonId } from "./metricsClient";

export type LandingVariantId = "deadline" | "free-local" | "brain";

export const LANDING_EXPERIMENT_ID = "landing-abc";
const ASSIGNMENT_KEY = "winkit-exp-landing-abc";
const VOTE_KEY = "winkit-exp-landing-abc-vote";

export const LANDING_VARIANTS: Record<LandingVariantId, { label: string; headline: string; sub: string }> = {
  deadline: {
    label: "Deadline agent",
    headline: "Give it a deadline. Walk away.",
    sub: "Winkit runs the task on your own machine and hands back verified output when it's done — research, monitoring, overnight work.",
  },
  "free-local": {
    label: "Free & local",
    headline: "A free agent on your own machine.",
    sub: "Your model, your VM, your work saved. Local Ollama or your own key — no subscription, no cloud lock-in. Two clicks to a first task.",
  },
  brain: {
    label: "Brain intelligence",
    headline: "An agent with a Brain, not just a prompt.",
    sub: "Winkit's Brain plans, routes each step to the right model, and learns from every run — so long tasks finish instead of wandering.",
  },
};

const ORDER: LandingVariantId[] = ["deadline", "free-local", "brain"];

// FNV-1a, identical to shared/experiments.mjs assignVariant.
function hashString(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

export function assignLandingVariant(anonId: string = metricsAnonId()): LandingVariantId {
  try {
    const stored = localStorage.getItem(ASSIGNMENT_KEY);
    if (stored && ORDER.includes(stored as LandingVariantId)) return stored as LandingVariantId;
  } catch (e) {
    console.warn("winkit: landing assignment not read (storage unavailable)", e);
  }
  const variant = ORDER[hashString(LANDING_EXPERIMENT_ID + ":" + anonId) % ORDER.length];
  try {
    localStorage.setItem(ASSIGNMENT_KEY, variant);
  } catch (e) {
    console.warn("winkit: landing assignment not persisted (storage unavailable)", e);
  }
  return variant;
}

export function landingVote(): LandingVariantId | null {
  try {
    const v = localStorage.getItem(VOTE_KEY);
    return v && ORDER.includes(v as LandingVariantId) ? (v as LandingVariantId) : null;
  } catch {
    return null;
  }
}

export function recordLandingVote(variant: LandingVariantId): void {
  try {
    localStorage.setItem(VOTE_KEY, variant);
  } catch (e) {
    console.warn("winkit: landing vote not persisted (storage unavailable)", e);
  }
}
