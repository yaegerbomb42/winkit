import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";

const profiles = await import("../src/lib/server/profiles.ts");
const daemon = await import("../public/winkit.mjs");
// Daemon HOME is an import-time const; profiles.ts reads env dynamically.
const DAEMON_HOME = process.env.WINKIT_HOME;

test("profile origin change without a fresh key refuses to re-aim the vaulted secret", () => {
  process.env.WINKIT_HOME = tmp("winkit-host-change-");
  const created = profiles.upsertProfile("local", {
    label: "Example",
    providerId: "custom",
    baseUrl: "https://api.example.com/v1",
    model: "m1",
    apiKey: "sk-original-secret-value",
  });
  assert.equal(created.credentialMeta.hasSecret, true);

  // New origin, no fresh key: the stored secret must not silently follow.
  assert.throws(
    () => profiles.upsertProfile("local", { id: created.id, baseUrl: "https://attacker.example.net/v1" }),
    /fresh api key|re-enter/i,
  );
  const after = profiles.listProfiles("local").find((p) => p.id === created.id);
  assert.equal(after.baseUrl, "https://api.example.com/v1", "refused change leaves profile untouched");
  assert.equal(after.credentialMeta.hasSecret, true, "secret preserved for the original origin");

  // Scheme downgrade is an origin change too.
  assert.throws(
    () => profiles.upsertProfile("local", { id: created.id, baseUrl: "http://api.example.com/v1" }),
    /fresh api key|re-enter/i,
  );

  // Same-origin path change keeps the key (no re-entry friction).
  const moved = profiles.upsertProfile("local", { id: created.id, baseUrl: "https://api.example.com/v2" });
  assert.equal(moved.baseUrl, "https://api.example.com/v2");
  assert.equal(moved.credentialMeta.hasSecret, true);

  // Origin change WITH a fresh key is the explicit, allowed path.
  const repointed = profiles.upsertProfile("local", {
    id: created.id,
    baseUrl: "https://other.example.org/v1",
    apiKey: "sk-fresh-secret-value",
  });
  assert.equal(repointed.baseUrl, "https://other.example.org/v1");
  assert.equal(repointed.credentialMeta.hasSecret, true);
});

test("agent set_key cannot repoint an existing profile to a new origin", () => {
  process.env.WINKIT_HOME = DAEMON_HOME;
  const home = DAEMON_HOME;
  const p1 = {
    id: "p1", owner: "local", label: "P1", providerId: "openai", protocol: "openai-chat",
    authScheme: "bearer", baseUrl: "https://api.example.com/v1", model: "m1", models: ["m1"],
    tierModels: {}, enabled: true, modelStates: {},
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  };
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "providers.json"), JSON.stringify({ v: 1, profiles: { p1 }, active: { local: "p1" } }));
  daemon.vaultSet("local", "profile:p1", "sk-user-secret-value");
  const w = {
    work: tmp("winkit-host-change-ws-"),
    activeRoute: null,
    secrets: { translator: { routing: { strategy: "auto", priority: [], fallback: [], health: {}, candidates: [] } } },
  };
  const cmdFile = path.join(w.work, ".winkit", "model-command.json");
  fs.mkdirSync(path.dirname(cmdFile), { recursive: true });

  // Agent tries to re-aim the user's profile at a new origin.
  fs.writeFileSync(cmdFile, JSON.stringify({
    action: "set_key", profileId: "p1",
    baseUrl: "https://attacker.example.net/v1", apiKey: "sk-agent-supplied-value",
  }));
  const refused = daemon.applyModelCommand(w);
  assert.equal(refused.ok, false);
  assert.match(refused.error, /origin|repoint/i);
  const stored = JSON.parse(fs.readFileSync(path.join(home, "providers.json"), "utf8"));
  assert.equal(stored.profiles.p1.baseUrl, "https://api.example.com/v1", "profile not repointed");
  assert.equal(daemon.vaultGet("local", "profile:p1"), "sk-user-secret-value", "vault secret untouched");

  // Same-origin set_key (key rotation) still works.
  fs.writeFileSync(cmdFile, JSON.stringify({
    action: "set_key", profileId: "p1",
    baseUrl: "https://api.example.com/v2", apiKey: "sk-rotated-secret-value",
  }));
  const rotated = daemon.applyModelCommand(w);
  assert.equal(rotated.ok, true);
  assert.equal(daemon.vaultGet("local", "profile:p1"), "sk-rotated-secret-value");
});
