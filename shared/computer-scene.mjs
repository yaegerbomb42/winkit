/**
 * SceneV1 hybrid desktop perception (Astra Worker 03, docs/notes/10).
 *
 * Canonical pure logic lives in vm/scene.cjs because the VM ships standalone
 * CommonJS shims (node builtins only); this wrapper re-exports it for host
 * (daemon/tests) consumers so merge/diff/render semantics can never drift
 * between the VM and the host. Node-only: do not import from browser code.
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const scene = require("../vm/scene.cjs");
const verified = require("../vm/verified.cjs");

export const {
  MAX_ELEMENTS, MAX_SCENE_BYTES, AX_MAX_NODES, DOM_MAX_CANDIDATES, OCR_TIMEOUT_MS,
  TEXT_TOKEN_TARGET, TEXT_TOKEN_MAX,
  normalizeRole, isSensitive, normalizeBounds, roiToDesktop, boundsIou,
  mergeElements, diffScenes, buildScene, renderSceneText, estimateTokens,
  needsOcr, createOcrCache, calibrateDom, domCandidates, validateScene,
} = scene;

export const {
  ACTION_KINDS, EXPECT_KINDS, FAILURE_CODES,
  validateVerifiedStep, resolveTarget, summarizeAction, summarizeElement,
  toLegacyActions, evaluateExpectations, recoveryPlan, isIdempotent,
} = verified;

export default scene;
