// Task-class deterministic verifiers + hierarchy helpers.
export {
  VERIFICATION_HIERARCHY, DETERMINISTIC_KINDS, tierOf, tierRank,
  applyHierarchy, disagreementMetrics,
} from "./hierarchy.mjs";
export { docVerifier } from "./doc.mjs";
export { codeVerifier } from "./code.mjs";
export { researchVerifier } from "./research.mjs";
export { browserVerifier } from "./browser.mjs";

import { docVerifier } from "./doc.mjs";
import { codeVerifier } from "./code.mjs";
import { researchVerifier } from "./research.mjs";
import { browserVerifier } from "./browser.mjs";

export const TASK_CLASSES = Object.freeze(["doc", "code", "research", "browser"]);

export function taskClassVerifier(taskClass, opts = {}) {
  switch (taskClass) {
    case "doc": return docVerifier(opts);
    case "code": return codeVerifier(opts);
    case "research": return researchVerifier(opts);
    case "browser": return browserVerifier(opts);
    default: throw new TypeError(`unknown task class: ${taskClass}`);
  }
}

/** Register the four task-class deterministic verifiers on a society. */
export function registerTaskClassVerifiers(society, opts = {}) {
  if (!society || typeof society.register !== "function") {
    throw new TypeError("registerTaskClassVerifiers requires a society");
  }
  society.register(docVerifier(opts.doc ?? {}));
  society.register(codeVerifier(opts.code ?? {}));
  society.register(researchVerifier(opts.research ?? {}));
  society.register(browserVerifier(opts.browser ?? {}));
  return society;
}
