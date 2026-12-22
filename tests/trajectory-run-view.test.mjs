/* Fleet lane 3 trajectory/run-view polish (2026-12-22, screenshot-audited
   before-desktop/mobile/output in your_files/ui-audit/fleet-trajectory/).
   Defects measured on 2d35454c: no Plan/Work/Checkpoint/Proof phase strip in
   run view; blue legacy accent + amber routing dot / light-amber unverified
   chip (amber is wink/CTA only); traj filters 34px; checkpoint node
   indistinguishable from plan; seq gaps in the journal invisible (honesty);
   empty timeline is bare text; output checkpoint is a plain line, not a
   strip; approval cards are raw details/JSON with sub-44px buttons.
   Run: node tests/trajectory-run-view.test.mjs */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const html = read("index.html");
const css = read("assets/studio.css");
const sw = read("sw.js");

/* Phase strip markup: real phases, current derived from journal (no fake) */
assert.match(html, /id="run-phases"/, "run view has a phase strip");
for (const phase of ["Plan", "Work", "Checkpoint", "Proof"])
  assert.match(html, new RegExp(`data-phase="${phase.toLowerCase()}"[^>]*>\\s*${phase}`),
    `phase strip labels ${phase}`);
assert.match(html, /function renderRunPhases\(/, "phase state derived in one place");
assert.match(html, /renderRunPhases\(active\.run\.journal/, "run HUD refresh updates phases");
assert.match(html, /renderRunPhases\(runJournal\(run\), "proof"\)/,
  "output view marks Proof only when a run actually finished");

/* Journal honesty: seq gaps surface as UNCERTAIN, never silently bridged */
assert.match(html, /tnode gap/, "journal renders a gap node");
assert.match(html, /not recorded[^<]*UNCERTAIN|UNCERTAIN[^<]*not recorded/,
  "gap node says entries were not recorded (UNCERTAIN)");
assert.match(html, /checkpoint/.test(html) && /trajKindClass[\s\S]{0,400}return "checkpoint"/,
  "checkpoint entries get their own node class");
assert.match(html, /trajKindClass[\s\S]{0,500}return "approval"/,
  "approval entries get their own node class");
assert.match(html, /class=\\"traj-empty\\"|class="traj-empty"/,
  "empty/filtered timeline uses a real empty state, not bare text");

/* Scoped run-view CSS lives in studio.css under the fleet-trajectory banner */
const banner = css.indexOf("Fleet lane 3 trajectory");
assert.ok(banner > 0, "studio.css carries the fleet-trajectory section");
const slice = css.slice(banner);
assert.match(slice, /\.traj-filter\{[^}]*min-height:44px/, "traj filters are 44px targets");
assert.match(slice, /#run-phases/, "phase strip styled");
assert.match(slice, /\[aria-current="step"\]/, "current phase styled via aria-current");
assert.match(slice, /\.tnode\.checkpoint/, "checkpoint node styled distinctly");
assert.match(slice, /\.tnode\.gap/, "gap node styled distinctly");
assert.match(slice, /\.traj-empty/, "empty state styled");
assert.match(slice, /#output-verification\.unverified|#view-output \.tag\.unverified/,
  "unverified badge restyled in slice");
assert.ok(!slice.includes("#fdf0d5"), "no light-amber chip background in slice");
assert.ok(!/--wk-amber|#ffc43d/.test(slice), "amber stays wink/CTA only — none in run-view slice");
assert.match(slice, /\.output-checkpoint\{[^}]*border/, "checkpoint strip is a boxed strip");
assert.match(slice, /#content-a details/, "approval cards styled as cards");
assert.match(slice, /#content-a button\{[^}]*min-height:44px/, "approval buttons are 44px");
assert.match(slice, /font-variant-numeric:tabular-nums/, "telemetry stays tabular");
assert.match(slice, /prefers-reduced-motion:reduce/, "reduced motion honored in slice");
assert.match(slice, /:focus-visible\{[^}]*--wk-accent/, "run-view focus ring is violet token");

/* SW cache bumped so the polish actually reaches returning users */
assert.match(sw, /fleet-trajectory"/, "sw VERSION appends -fleet-trajectory");
assert.ok(!/[“”]/.test(sw), "sw.js has no smart quotes");

console.log("trajectory-run-view: ok");
