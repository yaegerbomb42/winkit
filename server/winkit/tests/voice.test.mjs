import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const v = await import("../src/lib/voice.ts");

/* ── support detection ── */

test("support: standard, webkit-prefixed, absent, and junk windows", () => {
  class FakeRec {}
  assert.equal(v.dictationSupported({ SpeechRecognition: FakeRec }), true);
  assert.equal(v.dictationSupported({ webkitSpeechRecognition: FakeRec }), true);
  assert.equal(v.recognitionCtor({ webkitSpeechRecognition: FakeRec }), FakeRec);
  assert.equal(v.dictationSupported({}), false);
  assert.equal(v.dictationSupported(null), false);
  assert.equal(v.dictationSupported(undefined), false);
  assert.equal(v.dictationSupported({ SpeechRecognition: "nope" }), false);

  assert.equal(v.speechSupported({ speechSynthesis: {}, SpeechSynthesisUtterance: class {} }), true);
  assert.equal(v.speechSupported({ speechSynthesis: {} }), false);
  assert.equal(v.speechSupported({ SpeechSynthesisUtterance: class {} }), false);
  assert.equal(v.speechSupported(null), false);
});

/* ── transcript merge / compose ── */

test("merge: spacing, punctuation, empty segments, existing text preserved", () => {
  assert.equal(v.mergeTranscript("", "hello world"), "hello world");
  assert.equal(v.mergeTranscript("fix the", "parser"), "fix the parser");
  assert.equal(v.mergeTranscript("fix the ", "parser"), "fix the parser");
  assert.equal(v.mergeTranscript("done", "."), "done.");
  assert.equal(v.mergeTranscript("hello", "  spaced   out  "), "hello spaced out");
  assert.equal(v.mergeTranscript("keep me", ""), "keep me");
  assert.equal(v.mergeTranscript("keep me", "   "), "keep me");
});

test("compose: base + final + interim, interim replaceable", () => {
  assert.equal(v.composeDictation("please", "fix the bug", "and add"), "please fix the bug and add");
  assert.equal(v.composeDictation("please", "fix the bug", ""), "please fix the bug");
  assert.equal(v.composeDictation("", "", "hello"), "hello");
  assert.equal(v.composeDictation("", "", ""), "");
});

test("collect: splits final vs interim from resultIndex onward", () => {
  const ev = {
    resultIndex: 1,
    results: [
      { isFinal: true, 0: { transcript: "old " } },
      { isFinal: true, 0: { transcript: "new final " } },
      { isFinal: false, 0: { transcript: "still talk" } },
    ],
  };
  assert.deepEqual(v.collectTranscript(ev), { finalText: "new final ", interimText: "still talk" });
  assert.deepEqual(v.collectTranscript({ resultIndex: 0, results: [] }), { finalText: "", interimText: "" });
});

test("errors: friendly lines, aborted is silent", () => {
  assert.equal(v.dictationErrorMessage("aborted"), null);
  assert.match(v.dictationErrorMessage("not-allowed"), /Microphone access was blocked/);
  assert.match(v.dictationErrorMessage("no-speech"), /No speech heard/);
  assert.match(v.dictationErrorMessage("network"), /network/);
  assert.match(v.dictationErrorMessage("audio-capture"), /No microphone/);
  assert.match(v.dictationErrorMessage(undefined), /stopped unexpectedly/);
});

/* ── spoken summary text ── */

test("sanitize: strips code, markdown, links, urls; keeps prose", () => {
  const md = [
    "## Done",
    "Fixed the **parser** and added `mergeTranscript`.",
    "```ts",
    "const x = secretCode();",
    "```",
    "- tests pass",
    "See [the report](https://example.com/r) or https://example.com/raw for details.",
  ].join("\n");
  const out = v.sanitizeForSpeech(md);
  assert.match(out, /Done Fixed the parser and added/);
  assert.match(out, /tests pass/);
  assert.match(out, /See the report or for details\./);
  assert.doesNotMatch(out, /secretCode|mergeTranscript|example\.com|#|\*|`/);
});

test("sanitize: truncates at a sentence boundary within the cap", () => {
  const long = "First sentence is here. " + "word ".repeat(200);
  const out = v.sanitizeForSpeech(long, 120);
  assert.ok(out.length <= 120, out.length);
  assert.ok(!out.endsWith("wor"), out);
  assert.equal(v.sanitizeForSpeech("short"), "short");
  assert.equal(v.sanitizeForSpeech("```only code```"), "");
});

test("summary: last assistant reply of the latest turn wins", () => {
  const entries = [
    { kind: "user", text: "first task" },
    { kind: "assistant", text: "old reply" },
    { kind: "user", text: "second task" },
    { kind: "bash", text: "npm test" },
    { kind: "assistant", text: "All **green** now." },
    { kind: "status", text: "exit code 0" },
  ];
  assert.equal(v.spokenSummary(entries), "All green now.");
});

test("summary: error fallback, and null when nothing to say", () => {
  assert.match(
    v.spokenSummary([{ kind: "user", text: "go" }, { kind: "error", text: "daemon unreachable" }]),
    /hit an error\. daemon unreachable/,
  );
  assert.equal(v.spokenSummary([]), null);
  assert.equal(v.spokenSummary([{ kind: "user", text: "go" }, { kind: "bash", text: "ls" }]), null);
  assert.equal(v.spokenSummary([{ kind: "assistant", text: "```code only```" }]), null);
});

/* ── preference + speak/cancel ── */

test("pref: round-trips through storage, defaults off, survives junk storage", () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, val) => store.set(k, val) };
  assert.equal(v.loadSpokenSummaryPref(storage), false);
  v.saveSpokenSummaryPref(storage, true);
  assert.equal(v.loadSpokenSummaryPref(storage), true);
  v.saveSpokenSummaryPref(storage, false);
  assert.equal(v.loadSpokenSummaryPref(storage), false);
  assert.equal(v.loadSpokenSummaryPref(null), false);
  const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
  assert.equal(v.loadSpokenSummaryPref(broken), false);
  v.saveSpokenSummaryPref(broken, true); // must not throw
});

test("speak: cancels in-flight first, sets rate, reports unsupported", () => {
  const calls = [];
  class Utt { constructor(text) { this.text = text; } }
  const win = {
    SpeechSynthesisUtterance: Utt,
    speechSynthesis: { cancel: () => calls.push("cancel"), speak: (u) => calls.push(u) },
  };
  assert.equal(v.speakText(win, "hello"), true);
  assert.equal(calls[0], "cancel");
  assert.equal(calls[1].text, "hello");
  assert.equal(calls[1].rate, 1.02);
  assert.equal(v.speakText(win, "   "), false);
  assert.equal(v.speakText({}, "hello"), false);
  v.cancelSpeech(win);
  assert.equal(calls.at(-1), "cancel");
  v.cancelSpeech(null); // must not throw
});

/* ── wiring ── */

test("wiring: composer mic + toggle, workspace completion watcher, listen button", () => {
  const bar = readFileSync(new URL("../src/components/InputBar.tsx", import.meta.url), "utf8");
  assert.match(bar, /aria-label=\{listening \? "Stop dictation" : "Dictate prompt"\}/);
  assert.match(bar, /aria-label="Spoken run summary"/);
  assert.match(bar, /aria-pressed=\{listening\}/);
  assert.match(bar, /aria-pressed=\{spokenOn\}/);
  assert.match(bar, /recognition\.current\?\.abort\(\)/); // unmount cleanup
  const ws = readFileSync(new URL("../src/components/Workspace.tsx", import.meta.url), "utf8");
  assert.match(ws, /spokenSummary\(entriesRef\.current\)/);
  assert.match(ws, /loadSpokenSummaryPref/);
  const log = readFileSync(new URL("../src/components/ActivityLog.tsx", import.meta.url), "utf8");
  assert.match(log, /Listen to this reply/);
});
