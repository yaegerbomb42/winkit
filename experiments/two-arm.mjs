// 2-arm validator for new landing experiments. landing-abc is grandfathered
// (frozen 3-arm). Bandits are forbidden on landing: second_task is delayed.

export function validateTwoArmSpec(spec = {}) {
  const errors = [];
  if (!Array.isArray(spec.variants) || spec.variants.length !== 2) {
    errors.push("exactly-2-arms-required");
  }
  if (spec.method === "bandit" && spec.surface === "landing") {
    errors.push("bandit-not-for-landing");
  }
  if (!spec.primaryMetric) errors.push("primary-metric-required");
  if (!(Number(spec.minimumWorthwhileEffect) > 0)) errors.push("min-worthwhile-effect-required");
  if (!(Number(spec.maxUsersPerArm) > 0)) errors.push("max-sample-required");
  if (spec.matureCohortsOnly !== true) errors.push("mature-cohorts-only-required");
  return { valid: errors.length === 0, errors };
}

/** Frozen experiments skip the 2-arm gate; every new landing experiment must pass. */
export function validateRegisteredExperiment(spec = {}) {
  if (spec.frozen === true) {
    const errors = [];
    if (!spec.id) errors.push("id-required");
    if (!Array.isArray(spec.variants) || spec.variants.length < 2) errors.push("variants-required");
    if (!spec.primaryMetric) errors.push("primary-metric-required");
    return { valid: errors.length === 0, errors, grandfathered: true };
  }
  return { ...validateTwoArmSpec(spec), grandfathered: false };
}
