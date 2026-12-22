"use client";

/**
 * One offer, one price — same as winkit.live and README: Free local
 * forever, Pro $12/mo test price, waitlist only, nothing charged, no
 * checkout exists. Never render a second price table here; the internal
 * entitlement model (src/lib/plans.ts) is not a public price surface.
 */
export function PricingPanel() {
  return (
    <div className="space-y-2">
      <p className="text-[11.5px] leading-relaxed text-white/50">
        Winkit itself is free and open, forever. Free means unlimited local
        execution on your hardware or your own key — Winkit never charges
        for local tokens, and your provider keys stay yours.
      </p>
      <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-2.5">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-[12.5px] font-medium text-white/85">Free</span>
          <span className="font-mono text-[12px] tabular-nums text-white/70">$0 forever</span>
        </div>
        <div className="mt-0.5 text-[11.5px] leading-relaxed text-white/55">
          Unlimited local tasks, local inference, files and history on your
          machine. No account.
        </div>
      </div>
      <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-2.5">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-[12.5px] font-medium text-white/85">Pro</span>
          <span className="font-mono text-[12px] tabular-nums text-white/70">$12/mo test</span>
        </div>
        <div className="mt-0.5 text-[11.5px] leading-relaxed text-white/55">
          Waitlist only — not yet available, nothing charged, no checkout
          exists. It would sell continuity and convenience (encrypted
          cross-device history, bounded artifact backup, multiple devices,
          scheduled local tasks), never model quota.
        </div>
        <div className="mt-2 text-[11px] text-white/35">
          Join the waitlist on winkit.live — entries are stored only in
          your browser today; there is no public waitlist inbox yet.
        </div>
      </div>
    </div>
  );
}
