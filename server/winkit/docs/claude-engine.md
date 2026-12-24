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

## Run local with Ollama (auto model, 64K)

Set `WINKIT_OLLAMA_AUTO=1` (or `WINKIT_OLLAMA_MODEL=auto`) on the daemon and
Claude Code runs directly against Ollama's native Anthropic API
(Ollama >= 0.14, `http://127.0.0.1:11434` unless `WINKIT_OLLAMA_HOST` says
otherwise; https required for non-loopback hosts). Before each run the
daemon probes `/api/version` + `/api/tags`, picks the largest installed
catalog model with native tool calling and a >=64K window that fits the
machine, and derives a `<model>-winkit64k` variant with `num_ctx=65536`
via `/api/create` so the 64K window is enforced server-side (no weights
copied). `WINKIT_OLLAMA_MODEL=<id>` pins a specific model instead.

If Ollama is down, too old, or the fitting model is not downloaded, the
run is refused with `503` + a `nextStep` (nothing is downloaded silently).
One-click pull: `POST /claude/ollama/pull {"model":"qwen3:8b"}` (catalog
ids with native tools + 64K only), then poll `GET /claude/state`
(`ollama.pulls`) until `done`. A stored Claude session id that no longer
exists locally retries once as a fresh session (`session-reset` journal
record) instead of failing every run; takeover pause/resume/stop are
idempotent and report `runState`.

One-click local VM/container: `npm run local:vm` (host daemon + web,
Docker/Colima engine ensured; the web app auto-boots the VM container).
Nothing is auto-installed; Podman-only machines get explicit guidance.
