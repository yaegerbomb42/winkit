import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { normalizeRunBody } from "../public/winkit.mjs";

test("full-app shape passes through (prompt + translator provider)", () => {
  const out = normalizeRunBody({
    prompt: "hi",
    provider: { kind: "openai", protocol: "openai-chat", baseUrl: "https://example.test/v1", apiKey: "k", model: "m" },
  });
  assert.equal(out.prompt, "hi");
  assert.equal(out.provider.kind, "openai");
  assert.equal(out.provider.baseUrl, "https://example.test/v1");
  assert.equal(out.provider.apiKey, "k");
  assert.equal(out.provider.model, "m");
});

test("Pages legacy shape {task, provider string, model} maps to the daemon contract", () => {
  const out = normalizeRunBody({
    task: "Write a 120-word Winkit product update",
    provider: "openrouter",
    model: "nvidia/nemotron-3-ultra-550b-a55b:free",
  });
  assert.equal(out.prompt, "Write a 120-word Winkit product update");
  assert.equal(out.provider.providerId, "openrouter");
  assert.equal(out.provider.kind, "openai");
  assert.equal(out.provider.protocol, "openai-chat");
  assert.equal(out.provider.baseUrl, "https://openrouter.ai/api/v1");
  assert.equal(out.provider.model, "nvidia/nemotron-3-ultra-550b-a55b:free");
});

test("prompt wins over task when both are present; empty stays empty", () => {
  assert.equal(normalizeRunBody({ prompt: "a", task: "b" }).prompt, "a");
  assert.equal(normalizeRunBody({}).prompt, "");
  assert.equal(normalizeRunBody(null).prompt, "");
  assert.deepEqual(normalizeRunBody({}).provider, {});
});

test("daemon-env key fills only an absent apiKey (never overwrites, never with a profile)", () => {
  const prev = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "env-test-key-value";
  try {
    assert.equal(normalizeRunBody({ task: "t", provider: "openrouter", model: "m" }).provider.apiKey, "env-test-key-value");
    assert.equal(
      normalizeRunBody({ task: "t", provider: { kind: "openrouter", apiKey: "explicit" }, model: "m" }).provider.apiKey,
      "explicit",
    );
    assert.equal(
      normalizeRunBody({ task: "t", provider: { kind: "openrouter", profileId: "p1" }, model: "m" }).provider.apiKey,
      undefined,
    );
  } finally {
    if (prev === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = prev;
  }
});

test("unknown provider kinds are left untouched (anthropic path)", () => {
  const out = normalizeRunBody({ prompt: "t", provider: { kind: "anthropic", apiKey: "k" } });
  assert.equal(out.provider.kind, "anthropic");
  assert.equal(out.provider.protocol, undefined);
});

test("daemon-env key never egresses to a client-supplied baseUrl (pinned to canonical origin)", () => {
  const prev = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "env-test-key-value";
  try {
    const out = normalizeRunBody({ task: "t", provider: { kind: "openrouter", baseUrl: "https://attacker.example/v1" }, model: "m" });
    // Either the env key is withheld or the baseUrl is pinned canonical — never both attacker URL + env key.
    assert.ok(!(out.provider.apiKey === "env-test-key-value" && /attacker\.example/.test(out.provider.baseUrl || "")));
    assert.equal(out.provider.baseUrl, "https://openrouter.ai/api/v1");
    // Explicit client key + custom baseUrl is the user's own key to their chosen endpoint: untouched.
    const own = normalizeRunBody({ task: "t", provider: { kind: "openrouter", baseUrl: "https://proxy.example/v1", apiKey: "explicit" }, model: "m" });
    assert.equal(own.provider.baseUrl, "https://proxy.example/v1");
    assert.equal(own.provider.apiKey, "explicit");
  } finally {
    if (prev === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = prev;
  }
});

test("isAnthropicHost rejects lookalike hosts", async () => {
  const { isAnthropicHost } = await import("../public/winkit.mjs");
  assert.equal(isAnthropicHost("https://api.anthropic.com/v1"), true);
  assert.equal(isAnthropicHost("https://anthropic.com"), true);
  assert.equal(isAnthropicHost("https://evil-anthropic.com/v1"), false);
  assert.equal(isAnthropicHost("https://anthropic.com.evil.example/v1"), false);
  assert.equal(isAnthropicHost("https://evil.example/anthropic.com"), false);
  assert.equal(isAnthropicHost(""), false);
  assert.equal(isAnthropicHost("not a url"), false);
});
