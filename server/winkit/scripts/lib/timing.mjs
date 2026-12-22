// Injectable-clock timing primitives for the install/helper step loops.
// Pure: tests inject deps.clock = { now: () => fakeNow } (a mutable fake
// clock) so step durations are deterministic. Nothing here touches the
// filesystem or the network.

/** A clock: `now()` returns the current epoch ms. */
export function createClock(overrides = {}) {
  const now = overrides && typeof overrides.now === "function" ? overrides.now : () => Date.now();
  return { now };
}

/** Milliseconds elapsed from `start` to the clock's now. */
export function elapsed(start, clock) {
  return clock.now() - start;
}

/** Round a duration to a whole number of milliseconds. */
export function roundMs(ms) {
  return Math.round(ms);
}
