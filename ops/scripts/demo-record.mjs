#!/usr/bin/env node
// Demo recorder: a repeatable storyboard for the winkit.live minimal-bar flow.
//
//   node ops/scripts/demo-record.mjs --video demo.webm [--url ...] [--submit]
//   node ops/scripts/demo-record.mjs --shots DIR     [--url ...] [--submit]
//   node ops/scripts/demo-record.mjs                 # print the storyboard only
//
// --submit is opt-in: without it the demo types a task but never presses
// Enter, so it cannot start a real run or spend a key. Missing browser or
// recorder -> UNCERTAIN (exit 2), never a silent no-op video.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { browserAvailable, browserCmd, createBrowser, freshSessionName } from "./lib/browser.mjs";

const EXIT = { PASS: 0, FAIL: 1, UNCERTAIN: 2 };

function parseArgs(argv) {
  const opts = { url: "https://winkit.live", submit: false, task: "Summarize this repo and list its test commands" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--submit") opts.submit = true;
    else if (a === "--url") opts.url = argv[++i];
    else if (a === "--task") opts.task = argv[++i];
    else if (a === "--video") opts.video = argv[++i];
    else if (a === "--shots") opts.shots = argv[++i];
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function storyboard(submit) {
  return [
    { id: "landing", hold: 2500, note: "winkit.live: one input bar, nothing else required" },
    { id: "type", hold: 2000, note: "type a task into the minimal bar", action: "type" },
    { id: "submit", hold: 6000, note: submit ? "press Enter and let the run start" : "(demo does not submit; pass --submit to start a real run)", action: "submit", optional: true },
    { id: "trajectory", hold: 6000, note: "watch trajectory / VM screen / telemetry toggles" },
    { id: "output", hold: 4000, note: "read the output and files" },
    { id: "second", hold: 4000, note: submit ? "start a second task from the same bar" : "(second task needs --submit)", action: "second", optional: true },
  ];
}

function printPlan(beats) {
  console.log(`demo storyboard → ${opts.url}${opts.submit ? " (with submit)" : " (no submit)"}`);
  for (const b of beats) console.log(`  ${b.id.padEnd(12)} ${String(b.hold / 1000).padStart(2)}s  ${b.note}`);
  console.log("\nnothing recorded. pass --video FILE or --shots DIR.");
}

const beats = storyboard(opts.submit);
if (!opts.video && !opts.shots) {
  printPlan(beats);
  process.exitCode = EXIT.UNCERTAIN;
  process.exit();
}

const avail = browserAvailable();
if (!avail.ok) {
  console.error(`no browser driver (${browserCmd()}): ${avail.error || "not installed"}; set WINKIT_BROWSER_CMD`);
  process.exit(EXIT.UNCERTAIN);
}

const session = freshSessionName("winkit-demo");
const browser = createBrowser({ session });
const video = opts.video ? path.resolve(opts.video) : null;
const shots = opts.shots ? path.resolve(opts.shots) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
if (video) fs.mkdirSync(path.dirname(video), { recursive: true });

let recording = false;
try {
  if (video) {
    const r = browser.run(["record", "start", video, opts.url], { timeout: 90000 });
    if (!r.ok) throw new Error(`record start failed: ${r.stderr || r.stdout || r.error}`);
    recording = true;
    await sleep(1500);
  } else {
    browser.open(opts.url);
    browser.wait(800);
  }

  const promptSel = browser.evalJson(`(() => {
    const visible = (e) => e.offsetParent !== null;
    const inputs = [...document.querySelectorAll('textarea,input[type=text],input:not([type]),[contenteditable="true"]')].filter(visible);
    const named = document.getElementById('prompt') || inputs.find((x) => /task|ask|prompt|message/i.test((x.placeholder || '') + (x.getAttribute('aria-label') || ''))) || inputs[0];
    if (!named) return null;
    if (!named.id) named.setAttribute('data-wk-demo', '1');
    return named.id ? '#' + named.id : '[data-wk-demo="1"]';
  })()`);

  for (const beat of beats) {
    if (beat.action === "type" && promptSel) browser.fill(promptSel, opts.task);
    if (beat.action === "submit" && opts.submit && promptSel) browser.press("Enter");
    if (beat.action === "second" && opts.submit && promptSel) {
      browser.fill(promptSel, "Now do it again, but shorter.");
      browser.press("Enter");
    }
    if (shots) {
      const file = path.join(shots, `${String(beats.indexOf(beat) + 1).padStart(2, "0")}-${beat.id}.png`);
      browser.screenshot(file);
      console.log(`shot ${file}`);
    }
    await sleep(beat.hold);
  }
  console.log(video ? `recorded ${video}` : `captured ${beats.length} screenshots in ${shots}`);
  process.exitCode = EXIT.PASS;
} catch (e) {
  console.error(`demo failed: ${e.message}`);
  process.exitCode = EXIT.FAIL;
} finally {
  if (recording) {
    const r = browser.run(["record", "stop"], { timeout: 60000 });
    if (!r.ok) console.error(`record stop failed: ${r.stderr || r.stdout}`);
  }
  browser.close();
}
