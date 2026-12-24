// Step 61 — redaction corpus: one shared redactor, every surface.
// Before this slice the copies had drifted: the autonomous snapshot/
// journal redactor leaked 15/25 probed secret shapes (Stripe, Slack,
// Winkit tokens, cookies, home paths, webhooks) and share/telemetry
// leaked 9 (nvapi-/fw_/vck_/csk-, ?access_token=, signed-URL
// signatures, bare Basic, glpat-, pplx-). All values below are fake.
import test from "node:test";
import assert from "node:assert/strict";
import { redactString, redactValue, isSecretKey } from "../shared/redact.mjs";
import { redactForShare } from "../daemon/runs/library.mjs";
import { redactTelemetryString, redactTelemetryValue } from "../shared/telemetry-events.mjs";
import { redactAutonomousSecrets, redactAutonomousDeep } from "../public/winkit.mjs";

const SECRETS = [
  ["stripe-live", "key " + "sk_" + "live_51H7exampleKEYmaterial123456 end", "sk_live_"],
  ["stripe-whsec", "wh" + "sec_abcdefghijklmnopqrstuvwxyz012345", "whsec_"],
  ["slack-xoxb", "xox" + "b-123456789012-abcdefghijkl", "xoxb-"],
  ["winkit-wkr", "wkr_abcdefghijklmnopqrstuvwxyz", "wkr_"],
  ["winkit-wkt", "wkt_abcdefghijklmnopqrstuvwxyz", "wkt_"],
  ["telegram", "bot123456789:" + "AAEabcdefghijklmnopqrstuvwxyz012345", "AAEabc"],
  ["slack-webhook", "https://hooks." + "slack.com/services/T00000000/B00000000/XXXXXXXXXXXXXXXXXXXXXXXX", "hooks.slack"],
  ["discord-webhook", "https://discord.com/api/" + "webhooks/123456789/abcdefGHIJKLMNOPQRSTUVWXYZ0123456789", "webhooks/123"],
  ["cookie-header", "Cookie: session=abc123def456; theme=dark", "abc123def456"],
  ["set-cookie", "Set-Cookie: sid=xyz987secret; HttpOnly; Path=/", "xyz987secret"],
  ["home-path", "wrote /home/yaeger/secret.txt", "yaeger"],
  ["windows-home", "wrote C:\\Users\\yaeger\\x.txt", "yaeger"],
  ["root-path", "wrote /root/.winkit/vault.enc", "/root/"],
  ["nvidia", "nvapi-abcdefghijklmnopqrstuvwxyz0123456789", "nvapi-"],
  ["fireworks", "fw_abcdefghijklmnopqrstuvwxyz0123", "fw_abc"],
  ["vercel", "vck_abcdefghijklmnopqrstuvwxyz0123", "vck_abc"],
  ["cerebras", "csk-" + "abcdefghijklmnopqrstuvwxyz012345", "csk-abc"],
  ["gitlab", "glpat-abcdefghijklmnopqrst", "glpat-"],
  ["perplexity", "pplx-abcdefghijklmnopqrstuvwxyz0123456789", "pplx-"],
  ["google-oauth", "ya29.AHES6ZRnabcdefghijklmnopqrstuvwxyz", "ya29."],
  ["hf", "hf_abcdefghijklmnopqrstuvwxyz012345", "hf_abc"],
  ["npm", "npm_abcdefghijklmnopqrstuvwxyz0123456789", "npm_abc"],
  ["aws-key-id", "AKIA" + "IOSFODNN7EXAMPLE", "AKIA"],
  ["jwt", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturepart123", "eyJhbG"],
  ["query-access-token", "https://api.example.com/v1?access_token=supersecretvalue123&x=1", "supersecretvalue"],
  ["query-sig", "https://s3.example.com/f?X-Amz-Signature=abcdef0123456789abcdef&Expires=1", "abcdef0123456789"],
  ["basic-auth-header", "Authorization: Basic dXNlcjpwYXNzd29yZA==", "dXNlcjpw"],
  ["basic-bare", "header Basic dXNlcjpwYXNzd29yZA== end", "dXNlcjpw"],
  ["bearer", "Authorization: Bearer abc.def.ghi", "abc.def.ghi"],
  ["env-assign", "OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz", "sk-proj-"],
  ["aws-secret-assign", "aws_secret_access_key=wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY", "wJalrXUtn"],
  ["url-userinfo", "postgres://admin:hunter2pass@db.example.com:5432/app", "hunter2pass"],
  ["pem", "-----BEGIN RSA PRIVATE " + "KEY-----\nMIIfakefakefake\n-----END RSA PRIVATE " + "KEY-----", "MIIfake"],
];

const BENIGN = [
  "the token count was 1234 and max_tokens=4096, monkey keyboard",
  "commit b2bdf56a7b569107b950c0f51d373e3c700817b2 merged",
  "see https://winkit.live/docs?page=2&sort=asc",
  "Basic authentication is required for this endpoint",
  "the desk-chair-1234 and task-force-99 shipped",
  "session summary: 3 runs, tokenCount 570, tokensUsed 1177",
];

const SURFACES = [
  ["shared", redactString],
  ["share", (s) => redactForShare(s)],
  ["telemetry", redactTelemetryString],
  ["autonomous", redactAutonomousSecrets],
];

test("corpus: every secret shape redacted on every surface", () => {
  for (const [name, input, needle] of SECRETS) {
    for (const [surface, fn] of SURFACES) {
      const out = fn(input);
      assert.ok(!out.includes(needle), `${surface} leaked ${name}: ${out}`);
      assert.ok(out.includes("[redacted]") || out.includes("~"), `${surface} ${name} left no marker: ${out}`);
    }
  }
});

test("corpus: benign prose, hashes and accounting survive untouched", () => {
  for (const input of BENIGN) {
    for (const [surface, fn] of SURFACES) {
      assert.equal(fn(input), input, `${surface} false-positive on: ${input}`);
    }
  }
});

test("deep redaction: secret keys wholesale, accounting keys survive, host internals dropped", () => {
  const input = {
    api_key: "x", max_tokens: 100, sessionId: "s3cr3t", accessToken: "t",
    nested: { password: "y", keep: "z", tokenCount: 42 },
    pid: 123, cwd: "/home/yaeger/app", journalHash: "abc",
  };
  for (const fn of [redactValue, redactForShare, redactTelemetryValue, redactAutonomousDeep]) {
    const out = fn(structuredClone(input));
    assert.equal(out.api_key, "[redacted]");
    assert.equal(out.sessionId, "[redacted]");
    assert.equal(out.accessToken, "[redacted]");
    assert.equal(out.nested.password, "[redacted]");
    assert.equal(out.nested.keep, "z");
    assert.equal(out.max_tokens, 100);
    assert.equal(out.nested.tokenCount, 42);
    assert.ok(!("pid" in out) && !("cwd" in out) && !("journalHash" in out));
  }
  assert.equal(isSecretKey("monkey"), false);
  assert.equal(isSecretKey("keyboard"), false);
  assert.equal(isSecretKey("maxTokens"), false);
  assert.equal(isSecretKey("clientSecret"), true);
});

test("deep redaction: past the depth cap the subtree is dropped, not leaked", () => {
  let deep = { leaf: "sk_" + "live_51H7exampleKEYmaterial123456" };
  for (let i = 0; i < 16; i++) deep = { next: deep };
  assert.ok(!JSON.stringify(redactValue(deep)).includes("sk_" + "live_"));
});

test("exact output: no match-offset digits leak into the marker", () => {
  // Regression: capture-less patterns passed the replace-callback offset
  // as "prefix", yielding e.g. "Authorization: 15[redacted]".
  assert.equal(redactString("Authorization: Bearer abcdefghijklmnop"), "Authorization: [redacted]");
  assert.equal(redactString("key sk-abcdefghijklmnop end"), "key [redacted] end");
  assert.equal(redactString("Cookie: session=abc123def456"), "Cookie: [redacted]");
});

test("key-name gaps: credential key names wholesale, benign key names survive", () => {
  // Queued audit 2026-12-23: these credential-bearing names passed
  // isSecretKey, so redactValue persisted their values verbatim into
  // journals/shares/telemetry whenever the value shape was unknown.
  const secretKeys = [
    "pwd", "dbPwd", "passphrase", "passPhrase", "passcode", "otp", "totp",
    "mnemonic", "seedPhrase", "dsn", "connectionString", "databaseUrl",
    "webhookUrl", "signingKey", "encryptionKey", "masterKey", "vaultKey",
    "sshKey", "gpgKey", "hmacKey", "licenseKey", "activationKey",
    "subscriptionKey", "serviceRoleKey", "anonKey", "accountKey",
    "storageKey", "clientKey", "consumerKey", "sharedKey", "recoveryKey",
    "authKey", "verificationCode", "recoveryCode", "backupCode",
    "pairingCode", "authCode", "mfaCode", "pinCode",
  ];
  for (const k of secretKeys) assert.equal(isSecretKey(k), true, k);
  const benignKeys = [
    "key", "cacheKey", "sortKey", "partitionKey", "rowKey", "hotkey",
    "keyword", "keyName", "keyId", "publicKey", "sshPublicKey",
    "publishableKey", "statusCode", "errorCode", "countryCode", "zipCode",
    "monkey", "keyboard", "maxTokens", "tokenCount", "tokensUsed",
    "clientId", "sessionSummary", "webhookId", "databaseName",
  ];
  for (const k of benignKeys) assert.equal(isSecretKey(k), false, k);
  const out = redactValue({ signingKey: "fakevalue123", nested: { dbPwd: "fakevalue456", keep: "z" }, publicKey: "ssh-rsa AAAAfake" });
  assert.equal(out.signingKey, "[redacted]");
  assert.equal(out.nested.dbPwd, "[redacted]");
  assert.equal(out.nested.keep, "z");
  assert.equal(out.publicKey, "ssh-rsa AAAAfake");
});

test("key-name gaps: free-text assignments and query params redact", () => {
  const cases = [
    ["DB_PWD=fakevalue123", "fakevalue123"],
    ["passphrase: correct fakevalue123 battery", "fakevalue123"],
    ["signing_key=fakevalue123", "fakevalue123"],
    ["webhook_url=https://example.com/hook/fakevalue123", "fakevalue123"],
    ["connection_string=Server=db;User Id=app;fakevalue123", "fakevalue123"],
    ["seed_phrase=alpha fakevalue123 gamma", "fakevalue123"],
    ["otp=fakevalue123", "fakevalue123"],
    ["https://example.com/cb?code=fakevalue123&state=ok", "fakevalue123"],
    ["https://example.com/cb?pwd=fakevalue123", "fakevalue123"],
  ];
  for (const [input, needle] of cases) {
    const out = redactString(input);
    assert.ok(!out.includes(needle), `leaked: ${input} -> ${out}`);
  }
  // Benign assignments survive.
  assert.equal(redactString("status_code=200 sort_key=name"), "status_code=200 sort_key=name");
  assert.equal(redactString("see https://winkit.live/docs?page=2&sort=asc"), "see https://winkit.live/docs?page=2&sort=asc");
});
