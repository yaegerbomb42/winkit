import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { runProviderPreflight } from "../public/winkit.mjs";

// Doomed-run preflight: startRun used to reserve the slot, create the journal
// and (detached) answer 202 before provider resolution, so a run with no
// usable provider/model/key was accepted and only died later in-stream.
// runProviderPreflight must reject only provably-doomed configs (422 + code)
// and never false-reject keyless local endpoints or routing-backed runs.
const noProfile = () => null;
const profile = (up) => () => up;
const noRouting = () => null;
const routing = (candidates) => () => candidates;

test("anthropic path: no key and no vault profile is doomed", () => {
  const r = runProviderPreflight({}, { resolveProfile: noProfile, routingCandidates: noRouting });
  assert.equal(r.status, 422);
  assert.equal(r.code, "provider_key_missing");
  assert.match(r.error, /add a provider key/i);
});

test("anthropic path: explicit key or vault fallback passes", () => {
  assert.equal(runProviderPreflight({ apiKey: "k" }, { resolveProfile: noProfile }), null);
  assert.equal(
    runProviderPreflight({}, { resolveProfile: profile({ protocol: "anthropic", apiKey: "k", baseUrl: "https://api.anthropic.com", model: "" }) }),
    null,
  );
  assert.equal(
    runProviderPreflight({}, { resolveProfile: profile({ protocol: "openai-chat", apiKey: "k", baseUrl: "https://example.test/v1", model: "m" }) }),
    null,
  );
});

test("custom anthropic baseUrl without a key falls back to an empty key: doomed", () => {
  const r = runProviderPreflight(
    { protocol: "anthropic", baseUrl: "https://proxy.example.test" },
    { resolveProfile: noProfile },
  );
  assert.equal(r.code, "provider_key_missing");
  assert.equal(
    runProviderPreflight({ protocol: "anthropic", baseUrl: "https://proxy.example.test", apiKey: "k", model: "m" }, { resolveProfile: noProfile }),
    null,
  );
});

test("missing profile is doomed before reserve, not a stderr after 202", () => {
  for (const p of [{ profileId: "nope" }, { useActiveProfile: true }]) {
    const r = runProviderPreflight(p, { resolveProfile: noProfile });
    assert.equal(r.status, 422);
    assert.equal(r.code, "provider_profile_not_found");
  }
});

test("anthropic profile without a key is doomed (translator is nulled, no fallback)", () => {
  const r = runProviderPreflight(
    { profileId: "p1" },
    { resolveProfile: profile({ protocol: "anthropic", apiKey: "", baseUrl: "https://api.anthropic.com", model: "claude-x" }) },
  );
  assert.equal(r.code, "provider_key_missing");
});

test("profile without baseUrl or model is doomed; tier/request model rescues", () => {
  const up = { protocol: "openai-chat", apiKey: "k", baseUrl: "", model: "" };
  assert.equal(runProviderPreflight({ profileId: "p1" }, { resolveProfile: profile(up) }).code, "provider_base_url_required");
  const up2 = { ...up, baseUrl: "https://example.test/v1" };
  assert.equal(runProviderPreflight({ profileId: "p1" }, { resolveProfile: profile(up2) }).code, "model_required");
  assert.equal(runProviderPreflight({ profileId: "p1", model: "m" }, { resolveProfile: profile(up2) }), null);
  assert.equal(runProviderPreflight({ profileId: "p1" }, { resolveProfile: profile(up2), tierModel: "tier-m" }), null);
  assert.equal(runProviderPreflight({ profileId: "p1" }, { resolveProfile: profile({ ...up2, model: "m" }) }), null);
});

test("translator path: missing baseUrl or model is doomed", () => {
  const base = { kind: "openai", protocol: "openai-chat", apiKey: "k", model: "m" };
  assert.equal(runProviderPreflight({ ...base, baseUrl: "" }, { resolveProfile: noProfile }).code, "provider_base_url_required");
  assert.equal(
    runProviderPreflight({ ...base, baseUrl: "https://example.test/v1", model: "" }, { resolveProfile: noProfile, routingCandidates: noRouting }).code,
    "model_required",
  );
  assert.equal(runProviderPreflight({ ...base, baseUrl: "https://example.test/v1" }, { resolveProfile: noProfile }), null);
});

test("translator path: routing candidates supply model and key", () => {
  const p = { kind: "openai", protocol: "openai-chat", baseUrl: "https://openrouter.ai/api/v1", model: "", routing: { strategy: "auto" } };
  assert.equal(
    runProviderPreflight(p, { resolveProfile: noProfile, routingCandidates: routing([{ model: "m", apiKey: "k" }]) }),
    null,
  );
  assert.equal(
    runProviderPreflight(p, { resolveProfile: noProfile, routingCandidates: routing([]) }).code,
    "model_required",
  );
});

test("known key-required hosts without a key are doomed; keyless local/custom pass", () => {
  for (const baseUrl of ["https://openrouter.ai/api/v1", "https://api.groq.com/openai/v1", "https://api.openai.com/v1"]) {
    const r = runProviderPreflight(
      { kind: "openai", protocol: "openai-chat", baseUrl, model: "m" },
      { resolveProfile: noProfile, routingCandidates: noRouting },
    );
    assert.equal(r.code, "provider_key_missing", baseUrl);
  }
  // Ollama / LM Studio on loopback and private LAN: keyless by design.
  for (const baseUrl of ["http://127.0.0.1:11434/v1", "http://localhost:1234/v1", "http://192.168.1.20:11434/v1"]) {
    assert.equal(
      runProviderPreflight({ kind: "openai", protocol: "openai-chat", baseUrl, model: "llama" }, { resolveProfile: noProfile }),
      null,
      baseUrl,
    );
  }
  // Unknown remote gateway may be keyless: not provably doomed, let it run.
  assert.equal(
    runProviderPreflight({ kind: "openai", protocol: "openai-chat", baseUrl: "https://gateway.example.test/v1", model: "m" }, { resolveProfile: noProfile }),
    null,
  );
});

test("garbage provider shapes never throw", () => {
  for (const p of [null, undefined, "openrouter", 42, { provider: {} }]) {
    const r = runProviderPreflight(p, { resolveProfile: noProfile, routingCandidates: noRouting });
    assert.ok(r === null || r.status === 422, JSON.stringify(p));
  }
});
