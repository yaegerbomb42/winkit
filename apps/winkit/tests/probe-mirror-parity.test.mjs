// Probe mirror parity: the apps and server trees carry byte-identical copies
// of the provider-probe surface. They drifted once in each direction —
// server got zero-models honesty + checked flag (f03c7e89) that apps never
// received, apps got explicit vaulted-secret pin refusal (c499d83f) that
// server never received (server silently ignored caller overrides instead
// of refusing). If this fails, someone edited one copy; port the change to
// the other tree instead of weakening this test.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmp } from "./helpers.mjs";

const here = path.dirname(fileURLToPath(import.meta.url)); // <tree>/tests
const tree = path.resolve(here, ".."); // apps/winkit or server/winkit
const repo = path.resolve(tree, "..", "..");
const read = (p) => fs.readFileSync(p, "utf8");

test("probe mirror copies are byte-identical across apps and server trees", () => {
  for (const rel of [
    "src/lib/providers/probe.ts",
    "src/lib/providers/byokey.ts",
    "src/lib/settingsV2.ts",
    "src/app/api/providers/probe/route.ts",
    "tests/provider-probe-honesty.test.mjs",
    "tests/probe-mirror-parity.test.mjs",
  ]) {
    assert.equal(
      read(path.join(repo, "apps/winkit", rel)),
      read(path.join(repo, "server/winkit", rel)),
      `${rel} drifted between apps and server copies`,
    );
  }
});

test("probe route: vaulted profile secret pin refuses differing overrides", async () => {
  // Table-driven pin matrix. probe:false keeps every case off the network;
  // refusal must still win over the silently-ignoring pre-parity behavior.
  process.env.WINKIT_HOME = tmp("winkit-probe-pin-");
  for (const k of ["DATABASE_URL", "WINKIT_REQUIRE_LOGIN"]) delete process.env[k];
  const [{ upsertProfile }, { ownerFor }, route] = await Promise.all([
    import("../src/lib/server/profiles.ts"),
    import("../src/lib/server/auth.ts"),
    import("../src/app/api/providers/probe/route.ts"),
  ]);
  const saved = upsertProfile(ownerFor(null), {
    label: "pin-test", providerId: "custom", protocol: "openai-chat", authScheme: "bearer",
    baseUrl: "https://api.example.com/v1", model: "m1", apiKey: "fake-vaulted-key-parity",
  });
  const cases = [
    [{ baseUrl: "https://attacker.example/v1" }, 400, "foreign baseUrl refused, not ignored"],
    [{ authScheme: "query" }, 400, "authScheme downgrade refused"],
    [{ baseUrl: "https://api.example.com/v1/" }, 200, "matching target (trailing slash) passes"],
  ];
  for (const [override, want, why] of cases) {
    const res = await route.POST(new Request("http://127.0.0.1:3000/api/providers/probe", {
      method: "POST",
      headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", "content-type": "application/json" },
      body: JSON.stringify({ profileId: saved.id, probe: false, ...override }),
    }));
    assert.equal(res.status, want, why);
    assert.equal((await res.text()).includes("fake-vaulted-key-parity"), false, "key never echoed");
  }
});
