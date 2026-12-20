// Load the immutable YAML registry, freeze it, and gate new experiments.
// landing-abc is grandfathered; every other landing experiment must be 2-arm.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseYaml } from "./yaml.mjs";
import { validateRegisteredExperiment } from "./two-arm.mjs";
import { assignVariant } from "./sticky.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REGISTRY_PATH = join(HERE, "registry.yaml");

export const LANDING_ABC_ID = "landing-abc";
export const LANDING_ABC_VARIANTS = ["deadline", "free-local", "brain"];

function deepFreeze(value) {
  if (!value || typeof value !== "object") return value;
  Object.freeze(value);
  for (const v of Object.values(value)) deepFreeze(v);
  return value;
}

export function fingerprint(text) {
  return createHash("sha256").update(String(text), "utf8").digest("hex");
}

export function loadRegistryYaml(path = REGISTRY_PATH) {
  return readFileSync(path, "utf8");
}

export function parseRegistry(yamlText) {
  const doc = parseYaml(yamlText);
  if (!doc || doc.immutable !== true) throw new Error("registry-must-be-immutable");
  if (!Array.isArray(doc?.experiments) || doc.experiments.length === 0) throw new Error("registry-experiments-required");
  const ids = new Set();
  for (const exp of doc.experiments) {
    if (!exp || typeof exp.id !== "string" || !exp.id) throw new Error("experiment-id-required");
    if (ids.has(exp.id)) throw new Error("duplicate-experiment-id:" + exp.id);
    ids.add(exp.id);
    const gate = validateRegisteredExperiment(exp);
    if (!gate.valid) throw new Error("experiment-invalid:" + exp.id + ":" + gate.errors.join(","));
  }
  const landing = doc.experiments.find((e) => e.id === LANDING_ABC_ID);
  if (!landing) throw new Error("landing-abc-required");
  if (landing.frozen !== true) throw new Error("landing-abc-must-stay-frozen");
  const variants = (landing.variants || []).map((v) => v.id);
  if (variants.join(",") !== LANDING_ABC_VARIANTS.join(",")) throw new Error("landing-abc-mutated");
  return deepFreeze(doc);
}

export function loadRegistry(path = REGISTRY_PATH) {
  const yamlText = loadRegistryYaml(path);
  const registry = parseRegistry(yamlText);
  return { registry, fingerprint: fingerprint(yamlText), path };
}

export function experimentById(registry, id) {
  return (registry.experiments || []).find((e) => e.id === id) || null;
}

export function assignRegistered(registry, experimentId, anonId) {
  return assignVariant(experimentById(registry, experimentId), anonId);
}

/** Runtime mutation is rejected: the YAML file is the only source of truth. */
export function mutateRegistry() {
  throw new Error("registry-immutable");
}
