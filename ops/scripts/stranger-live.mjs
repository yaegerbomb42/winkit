#!/usr/bin/env node
// Stranger walk in a FRESH browser (new agent-browser session = no cookies,
// no localStorage, no warm cache): visit -> connect -> first task -> second.
//
//   node ops/scripts/stranger-live.mjs [--url https://winkit.live] [--submit]
//        [--task TEXT] [--timeout-ms 180000] [--out DIR] [--json] [--keep]
//
// Without --submit this is a read-only visit proof (one page load, no task).
// With --submit it types a real task into the minimal bar; that can start a
// real run (and cost a real key), so it is opt-in. Stages are graded from the
// funnel events the page actually stores, never from "it looked fine":
//   PASS  the stage was observed
//   FAIL  the stage was attempted and did not happen
//   SKIP  not attempted (and the overall verdict stays UNCERTAIN)
//
// Browser driver: agent-browser by default, or WINKIT_BROWSER_CMD. Missing
// browser -> UNCERTAIN (exit 2), never a fake pass.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { browserAvailable, browserCmd, createBrowser, freshSessionName } from "./lib/browser.mjs";

const EXIT = { PASS: 0, FAIL: 1, UNCERTAIN: 2 };

function parseArgs(argv) {
  const opts = { url: "https://winkit.live", submit: false, timeoutMs: 180000, json: false, keep: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--submit") opts.submit = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--keep") opts.keep = true;
    else if (a === "--url") opts.url = argv[++i];
    else if (a === "--task") opts.task = argv[++i];
    else if (a === "--out") opts.out = argv[++i];
    else if (a === "--session") opts.session = argv[++i];
    else if (a === "--timeout-ms") opts.timeoutMs = Number(argv[++i]);
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const task = opts.task || "Compute 37*3 and reply with exactly: PROOF 111";
const outDir = opts.out || path.join(os.tmpdir(), `winkit-stranger-${Date.now().toString(36)}`);
const checks = [];
const add = (id, verdict, detail) => {
  checks.push({ id, verdict, detail });
  return verdict;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const eventsExpr = `(() => { try { return JSON.parse(localStorage.getItem("winkit.events.v1") || "null"); } catch { return null; } })()`;
const seenStages = (log) => new Set((log?.events || []).map((e) => e.event));

async function waitForStage(browser, stage, deadline) {
  while (Date.now() < deadline) {
    const log = browser.evalJson(eventsExpr);
    if (seenStages(log).has(stage)) return true;
    await sleep(2000);
  }
  return false;
}

async function main() {
  const avail = browserAvailable();
  if (!avail.ok) {
    add("browser", "UNCERTAIN", `no browser driver (${browserCmd()}): ${avail.error || "not installed"}; set WINKIT_BROWSER_CMD`);
    return;
  }
  add("browser", "PASS", `${browserCmd()} ${avail.version || ""}`.trim());
  fs.mkdirSync(outDir, { recursive: true });
  const session = opts.session || freshSessionName("winkit-stranger");
  const browser = createBrowser({ session });
  try {
    browser.open(opts.url);
    browser.wait(800);
    const snap = browser.evalJson(`(() => {
      const visible = (e) => e.offsetParent !== null;
      const inputs = [...document.querySelectorAll('textarea,input[type=text],input:not([type]),[contenteditable="true"]')].filter(visible);
      const named = document.getElementById('prompt') || inputs.find((x) => /task|ask|prompt|message/i.test((x.placeholder || '') + (x.getAttribute('aria-label') || ''))) || inputs[0];
      if (named && !named.id) named.setAttribute('data-wk-proof', '1');
      return {
        title: document.title, url: location.href, inputs: inputs.length,
        prompt: named ? (named.id ? '#' + named.id : '[data-wk-proof="1"]') : null,
        buttons: document.querySelectorAll('button').length,
        text: (document.body.innerText || '').slice(0, 400),
      };
    })()`);
    const landingShot = path.join(outDir, "01-landing.png");
    browser.screenshot(landingShot);
    add("landing", snap.title ? "PASS" : "FAIL", `${snap.title || "(no title)"} · ${snap.inputs} inputs · ${snap.buttons} buttons · ${landingShot}`);

    const log = browser.evalJson(eventsExpr);
    const visit = seenStages(log).has("visit");
    add("visit", visit ? "PASS" : "FAIL", visit ? "visit event stored in fresh browser" : "page loaded but no visit event was stored");

    if (!opts.submit) {
      add("connect", "SKIP", "not attempted (--submit)");
      add("first_run", "SKIP", "not attempted (--submit)");
      add("second_task", "SKIP", "not attempted (--submit)");
      return;
    }
    if (!snap.prompt) {
      add("connect", "FAIL", "no task input found on the page");
      add("first_run", "SKIP", "no input");
      add("second_task", "SKIP", "no input");
      return;
    }

    const deadline = Date.now() + opts.timeoutMs;
    const submit = (text) => {
      browser.click(snap.prompt);
      browser.fill(snap.prompt, text);
      browser.press("Enter");
    };

    submit(task);
    const first = await waitForStage(browser, "first_run", deadline);
    const logAfterFirst = browser.evalJson(eventsExpr);
    const stagesAfterFirst = seenStages(logAfterFirst);
    add("connect", stagesAfterFirst.has("connect") ? "PASS" : "FAIL", stagesAfterFirst.has("connect") ? "connect event observed" : "no connect event before first run");
    if (!first) {
      const text = browser.evalJson(`(document.body.innerText||'').slice(0,300)`) || "";
      add("first_run", "FAIL", `first run not observed within ${Math.round(opts.timeoutMs / 1000)}s: ${String(text).replace(/\s+/g, " ").slice(0, 200)}`);
      add("second_task", "SKIP", "first task did not start");
      return;
    }
    add("first_run", "PASS", "first_run event observed");
    const shot = path.join(outDir, "02-first-run.png");
    browser.screenshot(shot);

    submit(task);
    const second = await waitForStage(browser, "second_task", deadline);
    add("second_task", second ? "PASS" : "FAIL", second ? "second_task event observed" : "second task did not start within the deadline");
    if (second) browser.screenshot(path.join(outDir, "03-second-task.png"));
  } finally {
    if (!opts.keep) browser.close();
  }
}

await main();

const anyFail = checks.some((c) => c.verdict === "FAIL");
const allPass = ["visit", "connect", "first_run", "second_task"].every((id) => checks.some((c) => c.id === id && c.verdict === "PASS"));
let verdict = "UNCERTAIN";
if (anyFail) verdict = "FAIL";
else if (allPass) verdict = "PASS";
const report = { kind: "winkit-stranger-live", at: new Date().toISOString(), url: opts.url, submit: opts.submit, verdict, checks, out: outDir };
if (opts.json) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`stranger live → ${opts.url} (fresh session)${opts.submit ? "" : " [visit only]"}`);
  for (const c of checks) console.log(`  ${c.verdict.padEnd(9)} ${c.id.padEnd(11)} ${c.detail}`);
  console.log(`  overall: ${verdict}${verdict === "UNCERTAIN" ? " (not all stages attempted)" : ""}`);
  console.log(`  artifacts: ${outDir}`);
}
process.exitCode = EXIT[verdict] ?? EXIT.UNCERTAIN;
