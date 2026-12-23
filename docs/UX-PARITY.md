# UX parity research (clean-room)

Status: research/spec only; no competitor assets or text copied. Checked 2026-12-23. This records observable patterns and deliberately separates evidence from unknowns. Screenshots of competitor products are not redistributed here. Public marketing/demo materials are often edited and do not prove runtime behavior. Do not treat inferred values as measured values.

## Legal boundary

Behavior, feature shape, UX patterns, and observed color values may inform an original implementation. Do not copy proprietary source, wording, logos, icons, illustrations, screenshots, or assets, nor reproduce a competitor's distinctive trade dress pixel-for-pixel. Open-source code is a separate decision governed by its license and attribution obligations; see `docs/OSS-ADOPTION.md`. This is not legal advice.

## Evidence limits and competitor observations

The public product surfaces support broad layout/pattern observations, not reliable exact color, typeface, spacing, radius, or motion measurements. Marketing pages change; login-gated products vary by account and rollout. Consequently, precise competitor values below are **not asserted**. Capture reproducible screenshots and sample computed styles from legitimate public demos before promoting a measured value into this table.

| Product | Publicly observable pattern (not an asset specification) | Exact tokens / motion | Evidence |
|---|---|---|---|
| Manus | Task-first entry, progress/work activity, artifact-oriented completion surface | Not reliably measured from public materials here | [Manus](https://manus.im/) |
| Devin | Coding workspace organized around task progress, editor/terminal/browser and PR outcome | Not reliably measured | [Devin](https://devin.ai/), [docs](https://docs.devin.ai/) |
| AutoGPT | Node/canvas workflow construction is the distinguishing interaction; not our task-first direction | Not reliably measured | [AutoGPT](https://agpt.co/) |
| Skydive | Agent/workspace and handoff-oriented collaboration pattern; service lifecycle makes new observation unreliable | Not measured; do not infer from old captures | [Skydive](https://www.skydive.com/) |
| Dot / Dots | Conversational personal-assistant entry; memory-oriented pattern | Not measured; product names are ambiguous and products differ | [New Computer](https://new.computer/), [OpenAI](https://openai.com/) |
| Muse | Personal-agent experience with visible run context and controls (availability/rollout can vary) | Not measured | [Meta AI](https://www.meta.ai/) |
| Grok Bot | Bot-oriented task/workspace and ongoing-run framing | Not measured | [xAI](https://x.ai/) |

These links are entry points, not citations for every detailed behavioral claim. See the dated source register and confidence notes in `docs/COMPETITOR-PARITY.md`; recheck source availability before external publication.

## Winkit measured baseline (repository evidence)

Current studio CSS explicitly sets the following values; this is repo inspection, not a live screenshot assertion. Evidence: `assets/studio.css` lines 2–15 (line numbers may shift): page background `#07080d`, primary text `#f4f2ff`, purple accent/focus `#a78bfa`, muted text `#b9b4d0`, success `#34d399`, sticky bar translucent background `#07080dcc`, border `#ffffff14`; header padding 12px 24px; top navigation controls 40px minimum height and pill radius (`999px`); header blur 14px. CSS contains a purple radial glow `#6d3df066`. These are observed implementation values, not a claim they are ideal or fully WCAG-conformant.

## Original Winkit token proposal

Keep the existing dark, purple identity but make roles explicit and test contrast rather than copying any competitor palette. Start with current measured values as defaults pending contrast audit:

| Token | Proposed value | Rationale |
|---|---:|---|
| `--wk-bg` | `#07080d` | existing studio canvas |
| `--wk-surface` | `#11141b` | existing repo UI-audit precedent (`docs/zip-ui-audit.md`), validate against shipped components |
| `--wk-border` | `#ffffff14` | existing studio header border |
| `--wk-text` | `#f4f2ff` | existing studio primary text |
| `--wk-muted` | `#b9b4d0` | existing studio secondary text |
| `--wk-accent` | `#a78bfa` | existing focus/brand accent |
| `--wk-success` | `#34d399` | existing status green |
| `--wk-warning` | `#fbbf24` | proposed semantic amber; contrast-check before use |
| `--wk-danger` | `#fb7185` | proposed semantic rose; contrast-check before use |

Use semantic tokens, not one-off colors. Do not change global styling until measured contrast, focus visibility, mobile layout, and state coverage pass. Typography: retain system/Inter fallback stack currently in CSS; establish an explicit scale only after measuring actual component needs. Avoid pretending an unsupported competitor scale is evidence.

## Own interaction specification

- **Task intake:** one obvious composer, deadline/budget controls as compact optional choices; never hide the run mode or imply work started before server acceptance.
- **Trajectory:** chronological steps with status, timestamps, concise original text, and expandable evidence. Preserve a stable run identifier and visible pause/resume state.
- **Approval:** show action, destination, exact payload/effect, scope and expiry; explicit approve/deny. No deceptive urgency or preselected permission.
- **Deliverable:** artifact/file/link plus verification receipt and an honest `UNCERTAIN` state; separate generated artifact from claims about external side effects.
- **Empty/loading/error:** explain the next action; loading must not fabricate progress; errors name whether the task is still running and how to recover.
- **Responsive layout:** desktop can allocate a narrow navigation rail, dominant trajectory/output, and contextual controls. At 390px, use a single column, sticky composer only when it does not cover content, and stack approval payload before actions. Treat proportions as design targets, not measurements of competitors.
- **Motion:** use short, nonessential transitions; honor `prefers-reduced-motion`. Do not add decorative animation to convey false activity.

## Screenshot and usability verification plan

Not completed by this documentation-only change: no screenshot capture, live verification, or click-count study is claimed. Before calling UX parity done:

1. Capture Winkit first paint and an active run at 1440px and 390px, from the same build and seeded state; record commit, viewport, browser, and route. Keep images as CI artifacts or attach to PR; avoid committing large binaries without repository convention.
2. Cover disconnected, connecting, empty, running, paused, approval-required, success, failure, and uncertain states. Verify text overflow, keyboard focus, touch targets, no horizontal overflow, and reduced motion.
3. Run five unfamiliar testers (or clearly label a smaller exploratory sample): count actions from landing to connected provider and first successful task; record help needed and elapsed time. Never claim a conversion result from a mock.
4. Guard UI copy for plain language, explicit run state, honest uncertainty, and no misleading success. Add automated checks for labels and mobile screenshot regression before adopting broad token changes.

## Sources

- Winkit implementation: `assets/studio.css` lines 2–15; prior repo UI audit: `docs/zip-ui-audit.md` and `docs/studio-ui-audit.md`.
- Public product entry points linked in the table. No competitor screenshot, logo, wording, illustration, icon, or code is reproduced in this document.
- Related feature and confidence matrix: `docs/COMPETITOR-PARITY.md`.
