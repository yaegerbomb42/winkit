# Claude Code engines

The daemon keeps the Claude Code stream-json, resume, and takeover contract
behind an engine adapter. The default `claude-code` adapter runs the local
`claude` executable. Set `WINKIT_CLAUDE_ENGINE=claude-merc` to use the
separately installed `claude-merc` launcher for OpenAI-compatible endpoints.
The adapter passes `CLAUDE_CC_BASE_URL` and `CLAUDE_CC_MODEL` to that launcher;
it does not contain or persist provider credentials.

## Run with claude-merc

This mode requires the independent `claude-merc` bridge and the real Claude
Code CLI on the machine running the daemon. The bridge's `bin/claude-merc`
launcher must be available; until the bridge is merged or installed, use the
fake launcher in `tests/claude-code.test.mjs` for contract tests.

Configure the daemon process (for example, in a user-owned environment file
outside the repository with mode `600`):

```sh
WINKIT_CLAUDE_ENGINE=claude-merc
WINKIT_CLAUDE_MERC_BIN=/absolute/path/to/claude-merc/bin/claude-merc
WINKIT_CLAUDE_REAL_BIN=/absolute/path/to/claude
WINKIT_CLAUDE_MERC_ENDPOINT=http://127.0.0.1:11434/v1
WINKIT_CLAUDE_MERC_MODEL=llama3.2
CLAUDE_CC_API_KEY=ollama-local-placeholder-value-123456
```

For hosted providers, use their OpenAI-compatible base URL and model id, and
provide API keys through the bridge's supported `CLAUDE_CC_KEYS_FILES` or
environment-variable key discovery. Never put keys in the endpoint URL, task
request, or repository. The daemon state endpoint reports whether this
configuration is present, but does not claim that the upstream model is
reachable; the first real run is the health check.

The adapter preserves the normal CLI arguments and session `--resume` flow.
The bridge launcher starts a per-run translation process, so startup will
fail honestly if the executable, configuration, or upstream is unavailable.
This adapter does not manage a shared bridge lifecycle; that needs a separate
daemon integration.
