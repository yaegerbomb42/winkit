export type NotifyOutcome = "finished" | "failed" | "stopped" | "ended" | "approval";
export type NotifyFlags = { push: boolean; email: boolean };
export type PushSubscription = { endpoint: string; keys: { p256dh: string; auth: string } };
export type PlannedDelivery = {
  channel: "web-push" | "email";
  target: PushSubscription | string;
  payload: Record<string, string>;
};
export declare const NOTIFY_OUTCOMES: NotifyOutcome[];
export declare function notifyFlags(env?: Record<string, string | undefined>): NotifyFlags;
export declare function validatePushSubscription(input: unknown): PushSubscription | null;
export declare function validateNotifyEmail(input: unknown): string | null;
export declare function planNotification(
  input: { outcome: string; runPath?: string },
  prefs?: { pushSubscription?: unknown; email?: unknown },
  flags?: NotifyFlags,
): { deliveries: PlannedDelivery[]; skipped: string[] };
