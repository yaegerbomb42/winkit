import assert from "node:assert";
import { RUN_CONFIG_DEFAULTS, RUN_CONFIG_OPTIONS, OVERSIGHT_MS, normalizeRunConfig, runConfigPrompt } from "../daemon/runs/run-config.mjs";

assert.deepEqual(normalizeRunConfig(null), RUN_CONFIG_DEFAULTS);
assert.deepEqual(normalizeRunConfig({ power: "bogus", vm: "off", effort: "max" }),
  { ...RUN_CONFIG_DEFAULTS, vm: "off", effort: "max" }, "invalid values fall back to defaults");
assert.equal(OVERSIGHT_MS["10m"], 600_000);
assert.equal(OVERSIGHT_MS.overnight, 43_200_000);
assert.equal(OVERSIGHT_MS["until-done"], null);
for (const [k, opts] of Object.entries(RUN_CONFIG_OPTIONS)) assert.ok(opts.includes(RUN_CONFIG_DEFAULTS[k]), k);
assert.match(runConfigPrompt({ tools: "off" }), /Tools and connectors are OFF/);
assert.match(runConfigPrompt({ tools: "approve-each" }), /STOP and report the exact action needing approval/);
assert.match(runConfigPrompt({ contexts: "many" }), /parallel contexts/);
assert.match(runConfigPrompt({ vm: "off" }), /Local VM is off/);
console.log("run-config.test.mjs OK");
