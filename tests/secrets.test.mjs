import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";

const daemon = await import("../public/winkit.mjs");
const { SecretVault } = await import("../src/lib/server/vault.ts");
const hook = (await import("../vm/pretool-hook.cjs")).default;

test("connector planning: secret-shaped names never reach the plain env", () => {
  const plan = daemon.planAgentEnv({ GH_TOKEN: "g", LINEAR_API_KEY: "l", NOTION_TOKEN: "n", VERCEL_TOKEN: "v", SLACK_BOT_TOKEN: "s", SLACK_CHANNEL: "#general", FOO: "bar" });
  assert.deepEqual(Object.keys(plan.secretEnv).sort(), ["GH_TOKEN", "LINEAR_API_KEY", "NOTION_TOKEN", "SLACK_BOT_TOKEN", "VERCEL_TOKEN"]);
  assert.deepEqual(plan.env, {}, "nothing is forwarded without an explicit allowlist");
  const allowed = daemon.planAgentEnv({ SLACK_CHANNEL: "#general", FOO: "bar" }, new Set(["SLACK_CHANNEL"]));
  assert.deepEqual(allowed.env, { SLACK_CHANNEL: "#general" });
  assert.deepEqual(allowed.secretEnv, {});
  for (const n of ["GH_TOKEN", "browserUseKey", "LINEAR_API_KEY", "NOTION_TOKEN", "VERCEL_TOKEN", "MY_API_KEY"]) assert.equal(daemon.isSecretEnvName(n), true, n);
  assert.equal(daemon.isSecretEnvName("SLACK_CHANNEL"), false);
});

test("0400 env file round-trips and drops malformed names", () => {
  const dir = tmp("winkit-env-file-");
  const file = daemon.writeSecretEnvFile(dir, { GH_TOKEN: "ghp_x", "BAD-NAME": "y", EMPTY: "", NOTION_TOKEN: "n1\nn2" });
  assert.equal(fs.statSync(file).mode & 0o777, 0o400);
  assert.equal(fs.readFileSync(file, "utf8"), "GH_TOKEN=ghp_x\nNOTION_TOKEN=n1n2\n");
  assert.deepEqual(daemon.readEnvFile(file), { GH_TOKEN: "ghp_x", NOTION_TOKEN: "n1n2" });
  assert.deepEqual(daemon.readEnvFile(path.join(dir, "missing")), {});
});

test("MCP config is rewritten to ${NAME} references", () => {
  const cfg = {
    mcpServers: {
      github: { type: "http", headers: { Authorization: "Bearer ghp_secret_value" } },
      x: { env: { LINEAR_API_KEY: "lin_secret_value" }, args: ["--token", "ghp_secret_value"] },
    },
  };
  const out = daemon.redactMcpSecrets(cfg, { GH_TOKEN: "ghp_secret_value", LINEAR_API_KEY: "lin_secret_value" });
  const text = JSON.stringify(out);
  assert.ok(!text.includes("ghp_secret_value"));
  assert.ok(!text.includes("lin_secret_value"));
  assert.equal(out.mcpServers.github.headers.Authorization, "Bearer ${GH_TOKEN}");
  assert.equal(out.mcpServers.x.env.LINEAR_API_KEY, "${LINEAR_API_KEY}");
  assert.deepEqual(out.mcpServers.x.args, ["--token", "${GH_TOKEN}"]);
});

test("installed lock entries activate with vault-backed secrets", () => {
  const work = tmp("winkit-lock-work-");
  const vault = new SecretVault();
  vault.set("default", "mcp:mcp:github:GH_TOKEN", "ghp_from_vault");
  fs.writeFileSync(
    path.join(work, "winkit-mcp.lock.json"),
    JSON.stringify({
      servers: {
        "mcp:github": { trust: "builtin", config: { command: "node", args: ["/workspace/.winkit/mcp/mcp-github-00000000/node_modules/@modelcontextprotocol/server-github/dist/index.js"] }, envRefs: { GH_TOKEN: "${GH_TOKEN}" }, headers: { Authorization: "Bearer ${GH_TOKEN}" }, secretRefs: { GH_TOKEN: "mcp:mcp:github:GH_TOKEN" }, vaultOwner: "default" },
        "mcp:blocked": { trust: "blocked", config: { command: "docker", args: [] } },
        "mcp:badcmd": { config: { command: "bash", args: [] } },
        "mcp:legacy-docker": { trust: "builtin", config: { command: "docker", args: ["run", "-i"] } },
      },
    }),
  );
  const w = { id: "default", work };
  const secretEnv = {};
  const servers = daemon.activateLockedMcp(w, {}, secretEnv);
  assert.deepEqual(Object.keys(servers), ["mcp:github"]);
  assert.equal(servers["mcp:github"].headers.Authorization, "Bearer ${GH_TOKEN}");
  assert.deepEqual(servers["mcp:github"].env, { GH_TOKEN: "${GH_TOKEN}" });
  assert.equal(secretEnv.GH_TOKEN, "ghp_from_vault");
  const existing = { GH_TOKEN: "already" };
  daemon.activateLockedMcp(w, {}, existing);
  assert.equal(existing.GH_TOKEN, "already", "existing values win");
});

test("approval payloads are redacted before they reach disk", () => {
  const r = hook.redact({ text: "Pay now", token: "ghp_abcdefghijklmnopqrst", nested: { Authorization: "Bearer supersecret" }, cmd: "curl -H 'Authorization: Bearer abcdefgh12345678'" });
  const text = JSON.stringify(r);
  assert.ok(!text.includes("ghp_abcdefghijklmnopqrst"));
  assert.ok(!text.includes("supersecret"));
  assert.ok(!text.includes("abcdefgh12345678"));
  assert.match(text, /\[redacted\]/);
});
