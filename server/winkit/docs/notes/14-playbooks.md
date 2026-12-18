# Implementation Note 14: Playbook Engine

> Source: Architecture & code spec for `src/lib/playbooks.ts`, `src/components/PlaybookLauncher.tsx`, `SettingsDrawer.tsx` (Playbooks section) and `tests/playbooks.test.mjs`.

A playbook is a typed mission template: a catalog entry with a category, an
effort estimate, a recommended authority level, a validated parameter schema,
and a compiler that turns bound values into a tight, tool-grounded brief for
the VM agent.

## Authority levels

Playbooks use three of the four VM authority profiles (see
[note 13](13-authority-profiles.md)). Rank is escalation order: a higher rank
can do everything a lower one can. `yolo-sandbox` is deliberately not a
playbook authority.

| Authority | Rank | Meaning |
|---|---|---|
| `safe-read` | 0 | Inspect, research and report; no writes outside a scratch dir, no installs, no services |
| `workspace-auto` | 1 | Edit files and run commands inside the workspace unattended; no system changes or external side effects |
| `vm-full` | 2 | Control the whole VM: install packages, start servers, open ports, manage processes |

## Catalog

Six playbooks ship, one per category:

| Id | Title | Category | Est. | Authority |
|---|---|---|---|---|
| `ship-micro-app` | Ship a Live Micro-App | build | 45 min | `vm-full` |
| `scrape-to-csv` | Scrape & Clean Site to CSV | data | 25 min | `workspace-auto` |
| `repo-bug-hunt` | Repo Bug-Hunt & PR | engineering | 40 min | `workspace-auto` |
| `research-dossier` | Deep Research Dossier | research | 30 min | `safe-read` |
| `price-monitor` | 24/7 Web Price & Status Monitor | monitoring | 20 min | `workspace-auto` |
| `media-pipeline` | Bulk Media/File Pipeline | media | 30 min | `vm-full` |

## Field schema

Each field is declarative so the launcher form, validation and tests read the
same schema: `key`, `label`, `type` (`text` | `url` | `number` | `select` |
`textarea` | `boolean`), plus optional `required`, numeric `min`/`max`/
`integer`, `pattern` + `patternHint`, `options`, `default`, `help`,
`placeholder`, `minLength`/`maxLength`, and `format: "url-lines"` with
`maxItems` for textareas.

## Validation

- `resolvePlaybookValues(id, values)` applies defaults, trims text, parses
  numeric strings, accepts `"true"`/`"false"` for booleans, drops unknown keys,
  and keeps invalid values as strings so the user sees their own input.
- `validatePlaybookValues(id, values)` returns errors keyed by field. It never
  throws for bad values; only an unknown playbook id is a programming error.
  A playbook's `refine` adds cross-field rules after per-field checks.
- `compilePlaybookPrompt(id, values)` refuses to compile invalid values, so a
  mission brief is never emitted half-bound.

## Compilation

The compiled prompt is deterministic: the same `(id, values)` always produces
the same text, so it can be hashed, diffed and unit tested. It contains the
title and description, an `Authority:` line with the recommended profile, the
estimated time and category, then `Objective`, `Inputs`, `Execution plan`,
`Tooling` (authority-specific), `Verification`, `Deliverables` and `Safety
constraints` (brief-specific plus authority-specific).

```ts
import { compilePlaybookPrompt } from "@/lib/playbooks";

// Defaults fill every unspecified field; topic is the only required one.
const brief = compilePlaybookPrompt("research-dossier", { topic: "on-device speech models" });
```

## UI wiring

`PlaybookLauncher` lives in Settings → Playbooks. It lists the catalog with
category filter and token search, renders the form from the schema, validates
live, previews the compiled brief when valid, and calls `onLaunch` with
`{ playbookId, values, prompt, authority }`.

The current host wiring copies the compiled brief to the clipboard: the
launcher does **not** start a run or change the VM authority profile. The
`authority` value is a recommendation rendered into the prompt; set the actual
profile yourself (see [note 13](13-authority-profiles.md)).

## Troubleshooting

| Symptom | Check |
|---|---|
| Unknown playbook error | `getPlaybook` throws with the known ids; `findPlaybook` returns `null` instead |
| Launch does nothing | Validation errors block it; fields show errors after the first attempt |
| No prompt preview | Preview appears only when every field is valid |
| Clipboard empty | `navigator.clipboard` needs a secure context and permission; copy from the preview instead |
| Authority badge did not change the VM | It is advisory; the launcher never sets `WINKIT_AUTHORITY_PROFILE` |
