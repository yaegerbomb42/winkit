function taskArgs({ prompt, sessionId, extraArgs = [] }) {
  const args = ["-p", String(prompt), "--output-format", "stream-json", "--verbose", ...extraArgs];
  if (sessionId) args.push("--resume", sessionId);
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
      return config.error
        ? { available: false, reason: config.error }
        : { available: null, configured: true, reason: "Upstream health is checked when a task starts" };
    },
  });
}

export function createClaudeEngineAdapter(env = process.env) {
  const engine = String(env.WINKIT_CLAUDE_ENGINE || "claude-code").trim();
  if (engine === "claude-code") return createClaudeCodeAdapter();
  if (engine === "claude-merc") return createClaudeMercAdapter();
  throw new Error(`unsupported Claude engine: ${engine}`);
}
