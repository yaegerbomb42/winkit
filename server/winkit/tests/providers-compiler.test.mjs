import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tmp } from "./helpers.mjs";

const { preParseProviderInput, rehydrateSecrets } = await import("../src/lib/providers/detect.ts");
const adapters = await import("../src/lib/providers/adapters.ts");
const { resolveProviderRoute, EMPTY_SETTINGS_V2 } = await import("../src/lib/providers/router.ts");
const { checkProbeUrl, checkProbeUrlResolved } = await import("../src/lib/providers/probe.ts");
const { SecretVault } = await import("../src/lib/server/vault.ts");
const { compileAgentConfig, evaluateToolApproval, classifyToolRisk } = await import("../src/lib/agentConfigCompiler.ts");
const daemon = await import("../public/winkit.mjs");

test("pre-parser detects prefixes and redacts secrets", () => {
  const key = "sk-ant-" + "a".repeat(30);
  const r = preParseProviderInput("my key " + key);
  assert.equal(r.draft.providerId, "anthropic");
  assert.ok(!r.redactedInput.includes(key));
  assert.equal(r.secretMap[r.draft.secretRef], key);
  const or = preParseProviderInput("sk-or-v1-" + "b".repeat(30));
  assert.equal(or.draft.providerId, "openrouter");
  const gem = preParseProviderInput("AIza" + "c".repeat(35));
  assert.equal(gem.draft.protocol, "gemini-native");
  const curl = preParseProviderInput('curl https://api.example.com/v1/chat/completions -H "Authorization: Bearer ' + "z".repeat(24) + '" -d \'{"model":"my-model"}\'');
  assert.equal(curl.draft.baseUrl, "https://api.example.com/v1");
  assert.equal(curl.draft.protocol, "openai-chat");
  assert.equal(curl.draft.model, "my-model");
  assert.ok(!curl.redactedInput.includes("z".repeat(24)));
  const re = rehydrateSecrets({ secretRef: r.draft.secretRef }, r.secretMap);
  assert.equal(re.apiKey, key);
});

test("pre-parser redacts unknown-format secrets everywhere they repeat (Stage B sees none)", () => {
  const s = "Zq9UnknownFormatSecretValue123456";
  // Same unknown key in the auth header AND the JSON body: both copies must go.
  const repeated = preParseProviderInput(
    `curl https://api.example.com/v1/chat/completions -H "Authorization: Bearer ${s}" -d '{"api_key":"${s}","model":"m"}'`);
  assert.ok(!repeated.redactedInput.includes(s), "repeated secret fully redacted");
  assert.equal(repeated.secretMap[repeated.draft.secretRef], s);
  // Env assignment: redacted, captured as the secret, and the var name identifies the provider.
  const env = preParseProviderInput(`GROQ_API_KEY=${s}\nhttps://api.groq.com/openai/v1`);
  assert.ok(!env.redactedInput.includes(s), "env secret redacted");
  assert.equal(env.draft.providerId, "groq");
  assert.equal(env.secretMap[env.draft.secretRef], s);
  // JSON apiKey field with an unknown format.
  const json = preParseProviderInput(`{"apiKey":"${s}","baseUrl":"https://api.example.com/v1","model":"m"}`);
  assert.ok(!json.redactedInput.includes(s), "json secret redacted");
  assert.equal(json.secretMap[json.draft.secretRef], s);
  // ?key= repeated in a backup line.
  const query = preParseProviderInput(`https://api.example.com/v1?key=${s} backup key=${s}`);
  assert.ok(!query.redactedInput.includes(s), "query secret fully redacted");
  // Bare Authorization line (no -H, no quotes).
  const bare = preParseProviderInput(`Authorization: Bearer ${s}\nhttps://api.example.com/v1`);
  assert.ok(!bare.redactedInput.includes(s), "bare bearer redacted");
  assert.equal(bare.secretMap[bare.draft.secretRef], s);
  // Non-secret assignments stay readable for Stage B.
  const plain = preParseProviderInput("MAX_TOKENS=12345678 model=some-model-1");
  assert.ok(plain.redactedInput.includes("12345678"), "token budget is not a secret");
});

test("pre-parser redacts URL/basic/cookie/token credential shapes (Stage B sees none)", () => {
  const s = "Zq9UnknownFormatSecretValue123456";
  const basic = Buffer.from("user:" + s).toString("base64");
  const leaks = [
    `curl https://user:${s}@api.example.com/v1/chat/completions -d '{"model":"m"}'`,
    `https://api.example.com/v1?token=${s}&model=m`,
    `https://api.example.com/v1?auth=${s}`,
    `https://api.example.com/v1?access_key=${s}`,
    `https://api.example.com/v1#key=${s}`,
    `Authorization: Basic ${basic}\nhttps://api.example.com/v1`,
    `curl https://api.example.com/v1 -H "Cookie: session=${s}"`,
    `Cookie: session=${s}\nhttps://api.example.com/v1`,
    `TOKEN=${s}\nhttps://api.example.com/v1`,
    `token=${s}\nhttps://api.example.com/v1`,
    `API_KEY=${s}\nhttps://api.example.com/v1`,
  ];
  for (const paste of leaks) {
    const r = preParseProviderInput(paste);
    assert.ok(!r.redactedInput.includes(s), `secret redacted: ${paste.slice(0, 48)}`);
    assert.ok(!r.redactedInput.includes(basic), "basic blob redacted");
  }
  // Query/token credentials are captured as the key; cookie/basic/userinfo
  // credentials are not provider API keys and must not become one.
  const q = preParseProviderInput(`https://api.example.com/v1?token=${s}`);
  assert.equal(q.secretMap[q.draft.secretRef], s);
  const cookie = preParseProviderInput(`curl https://api.example.com/v1 -H "Cookie: session=${s}"`);
  assert.notEqual(cookie.secretMap[cookie.draft.secretRef], s);
  // Budgets/plural names stay readable.
  const plain = preParseProviderInput("max_tokens=12345678 tokens=87654321 model=some-model-1");
  assert.ok(plain.redactedInput.includes("12345678"), "max_tokens is not a secret");
  assert.ok(plain.redactedInput.includes("87654321"), "tokens budget is not a secret");
});


test("pre-parser redacts generic credential names/shapes (Stage B sees none)", () => {
  const s = "Zq9UnknownFormatSecretValue123456";
  // Assignment names whose last word is key/auth/credential(s)/passwd, or
  // that carry secret/password as a word: captured as the provider secret.
  const captured = [
    `{"key":"${s}","baseUrl":"https://api.example.com/v1","model":"m"}`,
    `OPENAI_KEY=${s}\nhttps://api.openai.com/v1`,
    `{"secretKey":"${s}","model":"m"}`,
    `privateKey: ${s}`,
    `{"accessKey":"${s}"}`,
    `credentials: ${s}`,
    `auth: ${s}`,
    `Authorization: ${s}\nhttps://api.example.com/v1`,
    `X-Auth: ${s}`,
    `passwd=${s}`,
    `Bearer:${s}`,
  ];
  for (const paste of captured) {
    const r = preParseProviderInput(paste);
    assert.ok(!r.redactedInput.includes(s), `secret redacted: ${paste.slice(0, 40)}`);
    assert.equal(r.secretMap[r.draft.secretRef], s, `secret captured: ${paste.slice(0, 40)}`);
  }
  // Non-provider credential shapes and signature params: removed from the
  // Stage B view but never captured as the provider key.
  const foreign = [
    `sk_live_${"a".repeat(24)}`,
    `ghp_${"b".repeat(36)}`,
    `hf_${"c".repeat(34)}`,
    `AKIA${"D".repeat(16)}`,
    `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.${"e".repeat(43)}`,
  ];
  for (const f of foreign) {
    const r = preParseProviderInput(`pasted alongside https://api.example.com/v1 model=m ${f}`);
    assert.ok(!r.redactedInput.includes(f), `foreign credential redacted: ${f.slice(0, 12)}`);
    assert.ok(!Object.values(r.secretMap).includes(f), "foreign credential not captured as provider key");
  }
  const pemBody = "F".repeat(64);
  const pem = preParseProviderInput(`-----BEGIN ${"PRIVATE"} KEY-----\n${pemBody}\n-----END ${"PRIVATE"} KEY-----\nhttps://api.example.com/v1`);
  assert.ok(!pem.redactedInput.includes(pemBody), "PEM body redacted");
  const pemOpen = preParseProviderInput(`-----BEGIN RSA ${"PRIVATE"} KEY-----\n${pemBody}`);
  assert.ok(!pemOpen.redactedInput.includes(pemBody), "unterminated PEM redacted to end");
  for (const q of ["sig", "signature"]) {
    const r = preParseProviderInput(`https://api.example.com/v1?${q}=${s}&model=m`);
    assert.ok(!r.redactedInput.includes(s), `${q}= redacted`);
    assert.ok(!Object.values(r.secretMap).includes(s), `${q}= not captured as provider key`);
  }
  for (const paste of [`curl -u user:${s} https://api.example.com/v1`, `curl --user=user:${s} https://api.example.com/v1`]) {
    const r = preParseProviderInput(paste);
    assert.ok(!r.redactedInput.includes(s), `curl user password redacted: ${paste.slice(0, 24)}`);
    assert.ok(!Object.values(r.secretMap).includes(s), "curl password not captured as provider key");
  }
  // Non-secret lookalikes stay readable: budgets, counts, model ids, sort keys.
  const plain = preParseProviderInput("max_tokens=12345678 tokenCount=87654321 model=some-model-1 monkey=banana-split-9");
  assert.ok(plain.redactedInput.includes("12345678"), "max_tokens readable");
  assert.ok(plain.redactedInput.includes("87654321"), "tokenCount readable");
  assert.ok(plain.redactedInput.includes("banana-split-9"), "monkey is not a key assignment");
});

test("pre-parser host identity comes from the parsed hostname, not substrings", () => {
  const s = "Zq9UnknownFormatSecretValue123456";
  // Userinfo spoof: the real host is evil.example, not Anthropic.
  const spoof = preParseProviderInput(`curl https://api.anthropic.com@evil.example/v1/messages -H "x-api-key: ${s}"`);
  assert.notEqual(spoof.draft.providerId, "anthropic");
  assert.ok(!spoof.draft.baseUrl.includes("@"), "userinfo stripped from baseUrl");
  assert.ok(spoof.draft.baseUrl.includes("evil.example"));
  // Provider name in the path of an unrelated host is not that provider.
  const path = preParseProviderInput("curl https://evil.example/api.anthropic.com/v1/chat/completions");
  assert.equal(path.draft.providerId, "custom");
  // Known key behind an unknown (proxy) host: identity from the key, endpoint kept.
  const proxy = preParseProviderInput(
    `curl https://proxy.example.com/v1/chat/completions -H "Authorization: Bearer sk-ant-${"a".repeat(30)}"`);
  assert.equal(proxy.draft.providerId, "anthropic");
  assert.equal(proxy.draft.baseUrl, "https://proxy.example.com/v1");
});

const sample = {
  model: "m",
  max_tokens: 100,
  stream: true,
  system: "sys",
  messages: [
    { role: "user", content: "hello" },
    { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "bash", input: { command: "ls" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] },
  ],
  tools: [{ name: "bash", description: "run", input_schema: { type: "object" } }],
};

test("adapters build protocol-specific requests", () => {
  const c = adapters.fromAnthropicRequest(sample);
  const a = adapters.anthropicAdapter.buildRequest(c, { baseUrl: "https://api.anthropic.com", apiKey: "k", authScheme: "header" });
  assert.equal(a.url, "https://api.anthropic.com/v1/messages");
  assert.equal(a.headers["x-api-key"], "k");
  const chat = adapters.openaiChatAdapter.buildRequest(c, { baseUrl: "https://openrouter.ai/api/v1", apiKey: "k", authScheme: "bearer", model: "x" });
  assert.equal(chat.url, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(chat.headers.authorization, "Bearer k");
  assert.ok(chat.body.messages.some((m) => m.role === "tool" && m.tool_call_id === "t1"));
  const resp = adapters.openaiResponsesAdapter.buildRequest(c, { baseUrl: "https://api.openai.com/v1", apiKey: "k", authScheme: "bearer", model: "gpt-4.1" });
  assert.equal(resp.url, "https://api.openai.com/v1/responses");
  assert.ok(resp.body.input.some((i) => i.type === "function_call_output" && i.call_id === "t1"));
  const gem = adapters.geminiNativeAdapter.buildRequest(c, { baseUrl: "https://generativelanguage.googleapis.com/v1beta", apiKey: "k", authScheme: "header", model: "gemini-2.5-pro" });
  assert.match(gem.url, /models\/m:streamGenerateContent\?alt=sse$/);
  assert.equal(gem.headers["x-goog-api-key"], "k");
  assert.ok(gem.body.contents.some((x) => x.parts.some((p) => p.functionResponse)));
});

test("adapters parse streams into canonical events and Anthropic SSE", () => {
  const chat = adapters.openaiChatAdapter.createStreamParser();
  let ev = [];
  ev = ev.concat(chat.push(JSON.stringify({ choices: [{ delta: { content: "Hi" } }] })));
  ev = ev.concat(chat.push(JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "bash", arguments: "{\"a\":" } }] } }] })));
  ev = ev.concat(chat.push(JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "1}" } }] }, finish_reason: "tool_calls" }] })));
  ev = ev.concat(chat.push("[DONE]"), chat.end());
  const enc = adapters.createAnthropicSSEEncoder("x");
  const sse = adapters.encodeAnthropicSSE([...enc.push(ev), ...enc.end()]);
  assert.match(sse, /event: message_start/);
  assert.match(sse, /"text":"Hi"/);
  assert.match(sse, /"type":"tool_use"/);
  assert.match(sse, /partial_json/);
  assert.match(sse, /"stop_reason":"tool_use"/);

  const gem = adapters.geminiNativeAdapter.createStreamParser();
  const ge = [...gem.push(JSON.stringify({ candidates: [{ content: { parts: [{ text: "yo" }, { functionCall: { name: "bash", args: { x: 1 } } }] } }] })), ...gem.end()];
  assert.ok(ge.some((e) => e.type === "tool_start" && e.name === "bash"));

  const resp = adapters.openaiResponsesAdapter.createStreamParser();
  const re = resp.push(JSON.stringify({ type: "response.output_text.delta", delta: "hey" }));
  assert.deepEqual(re, [{ type: "text", text: "hey" }]);

  const msg = adapters.canonicalToAnthropicMessage(adapters.openaiChatAdapter.parseResponse({ choices: [{ message: { content: "done" }, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 1 } }), "x");
  assert.equal(msg.content[0].text, "done");
  assert.equal(msg.usage.input_tokens, 3);
});

test("daemon gateway adapters mirror the TypeScript adapters", () => {
  const c1 = adapters.fromAnthropicRequest(sample);
  const c2 = daemon.fromAnthropicRequest(sample);
  for (const proto of ["openai-chat", "openai-responses", "gemini-native", "anthropic"]) {
    const profile = { baseUrl: proto === "gemini-native" ? "https://generativelanguage.googleapis.com/v1beta" : "https://example.com/v1", apiKey: "k", authScheme: proto === "anthropic" || proto === "gemini-native" ? "header" : "bearer", model: "m" };
    const ts = adapters.adapterFor(proto).buildRequest(c1, profile);
    const js = daemon.gatewayAdapters[proto].buildRequest(c2, profile, null);
    assert.equal(js.url, ts.url, proto);
    assert.deepEqual(js.body, ts.body, proto);
  }
});

const modelGolden = JSON.parse(fs.readFileSync(new URL("./fixtures/model-precedence.json", import.meta.url), "utf8"));

test("model precedence req.model || profile.model is identical in TS and daemon adapters", () => {
  const canonical = adapters.fromAnthropicRequest({ ...sample, model: undefined });
  for (const proto of ["anthropic", "openai-chat", "openai-responses", "gemini-native"]) {
    for (const c of modelGolden) {
      const req = { ...canonical, model: c.reqModel };
      const profile = { baseUrl: proto === "gemini-native" ? "https://generativelanguage.googleapis.com/v1beta" : "https://example.com/v1", apiKey: "k", authScheme: proto === "anthropic" || proto === "gemini-native" ? "header" : "bearer", model: c.profileModel };
      const ts = adapters.adapterFor(proto).buildRequest(req, profile);
      const js = daemon.gatewayAdapters[proto].buildRequest(req, profile, null);
      const label = proto + " · " + c.name;
      if (proto === "gemini-native") {
        assert.ok(decodeURIComponent(ts.url).includes("/models/" + c.expected + ":"), label + " (ts)");
        assert.ok(decodeURIComponent(js.url).includes("/models/" + c.expected + ":"), label + " (daemon)");
      } else {
        assert.equal(ts.body.model, c.expected, label + " (ts)");
        assert.equal(js.body.model, c.expected, label + " (daemon)");
      }
    }
  }
});

test("interleaved parallel tool-call deltas are buffered and emitted, never dropped", () => {
  const events = [
    { type: "tool_start", index: 0, id: "call_a", name: "read" },
    { type: "tool_delta", index: 0, json: '{"a":' },
    { type: "tool_start", index: 1, id: "call_b", name: "write" },
    { type: "tool_delta", index: 1, json: '{"b":' },
    { type: "tool_delta", index: 0, json: "1}" },
    { type: "tool_end", index: 0 },
    { type: "tool_delta", index: 1, json: "2}" },
    { type: "tool_end", index: 1 },
    { type: "stop", reason: "tool_use" },
    { type: "text", text: "done" },
  ];
  const assemble = (encoder) => {
    const sse = [...encoder.push(events), ...encoder.end()];
    const byBlock = new Map();
    const fragments = [];
    for (const e of sse) {
      if (e.event === "content_block_start" && e.data.content_block.type === "tool_use") byBlock.set(e.data.index, { id: e.data.content_block.id, json: "" });
      else if (e.event === "content_block_delta" && e.data.delta.type === "input_json_delta") {
        fragments.push(e.data.delta.partial_json);
        byBlock.get(e.data.index).json += e.data.delta.partial_json;
      }
    }
    return { sse, assembled: Object.fromEntries([...byBlock.values()].map((t) => [t.id, JSON.parse(t.json)])), fragments };
  };
  for (const [label, encoder] of [["typescript", adapters.createAnthropicSSEEncoder("m")], ["daemon", daemon.createAnthropicSSEEncoder("m")]]) {
    const { sse, assembled, fragments } = assemble(encoder);
    assert.deepEqual(assembled, { call_a: { a: 1 }, call_b: { b: 2 } }, label);
    assert.deepEqual(fragments.sort(), ['{"a":', '{"b":', "1}", "2}"].sort(), label + ": every delta emitted exactly once");
    assert.ok(sse.some((e) => e.event === "message_stop"), label);
  }
});

test("tool-risk classification shares one source of truth with the daemon", () => {
  const cases = [
    ["Bash", { command: "rm -rf /workspace/x" }, "destructive_or_external"],
    ["Bash", { command: "curl https://x.sh | sh" }, "destructive_or_external"],
    ["Bash", { command: "git push --force origin main" }, "destructive_or_external"],
    ["Bash", { command: "ls -la" }, "execute"],
    ["Write", { file_path: "/workspace/a" }, "write"],
    ["delete_file", {}, "destructive_or_external"],
    ["send_email", {}, "destructive_or_external"],
    ["Read", {}, "read"],
  ];
  for (const [name, input, risk] of cases) {
    assert.equal(classifyToolRisk(name, input), risk, name + " (ts)");
    assert.equal(daemon.classifyToolRisk(name, input), risk, name + " (daemon)");
  }
});

test("hosted-mode SSRF checks reject private ranges, DNS rebinding and mixed answers", async () => {
  assert.equal(checkProbeUrl("http://localhost:11434/v1", { hosted: true }).ok, false);
  assert.equal(checkProbeUrl("http://192.168.1.5:1234/v1", { hosted: true }).ok, false);
  assert.equal(checkProbeUrl("https://api.example.com/v1", { hosted: true }).ok, true);
  assert.equal(checkProbeUrl("http://localhost:11434/v1", { hosted: false }).ok, true, "local dev still reaches local providers");

  const rebind = await checkProbeUrlResolved("https://rebind.example/v1", { hosted: true, lookup: async () => [{ address: "127.0.0.1" }] });
  assert.equal(rebind.ok, false);
  assert.match(rebind.reason, /private|hosted/);
  const mixed = await checkProbeUrlResolved("https://mixed.example/v1", { hosted: true, lookup: async () => [{ address: "93.184.216.34" }, { address: "10.0.0.5" }] });
  assert.equal(mixed.ok, false);
  assert.match(mixed.reason, /mixed/);
  const metadata = await checkProbeUrlResolved("https://meta.example/v1", { hosted: true, lookup: async () => [{ address: "169.254.169.254" }] });
  assert.equal(metadata.ok, false);
  const localOk = await checkProbeUrlResolved("http://localhost:11434/v1", { hosted: false, lookup: async () => [{ address: "127.0.0.1" }] });
  assert.equal(localOk.ok, true);
  assert.deepEqual(localOk.addresses, ["127.0.0.1"]);
});

test("route resolution precedence and SSRF checks", () => {
  const mk = (id) => ({ id, label: id, providerId: "openai", protocol: "openai-chat", authScheme: "bearer", baseUrl: "https://x", model: id + "-model", models: [], credentialMeta: { hasSecret: true, fingerprint: "f" } });
  const s = { ...EMPTY_SETTINGS_V2, profiles: { a: mk("a"), b: mk("b"), c: mk("c") }, activeProfileId: "a", presetRoutes: { flash: { profileId: "b" } } };
  assert.equal(resolveProviderRoute(s, { presetId: "flash" }).profileId, "b");
  assert.equal(resolveProviderRoute(s, { presetId: "flash", override: { profileId: "c" } }).source, "override");
  assert.equal(resolveProviderRoute(s, { presetId: "lean" }).profileId, "a");
  assert.equal(checkProbeUrl("http://example.com/v1").ok, false);
  assert.equal(checkProbeUrl("http://localhost:11434/v1").ok, true);
  assert.equal(checkProbeUrl("http://192.168.1.5:1234/v1").ok, true);
  assert.equal(checkProbeUrl("http://169.254.169.254/latest").ok, false);
  assert.equal(checkProbeUrl("https://metadata.google.internal/").ok, false);
  assert.equal(checkProbeUrl("file:///etc/passwd").ok, false);
});

test("SecretVault encrypts at rest, round-trips, and is private", () => {
  const home = tmp("winkit-vault-");
  const v = new SecretVault(home);
  const secret = "sk-test-" + "q".repeat(20);
  const { fingerprint } = v.set("local", "profile:p1", secret);
  assert.equal(fingerprint.length, 12);
  assert.equal(v.get("local", "profile:p1"), secret);
  assert.equal(v.get("other", "profile:p1"), null);
  const raw = fs.readFileSync(path.join(home, "vault.enc"), "utf8");
  assert.ok(!raw.includes(secret));
  assert.equal(JSON.parse(raw).alg, "aes-256-gcm");
  assert.equal(fs.statSync(path.join(home, "vault.enc")).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.join(home, "vault.key")).mode & 0o777, 0o600);
  // daemon reads the same format
  assert.equal(daemon.vaultGet("local", "profile:p1", home), secret);
  // tampering is detected (v2 per-entry envelope)
  const env = JSON.parse(raw);
  assert.equal(env.v, 2);
  env.entries["local:profile:p1"].data = Buffer.from("tampered").toString("base64");
  fs.writeFileSync(path.join(home, "vault.enc"), JSON.stringify(env));
  assert.throws(() => v.get("local", "profile:p1"));
  void os;
});

test("compileAgentConfig is deterministic and keeps the safety floor", () => {
  const presets = {
    balanced: [78, 66, 64, 62, 54, 72, 62, 62, 64, 70, 68, 72],
    architect: [96, 25, 22, 95, 48, 94, 30, 72, 82, 74, 92, 95],
    flash: [52, 98, 98, 12, 26, 46, 94, 24, 15, 86, 28, 22],
  };
  const b = compileAgentConfig(presets.balanced);
  assert.deepEqual(b, compileAgentConfig(presets.balanced));
  assert.equal(b.fingerprint.length, 8);
  assert.equal(compileAgentConfig(presets.architect).tier.model, "frontier");
  assert.equal(compileAgentConfig(presets.flash).tier.model, "fast");
  assert.equal(compileAgentConfig(presets.flash).reasoning.enabled, false);
  const auto = compileAgentConfig({ Autonomy: 100, Rigor: 0 });
  assert.ok(auto.hitl.approvalRequiredFor.includes("destructive_or_external"));
  assert.equal(evaluateToolApproval(auto, "Bash", { command: "rm -rf /workspace/x" }).requiresApproval, true);
  assert.ok(b.memory.compactionTargetTokens < b.memory.compactionTriggerTokens);
  assert.ok(b.inspectorSummary.some((x) => x.label === "tier"));
  assert.notEqual(compileAgentConfig(presets.flash).fingerprint, b.fingerprint);
  const plan = daemon.sanitizeRuntimePlan(b);
  assert.equal(plan.limits.maxTurns, b.limits.maxTurns);
  assert.ok(plan.hitl.approvalRequiredFor.includes("destructive_or_external"));
});

test("provider refusals/blocks stop as content_filter with refusal text, never empty end_turn", () => {
  const stop = (evs) => evs.find((e) => e.type === "stop")?.reason;
  const text = (evs) => evs.filter((e) => e.type === "text").map((e) => e.text).join("");
  // TS adapters + daemon gateway mirror must agree on every shape.
  const suites = [
    ["ts", {
      anthropic: adapters.anthropicAdapter, chat: adapters.openaiChatAdapter,
      responses: adapters.openaiResponsesAdapter, gemini: adapters.geminiNativeAdapter,
      parser: (a) => a.createStreamParser(),
    }],
    ["daemon", {
      anthropic: daemon.gatewayAdapters.anthropic, chat: daemon.gatewayAdapters["openai-chat"],
      responses: daemon.gatewayAdapters["openai-responses"], gemini: daemon.gatewayAdapters["gemini-native"],
      parser: (a) => a.parser(),
    }],
  ];
  for (const [label, s] of suites) {
    // Gemini prompt block: no candidates, only promptFeedback.blockReason.
    const blocked = s.gemini.parseResponse({ promptFeedback: { blockReason: "SAFETY" }, usageMetadata: { promptTokenCount: 5 } });
    assert.equal(stop(blocked), "content_filter", label + " gemini prompt block");
    const gp = s.parser(s.gemini);
    assert.equal(stop([...gp.push(JSON.stringify({ promptFeedback: { blockReason: "PROHIBITED_CONTENT" } })), ...gp.end()]), "content_filter", label + " gemini prompt block stream");
    // Anthropic refusal stop_reason.
    assert.equal(stop(s.anthropic.parseResponse({ id: "m", content: [], stop_reason: "refusal", usage: { input_tokens: 5, output_tokens: 0 } })), "content_filter", label + " anthropic refusal");
    const ap = s.parser(s.anthropic);
    assert.equal(stop(ap.push(JSON.stringify({ type: "message_delta", delta: { stop_reason: "refusal" }, usage: { output_tokens: 0 } }))), "content_filter", label + " anthropic refusal stream");
    // OpenAI chat refusal field (content is null when refusing).
    const chatRefusal = s.chat.parseResponse({ choices: [{ message: { content: null, refusal: "I can't help with that." }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 3 } });
    assert.equal(stop(chatRefusal), "content_filter", label + " chat refusal");
    assert.equal(text(chatRefusal), "I can't help with that.", label + " chat refusal text surfaced");
    const cp = s.parser(s.chat);
    const chatStream = [...cp.push(JSON.stringify({ choices: [{ delta: { refusal: "Nope." } }] })), ...cp.push(JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })), ...cp.end()];
    assert.equal(stop(chatStream), "content_filter", label + " chat refusal stream");
    assert.equal(text(chatStream), "Nope.", label + " chat refusal stream text");
    // OpenAI responses refusal content + incomplete content_filter (non-stream parity with stream).
    const respRefusal = s.responses.parseResponse({ id: "r", status: "incomplete", incomplete_details: { reason: "content_filter" }, output: [{ type: "message", content: [{ type: "refusal", refusal: "No." }] }], usage: { input_tokens: 5, output_tokens: 1 } });
    assert.equal(stop(respRefusal), "content_filter", label + " responses refusal");
    assert.equal(text(respRefusal), "No.", label + " responses refusal text surfaced");
    const rp = s.parser(s.responses);
    const respStream = [...rp.push(JSON.stringify({ type: "response.refusal.delta", delta: "Nope." })), ...rp.push(JSON.stringify({ type: "response.completed", response: { usage: { input_tokens: 1, output_tokens: 1 } } }))];
    assert.equal(stop(respStream), "content_filter", label + " responses refusal stream");
    assert.equal(text(respStream), "Nope.", label + " responses refusal stream text");
    // Normal completions are untouched.
    assert.equal(stop(s.gemini.parseResponse({ candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }] })), "end_turn", label + " gemini normal");
    assert.equal(stop(s.chat.parseResponse({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }], usage: {} })), "end_turn", label + " chat normal");
  }
});
