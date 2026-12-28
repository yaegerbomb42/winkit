"use client";

import { useEffect, useRef, useState } from "react";
import { AUTONOMY, about, autonomyOf, count, money, whoPays, type Autonomy, type Custom, type Offer, type Quotes, type Settlement } from "@/lib/market";
import { timeLabel } from "@/lib/runLimits";
import { clock } from "@/lib/runTrace";

/** What this task costs, before anything runs. One row per option; the chosen one shows its limits. */
export function QuoteCards({ quotes, onStart, onCancel }: { quotes: Quotes; onStart: (o: Offer, c: Custom) => Promise<string | null>; onCancel: () => void }) {
  const [picked, setPicked] = useState(quotes.recommended ?? quotes.offers[0]?.id ?? "");
  const [all, setAll] = useState(false);
  const [edit, setEdit] = useState(false);
  const [custom, setCustom] = useState<Custom>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  const start = useRef<HTMLButtonElement>(null);
  const o = quotes.offers.find((x) => x.id === picked);
  useEffect(() => { start.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => { const t = setTimeout(() => setExpired(true), Math.max(0, Date.parse(quotes.expiresAt) - Date.now())); return () => clearTimeout(t); }, [quotes.expiresAt]);

  // The best few of your own models, then what Winkit sells.
  const own = quotes.offers.filter((x) => x.mode !== "hosted"), sold = quotes.offers.filter((x) => x.mode === "hosted");
  const firstLocal = own.find((x) => x.mode === "local");
  const top = own.slice(0, 2).concat(firstLocal && !own.slice(0, 2).includes(firstLocal) ? [firstLocal] : []);
  const shown = [...(all ? own : top), ...sold];
  const more = own.length - top.length;
  const now = o && { capUsd: custom.capUsd ?? o.capUsd, minutes: custom.minutes ?? o.minutes, autonomy: custom.autonomy ?? o.autonomy, onTimeout: custom.onTimeout ?? o.onTimeout };
  const go = async () => {
    if (!o || busy) return;
    setBusy(true); setError("");
    const err = await onStart(o, custom);
    if (err) { setError(err); setBusy(false); }
  };

  return (
    <section className="wk-quotes" aria-label="Choose how to run this">
      <div role="radiogroup" aria-label="Options">
        {shown.map((x) => (
          <button key={x.id} type="button" role="radio" aria-checked={x.id === picked} disabled={!x.available && x.mode !== "hosted"} onClick={() => { setPicked(x.id); setCustom({}); setEdit(false); setError(""); }}>
            <i aria-hidden="true" />
            <span><b>{x.title}</b> <span className="wk-model">{x.model}</span><small>{whoPays(x)}</small></span>
            <span className="wk-price"><b>{money(x.priceUsd)}</b><small>{about(x.etaSeconds)}</small></span>
          </button>
        ))}
        {more > 0 && !all && <button type="button" className="wk-text-btn" onClick={() => setAll(true)}>{more} more saved {more === 1 ? "model" : "models"}</button>}
      </div>
      {o && now && (
        <div className="wk-terms">
          <dl>
            <div><dt>Stops at</dt><dd>{o.free ? "$0" : money(now.capUsd)} or {timeLabel(now.minutes)}</dd></div>
            <div><dt>At the limit</dt><dd>{now.onTimeout === "best" ? "Returns its best saved version" : "Pauses and asks you"}</dd></div>
            <div><dt>Control</dt><dd>{autonomyOf(now.autonomy).label}. {autonomyOf(now.autonomy).hint}</dd></div>
            <div><dt>Proof</dt><dd>{o.proof}</dd></div>
            <div><dt>Likely to pass</dt><dd>{o.confidence}% <span>{o.confidenceLabel}</span></dd></div>
            <div><dt>Work</dt><dd>~{count(o.tokens)} tokens <span>{o.basis}{o.priceSource && `, ${o.priceSource.source} ${o.priceSource.asOf}`}</span></dd></div>
            <div><dt>If it fails</dt><dd>{o.escalation}</dd></div>
          </dl>
          {edit && (
            <div className="wk-custom">
              {!o.free && <label>Most to spend<input type="number" inputMode="decimal" min={0.01} max={o.mode === "hosted" ? o.priceUsd : 100} step={0.25} value={now.capUsd} onChange={(e) => setCustom((c) => ({ ...c, capUsd: Number(e.target.value) }))} /></label>}
              <label>Most minutes<input type="number" inputMode="numeric" min={1} max={720} value={now.minutes} onChange={(e) => setCustom((c) => ({ ...c, minutes: Number(e.target.value) }))} /></label>
              <label>Control<select value={now.autonomy} onChange={(e) => setCustom((c) => ({ ...c, autonomy: e.target.value as Autonomy }))}>{AUTONOMY.filter((a) => a.id !== "full" || quotes.autopilot).map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select></label>
              <label>At the limit<select value={now.onTimeout} onChange={(e) => setCustom((c) => ({ ...c, onTimeout: e.target.value as "best" | "pause" }))}><option value="best">Return the best version</option><option value="pause">Pause and ask</option></select></label>
            </div>
          )}
          <p className="wk-hint">{o.rule}</p>
          {o.mode === "hosted" && <p className="wk-hint">Your credit: {money(quotes.account.balanceUsd)}{quotes.account.heldUsd > 0 && `, ${money(quotes.account.heldUsd)} held`}. <button type="button" className="wk-text-btn" disabled={!quotes.checkout.open} title={quotes.checkout.label}>Add credit: {quotes.checkout.label.toLowerCase()}</button></p>}
        </div>
      )}
      {error && <p className="wk-err" role="alert">{error}</p>}
      <div className="wk-actions">
        <button ref={start} type="button" className="wk-btn primary" disabled={!o?.available || busy || expired} onClick={() => void go()}>{busy ? "Starting" : !o?.available ? o?.reason ?? "Not available" : `Start${o.priceUsd ? " for " + money(o.priceUsd) : ""}`}</button>
        {o && <button type="button" className="wk-btn" aria-expanded={edit} onClick={() => setEdit((v) => !v)}>Customize</button>}
        <button type="button" className="wk-text-btn" onClick={onCancel}>{expired ? "This quote expired. Edit and ask again" : "Edit task"}</button>
      </div>
    </section>
  );
}

const cost = (n: number | null) => (n === null ? "Not known" : money(n));
/** How the run ended against what was promised, and where the money went. */
export function Receipt({ s, latest, onStronger, onFork }: { s: Settlement; latest: boolean; onStronger?: () => void; onFork?: () => void }) {
  const [open, setOpen] = useState(false);
  if (!latest && !open) return <button type="button" className="wk-receipt-line" data-s={s.outcome} aria-expanded={false} onClick={() => setOpen(true)}><b>{s.outcomeLabel}</b> {s.mode === "hosted" ? money(s.chargedUsd) : cost(s.actual.costUsd)}{s.actual.seconds !== null && `, ${clock(s.actual.seconds * 1000)}`}</button>;
  return (
    <section className="wk-receipt" data-s={s.outcome} aria-label="Receipt">
      <h3>{s.outcomeLabel}</h3>
      {s.reason && <p>{s.reason}</p>}
      <table>
        <thead>
          <tr>
            <th scope="col"><span className="wk-sr">Item</span></th>
            <th scope="col">Predicted</th>
            <th scope="col">Actual</th>
          </tr>
        </thead>
        <tbody>
          <tr><th scope="row">{s.mode === "hosted" ? "Cost" : "Model cost"}</th><td>{cost(s.predicted.costUsd)}</td><td>{s.mode === "hosted" ? money(s.chargedUsd) : cost(s.actual.costUsd)}</td></tr>
          <tr><th scope="row">Time</th><td>{s.predicted.seconds === null ? "Not known" : about(s.predicted.seconds)}</td><td>{s.actual.seconds === null ? "Not known" : clock(s.actual.seconds * 1000)}</td></tr>
          <tr><th scope="row">Tokens</th><td>{s.predicted.tokens === null ? "Not known" : "~" + count(s.predicted.tokens)}</td><td>{s.actual.tokens === null ? "Not known" : count(s.actual.tokens)}</td></tr>
        </tbody>
      </table>
      <p className="wk-hint">{s.mode === "hosted" ? `Paid ${money(s.chargedUsd)}, ${money(s.returnedUsd)} back to your credit. ${s.rule}` : `Winkit fee $0. ${s.predicted.basis ?? ""}`}</p>
      {(onStronger || onFork) && <div className="wk-actions">
        {onStronger && <button type="button" className="wk-btn" onClick={onStronger}>Retry higher</button>}
        {onFork && <button type="button" className="wk-text-btn" onClick={onFork}>Start a copy</button>}
      </div>}
    </section>
  );
}
