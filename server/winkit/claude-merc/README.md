# claude-merc

Anthropic Messages API ↔ OpenAI Chat Completions bridge, so **Claude Code can
run on any model**: a local Ollama model, a hosted OpenAI-compatible provider,
or a router in front of several of them.

Zero dependencies. Node ≥ 20. One file (`bridge.mjs`) plus an optional
launcher, Stop hook, and tests. No keys are stored here.

This is the packaged form of the local `claude-merc` setup: a small HTTP
server that speaks the Anthropic wire protocol to Claude Code on one side and
the OpenAI wire protocol to the model provider on the other.

```
┌────────────┐  Anthropic /v1/messages   ┌──────────────┐  OpenAI /chat/completions  ┌───────────────┐
│ Claude Code│ ────────────────────────▶ │ bridge.mjs   │ ─────────────────────────▶ │ Ollama / API  │
│  (CLI)     │ ◀──────────────────────── │ 127.0.0.1    │ ◀───────────────────────── │ (any model)   │
└────────────┘   Anthropic SSE events    └──────────────┘   OpenAI SSE chunks        └───────────────┘
     ▲                                                           
     │ ANTHROPIC_BASE_URL=http://127.0.0.1:<port>
     └── the bridge spawns the real `claude` CLI with that env in run mode
```

## Quick start

### Local model (Ollama)

```bash
ollama serve                      # if not already running
ollama pull llama3.2              # or any model you have

# from this directory
CLAUDE_CC_BASE_URL=http://127.0.0.1:11434/v1 \
CLAUDE_CC_MODEL=llama3.2 \
CLAUDE_CC_KEY_REGEX='^OLLAMA_API_KEY$' \
OLLAMA_API_KEY=ollama-local \
CLAUDE_CC_MAX_TOKENS=8192 \
  node bridge.mjs --model llama3.2

# or, with a config file:
cp claude-merc.env.example ~/.config/claude-merc/claude-merc.env
$EDITOR ~/.config/claude-merc/claude-merc.env
bin/claude-merc
```

Ollama ignores the key; the bridge only needs *a* value matching
`CLAUDE_CC_KEY_REGEX` and at least 20 characters.

### Hosted provider

Point `CLAUDE_CC_BASE_URL` at any OpenAI-compatible endpoint
(`https://api.example.com/v1`), set `CLAUDE_CC_MODEL`, and provide keys:

```bash
# keys can come from files (preferred) or the environment
CLAUDE_CC_KEYS_FILES=$HOME/.config/example/keys.env \
CLAUDE_CC_KEY_REGEX='^EXAMPLE_API_KEY(_[0-9]+)?$' \
CLAUDE_CC_BASE_URL=https://api.example.com/v1 \
CLAUDE_CC_MODEL=example-model \
  bin/claude-merc
```

`bridge.mjs` reads keys from `CLAUDE_CC_KEYS_FILES` (dotenv-style files),
`CLAUDE_CC_RAW_KEY_FILES` (one raw key per file), and matching exported env
vars. By default only `CLAUDE_CC_API_KEY(_N)` names count, so other
providers' `*_API_KEY` variables are never sent to this upstream; set
`CLAUDE_CC_KEY_REGEX` to widen that deliberately. Multiple keys are rotated
with per-key cooldowns and benched on 401/403/invalid-key responses.
Upstream URLs must be `https://` (`http://` only for loopback, e.g. Ollama).

## Modes

| Command | What it does |
|---|---|
| `node bridge.mjs [claude args...]` | Starts an ephemeral bridge, spawns the real `claude` pointed at it, forwards args. This is what `bin/claude-merc` runs. |
| `node bridge.mjs --cc-serve [port]` | Long-lived bridge only (default: random port). Best for a daemon running many tasks. |
| `node bridge.mjs --cc-check` | Probe every loaded key against `{BASE}/chat/completions` and print status/latency. |
| `--cc-model <id>` | Override `CLAUDE_CC_MODEL` for this run. |

`--cc-*` flags are consumed by the bridge; everything else is forwarded to
Claude Code.

## Configuration

All configuration is environment variables (`CLAUDE_CC_*`). See
[`claude-merc.env.example`](./claude-merc.env.example) for a commented list.
The ones that matter most:

| Variable | Default | Purpose |
|---|---|---|
| `CLAUDE_CC_BASE_URL` | *(required)* | OpenAI-compatible base URL |
| `CLAUDE_CC_MODEL` | *(required)* | Model used for Claude's `claude-*` aliases |
| `CLAUDE_CC_FAST_MODEL` | `CLAUDE_CC_MODEL` | Cheap model for the fast tier |
| `CLAUDE_CC_FAST_ALIAS` | – | Exact model id that routes to the fast model |
| `CLAUDE_CC_KEYS_FILES` | – | `:`-separated env files to read keys from |
| `CLAUDE_CC_KEY_REGEX` | `^CLAUDE_CC_API_KEY(_[0-9]+)?$` | Which key names count (default never sweeps other providers' `*_API_KEY` vars; widen explicitly) |
| `CLAUDE_CC_RAW_KEY_FILES` | – | `:`-separated files containing one raw key |
| `CLAUDE_CC_MAX_TOKENS` | `16384` | Cap on output tokens per response |
| `CLAUDE_CC_BRIDGE_TOKEN` | *(generated in run mode; required in serve mode)* | Token clients present as `Authorization: Bearer` / `x-api-key` (≥16 chars) |
| `CLAUDE_CC_MAX_BODY_BYTES` | `33554432` | Request body cap; larger bodies get `413` |
| `CLAUDE_CC_MAX_TOOL_RESULT_CHARS` | `60000` | Truncate huge tool results |
| `CLAUDE_CC_REASONING_EFFORT` | – | Static `reasoning_effort` sent upstream |
| `CLAUDE_CC_FORWARD_EFFORT` | `0` | Map Claude Code's `output_config.effort` |
| `CLAUDE_CC_EXTRA_HEADERS` | – | JSON object of extra upstream headers |
| `CLAUDE_CC_PROMPT_CACHE_KEY` | – | Optional upstream `prompt_cache_key` |
| `CLAUDE_CC_DEBUG` | `0` | Verbose bridge logs on stderr |
| `CLAUDE_BIN` | `claude` | Real Claude Code binary (run mode) |
| `API_TIMEOUT_MS` | `3000000` | Claude Code request timeout |

## Model routing

Claude Code always asks for `claude-*` ids (`claude-opus-*`,
`claude-sonnet-*`, `claude-haiku-*`, or the `opus[1m]` style aliases). The
bridge resolves them:

1. If the requested id equals `CLAUDE_CC_FAST_ALIAS` → `CLAUDE_CC_FAST_MODEL`.
2. Else if it is a `claude-*` / `opus|sonnet|haiku[1m]` alias → `CLAUDE_CC_MODEL`.
3. Else the requested id passes through untouched (use this to address a
   specific upstream model directly).

That means you can either pin everything to one model (simple), or get real
tiering by setting the Anthropic-side defaults when you launch Claude Code:

```bash
export ANTHROPIC_MODEL=claude-sonnet-4-5          # → CLAUDE_CC_MODEL
export ANTHROPIC_DEFAULT_OPUS_MODEL=claude-sonnet-4-5
export ANTHROPIC_DEFAULT_SONNET_MODEL=claude-sonnet-4-5
export ANTHROPIC_DEFAULT_HAIKU_MODEL=claude-merc-fast   # == CLAUDE_CC_FAST_ALIAS
export ANTHROPIC_SMALL_FAST_MODEL=claude-merc-fast
export CLAUDE_CC_FAST_ALIAS=claude-merc-fast
export CLAUDE_CC_FAST_MODEL=<cheap-model-id>
```

Reasoning effort is only forwarded when `CLAUDE_CC_FORWARD_EFFORT=1`, using
this mapping: `none→none, minimal→none, low→low, medium→low, high→high,
xhigh→xhigh, max→max`. Otherwise `CLAUDE_CC_REASONING_EFFORT` is sent as-is
(`CLAUDE_CC_FAST_REASONING_EFFORT` wins for fast-tier calls).

## Winkit daemon integration

The daemon already runs Claude Code through
`server/winkit/daemon/runs/claude-code.mjs`:

```js
const args = ["-p", prompt, "--output-format", "stream-json", "--verbose", ...extraArgs];
spawn(claudeBin(env), args, { cwd: workspaceDir, env, ... });
// claudeBin(env) = env.WINKIT_CLAUDE_BIN || "claude"
```

Because `env` is passed through and `WINKIT_CLAUDE_BIN` is already honored,
**no daemon code change is needed** for the launcher mode.

### Mode A — launcher per task

```bash
WINKIT_CLAUDE_BIN=/abs/path/to/server/winkit/claude-merc/bin/claude-merc
CLAUDE_BIN=/opt/homebrew/bin/claude     # the REAL claude; never claude-merc itself
CLAUDE_MERC_CONFIG=/etc/winkit/claude-merc.env
```

Each task starts a bridge on an ephemeral port, which spawns `claude` with
`ANTHROPIC_BASE_URL` pointed at itself. Simple, isolated, ~50 ms overhead.

> Recursion guard: `CLAUDE_BIN` must not resolve to `claude-merc`, or the
> bridge will spawn itself in a loop.

### Mode B — one shared bridge (recommended for the daemon)

Run one bridge as a managed child process, then hand its URL to every task:

```bash
CLAUDE_CC_BRIDGE_TOKEN=$(openssl rand -hex 32) \
  node server/winkit/claude-merc/bridge.mjs --cc-serve 8788
# serve mode refuses to start without CLAUDE_CC_BRIDGE_TOKEN; give the same
# value to each task as ANTHROPIC_AUTH_TOKEN below.
```

```js
runClaudeTask({
  prompt, workspaceDir,
  env: {
    ...process.env,
    WINKIT_CLAUDE_BIN: "claude",
    ANTHROPIC_BASE_URL: "http://127.0.0.1:8788",
    ANTHROPIC_AUTH_TOKEN: process.env.CLAUDE_CC_BRIDGE_TOKEN, // same token the bridge was started with
    ANTHROPIC_API_KEY: "",
    ANTHROPIC_MODEL: "claude-sonnet-4-5",           // mapped by the bridge
    ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-sonnet-4-5",
    ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-4-5",
    ANTHROPIC_DEFAULT_HAIKU_MODEL: "claude-merc-fast",
    ANTHROPIC_SMALL_FAST_MODEL: "claude-merc-fast",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    API_TIMEOUT_MS: "3000000",
  },
});
```

Health check: `GET http://127.0.0.1:8788/health` with the bridge token
(`Authorization: Bearer …`) → `{ ok, model, keys, healthy }`. One bridge
means shared key rotation and cooldowns across tasks; run one process per
user/tenant if you need isolation.

The bridge binds `127.0.0.1` only, requires the bridge token on every route
(run mode generates one per process and passes it to the spawned Claude Code;
serve mode requires `CLAUDE_CC_BRIDGE_TOKEN`), and rejects non-loopback
`Host` headers (DNS-rebinding guard). Still treat it as a local service:
never expose the port. The spawned Claude Code child env has every
`CLAUDE_CC_*` variable stripped, extra upstream headers cannot override
`authorization`, request bodies are capped (`CLAUDE_CC_MAX_BODY_BYTES`,
`413` past it), and loaded keys are redacted from error responses/logs.

## What is translated

| Anthropic input | Upstream |
|---|---|
| `system` (string or blocks) | `system` message |
| `messages[].content` text blocks | `content` string / parts |
| `tool_result` | `role: "tool"` + `tool_call_id` (capped, images omitted) |
| `tool_use` (assistant history) | `tool_calls[]` |
| `tools[]` + `input_schema` | `tools[]` (`$schema` stripped) |
| `tool_choice` auto/any/none/tool | `auto`/`required`/`none`/function |
| `max_tokens`, `temperature`, `top_p`, `stop_sequences` | same fields (capped) |
| `output_config.effort` (opt-in) | `reasoning_effort` |

| Upstream output | Anthropic event |
|---|---|
| `delta.content` | `text_delta` |
| `delta.reasoning` / `reasoning_content` | `thinking_delta` |
| `delta.tool_calls[]` | `tool_use` + `input_json_delta` |
| `finish_reason` | `stop_reason` (`tool_use` / `max_tokens` / `end_turn`) |
| `usage` | `message_start`/`message_delta` token counts |

## Tests

```bash
npm test              # 10 end-to-end tests against a mock upstream (no keys)
npm run smoke:ollama  # optional: real local Ollama, skips if not running
```

The mock-upstream suite covers text streaming, tool calls + tool results,
health/count_tokens/non-streaming, key rotation past a 429, and the security
guards (bridge token + Host allowlist, default key-name scope, body cap,
extra-header override, key redaction, https-upstream rule, child-env
stripping). The Ollama
smoke runs a real completion (and thinking blocks, when the model emits them).

## Optional Stop hook

`hooks/stop-continue.cjs` blocks a turn that ended by announcing work it
never started, and tells the model to continue. Install via
`hooks/stop-continue-settings.example.json` (edit the absolute path), or run
Claude Code with `--settings <that file>`. State lives under
`${CLAUDE_MERC_STATE_DIR:-$XDG_STATE_HOME/claude-merc}/stop-continue`.
Disable per run with `CLAUDE_CC_STOP_CONTINUE=0`.

## Limitations

- **No vision.** Images and documents are replaced with placeholder text;
  tool-result images are omitted too.
- **Anthropic-specific extras are dropped or approximated.** `cache_control`
  blocks, `thinking` config, `metadata`, `service_tier`, `mcp_servers`,
  `container`, and similar fields are ignored. Prompt caching only works if
  the upstream supports a `prompt_cache_key`; cache-read/creation token
  counts are reported only when the upstream returns them.
- **`count_tokens` is an estimate** (JSON length ÷ 3.5), not a real tokenizer.
- **Streaming is always requested upstream**, even for non-streaming client
  calls; the bridge aggregates events. If a provider omits `usage`, input
  tokens fall back to the estimate and output tokens may be 0.
- **`stop_reason` is coarse**: any tool call → `tool_use`, `length` →
  `max_tokens`, otherwise `end_turn`.
- **Tool schemas are passed through** after `$schema` removal; provider-
  specific restrictions (unsupported JSON Schema keywords, strict-mode
  requirements) are the upstream's responsibility.
- **Tool results are truncated** at `CLAUDE_CC_MAX_TOOL_RESULT_CHARS`
  (default 60 000) and huge conversations are not compacted by the bridge.
- **Trailing assistant turns are dropped** (some providers reject prefill)
  and replaced with a `Continue.` user turn when needed.
- **Key state is in-memory**: benching/cooldowns reset when the bridge
  restarts. Rotation counters from the shell helper persist in a state dir.
- **Only `/v1/messages` and `/v1/messages/count_tokens`** are served; there is
  no batch API, files API, or `/v1/complete`.
- **Model behavior is the model's**: Claude Code's harness (tools, hooks,
  permissions, plan mode) still runs, but quality depends entirely on the
  upstream model's tool-calling ability.
- **Local trusted proxy only**: bound to `127.0.0.1` with bridge-token auth
  and a loopback `Host` allowlist, but no TLS — never expose the port.
