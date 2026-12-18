"use client";

/**
 * Dismissible "install winkit" banner.
 *
 * Android and desktop Chromium get the native `beforeinstallprompt` flow via
 * the tracker in lib/pwa; iOS Safari gets Share → Add to Home Screen
 * instructions instead (iOS has no prompt event). Dismissal is remembered in
 * localStorage, and the banner never renders when the app is already running
 * standalone. All browser access happens in effects, so SSR markup is stable.
 */

import { useEffect, useRef, useState } from "react";
import { Download, Plus, Share, X } from "lucide-react";
import {
  createInstallPromptTracker,
  detectPlatform,
  dismissInstallBanner,
  isInstallBannerDismissed,
  isStandalone,
  readStandaloneSignals,
  registerServiceWorker,
  type BeforeInstallPromptEvent,
  type InstallPromptTracker,
  type PlatformInfo,
} from "@/lib/pwa";

export interface MobileInstallBannerProps {
  /** Wait this long after eligibility before sliding in (default 1500ms). */
  delayMs?: number;
  className?: string;
}

export function MobileInstallBanner({ delayMs = 1500, className = "" }: MobileInstallBannerProps) {
  const [info, setInfo] = useState<PlatformInfo | null>(null);
  const [prompt, setPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [dismissed, setDismissed] = useState(true);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const trackerRef = useRef<InstallPromptTracker | null>(null);
  const initRef = useRef(false);

  // Platform + dismissal state, once, after hydration. Updates are applied in
  // a microtask (external browser signal read) so they never run synchronously
  // inside the effect body (react-hooks/set-state-in-effect).
  useEffect(() => {
    if (initRef.current) return;
    initRef.current = true;
    const signals = readStandaloneSignals();
    if (isStandalone(signals)) return;
    const nextInfo = detectPlatform(signals.navigator ?? null);
    const nextDismissed = isInstallBannerDismissed();
    queueMicrotask(() => {
      setInfo(nextInfo);
      setDismissed(nextDismissed);
    });
  }, []);

  // Native install prompt (Android/desktop Chromium) and appinstalled cleanup.
  useEffect(() => {
    if (isStandalone(readStandaloneSignals())) return;
    const tracker = createInstallPromptTracker();
    trackerRef.current = tracker;
    const unsubscribe = tracker.subscribe((event: BeforeInstallPromptEvent | null) => {
      setPrompt(event);
    });
    const onBeforeInstall = (event: Event) => {
      tracker.capture(event);
    };
    const onInstalled = () => {
      tracker.clear();
      setVisible(false);
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
      unsubscribe();
      trackerRef.current = null;
    };
  }, []);

  // Register the service worker once the banner is mounted. The helper is a
  // no-op outside a browser, in development, and when unsupported.
  useEffect(() => {
    void registerServiceWorker();
  }, []);

  const eligible = !!info && !dismissed && (info.iosSafari || prompt !== null);

  useEffect(() => {
    if (!eligible) {
      const reset = window.setTimeout(() => setVisible(false), 0);
      return () => window.clearTimeout(reset);
    }
    const timer = window.setTimeout(() => setVisible(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [eligible, delayMs]);

  const dismiss = () => {
    dismissInstallBanner();
    setDismissed(true);
    setVisible(false);
  };

  const install = async () => {
    const tracker = trackerRef.current;
    if (!tracker || !tracker.canPrompt() || busy) return;
    setBusy(true);
    try {
      const outcome = await tracker.prompt();
      if (outcome !== "unavailable") setVisible(false);
    } finally {
      setBusy(false);
    }
  };

  if (!visible || !info) return null;
  const ios = info.iosSafari;

  return (
    <aside
      role="dialog"
      aria-label="Install winkit"
      className={`glass rise fixed inset-x-3 bottom-3 z-50 mx-auto flex max-w-md items-start gap-3 rounded-2xl px-4 py-3 sm:bottom-5 ${className}`}
    >
      <div className="mt-0.5 flex h-8 w-8 flex-none items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-teal-200">
        {ios ? <Share size={15} /> : <Download size={15} />}
      </div>

      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium text-white/90">Install winkit</div>
        {ios ? (
          <p className="mt-0.5 text-[12px] leading-relaxed text-white/55">
            Tap <Share size={12} className="inline -mt-0.5 align-middle" aria-label="Share" /> Share, then{" "}
            <Plus size={12} className="inline -mt-0.5 align-middle" aria-label="Add" /> Add to Home Screen for the
            full-screen app.
          </p>
        ) : (
          <p className="mt-0.5 text-[12px] leading-relaxed text-white/55">
            Keep the workspace a tap away with the standalone app.
          </p>
        )}
        <div className="mt-2 flex items-center gap-2">
          {!ios && (
            <button type="button" onClick={install} disabled={busy} className="go-btn h-7 rounded-full px-3 text-[12px]">
              {busy ? "Opening…" : "Install"}
            </button>
          )}
          <button type="button" onClick={dismiss} className="neo-btn h-7 rounded-full px-3 text-[12px]">
            Not now
          </button>
        </div>
      </div>

      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss install banner"
        className="icon-btn h-7 w-7 flex-none"
      >
        <X size={14} />
      </button>
    </aside>
  );
}