// Pure step-timing math for the look-ahead scheduler. No DOM, no timers.
// All times are in seconds on the AudioContext clock; step indices are
// absolute (0,1,2,...) unless a modulo-16 step is requested.

export function stepDurationSeconds(bpm) {
  const b = Math.min(200, Math.max(60, Number(bpm) || 120));
  return 60 / b / 4; // 16th note
}

/** Swing delay for a given absolute step: odd steps are pushed late. */
export function swingDelaySeconds(absoluteStep, bpm, swing) {
  const s = Math.min(0.6, Math.max(0, Number(swing) || 0));
  if (s === 0) return 0;
  const step = Math.floor(absoluteStep);
  if (step % 2 === 0) return 0;
  return s * stepDurationSeconds(bpm);
}

/** Time of an absolute step given the start time of step 0. */
export function stepTimeSeconds(startTime, absoluteStep, bpm, swing) {
  const step = Math.floor(absoluteStep);
  return startTime + step * stepDurationSeconds(bpm) + swingDelaySeconds(step, bpm, swing);
}

/** Modulo-16 step (0..15) for an absolute step counter. */
export function stepInBar(absoluteStep) {
  return ((Math.floor(absoluteStep) % 16) + 16) % 16;
}

/**
 * Times for `count` steps starting at absolute step `fromStep`.
 * Returns [{ absoluteStep, step (0..15), time, swingDelay }].
 */
export function computeStepTimes({ startTime = 0, fromStep = 0, count = 16, bpm = 120, swing = 0 } = {}) {
  const n = Math.max(0, Math.floor(count) || 0);
  const out = [];
  for (let i = 0; i < n; i++) {
    const abs = Math.floor(fromStep) + i;
    out.push({
      absoluteStep: abs,
      step: stepInBar(abs),
      time: stepTimeSeconds(startTime, abs, bpm, swing),
      swingDelay: swingDelaySeconds(abs, bpm, swing),
    });
  }
  return out;
}

/** Scheduler tuning constants used by main.js look-ahead loop. */
export const SCHEDULER = {
  tickMs: 25,          // setInterval period
  lookAheadSeconds: 0.12, // schedule this far ahead of ctx.currentTime
};

export function shouldSchedule(nextStepTime, currentTime, lookAhead = SCHEDULER.lookAheadSeconds) {
  return nextStepTime < currentTime + lookAhead;
}
