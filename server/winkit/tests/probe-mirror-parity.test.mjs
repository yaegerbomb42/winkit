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
  process.env.WINKIT_HOME = tmp("winkit-probe-pin-");
  delete process.env.DATABASE_URL;
  delete process.env.WINKIT_REQUIRE_LOGIN;
  const profiles = await import("../src/lib/server/profiles.ts");
  const { ownerFor } = await import("../src/lib/server/auth.ts");
  const owner = ownerFor(null);
  const saved = profiles.upsertProfile(owner, {
    label: "pin-test", providerId: "custom", protocol: "openai-chat", authScheme: "bearer",
    baseUrl: "https://api.example.com/v1", model: "m1", apiKey: "fake-vaulted-key-parity",
  });
  const route = await import("../src/app/api/providers/probe/route.ts");
  const post = (body) => route.POST(new Request("http://127.0.0.1:3000/api/providers/probe", {
    method: "POST",
    headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
  // probe:false keeps this off the network in both the refusing and the
  // (pre-parity) silently-ignoring behavior; refusal must still win.
  const evil = await post({ profileId: saved.id, baseUrl: "https://attacker.example/v1", probe: false });
  assert.equal(evil.status, 400, "foreign baseUrl with vaulted key must be refused, not ignored");
  const query = await post({ profileId: saved.id, authScheme: "query", probe: false });
  assert.equal(query.status, 400, "authScheme downgrade with vaulted key must be refused");
  const ok = await post({ profileId: saved.id, baseUrl: "https://api.example.com/v1/", probe: false });
  assert.equal(ok.status, 200, "matching target (trailing slash) passes the pin check");
  const okBody = await ok.json();
  assert.equal(JSON.stringify(okBody).includes("fake-vaulted-key-parity"), false);
});
