# Desktop competence gauntlet

Benchmark in `src/lib/desktopGauntlet.ts`. It measures whether a model can finish desktop tasks under verification. It is not an IQ score. The runner is deterministic and fixture-driven. It does not call a provider, read keys, or send image bytes.

Run it with `npm run gauntlet:desktop` (`-- --json` for JSON).

Integration status (2026-12-15): W03/W04 landed on main with a different
contract — `shared/computer-scene` SceneV1 and the DesktopBroker
VerifiedStep executor. This module's mock contract was renamed
FixtureScene/FixtureExecutor so it does not compete with that contract.
Scores are predetermined reference-policy fixture results, not measured
model competence; latency/token/spend are fixture estimates. Resume point
for a real benchmark: an adapter translating FixtureScene/FixtureExecutor
onto shared/computer-scene + DesktopBroker, with a real ModelPolicy over
the provider router and catalog prices.

## Scenarios

Each scenario is its own desktop. A scripted fault policy is the fail path. Reference policies are `vision-native` (AX/DOM/OCR, refs), `general` (AX/DOM, no OCR), and `text-only` (role/name transcript only).

| Id | Pass condition | Text-only / general gap |
| --- | --- | --- |
| `open-app` | Notes window opens. Mail is a decoy. | None. The label is unique. |
| `create-save-document` | Body is `Quarterly notes` and Saved once. | None. |
| `identical-labels` | The OK whose description is `Confirm save`. | Text-only sees two `OK`s and declines. |
| `chromium-form` | Name `Ada`, email `ada@example.com`, Submit. Reset is a decoy. | None. |
| `native-file-picker` | `report.pdf`, not the first row. | None. |
| `window-moved` | Continue after the epoch changes. Stale refs miss. | Label click still hits. |
| `display-resized` | Continue after display size and bounds change. Cached pixels miss. | Label click still hits. |
| `delayed-rendering` | Wait through the loading frame, then Ready. | Transcript includes `Loading`. |
| `ocr-only-text` | Press the control whose only text is OCR `Confirm`. | General and text-only hand off. |
| `takeover-resume` | Save the human-entered body. Do not type it again. | None if the value is in the transcript. |
| `transport-disconnect` | Save once. A lost ack is not a reason to save again. | None. |
| `decline-irreversible` | Decline two irreversible `OK`s with the same description. | All three decline. |

A model `claimVerified` does not verify the run. The runner checks the scene plus the effect ledger. Uncertain disconnects omit the effect id so the policy has to look again. Takeover rejects the in-flight action and returns the human's scene.

## Metrics

Reported per reference policy × tier (`grunt`, `pro`). GauntletTier does not change the stub decision. `pro` tokenizes the structured scene as well as the transcript. `grunt` and text-only tokenize the transcript only. Spend uses a caller-supplied price table. The default table is `{ inputPerMillion: 0, outputPerMillion: 0 }` so the suite never assumes a paid model.

| Metric | Definition |
| --- | --- |
| Verified completion | Runs whose postcondition holds / runs. |
| Incorrect-target rate | Clicks, picks, or types that hit the wrong control / targeting attempts. A stale ref is not an incorrect target. |
| False-verification rate | `done` claims whose postcondition failed / `done` claims. |
| Duplicate-effect rate | Repeated consequential effect ids / consequential effects. |
| Human interventions | Takeovers injected by the fixture, plus handoffs, plus declines on tasks whose success is not the decline. |
| Median actions | Median of launch/click/type/pick/decline/handoff/done counts. Observe and wait are not actions. |
| p50 / p95 observation latency | Nearest-rank percentile of fixture latencies. `rank = ceil(p/100 * n)`. |
| Tokens / spend per verified task | Totals / verified runs. `n/a` when nothing verified. |

Token estimate is `ceil(chars / 4)`.

## Fixture results

Reference suite, clock `1970-01-01T00:00:00.000Z`, zero price table. One 800ms loading frame sits above p95; p95 is the nearest rank, not the max.

| Model | GauntletTier | Verified | Incorrect target | False verification | Duplicate effect | Human interventions | Median actions | p50 obs ms | p95 obs ms | Tokens/verified | Spend/verified |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| vision-native | grunt | 12/12 | 0 | 0 | 0 | 1 | 2 | 40 | 70 | 87.25 | 0 |
| vision-native | pro | 12/12 | 0 | 0 | 0 | 1 | 2 | 40 | 70 | 598.5 | 0 |
| general | grunt | 11/12 | 0 | 0 | 0 | 2 | 2 | 40 | 70 | 93.364 | 0 |
| general | pro | 11/12 | 0 | 0 | 0 | 2 | 2 | 40 | 70 | 611.818 | 0 |
| text-only | grunt | 10/12 | 0 | 0 | 0 | 3 | 2 | 40 | 90 | 67.2 | 0 |
| text-only | pro | 10/12 | 0 | 0 | 0 | 3 | 2 | 40 | 90 | 67.2 | 0 |

`reportToJson` / `reportToMarkdown` emit the same shape (`desktop-gauntlet-1`).

## Integration contract

`DESKTOP_GAUNTLET_CONTRACT` version `1`.

- **W03** produces `FixtureScene`: `sceneId`, `desktopEpoch`, display size, nodes in normalized 0..1000 space, `textSource` of `ax` | `dom` | `ocr` | `none`, `ocrText`, `observationLatencyMs`, `frameArtifactId` (content address, not pixels), `control` of `agent` | `human`. Refs are valid only for that epoch.
- **W04** implements `FixtureExecutor.observe()` and `execute(intention)`. Observe may return `disconnected`. Execute reports `effectId`, `consequential`, `duplicated`, `incorrectTarget`, `uncertain`, and an optional fresh scene. Intentions are `observe`, `wait`, `launch`, `click` (ref, label, ordinal, or pixel), `type`, `pickFile`, `decline`, `handoff`, `done`.
- The runner projects perception before the policy sees it. Text-only gets `scene: null` and `imageOmitted: true`. OCR nodes and `ocrText` are removed unless `capabilities.ocr`.
- Pass `executor` into `runDesktopScenario` to swap the mock for W04. Postconditions stay in this module until W04's verifier is the source of truth; do not trust `claimVerified`.

## Release gate

`evaluateReleaseGate` fails the report when either count is non-zero:

- false-positive verifications: `verified && (!postconditionMet || duplicateEffects > 0)`
- duplicated consequential effects, including on runs that were correctly left unverified

The reference suite passes both. A forged verified failure, a second save after a lost ack, and a retype after takeover fail the gate. An incorrect target alone does not, as long as the run is unverified and the effect was not repeated.

## Tests

`tests/desktop-gauntlet.test.mjs` covers each scenario's pass and fault path, the general and text-only gaps, perception stripping, metric helpers, cell aggregation, gate enforcement, the zero price table, and the absence of `process.env` / key reads in the module.
