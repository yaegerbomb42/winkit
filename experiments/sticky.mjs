// Sticky deterministic assignment. Same FNV-1a as shared/experiments.mjs so
// a visitor who already has a landing-abc bucket keeps it.

export function hashString(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    // BMP code points match charCodeAt, which is what shared/experiments.mjs uses.
    h ^= str.codePointAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** Weighted sticky assignment: deterministic in (experimentId, anonId). */
export function assignVariant(experiment, anonId) {
  if (!experiment || !Array.isArray(experiment.variants) || !experiment.variants.length) return null;
  const total = experiment.variants.reduce((sum, v) => sum + Math.max(0, Number(v.weight) || 0), 0);
  if (total <= 0) return experiment.variants[0].id;
  let bucket = hashString(experiment.id + ":" + String(anonId || "")) % total;
  for (const variant of experiment.variants) {
    bucket -= Math.max(0, Number(variant.weight) || 0);
    if (bucket < 0) return variant.id;
  }
  return experiment.variants.at(-1).id;
}

export function assignmentKey(experimentId) {
  return "winkit-exp-" + String(experimentId || "");
}

/**
 * Persist assignment in a Storage-like object. Returning visitors keep the
 * stored variant even if the anon id later rotates.
 */
export function stickyAssign(experiment, anonId, storage) {
  const ids = (experiment?.variants || []).map((v) => v.id);
  const key = assignmentKey(experiment?.id);
  if (storage && typeof storage.getItem === "function") {
    try {
      const stored = storage.getItem(key);
      if (stored && ids.includes(stored)) return stored;
    } catch (e) {
      console.warn("winkit: experiment assignment not read (storage unavailable)", e);
    }
  }
  const variant = assignVariant(experiment, anonId);
  if (storage && typeof storage.setItem === "function" && variant) {
    try {
      storage.setItem(key, variant);
    } catch (e) {
      console.warn("winkit: experiment assignment not persisted (storage unavailable)", e);
    }
  }
  return variant;
}
