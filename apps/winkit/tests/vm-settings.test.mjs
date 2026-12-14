import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  clampResource,
  connectionDot,
  hostedToggleVisible,
  nearestStopIndex,
  persistencePatch,
  resourcePatch,
  sliderStops,
  PERSISTENCE_OPTIONS,
} from "../src/lib/vmSettings.ts";
import { pickComputeSettings } from "../src/lib/settings.ts";

const OWNED = ["src/components/ComputeModeToggle.tsx", "src/components/ComputePanel.tsx", "src/components/VmScreen.tsx"];
const source = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("removed copy never renders from owned components", () => {
  const removed = [
    "free forever, on your hardware with your keys",
    "Hosted compute is admin-only",
    "sign in to choose hosted compute",
    "Machine fleet",
    "Bring Your Own Compute",
  ];
  for (const file of OWNED) {
    const src = source(file);
    for (const phrase of removed) assert.ok(!src.includes(phrase), `${file} still contains: ${phrase}`);
  }
});

test("hosted toggle is admin-only, with no teaser for regular users", () => {
  assert.equal(hostedToggleVisible(true), true);
  assert.equal(hostedToggleVisible(false), false);
  // The toggle component gates the hosted segment behind the helper and the
  // non-admin branch renders only the Local VM segment.
  const src = source("src/components/ComputeModeToggle.tsx");
  assert.match(src, /hostedToggleVisible\(account\.vpsAllowed\)/);
  const start = src.indexOf("if (!allowed)");
  const nonAdmin = src.slice(start, src.indexOf("\n  }\n  return (", start));
  assert.ok(!nonAdmin.includes("Hosted"), "non-admin branch mentions hosted");
});

test("slider stops respect host ceilings and stay reachable", () => {
  assert.deepEqual(sliderStops("cpu", 4), [1, 2, 4]);
  assert.deepEqual(sliderStops("cpu", 5), [1, 2, 4, 5]);
  assert.deepEqual(sliderStops("ram", null), [2, 4, 6, 8, 12, 16, 24, 32]);
  assert.deepEqual(sliderStops("disk", undefined), [10, 20, 40, 60, 80, 120]);
  assert.equal(nearestStopIndex([1, 2, 4, 6], 4), 2);
  assert.equal(nearestStopIndex([2, 4, 6, 8], 5), 1); // preset 5 GiB snaps to nearest
  assert.equal(clampResource("cpu", 99, 8), 8);
  assert.equal(clampResource("ram", 0, null), 2);
  assert.equal(clampResource("disk", Number.NaN, null), 5);
});

test("resource patches switch to manual sizing and shape the apply payload", () => {
  assert.deepEqual(resourcePatch("cpu", 6, 8), { computeAuto: false, cpus: 6 });
  assert.deepEqual(resourcePatch("ram", 64, 16), { computeAuto: false, memGb: 16 });
  assert.deepEqual(resourcePatch("disk", 40, null), { computeAuto: false, diskGb: 40 });

  // The patch flows through the existing apply payload unchanged in shape.
  const settings = { computeAuto: true, cpus: 4, memGb: 4, diskGb: 20, vmPersistence: "persistent" };
  const next = { ...settings, ...resourcePatch("cpu", 2, 8), ...resourcePatch("disk", 10, null) };
  const payload = pickComputeSettings(next);
  assert.equal(payload.auto, false);
  assert.equal(payload.cpus, 2);
  assert.equal(payload.diskGb, 10);
  assert.equal(payload.memGb, 4);
});

test("persistence segmented control maps to the existing policy values", () => {
  assert.deepEqual(PERSISTENCE_OPTIONS.map((o) => o.label), ["Persistent", "Fresh per task"]);
  assert.deepEqual(persistencePatch("persistent"), { vmPersistence: "persistent" });
  assert.deepEqual(persistencePatch("reset"), { vmPersistence: "reset" });
  assert.deepEqual(persistencePatch("bogus"), { vmPersistence: "persistent" });
  const payload = pickComputeSettings({ cpus: 4, memGb: 4, ...persistencePatch("reset") });
  assert.equal(payload.vmPersistence, "reset");
});

test("connection dot is quiet and state-shaped", () => {
  assert.deepEqual(connectionDot("online"), { tone: "live", label: "Connected" });
  assert.equal(connectionDot("connecting").tone, "warn");
  assert.deepEqual(connectionDot("offline"), { tone: "off", label: "Offline" });
});
