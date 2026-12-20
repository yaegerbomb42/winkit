"use client";

import { PLANS, estimateContributionUsd, pricePerSeatUsd } from "@/lib/plans";

/**
 * Hosted Always-On pricing (spec §A.2). Checkout is not wired yet —
 * checkoutUrl is null until the Paddle product exists, so hosted plans
 * render "not yet available", never a fake buy button. Core stays free.
 */
export function PricingPanel() {
  return (
    <div className="space-y-2">
      <p className="text-[11.5px] leading-relaxed text-white/50">
        Winkit itself is free and open, forever. Paid tiers sell one thing we provide: a daemon that
        keeps running when your laptop closes. Your provider keys stay yours.
      </p>
      <p className="text-[11px] leading-relaxed text-white/35">
        Credits are internal accounting units (100 credits = $1 reference), not provider quota.
        No payment or Stripe charge is enabled.
      </p>
      {PLANS.map((plan) => {
        const perSeat = pricePerSeatUsd(plan);
        const contribution = estimateContributionUsd(plan);
        return (
          <div key={plan.id} className="rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-2.5">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-[12.5px] font-medium text-white/85">{plan.name}</span>
              <span className="font-mono text-[12px] tabular-nums text-white/70">
                {plan.priceUsdMo === 0 ? "$0" : `$${plan.priceUsdMo}/mo`}
                {perSeat !== null && plan.seats !== null && plan.seats > 1 ? (
                  <span className="text-white/35"> · ${perSeat.toFixed(2)}/seat</span>
                ) : null}
              </span>
            </div>
            <div className="mt-0.5 font-mono text-[10px] tabular-nums text-white/35">
              {plan.hosted
                ? `${plan.seats} seat${plan.seats === 1 ? "" : "s"} · ${plan.concurrentRuns} concurrent runs · ${plan.workspaceGb} GB workspace`
                : "your CPU · your disk"}
            </div>
            <div className="mt-0.5 font-mono text-[10px] tabular-nums text-white/45">
              {plan.includedCredits.toLocaleString()} credits included
            </div>
            <ul className="mt-1.5 space-y-0.5 text-[11.5px] text-white/55">
              {plan.features.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
            {contribution ? (
              <div className="mt-1.5 text-[10px] leading-relaxed text-white/35">
                Estimated monthly contribution: ${contribution.contribution.toFixed(2)}
                {" "}(${contribution.gross.toFixed(2)} gross − ${contribution.paymentFee.toFixed(2)} fees
                {" "}− ${contribution.infra.toFixed(2)} infra − ${contribution.support.toFixed(2)} support)
              </div>
            ) : null}
            {plan.hosted &&
              (plan.checkoutUrl ? (
                <a
                  href={plan.checkoutUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="neo-btn mt-2 inline-flex h-7 items-center rounded-lg px-2.5 text-[11.5px]"
                >
                  Subscribe
                </a>
              ) : (
                <div className="mt-2 text-[11px] text-white/35">Not yet available — invite-only pilot first.</div>
              ))}
          </div>
        );
      })}
    </div>
  );
}
