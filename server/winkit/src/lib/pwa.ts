/**
 * PWA plumbing for the winkit web app: platform/browser detection, standalone
 * detection, the `beforeinstallprompt` bridge, install-banner dismissal
 * storage, and service-worker registration.
 *
 * Everything here is SSR-safe: no `window`, `navigator` or `localStorage`
 * access happens at module load, only inside functions, and each access is
 * guarded. The module can therefore be imported by the Next.js server, by
 * Node tests, and by the browser alike.
 */

export type Platform = "ios" | "android" | "desktop" | "unknown";

export type BrowserKind = "safari" | "chrome" | "edge" | "firefox" | "samsung-internet" | "other";

/** The subset of Navigator this module needs (easy to fake in tests). */
export interface NavigatorLike {
  userAgent: string;
  platform?: string;
  maxTouchPoints?: number;
}

/** iOS Safari exposes a non-standard `standalone` flag on navigator. */
export interface StandaloneNavigatorLike extends NavigatorLike {
  standalone?: boolean;
}

export interface PlatformInfo {
  platform: Platform;
  browser: BrowserKind;
  /** iPadOS 13+ masquerades as desktop macOS Safari; touch points give it away. */
  ipadOs: boolean;
  /** iOS Safari: install is Share → Add to Home Screen, there is no prompt event. */
  iosSafari: boolean;
  /** Chromium on Android: `beforeinstallprompt` can fire. */
  androidChromium: boolean;
  /** Chromium on desktop: `beforeinstallprompt` can fire. */
  desktopChromium: boolean;
  /** Touch-capable device (coarse pointer). */
  touch: boolean;
}

const isChromium = (browser: BrowserKind): boolean =>
  browser === "chrome" || browser === "edge" || browser === "samsung-internet";

/**
 * Classify a user agent. Pure: pass a NavigatorLike (real or fake) and get
 * back the platform, the browser family, and which install flow applies.
 */
export function detectPlatform(nav: NavigatorLike | null | undefined): PlatformInfo {
  const userAgent = nav?.userAgent ?? "";
  const maxTouchPoints = nav?.maxTouchPoints ?? 0;
  const touch = maxTouchPoints > 0 || /Mobile|Tablet/.test(userAgent);

  const iphoneOrIpad = /iPhone|iPad|iPod/.test(userAgent);
  const ipadOs = !iphoneOrIpad && /Macintosh/.test(userAgent) && maxTouchPoints > 1;
  const ios = iphoneOrIpad || ipadOs;
  const android = /Android/.test(userAgent);
  const platform: Platform = ios ? "ios" : android ? "android" : userAgent ? "desktop" : "unknown";

  let browser: BrowserKind = "other";
  if (/EdgiOS|EdgA|Edg\//.test(userAgent)) browser = "edge";
  else if (/SamsungBrowser/.test(userAgent)) browser = "samsung-internet";
  else if (/FxiOS|Firefox/.test(userAgent)) browser = "firefox";
  else if (/CriOS|Chrome\/|Chromium/.test(userAgent)) browser = "chrome";
  else if (/Safari\//.test(userAgent) && !android) browser = "safari";

  return {
    platform,
    browser,
    ipadOs,
    iosSafari: platform === "ios" && browser === "safari",
    androidChromium: platform === "android" && isChromium(browser),
    desktopChromium: platform === "desktop" && isChromium(browser),
    touch,
  };
}

export interface StandaloneSignals {
  navigator?: NavigatorLike | null;
  /** Result of matchMedia("(display-mode: standalone)").matches, when known. */
  displayModeStandalone?: boolean;
}

/** Already installed / launched from the home screen? */
export function isStandalone(signals: StandaloneSignals = {}): boolean {
  const nav = signals.navigator as StandaloneNavigatorLike | null | undefined;
  if (nav?.standalone === true) return true;
  return signals.displayModeStandalone === true;
}

/** Reads the live browser signals; returns empty signals during SSR. */
export function readStandaloneSignals(): StandaloneSignals {
  if (typeof window === "undefined") return {};
  const nav = typeof navigator === "undefined" ? null : navigator;
  const displayModeStandalone =
    typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches;
  return { navigator: nav, displayModeStandalone };
}

/** Chromium's non-standard install prompt event (not in lib.dom). */
export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: readonly string[];
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
  prompt(): Promise<void>;
}

export type InstallOutcome = "accepted" | "dismissed" | "unavailable";

/** Narrow an arbitrary event to a usable install prompt. */
export function isBeforeInstallPromptEvent(value: unknown): value is BeforeInstallPromptEvent {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<BeforeInstallPromptEvent>;
  const choice = candidate.userChoice as Promise<unknown> | undefined;
  return (
    typeof candidate.prompt === "function" &&
    typeof candidate.preventDefault === "function" &&
    typeof choice === "object" &&
    choice !== null &&
    typeof choice.then === "function"
  );
}

export interface InstallPromptTracker {
  /** Feed a window `beforeinstallprompt` event in; true when it was captured. */
  capture(event: unknown): boolean;
  /** The captured event, when one is pending. */
  current(): BeforeInstallPromptEvent | null;
  /** Whether the native prompt can be shown right now. */
  canPrompt(): boolean;
  /** Show the native prompt and resolve with the user's choice. */
  prompt(): Promise<InstallOutcome>;
  /** Notified whenever availability changes; returns an unsubscribe function. */
  subscribe(listener: (event: BeforeInstallPromptEvent | null) => void): () => void;
  /** Drop the captured event (e.g. after `appinstalled`). */
  clear(): void;
}

/**
 * Small state machine around `beforeinstallprompt`: the event can only be
 * used once, so it is consumed before the prompt is shown. Kept free of DOM
 * access other than the event itself, which makes it fully testable.
 */
export function createInstallPromptTracker(): InstallPromptTracker {
  let deferred: BeforeInstallPromptEvent | null = null;
  const listeners = new Set<(event: BeforeInstallPromptEvent | null) => void>();
  const emit = (): void => {
    for (const listener of listeners) listener(deferred);
  };

  return {
    capture(event) {
      if (!isBeforeInstallPromptEvent(event) || deferred) return false;
      event.preventDefault();
      deferred = event;
      emit();
      return true;
    },
    current: () => deferred,
    canPrompt: () => deferred !== null,
    async prompt() {
      const event = deferred;
      if (!event) return "unavailable";
      deferred = null;
      emit();
      await event.prompt();
      const choice = await event.userChoice;
      return choice.outcome;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    clear() {
      if (!deferred) return;
      deferred = null;
      emit();
    },
  };
}

export const INSTALL_BANNER_KEY = "winkit.install-banner.dismissed";

/** The subset of Storage used for dismissal (easy to fake in tests). */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** localStorage when available (browser, not blocked); null otherwise. */
export function defaultStorage(): StorageLike | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function isInstallBannerDismissed(storage: StorageLike | null = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(INSTALL_BANNER_KEY) === "1";
  } catch {
    return false;
  }
}

export function dismissInstallBanner(storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(INSTALL_BANNER_KEY, "1");
  } catch {
    // Private mode or a full quota: the banner simply reappears next visit.
  }
}

export function resetInstallBannerDismissal(storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(INSTALL_BANNER_KEY);
  } catch {
    // Nothing to do; dismissal is a convenience, not state we depend on.
  }
}

export interface RegisterServiceWorkerOptions {
  /** Worker script URL. Defaults to "/sw.js". */
  url?: string;
  /** Registration scope. Defaults to "/". */
  scope?: string;
  /** Called when a new worker is waiting while an old one still controls the page. */
  onUpdateReady?: (registration: ServiceWorkerRegistration) => void;
  /** Register in `next dev` too (off by default so HMR is never served stale). */
  allowInDevelopment?: boolean;
}

/**
 * Register the winkit service worker. Resolves with the registration, or
 * null when there is nothing to register against (SSR, unsupported browser,
 * development mode, or a registration error). Never throws.
 */
export async function registerServiceWorker(
  options: RegisterServiceWorkerOptions = {},
): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === "undefined" || typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return null;
  }
  const isDevelopment = typeof process !== "undefined" && process.env?.NODE_ENV === "development";
  if (isDevelopment && !options.allowInDevelopment) return null;

  const { url = "/sw.js", scope = "/", onUpdateReady } = options;
  try {
    const registration = await navigator.serviceWorker.register(url, { scope, updateViaCache: "none" });
    // A stale worker must never pin an old dashboard: check for a new
    // worker on every load (updateViaCache:"none" bypasses HTTP cache).
    void registration.update().then(() => undefined, () => undefined);
    if (onUpdateReady && registration.waiting && navigator.serviceWorker.controller) {
      onUpdateReady(registration);
    }
    return registration;
  } catch (error) {
    console.warn("[pwa] service worker registration failed", error);
    return null;
  }
}
