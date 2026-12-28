// Deterministic date/time resolution (CLAUDE.md rule 6: "Code decides facts
// ... dates. The model extracts and phrases.") Weekday/relative-week
// arithmetic is exactly what LLMs get wrong, so the model only extracts a
// structured expression here; this module turns it into an absolute instant.
//
// AM/PM-style ambiguity ("7h" with no sáng/chiều marker) is a judgment call
// that depends on context (a class time vs. a bare "lúc 7h" with nothing
// else), not a calendar fact — the model decides that and emits an "ask"
// action instead of a resolved time when it's genuinely unsure.

export type DateExpression =
  | { kind: "explicit"; year: number; month: number; day: number }
  | { kind: "relativeDay"; offsetDays: number }
  | { kind: "weekday"; isoWeekday: number; weekOffset: number }; // ISO: Mon=1..Sun=7

export type ExtractedTime = { hour: number; minute: number };

type ZonedDateParts = { year: number; month: number; day: number };
type ZonedNowParts = ZonedDateParts & { isoWeekday: number };

function getPart(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): string {
  const part = parts.find((p) => p.type === type);
  if (!part) throw new Error(`Intl.DateTimeFormat did not produce a "${type}" part`);
  return part.value;
}

function getOffsetMinutes(utcInstant: Date, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = dtf.formatToParts(utcInstant);
  const asIfUtc = Date.UTC(
    Number(getPart(parts, "year")),
    Number(getPart(parts, "month")) - 1,
    Number(getPart(parts, "day")),
    Number(getPart(parts, "hour")),
    Number(getPart(parts, "minute")),
    Number(getPart(parts, "second")),
  );
  return (asIfUtc - utcInstant.getTime()) / 60000;
}

// Converts a local wall-clock date+time in `timeZone` to a UTC instant.
// Two passes handle any fixed or DST offset correctly.
export function zonedTimeToUtcIso(date: ZonedDateParts, time: ExtractedTime, timeZone: string): string {
  const guess = Date.UTC(date.year, date.month - 1, date.day, time.hour, time.minute);
  const offset1 = getOffsetMinutes(new Date(guess), timeZone);
  const guess2 = guess - offset1 * 60000;
  const offset2 = getOffsetMinutes(new Date(guess2), timeZone);
  return new Date(guess - offset2 * 60000).toISOString();
}

const ISO_WEEKDAY_BY_SHORT_NAME: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

// "Now", expressed as calendar-date parts in `timeZone` (what weekday/relative
// date expressions are anchored against).
export function getZonedNowParts(anchorNow: Date, timeZone: string): ZonedNowParts {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  });
  const parts = dtf.formatToParts(anchorNow);
  const weekdayName = getPart(parts, "weekday");
  const isoWeekday = ISO_WEEKDAY_BY_SHORT_NAME[weekdayName];
  if (!isoWeekday) throw new Error(`Unexpected weekday from Intl: ${weekdayName}`);
  return {
    year: Number(getPart(parts, "year")),
    month: Number(getPart(parts, "month")),
    day: Number(getPart(parts, "day")),
    isoWeekday,
  };
}

function addDays(date: ZonedDateParts, days: number): ZonedDateParts {
  const utc = Date.UTC(date.year, date.month - 1, date.day) + days * 86400000;
  const d = new Date(utc);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

// Inverse of zonedTimeToUtcIso: reads a stored UTC instant back out as local
// wall-clock date+time parts, e.g. to carry over an item's existing start
// date when an update only changes the time.
export function utcIsoToZonedParts(iso: string, timeZone: string): { date: ZonedDateParts; time: ExtractedTime } {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const parts = dtf.formatToParts(new Date(iso));
  return {
    date: {
      year: Number(getPart(parts, "year")),
      month: Number(getPart(parts, "month")),
      day: Number(getPart(parts, "day")),
    },
    time: { hour: Number(getPart(parts, "hour")), minute: Number(getPart(parts, "minute")) },
  };
}

// Resolves a structured date expression against "now" (in the user's time
// zone). Weeks run Monday-Sunday: weekOffset 0 is the anchor's own week,
// weekOffset 1 is the following week.
export function resolveDateExpression(expr: DateExpression, now: ZonedNowParts): ZonedDateParts {
  switch (expr.kind) {
    case "explicit":
      return { year: expr.year, month: expr.month, day: expr.day };
    case "relativeDay":
      return addDays(now, expr.offsetDays);
    case "weekday": {
      const mondayThisWeek = addDays(now, -(now.isoWeekday - 1));
      return addDays(mondayThisWeek, (expr.isoWeekday - 1) + expr.weekOffset * 7);
    }
  }
}

// Longest item assumed to run past midnight (22:00-00:00, 23:00-06:00). An
// end further "before" the start than that is more likely a misread time.
const MAX_OVERNIGHT_MS = 8 * 3_600_000;

// Start and end instants of an item on `date`. An end at or before the start
// means the next day when that gives a plausible length; otherwise null, so
// the caller asks. Never returns an end before the start.
export function resolveTimeRange(
  date: ZonedDateParts,
  startTime: ExtractedTime,
  endTime: ExtractedTime,
  timeZone: string,
): { start: string; end: string } | null {
  const start = zonedTimeToUtcIso(date, startTime, timeZone);
  const sameDayEnd = zonedTimeToUtcIso(date, endTime, timeZone);
  if (sameDayEnd > start) return { start, end: sameDayEnd };
  const nextDayEnd = zonedTimeToUtcIso(addDays(date, 1), endTime, timeZone);
  return Date.parse(nextDayEnd) - Date.parse(start) <= MAX_OVERNIGHT_MS ? { start, end: nextDayEnd } : null;
}
