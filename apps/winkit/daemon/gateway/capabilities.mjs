/**
 * Daemon gateway capability resolution (Astra Worker 05).
 * Canonical logic lives in shared/model-capabilities.mjs so daemon, browser
 * router and profile storage share one precedence contract.
 */
export {
  CAPABILITY_SOURCES, VISION_HINTS, TEXT_ONLY_HINTS, DESKTOP_DECISION_KINDS,
  registryVision, registryContextWindow, normalizeCapabilityMeta,
  resolveModelCapabilities, perceptionTier, parseDesktopDecision,
  decisionToToolCall, runDesktopDecisionAdapter,
} from "../../shared/model-capabilities.mjs";
import { resolveModelCapabilities } from "../../shared/model-capabilities.mjs";

/** Capabilities for one gateway candidate attempt, vs its FINAL normalized model. */
export function candidateCapabilities(cand, finalModel) {
  const perModel = cand && cand.modelCapabilities && typeof cand.modelCapabilities === "object"
    ? cand.modelCapabilities[finalModel] || cand.modelCapabilities[cand.model] || null
    : null;
  return resolveModelCapabilities({
    model: finalModel || (cand && cand.model) || "",
    verified: (cand && cand.verifiedCapabilities) || null,
    reported: perModel || (cand && cand.capabilities) || null,
  });
}
