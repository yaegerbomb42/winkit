import fs from "node:fs";

function taskArgs({ prompt, sessionId, extraArgs = [] }) {
  const args = ["-p", String(prompt), "--output-format", "stream-json", "--verbose", ...extraArgs];
  // Masked/invalid ids (e.g. redaction bullets) must never reach --resume.
  if (typeof sessionId === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(sessionId)) args.push("--resume", sessionId);
  return args;
}

export function createClaudeCodeAdapter() {
  return Object.freeze({
    id: "claude-code",
    buildInvocation({ prompt, sessionId, extraArgs, env }) {
      return {
        command: env.WINKIT_CLAUDE_BIN || "claude",
        args: taskArgs({ prompt, sessionId, extraArgs }),
        env,
      };
    },
  });
}

function claudeMercConfig(env) {
  const endpoint = String(env.WINKIT_CLAUDE_MERC_ENDPOINT || env.CLAUDE_CC_BASE_URL || "").trim();
  const model = String(env.WINKIT_CLAUDE_MERC_MODEL || env.CLAUDE_CC_MODEL || "").trim();
  if (!endpoint || !model) return { error: "claude-merc endpoint and model must be configured" };
  if (model.length > 200 || /[\u0000-\u0020]/.test(model)) return { error: "invalid claude-merc model" };
  let url;
  try { url = new URL(endpoint); } catch { return { error: "invalid claude-merc endpoint URL" }; }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    return { error: "claude-merc endpoint must be an http(s) URL without credentials, query, or fragment" };
  }
  // The bridge forwards the user's upstream key: plaintext http is loopback-only.
  if (url.protocol === "http:" && !/^(localhost|127\.\d+\.\d+\.\d+|::1|\[::1\])$/i.test(url.hostname)) {
    return { error: "claude-merc endpoint must use https unless it is loopback" };
  }
  return { endpoint: url.toString().replace(/\/$/, ""), model };
}

export function createClaudeMercAdapter() {
  return Object.freeze({
    id: "claude-merc",
    buildInvocation({ prompt, sessionId, extraArgs, env }) {
      const config = claudeMercConfig(env);
      if (config.error) throw new Error(config.error);
      return {
        command: env.WINKIT_CLAUDE_MERC_BIN || "claude-merc",
        args: taskArgs({ prompt, sessionId, extraArgs }),
        env: {
          ...env,
          CLAUDE_CC_BASE_URL: config.endpoint,
          CLAUDE_CC_MODEL: config.model,
          CLAUDE_BIN: env.WINKIT_CLAUDE_REAL_BIN || env.CLAUDE_BIN || "claude",
        },
      };
    },
    status({ env }) {
      const config = claudeMercConfig(env);
      if (config.error) return { available: false, reason: config.error };
      const bin = env.WINKIT_CLAUDE_MERC_BIN || "claude-merc";
      // A path-like launcher can be checked now; a bare name resolves at spawn.
      if (bin.includes("/") && !fs.existsSync(bin)) {
        return { available: false, configured: true, reason: `claude-merc launcher not found at ${bin} (install server/winkit/claude-merc or fix WINKIT_CLAUDE_MERC_BIN)` };
      }
      return { available: null, configured: true, model: config.model, reason: "Upstream health is checked when a task starts" };
    },
  });
}

export function createClaudeEngineAdapter(env = process.env) {
  const engine = String(env.WINKIT_CLAUDE_ENGINE || "claude-code").trim();
  if (engine === "claude-code") return createClaudeCodeAdapter();
  if (engine === "claude-merc") return createClaudeMercAdapter();
  throw new Error(`unsupported Claude engine: ${engine}`);
}
