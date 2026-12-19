/**
 * Voice in/out via the Web Speech API: dictation into the composer and an
 * optional spoken run summary. Pure helpers live here (unit-tested in
 * tests/voice.test.mjs); components own the recognition/synthesis objects.
 * Support is uneven (recognition is Chromium/Safari, synthesis is broader),
 * so every affordance is feature-detected and hidden when unavailable —
 * a dead button is worse than no button.
 */

export const SPOKEN_SUMMARY_KEY = "winkit.voice.spokenSummary.v1";

/** Default cap for a spoken summary: roughly 30–40 seconds of speech. */
export const SPOKEN_SUMMARY_MAX_CHARS = 480;

type WindowLike = {
  SpeechRecognition?: unknown;
  webkitSpeechRecognition?: unknown;
  speechSynthesis?: unknown;
  SpeechSynthesisUtterance?: unknown;
} | null | undefined;

/** The SpeechRecognition constructor (standard or webkit-prefixed), or null. */
export function recognitionCtor(win: WindowLike): (new () => SpeechRecognitionLike) | null {
  if (!win) return null;
  const ctor = win.SpeechRecognition ?? win.webkitSpeechRecognition;
  return typeof ctor === "function" ? (ctor as new () => SpeechRecognitionLike) : null;
}

export function dictationSupported(win: WindowLike): boolean {
  return recognitionCtor(win) !== null;
}

export function speechSupported(win: WindowLike): boolean {
  return !!win && typeof win.speechSynthesis === "object" && win.speechSynthesis !== null
    && typeof win.SpeechSynthesisUtterance === "function";
}

/** Minimal structural shape of a SpeechRecognition instance we drive. */
export type SpeechRecognitionLike = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((ev: SpeechResultEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

export type SpeechResultEventLike = {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
};

/** Split a recognition result event into newly-final text and live interim text. */
export function collectTranscript(ev: SpeechResultEventLike): { finalText: string; interimText: string } {
  let finalText = "";
  let interimText = "";
  for (let i = ev.resultIndex; i < ev.results.length; i++) {
    const r = ev.results[i];
    const t = r?.[0]?.transcript ?? "";
    if (r?.isFinal) finalText += t;
    else interimText += t;
  }
  return { finalText, interimText };
}

const needsSpace = (before: string, after: string) =>
  before.length > 0 && after.length > 0 && !/\s$/.test(before) && !/^[\s.,!?;:'")\]]/.test(after);

/** Append a dictated segment to existing text with sensible spacing. */
export function mergeTranscript(existing: string, segment: string): string {
  const seg = segment.replace(/\s+/g, " ").trim();
  if (!seg) return existing;
  if (!existing) return seg;
  return existing + (needsSpace(existing, seg) ? " " : "") + seg;
}

/**
 * Composer text while dictating: the text captured when dictation started,
 * plus everything finalized since, plus the live interim guess. Interim is
 * shown (so the user sees words land) but replaced on each result event, so
 * it must never be baked into the base.
 */
export function composeDictation(base: string, finalText: string, interimText: string): string {
  return mergeTranscript(mergeTranscript(base, finalText), interimText);
}

/** Human line for a recognition error code; null for benign aborts we caused. */
export function dictationErrorMessage(code: string | undefined): string | null {
  switch (code) {
    case "aborted":
      return null; // user (or unmount) stopped it — not an error worth showing
    case "not-allowed":
    case "service-not-allowed":
      return "Microphone access was blocked — allow it in the browser to dictate.";
    case "no-speech":
      return "No speech heard — try again, closer to the microphone.";
    case "audio-capture":
      return "No microphone found for dictation.";
    case "network":
      return "Dictation needs a network connection in this browser.";
    case "language-not-supported":
      return "Dictation isn't available for this language in this browser.";
    default:
      return "Dictation stopped unexpectedly — try again.";
  }
}

/**
 * Strip markdown/code so synthesis reads prose, not punctuation: fenced and
 * inline code drop out entirely (reading code aloud is noise), links keep
 * their label, headings/emphasis/list markers flatten, URLs drop.
 */
export function sanitizeForSpeech(text: string, maxChars = SPOKEN_SUMMARY_MAX_CHARS): string {
  let s = text
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "")
    .replace(/(\*\*|__|\*|_|~~)/g, "")
    .replace(/\|/g, ", ")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length > maxChars) {
    const cut = s.slice(0, maxChars);
    // Prefer ending at a sentence boundary, then a word boundary.
    const sentence = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
    s = (sentence > maxChars * 0.5 ? cut.slice(0, sentence + 1) : cut.replace(/\s+\S*$/, "")).trim();
  }
  return s;
}

export type SpokenEntry = { kind: string; text: string };

/**
 * The text to speak when a run finishes: the last assistant reply of the
 * latest turn (entries after the last user prompt), or the run's error if it
 * failed without a reply. Null when there's nothing worth saying.
 */
export function spokenSummary(entries: SpokenEntry[], maxChars = SPOKEN_SUMMARY_MAX_CHARS): string | null {
  let start = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].kind === "user") { start = i + 1; break; }
  }
  const turn = entries.slice(start);
  const reply = [...turn].reverse().find((e) => e.kind === "assistant" && e.text.trim());
  if (reply) return sanitizeForSpeech(reply.text, maxChars) || null;
  const err = [...turn].reverse().find((e) => e.kind === "error" && e.text.trim());
  if (err) return sanitizeForSpeech(`The run hit an error. ${err.text}`, maxChars) || null;
  return null;
}

/* ── spoken-summary preference (localStorage, like other UI prefs) ── */

type StorageLike = { getItem: (k: string) => string | null; setItem: (k: string, v: string) => void } | null | undefined;

export function loadSpokenSummaryPref(storage: StorageLike): boolean {
  try {
    return storage?.getItem(SPOKEN_SUMMARY_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveSpokenSummaryPref(storage: StorageLike, on: boolean): void {
  try {
    storage?.setItem(SPOKEN_SUMMARY_KEY, on ? "1" : "0");
  } catch {}
}

/**
 * Speak text with default voice/rate, cancelling anything in flight first so
 * summaries never queue up behind each other. Returns false when synthesis
 * is unavailable or there's nothing to say.
 */
export function speakText(win: WindowLike, text: string, onEnd?: () => void): boolean {
  if (!speechSupported(win) || !text.trim()) return false;
  const synth = (win as { speechSynthesis: SpeechSynthesis }).speechSynthesis;
  const Utterance = (win as { SpeechSynthesisUtterance: typeof SpeechSynthesisUtterance }).SpeechSynthesisUtterance;
  try {
    synth.cancel();
    const u = new Utterance(text);
    u.rate = 1.02;
    if (onEnd) { u.onend = onEnd; u.onerror = onEnd; }
    synth.speak(u);
    return true;
  } catch {
    return false;
  }
}

export function cancelSpeech(win: WindowLike): void {
  try {
    (win as { speechSynthesis?: SpeechSynthesis } | null | undefined)?.speechSynthesis?.cancel();
  } catch {}
}
