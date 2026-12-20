"use client";

/**
 * Opt-in live review (product sprint): "help improve Winkit" consent toggle
 * gates everything. Off (default): nothing is collected, no session insights,
 * no feedback text leaves the browser. On: rating/category always, free text
 * only because consent is explicit, and session insights are the allowlisted
 * funnel events (no task text/keys/PII). After a second task, an interview
 * prompt invites a short conversation instead of a generic survey.
 */
import { useState } from "react";
import { daemonBase, daemonHeaders, type Link } from "@/lib/daemon";
import type { Settings } from "@/lib/settings";
import { metricsAnonId, secondTaskDone } from "@/lib/metricsClient";

const CONSENT_KEY = "winkit-help-improve-consent";
const CATEGORIES = ["pairing", "first-run", "run-quality", "speed", "other"] as const;

export function feedbackConsent(): boolean {
  try {
    return localStorage.getItem(CONSENT_KEY) === "1";
  } catch {
    return false;
  }
}

export function FeedbackPanel({ s, link }: { s: Settings; link: Link }) {
  const [consent, setConsent] = useState<boolean>(() => feedbackConsent());
  const [rating, setRating] = useState(0);
  const [category, setCategory] = useState<string>("other");
  const [text, setText] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const interview = consent && secondTaskDone();

  const toggle = (next: boolean) => {
    setConsent(next);
    try {
      localStorage.setItem(CONSENT_KEY, next ? "1" : "0");
    } catch (e) {
      console.warn("winkit: consent not persisted (storage unavailable)", e);
    }
    setStatus(next ? "Thanks — insights on. You can turn this off anytime." : "Off. Nothing is collected.");
  };

  const submit = () => {
    if (!consent || rating < 1 || link !== "online") return;
    fetch(`${daemonBase(s)}/feedback`, {
      method: "POST",
      headers: daemonHeaders(s),
      credentials: "include",
      body: JSON.stringify({ rating, category, consent: true, text: text.trim() || undefined, anonId: metricsAnonId() }),
    })
      .then(async (r) => {
        if (!r.ok) throw new Error(`feedback failed (${r.status})`);
        setStatus("Feedback saved on your daemon. Thank you.");
        setText("");
        setRating(0);
      })
      .catch((e) => setStatus(e instanceof Error ? e.message : "feedback failed"));
  };

  return (
    <div className="space-y-3 px-4 py-3 text-[12px] text-white/70">
      <label className="flex items-start gap-2.5">
        <input type="checkbox" checked={consent} onChange={(e) => toggle(e.target.checked)} className="mt-0.5" />
        <span>
          <span className="text-white/90">Help improve Winkit</span>
          <span className="block text-white/45">
            Opt-in only. With this on, Winkit records anonymous funnel steps (visit → second task) and feedback you send here. Never task text,
            keys, or personal data. Session insights exist only while this is on.
          </span>
        </span>
      </label>
      {interview && (
        <p className="rounded-xl border border-teal-300/20 bg-teal-300/[0.05] px-3 py-2 text-teal-100/80">
          You have run a second task — exactly who we need to learn from. Would you do a 15-minute interview about what Winkit should do
          next? Leave a note below saying interview and how to reach you, only if you are comfortable.
        </p>
      )}
      {consent && (
        <div className="space-y-2">
          <div className="flex items-center gap-1.5" role="radiogroup" aria-label="Rating">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                role="radio"
                aria-checked={rating === n}
                onClick={() => setRating(n)}
                className={`neo-btn h-7 w-7 rounded-lg text-[11px] ${rating >= n ? "text-teal-200" : "text-white/40"}`}
              >
                {n}
              </button>
            ))}
            <select value={category} onChange={(e) => setCategory(e.target.value)} className="field ml-2 h-7 rounded-lg px-2 text-[11px]" aria-label="Category">
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={3}
            maxLength={2000}
            placeholder="What worked, what did not? (stored on your daemon, only because you opted in)"
            className="field w-full resize-none rounded-xl px-3 py-2 text-[12px]"
          />
          <button onClick={submit} disabled={rating < 1 || link !== "online"} className="neo-btn h-8 rounded-xl px-4 text-[12px] disabled:opacity-40">
            {link === "online" ? "Send feedback" : "Connect daemon to send"}
          </button>
        </div>
      )}
      {status && <p className="text-white/45" role="status">{status}</p>}
    </div>
  );
}
