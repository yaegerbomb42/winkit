# 16 — Landing → first task, Ollama lane, BYO-key (P0, 2026-12-18)

Owner pivot: local Ollama **or** bring-your-own-key only. No cloud quota,
no paid lane, no ads.

## Flow (two clicks either lane)

1. **Land** — one input bar + three example tasks ("Organize these files",
   "Build me a landing page", "Research X and write a brief"). Clicking an
   example fills the bar; a prompt typed before onboarding is prefilled,
   never discarded.
2. **Power** — two equal lanes:
   - *Power it with your machine*: one click detects Ollama
     (`/api/connectors/ollama`), picks the best installed tool-capable model
     for the detected hardware, registers it as the active profile. Offline
     or no-model states show the recommended `ollama pull …` for this
     machine plus the BYO alternative — never a dead end.
   - *Bring your own key*: paste a key or a whole `.env` (provider
     auto-detected), one click validates it against the provider, then
     saves to the host vault (never the VM). A key the provider rejects is
     **not** saved; an unreachable provider saves as explicitly Unchecked.
3. **Workspace size** — Small (2 vCPU/4 GB/20 GB), Medium (4/8/40), Large
   (6/12/60) with honest what-fits copy. Fit is computed against detected
   RAM/cores/disk minus a 4 GB host reserve and the local model's
   footprint; sizes that don't fit are disabled with the reason. Default
   is preselected (Medium everyday; Small when a local model needs the
   RAM; Large only on 32 GB+ with headroom) and size+model are chosen
   jointly — shrink the VM rather than starve the model.
4. **Start task** — click two. Four calm progress steps (Your task → Your
   machine/key → Workspace → Agent working); no raw logs on the landing.
   Checkpoints land in the journal as it works (existing CheckpointTimeline).

Timed gate: `tests/first-task.test.mjs` runs the orchestration
(`runFirstTaskFlow`) with mocked detect/Ollama/BYO and a fake clock —
landing → first task submitted is asserted well under the 2-minute budget
on both lanes, including machine-lane failure falling back to BYO.

## Hardware detect contract (helper lane produces, landing consumes)

The landing reads, in order: helper output at localStorage
`winkit.helper.detect.v1`, daemon host facts (`{cores, memTotal}` bytes),
then manual RAM entry. Helper JSON (camelCase or snake_case, GB or bytes):

```json
{ "ramGb": 32, "cpuCores": 12, "gpu": { "name": "…", "vramGb": 12 },
  "diskFreeGb": 200, "ollama": { "online": true, "models": ["qwen2.5-coder:7b"] } }
```

Unknown hardware never blocks: sizes/models show "unverified" instead of
pretending.

## Ollama catalog (Q4 sizes; footprint incl. runtime/KV headroom)

| Model | Download | Footprint (est.) | Min machine RAM | Min VRAM | Tools expected |
|---|---|---|---|---|---|
| qwen2.5-coder:3b | 1.9 GB | ~3.4 GB | 6 GB | 4 GB | ok |
| qwen2.5-coder:7b | 4.7 GB | ~6.9 GB | 10 GB | 6 GB | good |
| llama3.1:8b | 4.9 GB | ~7.1 GB | 12 GB | 7 GB | good |
| qwen2.5-coder:14b | 9.0 GB | ~12.3 GB | 18 GB | 11 GB | good |
| qwen2.5-coder:32b | 19 GB | ~24.8 GB | 32 GB | 22 GB | good |
| llama3.3:70b | 43 GB | ~54.8 GB | 64 GB | 44 GB | good |

Catalog + VM presets are `shared/ollama-catalog.mjs` — the helper
installer's source of truth; the landing derives from it so installer and
web can never disagree. (An earlier draft catalog in this lane was
unioned away in favor of the shared one.)

Model memory budget = VRAM when a ≥6 GB GPU can hold it, else
RAM − 4 GB host reserve − VM RAM. Recommendation = largest fitting
tool-capable model, coder preferred at equal size, installed preferred
over a download; `null` (→ BYO lane) when nothing fits.

## Measured tool-calling reliability

`runReliabilityBenchmark` runs 8 fixed fixtures (right-tool selection,
argument fidelity incl. numeric/boolean types, nested paths, and a
no-tool-call case) against the real model via Ollama `/api/chat`,
temperature 0, sequentially. The landing shows the result only as
measured ("Strong/Usable/Shaky · passed/8 (%) measured", stored in
localStorage `winkit.ollama.reliability.v1`); before measurement it says
"not measured yet". No catalog number is ever presented as a measurement.
Browser→localhost measurement can be blocked by Ollama CORS
(`OLLAMA_ORIGINS`); that failure is stated plainly and does not affect
the model working through Winkit.

Fallback ladder (`fallbackLadder`): installed tool models that fit
(biggest first) → best catalog model worth pulling → BYO-key. It always
ends somewhere usable.

## Persistent Mode seam (second coordinator owns engine/governor/UI)

The landing leaves room without duplicating that lane:
`OnboardingProps.persistentControls` mounts their toggle + time-budget
control between the size picker and Start; `persistentBudgetMinutes`
only reflects the budget in progress copy ("Persistent run · up to N min ·
checkpoints land in the journal as it works"). Journal checkpoint
surfacing reuses the existing CheckpointTimeline. No governor, stall
detection, or kill-switch code lives in this lane.

## Unverified tail

Real-browser landing run, real Ollama detect/register/measure on a user
machine, and helper-detect end-to-end (helper lane in flight) still need
a stranger-machine pass. Everything above is unit/component/timed-mock
verified only.
