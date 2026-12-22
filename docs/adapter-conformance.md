# Provider adapter conformance (Step 54)

Winkit speaks four wire protocols — `anthropic`, `openai-chat`,
`openai-responses`, `gemini-native` — and the bundled models.dev catalog
lists 330 providers / 10,714 models. Coverage claims are kept measured:

- **Contract harness** (`server/winkit/tests/adapter-conformance.test.mjs`,
  mirrored in `apps/winkit/tests/`): every adapter, fixture payloads only,
  no keys, no network. Request shape + auth placement (key exactly once,
  never in body, query scheme never duplicated into a header), streaming
  incl. malformed/truncated frames (truncation is an error, never a fake
  `end_turn`), tool-call mapping (incl. names split across deltas), error
  taxonomy (401/429/5xx bodies never parse as success), honest-unknown
  usage (absent/absurd reads 0), and the daemon gateway adapters in
  `public/winkit.mjs` under the same contract.
- **Scorecard** (`ops/scripts/adapter-scorecard.mjs`, pure logic in
  `shared/adapter-conformance.mjs`): classifies each catalog provider by
  the SDK it declares — native-anthropic, native-gemini, openai-sdk,
  declared-compat (`@ai-sdk/openai-compatible`, generic adapter applies),
  or specific-sdk (Bedrock/Azure/Vertex/…, no conformance claim) — with
  exact metadata gaps (missing price/context/endpoint).

Fixture-tested adapter ≠ live-verified provider. A provider moves from
"declared" to "verified" only with dated live evidence (probe with a real
key, recorded in the board/comms), never by tier membership alone.

Run: `node ops/scripts/adapter-scorecard.mjs [--json] [--from <catalog>]`
