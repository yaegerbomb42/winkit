/**
 * Queued follow-ups: while a run is live, the next prompt can be typed and
 * queued instead of waiting for the run to finish (clean-room parity with
 * queue-while-running composers). The queue auto-sends FIFO on the
 * running -> idle edge only — a queue restored after reload waits for the
 * user, it never fires on its own. Text + attachment names persist per
 * workspace; attachments themselves are File objects, stay in memory, and
 * the composer labels that limit instead of pretending they survived.
 * Pure helpers, unit-tested in tests/composer-queue.test.mjs.
 */

export const QUEUE_MAX = 5;
export const QUEUE_TEXT_MAX_CHARS = 20000;

export type QueuedPrompt = {
  id: string;
  text: string;
  queuedAt: number;
  /** Names only — the files themselves never persist. */
  attachmentNames: string[];
};

export type QueueStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export function queueKey(workspaceId: string | null | undefined): string {
  const id = (workspaceId || "default").trim() || "default";
  return `winkit.composerQueue.v1.${id}`;
}

/** Build a queue item stamped now (keeps impure clock out of render code). */
export function makeQueuedPrompt(id: string, text: string, attachmentNames: string[]): QueuedPrompt {
  return { id, text: text.trim(), queuedAt: Date.now(), attachmentNames: [...attachmentNames] };
}

export type EnqueueResult = { queue: QueuedPrompt[]; accepted: boolean; reason: string };

/** Append one prompt; empty, tail-duplicate, and over-cap refuse with a reason. */
export function enqueuePrompt(queue: QueuedPrompt[], item: QueuedPrompt): EnqueueResult {
  const text = item.text.trim().slice(0, QUEUE_TEXT_MAX_CHARS);
  if (!text) return { queue, accepted: false, reason: "Nothing to queue yet." };
  if (queue.length > 0 && queue[queue.length - 1].text === text) {
    return { queue, accepted: false, reason: "That prompt is already queued." };
  }
  if (queue.length >= QUEUE_MAX) {
    return { queue, accepted: false, reason: `Queue is full (${QUEUE_MAX}) — remove one to add another.` };
  }
  return { queue: [...queue, { ...item, text }], accepted: true, reason: "" };
}

/** Pop the FIFO head; empty queue is an honest null, never a throw. */
export function dequeuePrompt(queue: QueuedPrompt[]): { next: QueuedPrompt | null; rest: QueuedPrompt[] } {
  if (queue.length === 0) return { next: null, rest: [] };
  return { next: queue[0], rest: queue.slice(1) };
}

export function removeQueued(queue: QueuedPrompt[], id: string): QueuedPrompt[] {
  return queue.filter((x) => x.id !== id);
}

/**
 * Auto-send fires only when a run actually finishes (running -> idle) with
 * something queued. Restoring a queue into an idle composer must not send:
 * the user decides when a leftover prompt goes out.
 */
export function shouldAutoSend(wasRunning: boolean, running: boolean, queue: QueuedPrompt[]): boolean {
  return wasRunning && !running && queue.length > 0;
}

function parseQueue(raw: string | null | undefined): QueuedPrompt[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    if (!Array.isArray(v)) return [];
    const out: QueuedPrompt[] = [];
    for (const entry of v) {
      if (!entry || typeof entry !== "object") continue;
      const e = entry as { id?: unknown; text?: unknown; queuedAt?: unknown; attachmentNames?: unknown };
      if (typeof e.id !== "string" || !e.id) continue;
      if (typeof e.text !== "string" || !e.text.trim()) continue;
      out.push({
        id: e.id,
        text: e.text.trim().slice(0, QUEUE_TEXT_MAX_CHARS),
        queuedAt: typeof e.queuedAt === "number" && Number.isFinite(e.queuedAt) ? e.queuedAt : 0,
        attachmentNames: Array.isArray(e.attachmentNames)
          ? e.attachmentNames.filter((n): n is string => typeof n === "string").slice(0, 20)
          : [],
      });
      if (out.length >= QUEUE_MAX) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function loadQueue(storage: QueueStorage, workspaceId?: string | null): QueuedPrompt[] {
  try {
    return parseQueue(storage.getItem(queueKey(workspaceId)));
  } catch {
    return [];
  }
}

/** Persist text + names; an empty queue clears storage instead of storing []. */
export function saveQueue(
  storage: QueueStorage,
  workspaceId: string | null | undefined,
  queue: QueuedPrompt[],
): boolean {
  try {
    if (queue.length === 0) {
      storage.removeItem(queueKey(workspaceId));
      return true;
    }
    storage.setItem(queueKey(workspaceId), JSON.stringify(queue.slice(0, QUEUE_MAX)));
    return true;
  } catch {
    return false; // storage unavailable: queue still works in memory
  }
}

/** Chip prefix: the head is "next", the rest show their place in line. */
export function queueChipLabel(item: QueuedPrompt, index: number, total: number): string {
  void item;
  return index === 0 ? "next" : `${index + 1} of ${total}`;
}

/** One quiet line over the chips; empty queue renders nothing. */
export function queueSummary(queue: QueuedPrompt[], running: boolean): string {
  if (queue.length === 0) return "";
  const n = queue.length === 1 ? "1 queued" : `${queue.length} queued`;
  return running
    ? `${n} · sends when this run finishes`
    : `${n} · tap Send next, or edit/remove below`;
}
