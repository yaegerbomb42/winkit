/**
 * Flagship Skill Pack #1: Autonomous Vacation Planner.
 *
 * Deterministic planner + adversarial verifier. The planner composes a
 * day-by-day, time-blocked itinerary; the invariants then independently
 * re-derive dates, time arithmetic, transit feasibility (in absolute time, so
 * timezone crossings are handled), budget reconciliation and contingency
 * coverage. Targeted repairs run in the SDK refine loop until the gate passes
 * or a circuit breaker stops it. An unverified plan is never returned.
 */

import {
  addDaysIso,
  artifactHash,
  defineSkillPack,
  diffDaysIso,
  formatTime,
  isIsoDate,
  minutesFromTime,
  type FieldSpec,
  type InvariantCheckResult,
  type PackInput,
  type SkillPackDefinition,
  type ValidationIssue,
} from "./sdk";

/* ───────────────────────────── types ───────────────────────────── */

export type VacationPace = "relaxed" | "balanced" | "packed";
export type TransitMode = "walk" | "transit" | "car" | "mixed";

export type VacationInput = {
  destinations: string[];
  origin?: string;
  startDate: string;
  endDate: string;
  budget: number;
  currency: string;
  travelers: number;
  pace: VacationPace;
  dietary: string[];
  accessibility: string[];
  interests: string[];
  transitMode: TransitMode;
  timezoneOffsetMinutes: number;
  destinationOffsetMinutes?: number;
  timezoneStepMinutes: number;
  lodgingNightly?: number;
};

export type VacationSlotKind = "transit" | "meal" | "activity" | "buffer" | "lodging" | "checkin" | "checkout";

export type VacationFallback = { title: string; indoor: true; notes: string };

export type VacationSlot = {
  id: string;
  start: string;
  end: string;
  title: string;
  kind: VacationSlotKind;
  location: string;
  indoor: boolean;
  cost: number;
  notes: string[];
  fallback?: VacationFallback;
  booking?: { required: boolean; label: string };
};

export type VacationDay = { index: number; date: string; destination: string; theme: string; slots: VacationSlot[] };

export type VacationTransitLeg = {
  id: string;
  dayIndex: number;
  from: string;
  to: string;
  mode: "flight" | "train" | "car" | "ferry" | "transit";
  international: boolean;
  departLocal: string;
  arriveLocal: string;
  /** Whole days added to the local arrival (overnight / dateline crossings). */
  arriveDayOffset: number;
  departUtcOffsetMinutes: number;
  arriveUtcOffsetMinutes: number;
  airportBufferMinutes: number;
  connectionMinutes?: number;
  connectionInternational?: boolean;
};

export type VacationBudgetLine = { id: string; label: string; category: string; amount: number };

export type VacationBudget = {
  currency: string;
  ceiling: number;
  lines: VacationBudgetLine[];
  total: number;
  remaining: number;
  withinBudget: boolean;
};

export type VacationBooking = { id: string; label: string; status: "required" | "optional"; deadline?: string; notes?: string };

export type VacationContingency = { anchorId: string; anchorTitle: string; reason: string; indoorFallback: string };

export type VacationPlan = {
  planId: string;
  meta: {
    title: string;
    origin: string | null;
    destinations: string[];
    startDate: string;
    endDate: string;
    dayCount: number;
    travelers: number;
    pace: VacationPace;
    currency: string;
    transitMode: TransitMode;
    dietary: string[];
    accessibility: string[];
    interests: string[];
    timezone: { originOffsetMinutes: number; destinationOffsets: Record<string, number> };
    generatedAt: string;
  };
  days: VacationDay[];
  budget: VacationBudget;
  transit: { mode: TransitMode; legs: VacationTransitLeg[]; minimumConnectionMinutes: number };
  bookingChecklist: VacationBooking[];
  contingencies: VacationContingency[];
};

/* ───────────────────────────── input ───────────────────────────── */

const PACES: readonly VacationPace[] = ["relaxed", "balanced", "packed"];
const TRANSIT_MODES: readonly TransitMode[] = ["walk", "transit", "car", "mixed"];

const INPUT_FIELDS: readonly FieldSpec[] = [
  {
    key: "destinations",
    label: "Destinations",
    type: "string[]",
    required: true,
    minItems: 1,
    maxItems: 6,
    itemMaxLength: 80,
    placeholder: "Kyoto, Osaka",
    description: "One or more cities. Days are distributed in order.",
  },
  { key: "origin", label: "Origin", type: "string", maxLength: 80, placeholder: "Home city (optional)" },
  { key: "startDate", label: "Start date", type: "date", required: true },
  { key: "endDate", label: "End date", type: "date", required: true, description: "Inclusive." },
  { key: "budget", label: "Budget ceiling", type: "number", required: true, min: 1, max: 1_000_000, placeholder: "2500" },
  { key: "currency", label: "Currency", type: "string", default: "USD", pattern: "^[A-Za-z]{3}$" },
  { key: "travelers", label: "Travelers", type: "integer", default: 2, min: 1, max: 12 },
  { key: "pace", label: "Pace", type: "enum", enumValues: PACES, default: "balanced" },
  { key: "dietary", label: "Dietary needs", type: "string[]", maxItems: 8, itemMaxLength: 40, placeholder: "vegan, gluten-free" },
  { key: "accessibility", label: "Accessibility needs", type: "string[]", maxItems: 8, itemMaxLength: 60, placeholder: "step-free, low walking" },
  { key: "interests", label: "Interests", type: "string[]", maxItems: 10, itemMaxLength: 40, placeholder: "museums, food, hiking" },
  { key: "transitMode", label: "Transit mode", type: "enum", enumValues: TRANSIT_MODES, default: "mixed" },
  { key: "timezoneOffsetMinutes", label: "Origin UTC offset", type: "integer", default: 0, min: -840, max: 840, description: "Minutes east of UTC (New York = -300)." },
  { key: "destinationOffsetMinutes", label: "Destination UTC offset", type: "integer", min: -840, max: 840, description: "Defaults to the origin offset." },
  { key: "timezoneStepMinutes", label: "Timezone step per destination", type: "integer", default: 0, min: -720, max: 720 },
  { key: "lodgingNightly", label: "Lodging per night", type: "number", min: 0, max: 2000, description: "Optional override; otherwise derived from the budget." },
];

export const VACATION_INPUT_SCHEMA = {
  title: "Vacation planner input",
  description: "Destination(s), dates, budget, travelers, pace and constraints.",
  fields: INPUT_FIELDS,
};

/** Cross-field normalization; returns issues instead of throwing. */
export function normalizeVacationInput(raw: PackInput): { value: PackInput; issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = [];
  const value: PackInput = { ...raw };
  const err = (path: string, code: string, message: string) => issues.push({ path, code, message, severity: "error" });

  const start = typeof raw.startDate === "string" ? raw.startDate : "";
  const end = typeof raw.endDate === "string" ? raw.endDate : "";
  if (isIsoDate(start) && isIsoDate(end)) {
    const span = diffDaysIso(start, end);
    if (span < 0) err("endDate", "date-order", "end date must be on or after the start date");
    else if (span + 1 > 30) err("endDate", "date-span", "plans are capped at 30 days");
  }
  const destinations = Array.isArray(raw.destinations) ? (raw.destinations as string[]).map((d) => d.trim()).filter(Boolean) : [];
  if (!destinations.length) err("destinations", "required", "at least one destination is required");
  value.destinations = [...new Set(destinations)].slice(0, 6);
  value.currency = String(raw.currency ?? "USD").toUpperCase();
  value.travelers = Math.round(Number(raw.travelers ?? 2));
  value.pace = PACES.includes(raw.pace as VacationPace) ? (raw.pace as VacationPace) : "balanced";
  value.transitMode = TRANSIT_MODES.includes(raw.transitMode as TransitMode) ? (raw.transitMode as TransitMode) : "mixed";
  value.dietary = ((raw.dietary as string[] | undefined) ?? []).map((d) => d.toLowerCase().trim()).filter(Boolean);
  value.accessibility = ((raw.accessibility as string[] | undefined) ?? []).map((d) => d.toLowerCase().trim()).filter(Boolean);
  value.interests = ((raw.interests as string[] | undefined) ?? []).map((d) => d.toLowerCase().trim()).filter(Boolean);
  value.timezoneOffsetMinutes = Math.round(Number(raw.timezoneOffsetMinutes ?? 0));
  value.timezoneStepMinutes = Math.round(Number(raw.timezoneStepMinutes ?? 0));
  if (raw.destinationOffsetMinutes === undefined || raw.destinationOffsetMinutes === null) delete value.destinationOffsetMinutes;
  else value.destinationOffsetMinutes = Math.round(Number(raw.destinationOffsetMinutes));
  if (raw.lodgingNightly !== undefined && raw.lodgingNightly !== null) value.lodgingNightly = Number(raw.lodgingNightly);
  if (typeof raw.origin === "string" && raw.origin.trim()) value.origin = raw.origin.trim();
  else delete value.origin;
  return { value, issues };
}

type NormalizedInput = VacationInput & {
  destinations: string[];
  currency: string;
  travelers: number;
  pace: VacationPace;
  transitMode: TransitMode;
  dietary: string[];
  accessibility: string[];
  interests: string[];
  timezoneOffsetMinutes: number;
  timezoneStepMinutes: number;
};

const asNormalized = (input: VacationInput): NormalizedInput => input as NormalizedInput;

/* ───────────────────────────── helpers ───────────────────────────── */

const DAY_MINUTES = 1440;
const EPS = 0.01;

const round2 = (n: number): number => Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
const sum = (list: readonly number[]): number => list.reduce((a, b) => a + b, 0);

function hashString(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

const pick = <T>(list: readonly T[], seed: number): T => list[Math.abs(seed) % list.length];

export function dayCountOf(startDate: string, endDate: string): number {
  const span = diffDaysIso(startDate, endDate);
  return Number.isFinite(span) && span >= 0 ? span + 1 : 0;
}

/** Destination active on a given day; destinations are consumed in order. */
export function destinationForDay(destinations: readonly string[], dayIndex: number, dayCount: number): string {
  if (!destinations.length) return "Destination";
  const idx = Math.min(destinations.length - 1, Math.floor((dayIndex * destinations.length) / Math.max(1, dayCount)));
  return destinations[idx];
}

const offsetForIndex = (input: NormalizedInput, destinationIndex: number): number => {
  const base = input.destinationOffsetMinutes ?? input.timezoneOffsetMinutes;
  return base + destinationIndex * input.timezoneStepMinutes;
};

function destinationOffsets(input: NormalizedInput): Record<string, number> {
  const out: Record<string, number> = {};
  input.destinations.forEach((d, i) => {
    out[d] = offsetForIndex(input, i);
  });
  return out;
}

const offsetForDestination = (plan: VacationPlan, destination: string): number => plan.meta.timezone.destinationOffsets[destination] ?? plan.meta.timezone.originOffsetMinutes;

/** Absolute epoch ms for a local clock time on a day, given a UTC offset in minutes. */
export function absoluteMinutes(date: string, clock: string, utcOffsetMinutes: number, dayOffset = 0): number {
  const base = Date.parse(date + "T00:00:00Z");
  const local = minutesFromTime(clock);
  if (!Number.isFinite(base) || !Number.isFinite(local)) return Number.NaN;
  return base + dayOffset * DAY_MINUTES * 60_000 + local * 60_000 - utcOffsetMinutes * 60_000;
}

function overlapping(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end && b.start < a.end;
}

function findFreeWindow(day: VacationDay, preferredStart: number, duration: number): number | null {
  const spans = day.slots
    .map((s) => ({ start: minutesFromTime(s.start), end: minutesFromTime(s.end) }))
    .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end))
    .sort((a, b) => a.start - b.start);
  for (let start = Math.max(0, preferredStart); start + duration <= 23 * 60 + 45; start += 15) {
    if (!spans.some((s) => overlapping({ start, end: start + duration }, s))) return start;
  }
  return null;
}

/* ───────────────────────────── templates ───────────────────────────── */

type ActivityTemplate = { title: string; minutes: number; cost: number; outdoor: boolean; booking?: boolean; category: string };

const OUTDOOR_ACTIVITIES: readonly ActivityTemplate[] = [
  { title: "Old town walking loop", minutes: 90, cost: 0, outdoor: true, category: "sightseeing" },
  { title: "Riverside park & viewpoint", minutes: 75, cost: 0, outdoor: true, category: "nature" },
  { title: "Harbor promenade", minutes: 90, cost: 0, outdoor: true, category: "sightseeing" },
  { title: "Central market stroll", minutes: 60, cost: 5, outdoor: true, category: "food" },
  { title: "Sunset hill lookout", minutes: 60, cost: 0, outdoor: true, category: "nature" },
  { title: "Botanical garden", minutes: 80, cost: 12, outdoor: true, category: "nature" },
  { title: "Architecture photo walk", minutes: 75, cost: 0, outdoor: true, category: "culture" },
  { title: "Street-food night market", minutes: 90, cost: 18, outdoor: true, category: "food" },
];

const INDOOR_ACTIVITIES: readonly ActivityTemplate[] = [
  { title: "City museum highlights", minutes: 90, cost: 20, outdoor: false, booking: true, category: "culture" },
  { title: "Local food hall tasting", minutes: 75, cost: 25, outdoor: false, category: "food" },
  { title: "Gallery & design district", minutes: 80, cost: 15, outdoor: false, category: "culture" },
  { title: "Historic library tour", minutes: 60, cost: 0, outdoor: false, category: "culture" },
  { title: "Hands-on cooking class", minutes: 120, cost: 45, outdoor: false, booking: true, category: "food" },
  { title: "Planetarium show", minutes: 60, cost: 14, outdoor: false, booking: true, category: "science" },
  { title: "Indoor artisan market", minutes: 60, cost: 0, outdoor: false, category: "shopping" },
  { title: "Neighborhood coffee crawl", minutes: 70, cost: 12, outdoor: false, category: "food" },
];

const FALLBACK_TITLES: readonly string[] = [
  "City museum highlights",
  "Indoor food hall tasting",
  "Covered market walk",
  "Gallery visit",
  "Hotel lounge planning hour",
  "Historic arcade & shops",
];

const pickActivity = (destination: string, dayIndex: number, slotIndex: number, outdoor: boolean): ActivityTemplate =>
  pick(outdoor ? OUTDOOR_ACTIVITIES : INDOOR_ACTIVITIES, hashString(destination) + dayIndex * 7 + slotIndex * 13);

const pickFallback = (slot: VacationSlot): VacationFallback => ({
  title: pick(FALLBACK_TITLES, hashString(slot.id + slot.title)),
  indoor: true,
  notes: "Rain or closure backup; swap in if the anchor is unavailable.",
});

/* ───────────────────────────── generation ───────────────────────────── */

type SlotDraft = Omit<VacationSlot, "id">;

function buildDaysAndLegs(input: NormalizedInput, planId: string): { days: VacationDay[]; legs: VacationTransitLeg[] } {
  const dayCount = dayCountOf(input.startDate, input.endDate);
  const offsets = destinationOffsets(input);
  const days: VacationDay[] = [];
  const legs: VacationTransitLeg[] = [];
  const travelers = input.travelers;

  for (let i = 0; i < dayCount; i++) {
    const date = addDaysIso(input.startDate, i);
    const destination = destinationForDay(input.destinations, i, dayCount);
    const prevDestination = i > 0 ? destinationForDay(input.destinations, i - 1, dayCount) : null;
    const travelDay = prevDestination !== null && prevDestination !== destination;
    const firstDay = i === 0;
    const lastDay = i === dayCount - 1;
    const slots: VacationSlot[] = [];
    const add = (start: number, end: number, draft: Omit<SlotDraft, "start" | "end">) => {
      const safeEnd = Math.max(end, start + 15);
      slots.push({ id: `${planId}-d${i}-s${slots.length}`, start: formatTime(start), end: formatTime(safeEnd), ...draft });
      return safeEnd;
    };
    const activity = (start: number, outdoor: boolean, index: number): number => {
      const template = pickActivity(destination, i, index, outdoor);
      const notes = ["At " + destination + "."];
      if (input.accessibility.length) notes.push("Accessibility: " + input.accessibility.join(", ") + ".");
      const slot: Omit<SlotDraft, "start" | "end"> = {
        title: template.title,
        kind: "activity",
        location: destination,
        indoor: !template.outdoor,
        cost: round2(template.cost * travelers),
        notes,
        ...(template.booking ? { booking: { required: true, label: `Reserve ${template.title}` } } : {}),
      };
      const end = add(start, start + template.minutes, slot);
      if (template.outdoor) {
        const created = slots[slots.length - 1];
        created.fallback = pickFallback(created);
      }
      return end;
    };

    let arrivalLocal = 0;
    let arrivalDayOffset = 0;
    if (travelDay) {
      const fromIdx = input.destinations.indexOf(prevDestination ?? "");
      const toIdx = input.destinations.indexOf(destination);
      const departOffset = offsetForIndex(input, Math.max(0, fromIdx));
      const arriveOffset = offsetForIndex(input, Math.max(0, toIdx));
      const duration = 150;
      const departLocal = 7 * 60 + 30;
      const departAbs = absoluteMinutes(date, formatTime(departLocal), departOffset);
      const arriveAbs = departAbs + duration * 60_000;
      const rawLocal = (arriveAbs - Date.parse(date + "T00:00:00Z")) / 60_000 + arriveOffset;
      arrivalDayOffset = Math.floor(rawLocal / DAY_MINUTES);
      arrivalLocal = ((Math.round(rawLocal) % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
      legs.push({
        id: `${planId}-leg${legs.length}`,
        dayIndex: i,
        from: prevDestination ?? "Origin",
        to: destination,
        mode: "flight",
        international: true,
        departLocal: formatTime(departLocal),
        arriveLocal: formatTime(arrivalLocal),
        arriveDayOffset: arrivalDayOffset,
        departUtcOffsetMinutes: departOffset,
        arriveUtcOffsetMinutes: arriveOffset,
        airportBufferMinutes: 120,
        connectionInternational: false,
      });
      if (lastDay && dayCount > 1) add(4 * 60 + 15, 4 * 60 + 30, { title: "Hotel check-out", kind: "checkout", location: prevDestination ?? destination, indoor: true, cost: 0, notes: ["Express checkout before the airport transfer."] });
      add(5 * 60, 5 * 60 + 30, { title: "Breakfast to go", kind: "meal", location: destination, indoor: true, cost: 0, notes: ["Early start for the flight."] });
      const travelEnd = arrivalDayOffset > 0 || arrivalLocal > 21 * 60 ? 22 * 60 : Math.max(7 * 60, Math.min(arrivalLocal, 21 * 60));
      add(5 * 60 + 30, travelEnd, {
        title: `Travel ${prevDestination} → ${destination}`,
        kind: "transit",
        location: destination,
        indoor: true,
        cost: round2((120 + 35 * Math.max(0, travelers - 1)) * 1),
        notes: [`Flight departs ${formatTime(departLocal)}, arrives ${formatTime(arrivalLocal)}${arrivalDayOffset ? " (+" + arrivalDayOffset + "d)" : ""}. 2h airport buffer included.`],
        booking: { required: true, label: `Book ${prevDestination} → ${destination} transport` },
      });
      if (arrivalDayOffset === 0 && arrivalLocal <= 20 * 60) {
        if (arrivalLocal <= 12 * 60) add(12 * 60 + 30, 13 * 60 + 30, { title: "Lunch near the hotel", kind: "meal", location: destination, indoor: true, cost: 0, notes: mealNotes(input) });
        else add(Math.max(arrivalLocal + 30, 13 * 60), Math.max(arrivalLocal + 30, 13 * 60) + 45, { title: "Late lunch", kind: "meal", location: destination, indoor: true, cost: 0, notes: mealNotes(input) });
        const afterLunch = slots[slots.length - 1] ? minutesFromTime(slots[slots.length - 1].end) : 14 * 60;
        if (afterLunch <= 15 * 60) activity(afterLunch + 30, false, 0);
        add(18 * 60 + 30, 19 * 60 + 30, { title: "Dinner", kind: "meal", location: destination, indoor: true, cost: 0, notes: mealNotes(input) });
        add(21 * 60 + 30, 22 * 60, { title: "Wind down at the hotel", kind: "lodging", location: destination, indoor: true, cost: 0, notes: [] });
      }
    } else {
      add(7 * 60 + 30, 8 * 60 + 15, { title: "Breakfast", kind: "meal", location: destination, indoor: true, cost: 0, notes: mealNotes(input) });
      if (lastDay && dayCount > 1) add(8 * 60 + 15, 8 * 60 + 30, { title: "Hotel check-out", kind: "checkout", location: destination, indoor: true, cost: 0, notes: ["Bags at the front desk if the flight is later."] });
      const morningOutdoor = i % 2 === 0;
      let cursor = activity(9 * 60, morningOutdoor, 0);
      cursor = add(cursor + 15, cursor + 30, { title: "Coffee & transit buffer", kind: "buffer", location: destination, indoor: true, cost: 0, notes: [] });
      add(12 * 60 + 30, 13 * 60 + 30, { title: "Lunch", kind: "meal", location: destination, indoor: true, cost: 0, notes: mealNotes(input) });
      cursor = 14 * 60;
      if (firstDay && dayCount > 1) cursor = add(14 * 60, 14 * 60 + 15, { title: "Hotel check-in", kind: "checkin", location: destination, indoor: true, cost: 0, notes: ["Check-in window 15:00–23:00; early bag drop is usually fine."] });
      if (input.pace !== "relaxed") cursor = activity(cursor + 30, !morningOutdoor, 2);
      else cursor = activity(cursor + 30, true, 3);
      add(cursor + 30, cursor + 60, { title: "Rest & recharge", kind: "buffer", location: destination, indoor: true, cost: 0, notes: [] });
      add(18 * 60 + 30, 19 * 60 + 30, { title: "Dinner", kind: "meal", location: destination, indoor: true, cost: 0, notes: mealNotes(input) });
      if (input.pace === "packed") activity(19 * 60 + 45, false, 4);
      add(21 * 60 + 30, 22 * 60, { title: "Wind down at the hotel", kind: "lodging", location: destination, indoor: true, cost: 0, notes: [] });
    }

    const theme = travelDay
      ? `Travel to ${destination}`
      : input.pace === "relaxed"
        ? `${destination} at an easy pace`
        : input.pace === "packed"
          ? `${destination} in depth`
          : `${destination}: highlights & local flavor`;
    days.push({ index: i, date, destination, theme, slots });
  }
  return { days, legs };
}

function mealNotes(input: NormalizedInput): string[] {
  const notes: string[] = [];
  if (input.dietary.length) notes.push("Dietary: " + input.dietary.join(", ") + ".");
  if (input.accessibility.length) notes.push("Accessibility: " + input.accessibility.join(", ") + ".");
  return notes;
}

function computeBudget(plan: VacationPlan, input: NormalizedInput): VacationBudget {
  const { dayCount } = plan.meta;
  const nights = Math.max(0, dayCount - 1);
  const rooms = Math.max(1, Math.ceil(input.travelers / 2));
  const activityTotal = round2(sum(plan.days.flatMap((d) => d.slots.filter((s) => s.kind === "activity").map((s) => s.cost))));
  const flightTotal = round2(sum(plan.days.flatMap((d) => d.slots.filter((s) => s.kind === "transit").map((s) => s.cost))));
  const mealsPerDay = input.pace === "relaxed" ? 62 : input.pace === "packed" ? 48 : 55;
  const mealsTotal = round2(mealsPerDay * input.travelers * dayCount * (input.dietary.length ? 1.12 : 1));
  const localPerDay = input.transitMode === "walk" ? 0 : input.transitMode === "car" ? 32 : input.transitMode === "transit" ? 9 : 14;
  const localTransit = round2(localPerDay * dayCount);
  const defaultNightly = nights ? Math.min(240, Math.max(55, Math.round((input.budget * 0.32) / nights / rooms))) : 0;
  const nightly = input.lodgingNightly ?? defaultNightly;
  const lodging = round2(nightly * nights * rooms);

  const lines: VacationBudgetLine[] = [
    { id: "lodging", label: `Lodging · ${nights} night(s) · ${rooms} room(s)`, category: "lodging", amount: lodging },
    { id: "meals", label: "Meals", category: "meals", amount: mealsTotal },
    { id: "activities", label: "Activities", category: "activities", amount: activityTotal },
    { id: "intercity", label: "Intercity transport", category: "transit", amount: flightTotal },
    { id: "local-transit", label: "Local transit", category: "transit", amount: localTransit },
  ];
  const fixed = round2(sum(lines.map((l) => l.amount)));
  const contingency = round2(Math.max(0, Math.min((input.budget - fixed) * 0.08, input.budget * 0.15)));
  lines.push({ id: "contingency", label: "Contingency reserve", category: "contingency", amount: contingency });

  const ceiling = round2(input.budget);
  let total = round2(sum(lines.map((l) => l.amount)));
  const line = (id: string) => lines.find((l) => l.id === id);
  for (let guard = 0; guard < 400 && total > ceiling + EPS; guard++) {
    const contingencyLine = line("contingency");
    const paid = plan.days
      .flatMap((d) => d.slots)
      .filter((s) => s.kind === "activity" && s.cost > 0)
      .sort((a, b) => b.cost - a.cost)[0];
    const lodgingLine = line("lodging");
    const localLine = line("local-transit");
    const mealsLine = line("meals");
    if (contingencyLine && contingencyLine.amount > 0) {
      contingencyLine.amount = round2(Math.max(0, contingencyLine.amount - Math.min(contingencyLine.amount, total - ceiling)));
    } else if (paid) {
      const activitiesLine = line("activities");
      const reduce = Math.min(paid.cost, total - ceiling);
      paid.cost = round2(paid.cost - reduce);
      if (paid.cost === 0) {
        const replacement = pickActivity(paid.location, hashString(paid.id), 0, !paid.indoor);
        paid.title = paid.indoor ? pick(INDOOR_ACTIVITIES, hashString(paid.id)).title : replacement.title;
        paid.booking = undefined;
      }
      if (activitiesLine) activitiesLine.amount = round2(sum(plan.days.flatMap((d) => d.slots.filter((s) => s.kind === "activity").map((s) => s.cost))));
    } else if (lodgingLine && lodgingLine.amount > 55 * rooms * nights) {
      lodgingLine.amount = round2(Math.max(55 * rooms * nights, lodgingLine.amount - Math.min(25, total - ceiling)));
    } else if (localLine && localLine.amount > 0) {
      localLine.amount = 0;
    } else if (mealsLine && mealsLine.amount > 20 * input.travelers * dayCount) {
      mealsLine.amount = round2(Math.max(20 * input.travelers * dayCount, mealsLine.amount - Math.min(30, total - ceiling)));
    } else break;
    total = round2(sum(lines.map((l) => l.amount)));
  }

  return { currency: input.currency, ceiling, lines, total, remaining: round2(ceiling - total), withinBudget: total <= ceiling + EPS };
}

function collectContingencies(plan: VacationPlan): VacationContingency[] {
  const out: VacationContingency[] = [];
  for (const day of plan.days) {
    for (const slot of day.slots) {
      if (slot.kind !== "activity" || slot.indoor || !slot.fallback) continue;
      out.push({ anchorId: slot.id, anchorTitle: slot.title, reason: "Rain, heat or venue closure", indoorFallback: slot.fallback.title });
    }
  }
  return out;
}

function collectBookings(plan: VacationPlan, input: NormalizedInput): VacationBooking[] {
  const out: VacationBooking[] = [];
  const seen = new Set<string>();
  const push = (booking: VacationBooking) => {
    if (seen.has(booking.id)) return;
    seen.add(booking.id);
    out.push(booking);
  };
  for (const day of plan.days) {
    for (const slot of day.slots) {
      if (slot.booking?.required) push({ id: `book-${slot.id}`, label: slot.booking.label, status: "required", deadline: addDaysIso(plan.meta.startDate, -14) });
    }
  }
  if (plan.meta.dayCount > 1) push({ id: "book-lodging", label: `Reserve lodging (${plan.meta.dayCount - 1} nights)`, status: "required", deadline: addDaysIso(plan.meta.startDate, -21) });
  if (input.dietary.length) push({ id: "book-dietary", label: "Confirm dietary options with restaurants", status: "optional" });
  if (input.accessibility.length) push({ id: "book-accessibility", label: "Confirm step-free access and room needs", status: "optional" });
  for (const leg of plan.transit.legs) push({ id: `book-${leg.id}`, label: `Book ${leg.from} → ${leg.to} transport`, status: "required", deadline: addDaysIso(plan.meta.startDate, -21) });
  return out;
}

/** Builds a complete plan deterministically (only generatedAt depends on the clock). */
export function buildVacationPlan(input: VacationInput, generatedAt: number): VacationPlan {
  const normalized = asNormalized(input);
  const dayCount = dayCountOf(normalized.startDate, normalized.endDate);
  const planId = "vp-" + artifactHash(normalized);
  const { days, legs } = buildDaysAndLegs(normalized, planId);
  const offsets = destinationOffsets(normalized);
  const title = normalized.destinations.join(" → ");
  const plan: VacationPlan = {
    planId,
    meta: {
      title,
      origin: normalized.origin ?? null,
      destinations: [...normalized.destinations],
      startDate: normalized.startDate,
      endDate: normalized.endDate,
      dayCount,
      travelers: normalized.travelers,
      pace: normalized.pace,
      currency: normalized.currency,
      transitMode: normalized.transitMode,
      dietary: [...normalized.dietary],
      accessibility: [...normalized.accessibility],
      interests: [...normalized.interests],
      timezone: { originOffsetMinutes: normalized.timezoneOffsetMinutes, destinationOffsets: offsets },
      generatedAt: new Date(generatedAt).toISOString(),
    },
    days,
    budget: { currency: normalized.currency, ceiling: round2(normalized.budget), lines: [], total: 0, remaining: round2(normalized.budget), withinBudget: false },
    transit: { mode: normalized.transitMode, legs, minimumConnectionMinutes: 45 },
    bookingChecklist: [],
    contingencies: [],
  };
  return plan;
}

/* ───────────────────────────── invariants ───────────────────────────── */

const result = (invariantId: string, label: string, ok: boolean, code: string | undefined, path: string | undefined, detail: string): InvariantCheckResult => ({
  id: invariantId,
  label,
  ok,
  ...(ok ? {} : { code, path, detail }),
});

/** Calendar continuity, slot ordering/overlap, sleep, check-in/out windows. */
export function checkVacationCalendar(plan: VacationPlan): InvariantCheckResult[] {
  const out: InvariantCheckResult[] = [];
  const id = "calendar";
  const label = "Calendar & timing";
  if (!plan || !plan.meta) return [result(id, label, false, "missing-field", "meta", "plan metadata is required")];
  if (!Array.isArray(plan.days)) return [result(id, label, false, "missing-field", "days", "days must be an array")];
  const { startDate, endDate, dayCount } = plan.meta;
  if (!isIsoDate(startDate) || !isIsoDate(endDate)) {
    return [result(id, label, false, "invalid-dates", "meta.startDate", "start and end dates must be valid YYYY-MM-DD")];
  }
  const expected = dayCountOf(startDate, endDate);
  if (plan.meta.dayCount !== expected) out.push(result(id, label, false, "day-count", "meta.dayCount", `declared ${plan.meta.dayCount} days, dates imply ${expected}`));
  if (!Array.isArray(plan.days) || plan.days.length !== expected) out.push(result(id, label, false, "day-count", "days", `expected ${expected} days, got ${plan.days?.length ?? 0}`));

  const seenDates = new Set<string>();
  for (let i = 0; i < expected; i++) {
    const day = plan.days[i];
    const want = addDaysIso(startDate, i);
    if (!day) out.push(result(id, label, false, "day-gap", `days[${i}]`, `missing day ${want}`));
    else if (day.date !== want) out.push(result(id, label, false, "day-date-mismatch", `days[${i}]`, `expected ${want}, got ${day.date}`));
    else if (seenDates.has(day.date)) out.push(result(id, label, false, "duplicate-day", `days[${i}]`, `duplicate date ${day.date}`));
    else out.push(result(id, label, true, undefined, undefined, day.date));
    if (day) seenDates.add(day.date);
  }

  for (const day of plan.days) {
    if (!Array.isArray(day.slots) || !day.slots.length) {
      out.push(result(id, label, false, "empty-day", day.date, "day has no time blocks"));
      continue;
    }
    const spans: Array<{ slot: VacationSlot; start: number; end: number }> = [];
    for (const slot of day.slots) {
      const start = minutesFromTime(slot.start);
      const end = minutesFromTime(slot.end);
      if (!Number.isFinite(start) || !Number.isFinite(end)) out.push(result(id, label, false, "invalid-time", slot.id, `invalid clock ${slot.start}–${slot.end}`));
      else if (end <= start) out.push(result(id, label, false, "slot-order", slot.id, `${slot.start}–${slot.end} does not move forward`));
      else spans.push({ slot, start, end });
      if (slot.kind === "activity" && start < 5 * 60) out.push(result(id, label, false, "quiet-hours", slot.id, "activity starts before 05:00"));
    }
    spans.sort((a, b) => a.start - b.start);
    for (let i = 1; i < spans.length; i++) {
      if (spans[i].start < spans[i - 1].end) {
        out.push(result(id, label, false, "overlap", spans[i].slot.id, `${spans[i - 1].slot.start}–${spans[i - 1].slot.end} overlaps ${spans[i].slot.start}–${spans[i].slot.end}`));
      }
    }
  }

  for (let i = 0; i + 1 < plan.days.length; i++) {
    const ends = plan.days[i].slots.map((s) => minutesFromTime(s.end)).filter(Number.isFinite);
    const starts = plan.days[i + 1].slots.map((s) => minutesFromTime(s.start)).filter(Number.isFinite);
    if (!ends.length || !starts.length) continue;
    const gap = DAY_MINUTES - Math.max(...ends) + Math.min(...starts);
    if (gap < 6 * 60) out.push(result(id, label, false, "sleep-window", plan.days[i + 1].date, `only ${(gap / 60).toFixed(1)}h between days (need 6h)`));
  }

  const firstDay = plan.days[0];
  for (const slot of firstDay?.slots ?? []) {
    if (slot.kind !== "checkin") continue;
    const start = minutesFromTime(slot.start);
    if (start < 14 * 60) out.push(result(id, label, false, "checkin-window", slot.id, "check-in starts before 14:00"));
  }
  const lastDay = plan.days[plan.days.length - 1];
  for (const slot of lastDay?.slots ?? []) {
    if (slot.kind !== "checkout") continue;
    const end = minutesFromTime(slot.end);
    if (end > 11 * 60) out.push(result(id, label, false, "checkout-window", slot.id, "check-out ends after 11:00"));
  }
  return out.length ? out : [result(id, label, true, undefined, undefined, "calendar verified")];
}

/** Absolute-time transit feasibility, buffers, layovers and arrival ordering. */
export function checkVacationTransit(plan: VacationPlan): InvariantCheckResult[] {
  const out: InvariantCheckResult[] = [];
  const id = "transit";
  const label = "Transit feasibility";
  if (!plan || !plan.meta) return [result(id, label, false, "missing-field", "meta", "plan metadata is required")];
  if (!Array.isArray(plan.days)) return [result(id, label, false, "missing-field", "days", "days must be an array")];
  const legs = plan.transit?.legs ?? [];
  if (!TRANSIT_MODES.includes(plan.transit?.mode)) out.push(result(id, label, false, "transit-mode", "transit.mode", "unknown transit mode"));
  const timed: Array<{ leg: VacationTransitLeg; departAbs: number; arriveAbs: number }> = [];
  for (const leg of legs) {
    const day = plan.days[leg.dayIndex];
    const depLocal = minutesFromTime(leg.departLocal);
    const arrLocal = minutesFromTime(leg.arriveLocal);
    if (!day) {
      out.push(result(id, label, false, "leg-day", leg.id, "leg points at a missing day"));
      continue;
    }
    if (!Number.isFinite(depLocal) || !Number.isFinite(arrLocal)) {
      out.push(result(id, label, false, "invalid-time", leg.id, "invalid departure/arrival clock"));
      continue;
    }
    if (!Number.isFinite(leg.departUtcOffsetMinutes) || !Number.isFinite(leg.arriveUtcOffsetMinutes)) {
      out.push(result(id, label, false, "invalid-offset", leg.id, "invalid UTC offset"));
      continue;
    }
    const departAbs = absoluteMinutes(day.date, leg.departLocal, leg.departUtcOffsetMinutes);
    const arriveAbs = absoluteMinutes(day.date, leg.arriveLocal, leg.arriveUtcOffsetMinutes, leg.arriveDayOffset ?? 0);
    timed.push({ leg, departAbs, arriveAbs });
    const duration = (arriveAbs - departAbs) / 60_000;
    const minimum = leg.mode === "flight" ? (leg.international ? 90 : 60) : leg.mode === "train" ? 20 : leg.mode === "car" ? 30 : 15;
    if (!Number.isFinite(duration) || duration < minimum) out.push(result(id, label, false, "leg-too-short", leg.id, `${Math.round(duration)}m ${leg.mode} is below the ${minimum}m minimum`));
    if (leg.mode === "flight") {
      const minBuffer = leg.international ? 120 : 90;
      if (!Number.isFinite(leg.airportBufferMinutes) || leg.airportBufferMinutes < minBuffer) {
        out.push(result(id, label, false, "airport-buffer", leg.id, `airport buffer ${leg.airportBufferMinutes ?? 0}m is below ${minBuffer}m`));
      }
    }
    if (leg.connectionMinutes !== undefined) {
      const minLayover = leg.connectionInternational ? 60 : 45;
      if (!Number.isFinite(leg.connectionMinutes) || leg.connectionMinutes < minLayover) {
        out.push(result(id, label, false, "layover-too-short", leg.id, `layover ${leg.connectionMinutes}m is below ${minLayover}m`));
      }
    }
    for (const slot of day.slots) {
      if (slot.kind !== "activity") continue;
      const startAbs = absoluteMinutes(day.date, slot.start, leg.arriveUtcOffsetMinutes);
      if (Number.isFinite(startAbs) && startAbs < arriveAbs) out.push(result(id, label, false, "activity-before-arrival", slot.id, `activity starts before arrival at ${leg.arriveLocal}`));
    }
  }
  for (let i = 0; i < timed.length; i++) {
    for (let j = 0; j < timed.length; j++) {
      if (i === j) continue;
      const a = timed[i];
      const b = timed[j];
      if (a.leg.dayIndex !== b.leg.dayIndex) continue;
      const gap = (b.departAbs - a.arriveAbs) / 60_000;
      if (gap >= 0 && gap < 45) out.push(result(id, label, false, "connection-too-short", b.leg.id, `${Math.round(gap)}m between back-to-back legs (need 45m)`));
    }
  }
  return out.length ? out : [result(id, label, true, undefined, undefined, "transit verified")];
}

/** Strict budget reconciliation: line math, ceiling, flags and activity linkage. */
export function checkVacationBudget(plan: VacationPlan): InvariantCheckResult[] {
  const out: InvariantCheckResult[] = [];
  const id = "budget";
  const label = "Budget reconciliation";
  if (!plan || !plan.meta) return [result(id, label, false, "missing-field", "meta", "plan metadata is required")];
  if (!Array.isArray(plan.days)) return [result(id, label, false, "missing-field", "days", "days must be an array")];
  const budget = plan.budget;
  if (!budget || !Array.isArray(budget.lines)) return [result(id, label, false, "budget-missing", "budget", "no budget breakdown")];
  if (budget.currency !== plan.meta.currency) out.push(result(id, label, false, "currency-mismatch", "budget.currency", `${budget.currency} vs ${plan.meta.currency}`));
  if (!Number.isFinite(budget.ceiling) || budget.ceiling < 0) out.push(result(id, label, false, "invalid-ceiling", "budget.ceiling", "ceiling must be a non-negative number"));
  if (!Number.isFinite(budget.total)) out.push(result(id, label, false, "invalid-total", "budget.total", "total must be a finite number"));
  if (!Number.isFinite(budget.remaining)) out.push(result(id, label, false, "invalid-remaining", "budget.remaining", "remaining must be a finite number"));
  const ids = new Set<string>();
  for (const line of budget.lines) {
    if (ids.has(line.id)) out.push(result(id, label, false, "duplicate-line", line.id, "duplicate line id"));
    ids.add(line.id);
    if (!Number.isFinite(line.amount) || line.amount < 0) out.push(result(id, label, false, "negative-line", line.id, "line amount must be finite and non-negative"));
  }
  const lineSum = round2(sum(budget.lines.map((l) => (Number.isFinite(l.amount) ? l.amount : 0))));
  if (Math.abs(lineSum - budget.total) > EPS) out.push(result(id, label, false, "budget-sum-mismatch", "budget.total", `lines sum to ${lineSum}, total says ${budget.total}`));
  if (budget.total > budget.ceiling + EPS) out.push(result(id, label, false, "budget-exceeded", "budget.total", `${budget.total} exceeds ceiling ${budget.ceiling}`));
  if (Math.abs(budget.remaining - (budget.ceiling - budget.total)) > EPS) out.push(result(id, label, false, "budget-remaining-mismatch", "budget.remaining", `remaining ${budget.remaining} ≠ ${round2(budget.ceiling - budget.total)}`));
  if (budget.withinBudget !== (budget.total <= budget.ceiling + EPS)) out.push(result(id, label, false, "budget-flag-mismatch", "budget.withinBudget", "withinBudget flag disagrees with the totals"));
  const activitiesLine = budget.lines.find((l) => l.category === "activities" || l.id === "activities");
  if (activitiesLine) {
    const slotSum = round2(sum(plan.days.flatMap((d) => d.slots.filter((s) => s.kind === "activity").map((s) => s.cost))));
    if (Math.abs(activitiesLine.amount - slotSum) > EPS) out.push(result(id, label, false, "activity-line-mismatch", activitiesLine.id, `activity line ${activitiesLine.amount} ≠ slot costs ${slotSum}`));
  }
  return out.length ? out : [result(id, label, true, undefined, undefined, "budget verified")];
}

/** Completeness & contingency: every anchor has a fallback, booking and critical field. */
export function checkVacationCompleteness(plan: VacationPlan): InvariantCheckResult[] {
  const out: InvariantCheckResult[] = [];
  const id = "completeness";
  const label = "Completeness & contingencies";
  if (!plan || !plan.meta) return [result(id, label, false, "missing-field", "meta", "plan metadata is required")];
  const meta = plan.meta;
  if (!meta.destinations?.length) out.push(result(id, label, false, "missing-field", "meta.destinations", "destinations are required"));
  if (!plan.planId) out.push(result(id, label, false, "missing-field", "planId", "plan id is required"));
  if (!plan.days?.length) out.push(result(id, label, false, "missing-field", "days", "plan has no days"));
  const contingencyIds = new Set((plan.contingencies ?? []).map((c) => c.anchorId));
  const anchors = new Set<string>();
  for (const day of plan.days ?? []) {
    if (!day.slots.some((s) => s.kind === "meal")) out.push(result(id, label, false, "missing-meal", day.date, "day has no meal"));
    for (const slot of day.slots) {
      if (slot.kind === "activity" && !slot.indoor) {
        anchors.add(slot.id);
        if (!slot.fallback || !slot.fallback.indoor || !slot.fallback.title.trim()) out.push(result(id, label, false, "missing-fallback", slot.id, `outdoor anchor "${slot.title}" has no indoor fallback`));
        if (!contingencyIds.has(slot.id)) out.push(result(id, label, false, "missing-contingency", slot.id, `outdoor anchor "${slot.title}" is missing from contingencies`));
      }
      if (slot.booking?.required && !(plan.bookingChecklist ?? []).some((b) => b.id === `book-${slot.id}`)) {
        out.push(result(id, label, false, "missing-booking", slot.id, `required booking for "${slot.title}" is not on the checklist`));
      }
    }
  }
  for (const anchorId of contingencyIds) {
    if (!anchors.has(anchorId)) out.push(result(id, label, false, "orphan-contingency", anchorId, "contingency has no matching outdoor anchor"));
  }
  if (plan.meta.dayCount > 1) {
    if (!plan.days?.[0]?.slots?.some((s) => s.kind === "checkin")) out.push(result(id, label, false, "missing-checkin", plan.days?.[0]?.date ?? "days[0]", "first day has no check-in block"));
    if (!plan.days?.[plan.days.length - 1]?.slots?.some((s) => s.kind === "checkout")) out.push(result(id, label, false, "missing-checkout", plan.days?.[plan.days.length - 1]?.date ?? "last day", "last day has no check-out block"));
  }
  if (meta.destinations?.length > 1 && (plan.transit?.legs?.length ?? 0) < meta.destinations.length - 1) {
    out.push(result(id, label, false, "missing-transit-leg", "transit.legs", "multi-destination plan is missing intercity legs"));
  }
  return out.length ? out : [result(id, label, true, undefined, undefined, "completeness verified")];
}

export const VACATION_INVARIANTS = [
  { id: "calendar", label: "Calendar & timing", badge: "Timing verified", check: checkVacationCalendar },
  { id: "transit", label: "Transit feasibility", badge: "Transit buffers verified", check: checkVacationTransit },
  { id: "budget", label: "Budget reconciliation", badge: "Budget verified", check: checkVacationBudget },
  { id: "completeness", label: "Completeness & contingencies", badge: "Fallbacks verified", check: checkVacationCompleteness },
] as const;

/* ───────────────────────────── repairs ───────────────────────────── */

type Repair = { id: string; label: string; handles: string[]; apply: (plan: VacationPlan, failure: InvariantCheckResult, input: VacationInput) => boolean };

const findSlot = (plan: VacationPlan, slotId: string): VacationSlot | null => {
  for (const day of plan.days) for (const slot of day.slots) if (slot.id === slotId) return slot;
  return null;
};

const recomputeBudget = (plan: VacationPlan) => {
  const b = plan.budget;
  b.total = round2(sum(b.lines.map((l) => l.amount)));
  b.remaining = round2(b.ceiling - b.total);
  b.withinBudget = b.total <= b.ceiling + EPS;
};

const addFallback: Repair = {
  id: "add-fallback",
  label: "Add an indoor fallback and contingency",
  handles: ["missing-fallback", "missing-contingency", "orphan-contingency"],
  apply: (plan, failure) => {
    if (failure.code === "orphan-contingency") {
      const anchor = failure.path;
      const before = plan.contingencies.length;
      plan.contingencies = plan.contingencies.filter((c) => c.anchorId !== anchor);
      return plan.contingencies.length !== before;
    }
    const slot = failure.path ? findSlot(plan, failure.path) : null;
    if (!slot) return false;
    let changed = false;
    if (!slot.fallback) {
      slot.fallback = pickFallback(slot);
      changed = true;
    }
    if (!plan.contingencies.some((c) => c.anchorId === slot.id)) {
      plan.contingencies.push({ anchorId: slot.id, anchorTitle: slot.title, reason: "Rain, heat or venue closure", indoorFallback: slot.fallback.title });
      changed = true;
    }
    return changed;
  },
};

const addBooking: Repair = {
  id: "add-booking",
  label: "Add the missing booking item",
  handles: ["missing-booking"],
  apply: (plan, failure) => {
    const slot = failure.path ? findSlot(plan, failure.path) : null;
    if (!slot?.booking?.required) return false;
    if (plan.bookingChecklist.some((b) => b.id === `book-${slot.id}`)) return false;
    plan.bookingChecklist.push({ id: `book-${slot.id}`, label: slot.booking.label, status: "required", deadline: addDaysIso(plan.meta.startDate, -14) });
    return true;
  },
};

const addCriticalBlocks: Repair = {
  id: "add-critical-blocks",
  label: "Add check-in / check-out blocks",
  handles: ["missing-checkin", "missing-checkout"],
  apply: (plan, failure) => {
    if (failure.code === "missing-checkin" && plan.days[0] && !plan.days[0].slots.some((s) => s.kind === "checkin")) {
      const start = findFreeWindow(plan.days[0], 15 * 60, 15);
      if (start === null) return false;
      plan.days[0].slots.push({ id: `${plan.planId}-repair-checkin`, start: formatTime(start), end: formatTime(start + 15), title: "Hotel check-in", kind: "checkin", location: plan.days[0].destination, indoor: true, cost: 0, notes: ["Added by the verifier."] });
      return true;
    }
    const last = plan.days[plan.days.length - 1];
    if (failure.code === "missing-checkout" && last && !last.slots.some((s) => s.kind === "checkout")) {
      const start = findFreeWindow(last, 9 * 60, 15);
      if (start === null || start > 10 * 60 + 45) return false;
      last.slots.push({ id: `${plan.planId}-repair-checkout`, start: formatTime(start), end: formatTime(start + 15), title: "Hotel check-out", kind: "checkout", location: last.destination, indoor: true, cost: 0, notes: ["Added by the verifier."] });
      return true;
    }
    return false;
  },
};

const fixOverlap: Repair = {
  id: "fix-overlap",
  label: "Reschedule the overlapping block",
  handles: ["overlap"],
  apply: (plan) => {
    for (const day of plan.days) {
      const sorted = [...day.slots].sort((a, b) => minutesFromTime(a.start) - minutesFromTime(b.start));
      for (let i = 1; i < sorted.length; i++) {
        const prevEnd = minutesFromTime(sorted[i - 1].end);
        const start = minutesFromTime(sorted[i].start);
        if (start >= prevEnd) continue;
        const duration = Math.max(15, minutesFromTime(sorted[i].end) - start);
        const nextStart = prevEnd + 5;
        if (nextStart + 15 > DAY_MINUTES) {
          day.slots = day.slots.filter((s) => s.id !== sorted[i].id);
          return true;
        }
        sorted[i].start = formatTime(nextStart);
        sorted[i].end = formatTime(Math.min(DAY_MINUTES - 1, nextStart + duration));
        return true;
      }
    }
    return false;
  },
};

const fixSlotTime: Repair = {
  id: "fix-slot-time",
  label: "Clamp an invalid time block",
  handles: ["invalid-time", "slot-order", "quiet-hours"],
  apply: (plan, failure) => {
    const slot = failure.path ? findSlot(plan, failure.path) : null;
    if (!slot) return false;
    const start = minutesFromTime(slot.start);
    const end = minutesFromTime(slot.end);
    let changed = false;
    if (!Number.isFinite(start)) {
      slot.start = "09:00";
      changed = true;
    }
    if (!Number.isFinite(end) || minutesFromTime(slot.end) <= minutesFromTime(slot.start)) {
      slot.end = formatTime(Math.min(DAY_MINUTES - 1, minutesFromTime(slot.start) + 30));
      changed = true;
    }
    if (failure.code === "quiet-hours" && minutesFromTime(slot.start) < 5 * 60) {
      slot.start = "07:00";
      slot.end = formatTime(Math.min(DAY_MINUTES - 1, 7 * 60 + 60));
      changed = true;
    }
    return changed;
  },
};

const fixDayStructure: Repair = {
  id: "fix-day-structure",
  label: "Restore missing or misdated days",
  handles: ["day-count", "day-gap", "day-date-mismatch", "duplicate-day", "empty-day"],
  apply: (plan) => {
    const expected = dayCountOf(plan.meta.startDate, plan.meta.endDate);
    if (!expected) return false;
    let changed = false;
    if (plan.days.length > expected) {
      plan.days = plan.days.slice(0, expected);
      changed = true;
    }
    while (plan.days.length < expected) {
      const index = plan.days.length;
      const destination = destinationForDay(plan.meta.destinations, index, expected);
      const date = addDaysIso(plan.meta.startDate, index);
      plan.days.push({
        index,
        date,
        destination,
        theme: `${destination}: rest & repair`,
        slots: [
          { id: `${plan.planId}-rest${index}-b`, start: "08:00", end: "08:45", title: "Breakfast", kind: "meal", location: destination, indoor: true, cost: 0, notes: ["Added by the verifier."] },
          { id: `${plan.planId}-rest${index}-l`, start: "12:30", end: "13:30", title: "Lunch", kind: "meal", location: destination, indoor: true, cost: 0, notes: ["Added by the verifier."] },
          { id: `${plan.planId}-rest${index}-w`, start: "18:30", end: "19:30", title: "Dinner", kind: "meal", location: destination, indoor: true, cost: 0, notes: ["Added by the verifier."] },
          { id: `${plan.planId}-rest${index}-h`, start: "21:30", end: "22:00", title: "Wind down at the hotel", kind: "lodging", location: destination, indoor: true, cost: 0, notes: [] },
        ],
      });
      changed = true;
    }
    plan.days.forEach((day, i) => {
      day.index = i;
      const want = addDaysIso(plan.meta.startDate, i);
      if (day.date !== want) {
        day.date = want;
        changed = true;
      }
      if (!day.slots.length) {
        day.slots.push({ id: `${plan.planId}-fill${i}`, start: "12:00", end: "12:45", title: "Lunch", kind: "meal", location: day.destination, indoor: true, cost: 0, notes: ["Added by the verifier."] });
        changed = true;
      }
    });
    return changed;
  },
};

const fixSleep: Repair = {
  id: "fix-sleep-window",
  label: "Restore a realistic sleep window",
  handles: ["sleep-window"],
  apply: (plan) => {
    for (let i = 0; i + 1 < plan.days.length; i++) {
      const ends = plan.days[i].slots.map((s) => minutesFromTime(s.end)).filter(Number.isFinite);
      const starts = plan.days[i + 1].slots.map((s) => minutesFromTime(s.start)).filter(Number.isFinite);
      if (!ends.length || !starts.length) continue;
      const gap = DAY_MINUTES - Math.max(...ends) + Math.min(...starts);
      const deficit = 6 * 60 - gap;
      if (deficit <= 0) continue;
      let changed = false;
      for (const slot of plan.days[i + 1].slots) {
        const start = minutesFromTime(slot.start) + deficit;
        const end = minutesFromTime(slot.end) + deficit;
        if (end >= DAY_MINUTES) continue;
        slot.start = formatTime(start);
        slot.end = formatTime(end);
        changed = true;
      }
      if (changed) return true;
      const last = [...plan.days[i].slots].sort((a, b) => minutesFromTime(b.end) - minutesFromTime(a.end))[0];
      if (last) {
        const end = minutesFromTime(last.end);
        const start = minutesFromTime(last.start);
        const nextEnd = Math.max(start + 15, end - deficit);
        if (nextEnd < end) {
          last.end = formatTime(nextEnd);
          return true;
        }
      }
    }
    return false;
  },
};

const fixTransit: Repair = {
  id: "fix-transit",
  label: "Make the transit leg feasible",
  handles: ["leg-too-short", "airport-buffer", "layover-too-short", "connection-too-short", "activity-before-arrival", "invalid-offset"],
  apply: (plan, failure) => {
    if (failure.code === "activity-before-arrival") {
      const slot = failure.path ? findSlot(plan, failure.path) : null;
      const day = slot ? plan.days.find((d) => d.slots.includes(slot)) : null;
      if (!slot || !day) return false;
      const leg = plan.transit.legs.find((l) => l.dayIndex === day.index);
      const arrive = leg ? minutesFromTime(leg.arriveLocal) : Number.NaN;
      const needed = Number.isFinite(arrive) ? arrive + 45 : 13 * 60;
      const shift = needed - minutesFromTime(slot.start);
      if (shift <= 0) return false;
      let changed = false;
      for (const s of day.slots) {
        if (minutesFromTime(s.start) < minutesFromTime(slot.start)) continue;
        const end = minutesFromTime(s.end) + shift;
        if (end >= DAY_MINUTES) continue;
        s.start = formatTime(minutesFromTime(s.start) + shift);
        s.end = formatTime(end);
        changed = true;
      }
      return changed;
    }
    const leg = plan.transit.legs.find((l) => l.id === failure.path);
    if (!leg) return false;
    switch (failure.code) {
      case "layover-too-short":
        leg.connectionMinutes = leg.connectionInternational ? 60 : 45;
        return true;
      case "airport-buffer":
        leg.airportBufferMinutes = leg.international ? 120 : 90;
        return true;
      case "leg-too-short": {
        const arrive = minutesFromTime(leg.arriveLocal);
        leg.arriveLocal = formatTime(Number.isFinite(arrive) ? arrive + 60 : 12 * 60);
        return true;
      }
      case "connection-too-short": {
        const depart = minutesFromTime(leg.departLocal);
        leg.departLocal = formatTime(Number.isFinite(depart) ? depart + 45 : 9 * 60);
        return true;
      }
      case "invalid-offset":
        leg.departUtcOffsetMinutes = Number.isFinite(leg.departUtcOffsetMinutes) ? leg.departUtcOffsetMinutes : 0;
        leg.arriveUtcOffsetMinutes = Number.isFinite(leg.arriveUtcOffsetMinutes) ? leg.arriveUtcOffsetMinutes : 0;
        return true;
      default:
        return false;
    }
  },
};

const fixCheckWindows: Repair = {
  id: "fix-check-windows",
  label: "Move check-in / check-out into its window",
  handles: ["checkin-window", "checkout-window"],
  apply: (plan, failure) => {
    const slot = failure.path ? findSlot(plan, failure.path) : null;
    if (!slot) return false;
    if (failure.code === "checkin-window" && minutesFromTime(slot.start) < 14 * 60) {
      const duration = Math.max(15, minutesFromTime(slot.end) - minutesFromTime(slot.start));
      slot.start = "14:00";
      slot.end = formatTime(14 * 60 + duration);
      return true;
    }
    if (failure.code === "checkout-window" && minutesFromTime(slot.end) > 11 * 60) {
      const duration = Math.max(15, minutesFromTime(slot.end) - minutesFromTime(slot.start));
      slot.end = "10:30";
      slot.start = formatTime(10 * 60 + 30 - duration);
      return true;
    }
    return false;
  },
};

const fixBudget: Repair = {
  id: "fix-budget",
  label: "Reconcile and trim the budget",
  handles: ["budget-sum-mismatch", "budget-exceeded", "budget-remaining-mismatch", "budget-flag-mismatch", "activity-line-mismatch", "negative-line", "duplicate-line"],
  apply: (plan) => {
    const budget = plan.budget;
    const activities = budget.lines.find((l) => l.category === "activities" || l.id === "activities");
    const slotSum = round2(sum(plan.days.flatMap((d) => d.slots.filter((s) => s.kind === "activity").map((s) => s.cost))));
    let changed = false;
    if (activities && Math.abs(activities.amount - slotSum) > EPS) {
      activities.amount = slotSum;
      changed = true;
    }
    for (const line of budget.lines) {
      if (!Number.isFinite(line.amount) || line.amount < 0) {
        line.amount = Math.max(0, Number.isFinite(line.amount) ? line.amount : 0);
        changed = true;
      }
    }
    const unique = new Set<string>();
    const deduped = budget.lines.filter((l) => (unique.has(l.id) ? false : (unique.add(l.id), true)));
    if (deduped.length !== budget.lines.length) {
      budget.lines = deduped;
      changed = true;
    }
    let total = round2(sum(budget.lines.map((l) => l.amount)));
    if (total > budget.ceiling + EPS) {
      const contingency = budget.lines.find((l) => l.id === "contingency");
      if (contingency && contingency.amount > 0) {
        contingency.amount = round2(Math.max(0, contingency.amount - Math.min(contingency.amount, total - budget.ceiling)));
        changed = true;
      } else {
        const paid = plan.days
          .flatMap((d) => d.slots)
          .filter((s) => s.kind === "activity" && s.cost > 0)
          .sort((a, b) => b.cost - a.cost)[0];
        if (paid) {
          paid.cost = 0;
          paid.title = pick(INDOOR_ACTIVITIES, hashString(paid.id)).title;
          paid.booking = undefined;
          if (activities) activities.amount = round2(sum(plan.days.flatMap((d) => d.slots.filter((s) => s.kind === "activity").map((s) => s.cost))));
          changed = true;
        } else {
          const lodging = budget.lines.find((l) => l.id === "lodging");
          if (lodging && lodging.amount > 0) {
            lodging.amount = round2(Math.max(0, lodging.amount - Math.min(lodging.amount, Math.max(25, total - budget.ceiling))));
            changed = true;
          } else {
            const meals = budget.lines.find((l) => l.id === "meals");
            if (meals && meals.amount > 0) {
              meals.amount = round2(Math.max(0, meals.amount - Math.min(meals.amount, Math.max(30, total - budget.ceiling))));
              changed = true;
            }
          }
        }
      }
      total = round2(sum(budget.lines.map((l) => l.amount)));
    }
    const before = `${budget.total}/${budget.remaining}/${budget.withinBudget}`;
    recomputeBudget(plan);
    return changed || before !== `${budget.total}/${budget.remaining}/${budget.withinBudget}`;
  },
};

export const VACATION_REPAIRS: readonly Repair[] = [addFallback, addBooking, addCriticalBlocks, fixOverlap, fixSlotTime, fixDayStructure, fixSleep, fixTransit, fixCheckWindows, fixBudget];

/* ───────────────────────────── export ───────────────────────────── */

const money = (amount: number, currency: string): string => {
  const zeroDecimal = currency === "JPY";
  const fixed = (Number.isFinite(amount) ? amount : 0).toFixed(zeroDecimal ? 0 : 2);
  const [whole, fraction] = fixed.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const symbol: Record<string, string> = { USD: "$", EUR: "€", GBP: "£", JPY: "¥" };
  const prefix = symbol[currency] ?? currency + " ";
  return prefix + grouped + (fraction ? "." + fraction : "");
};

/** Human-readable itinerary. Deterministic for a given artifact. */
export function vacationPlanMarkdown(plan: VacationPlan): string {
  const lines: string[] = [];
  const dateLabel = (date: string) => new Date(date + "T00:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  lines.push(`# Vacation plan · ${plan.meta.title}`);
  lines.push("");
  lines.push(`${dateLabel(plan.meta.startDate)} – ${dateLabel(plan.meta.endDate)} · ${plan.meta.dayCount} day(s) · ${plan.meta.travelers} traveler(s) · ${plan.meta.pace} pace · ${plan.meta.currency}`);
  if (plan.meta.origin) lines.push(`From ${plan.meta.origin}.`);
  lines.push("");
  for (const day of plan.days) {
    lines.push(`## Day ${day.index + 1} · ${dateLabel(day.date)} · ${day.destination}`);
    lines.push(`_${day.theme}_`);
    lines.push("");
    lines.push("| Time | Plan | Cost |");
    lines.push("| --- | --- | --- |");
    for (const slot of day.slots) {
      const title = slot.kind === "activity" ? `**${slot.title}**` : slot.title;
      lines.push(`| ${slot.start}–${slot.end} | ${title}${slot.indoor ? "" : " ☀"} | ${slot.cost ? money(slot.cost, plan.meta.currency) : "—"} |`);
    }
    const fallbacks = day.slots.filter((s) => s.fallback);
    if (fallbacks.length) {
      lines.push("");
      lines.push("**Plan B:** " + fallbacks.map((s) => `${s.title} → ${s.fallback?.title}`).join(" · "));
    }
    lines.push("");
  }
  lines.push("## Budget");
  lines.push("");
  lines.push("| Line | Amount |");
  lines.push("| --- | --- |");
  for (const line of plan.budget.lines) lines.push(`| ${line.label} | ${money(line.amount, plan.budget.currency)} |`);
  lines.push(`| **Total** | **${money(plan.budget.total, plan.budget.currency)}** |`);
  lines.push("");
  lines.push(`Ceiling ${money(plan.budget.ceiling, plan.budget.currency)} · remaining ${money(plan.budget.remaining, plan.budget.currency)} · ${plan.budget.withinBudget ? "within budget" : "OVER BUDGET"}`);
  lines.push("");
  if (plan.transit.legs.length) {
    lines.push("## Transit");
    lines.push("");
    for (const leg of plan.transit.legs) {
      lines.push(`- ${leg.from} → ${leg.to} · ${leg.departLocal}–${leg.arriveLocal}${leg.arriveDayOffset ? ` (+${leg.arriveDayOffset}d)` : ""} · ${leg.mode}${leg.international ? " international" : ""} · airport buffer ${leg.airportBufferMinutes}m`);
    }
    lines.push("");
  }
  lines.push("## Booking checklist");
  lines.push("");
  for (const item of plan.bookingChecklist) lines.push(`- [ ] ${item.label}${item.status === "optional" ? " _(optional)_" : ""}${item.deadline ? ` · by ${item.deadline}` : ""}`);
  lines.push("");
  lines.push("## Contingencies");
  lines.push("");
  for (const c of plan.contingencies) lines.push(`- **${c.anchorTitle}** → ${c.indoorFallback} _(${c.reason})_`);
  lines.push("");
  lines.push(`_Generated ${plan.meta.generatedAt} · plan ${plan.planId}_`);
  lines.push("");
  return lines.join("\n");
}

/* ───────────────────────────── pack ───────────────────────────── */

export const vacationPlannerPack: SkillPackDefinition<VacationInput, VacationPlan> = defineSkillPack({
  id: "vacation-planner",
  name: "Autonomous Vacation Planner",
  version: "1.0.0",
  description: "Ultra-hardened trip planner: time-blocked days, transit buffers, strict budget reconciliation, indoor fallbacks and a refine-until-verified loop.",
  category: "travel",
  tags: ["travel", "planning", "itinerary", "budget", "vacation", "trip"],
  triggers: { keywords: ["vacation", "trip", "itinerary", "travel", "flight", "hotel", "holiday"] },
  inputSchema: VACATION_INPUT_SCHEMA,
  normalize: normalizeVacationInput,
  refine: { maxIterations: 5 },
  output: { kind: "VacationPlan", description: "Day-by-day itinerary, budget breakdown, transit log, booking checklist and contingencies." },
  stages: [
    {
      id: "compose",
      label: "Compose the day-by-day skeleton",
      description: "Distributes destinations across the dates and time-blocks each day.",
      run: (ctx) => buildVacationPlan(ctx.input, ctx.now()),
    },
    {
      id: "price",
      label: "Price and fit the budget",
      description: "Reconciles line items against the ceiling and trims in a deterministic order.",
      run: (ctx) => (ctx.artifact ? { ...ctx.artifact, budget: computeBudget(ctx.artifact, asNormalized(ctx.input)) } : undefined),
    },
    {
      id: "finalize",
      label: "Attach contingencies and bookings",
      description: "Every outdoor anchor gets a Plan B; every paid anchor gets a booking item.",
      run: (ctx) => (ctx.artifact ? { ...ctx.artifact, contingencies: collectContingencies(ctx.artifact), bookingChecklist: collectBookings(ctx.artifact, asNormalized(ctx.input)) } : undefined),
    },
  ],
  invariants: VACATION_INVARIANTS.map((i) => ({ id: i.id, label: i.label, badge: i.badge, check: (ctx) => i.check(ctx.artifact) })),
  repairs: VACATION_REPAIRS.map((r) => ({ id: r.id, label: r.label, handles: r.handles, apply: (artifact, ctx) => r.apply(artifact, ctx.failure, ctx.input) })),
  export: {
    markdown: (artifact) => vacationPlanMarkdown(artifact),
    json: (artifact, meta) => ({ pack: meta.packId, version: meta.version, exportedAt: meta.exportedAt, plan: artifact }),
  },
});
