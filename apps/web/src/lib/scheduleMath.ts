// Pure calendar/overlap math for the dashboard (F4). No DOM, no fetching —
// CLAUDE.md rule 6: code decides facts, components only render them.

export const DAY_MS = 86_400_000;

export interface ZonedParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number;
  minute: number;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    formatterCache.set(timeZone, formatter);
  }
  return formatter;
}

export function zonedParts(epochMs: number, timeZone: string): ZonedParts {
  const parts = partsFormatter(timeZone).formatToParts(epochMs);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute") };
}

// A nominal, zone-agnostic day index (like a Julian day): comparable, and
// stable to do weekday/calendar-grid arithmetic on.
export function dayNumber(parts: Pick<ZonedParts, "year" | "month" | "day">): number {
  return Math.floor(Date.UTC(parts.year, parts.month - 1, parts.day) / DAY_MS);
}

export function hourFraction(parts: Pick<ZonedParts, "hour" | "minute">): number {
  return parts.hour + parts.minute / 60;
}

// Monday = 0 .. Sunday = 6
export function weekdayIndex(dn: number): number {
  const utcDay = new Date(dn * DAY_MS).getUTCDay(); // Sun=0..Sat=6
  return (utcDay + 6) % 7;
}

export function startOfWeek(dn: number): number {
  return dn - weekdayIndex(dn);
}

// A UTC-anchored Date representing a nominal day — format it with an explicit
// `timeZone: "UTC"` Intl formatter so it isn't re-shifted by the caller's zone.
export function dayNumberToDate(dn: number): Date {
  return new Date(dn * DAY_MS);
}

function tzOffsetMinutes(epochMs: number, timeZone: string): number {
  const p = zonedParts(epochMs, timeZone);
  const asIfUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return (asIfUtc - epochMs) / 60_000;
}

// The epoch instant of local midnight (00:00) for a nominal day in a given zone.
export function zonedMidnightMs(dn: number, timeZone: string): number {
  const approx = dn * DAY_MS;
  return approx - tzOffsetMinutes(approx, timeZone) * 60_000;
}

export function monthGridDays(year: number, month: number): number[] {
  const firstOfMonth = dayNumber({ year, month, day: 1 });
  const start = startOfWeek(firstOfMonth);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const lastOfMonth = dayNumber({ year, month, day: daysInMonth });
  const end = lastOfMonth + (6 - weekdayIndex(lastOfMonth));
  const days: number[] = [];
  for (let dn = start; dn <= end; dn++) days.push(dn);
  return days;
}

export interface TimedItem {
  id: string;
  startMs: number;
  endMs: number;
}

export function overlaps(a: TimedItem, b: TimedItem): boolean {
  return a.startMs < b.endMs && b.startMs < a.endMs;
}

// Ids of every item that overlaps at least one other item in the list.
export function findClashes<T extends TimedItem>(items: T[]): Set<string> {
  const clashed = new Set<string>();
  for (const [i, a] of items.entries()) {
    for (const b of items.slice(i + 1)) {
      if (overlaps(a, b)) {
        clashed.add(a.id);
        clashed.add(b.id);
      }
    }
  }
  return clashed;
}

// Assigns each item a lane (0, 1, 2…) so overlapping items can be drawn side
// by side instead of on top of each other.
export function assignLanes<T extends TimedItem>(items: T[]): Map<string, number> {
  const sorted = [...items].sort((a, b) => a.startMs - b.startMs);
  const lanes = new Map<string, number>();
  for (const [i, item] of sorted.entries()) {
    const used = new Set<number>();
    for (const earlier of sorted.slice(0, i)) {
      const lane = lanes.get(earlier.id);
      if (lane !== undefined && overlaps(earlier, item)) used.add(lane);
    }
    let lane = 0;
    while (used.has(lane)) lane++;
    lanes.set(item.id, lane);
  }
  return lanes;
}

// The item currently in progress, or otherwise the next one to start — the
// first item (by start time) whose end is still in the future — plus the one
// right after it for a "then: …" preview.
export function findNextUp<T extends TimedItem>(items: T[], nowMs: number): { current: T; next: T | null } | null {
  const sorted = [...items].sort((a, b) => a.startMs - b.startMs);
  const idx = sorted.findIndex((item) => item.endMs > nowMs);
  if (idx === -1) return null;
  return { current: sorted[idx]!, next: sorted[idx + 1] ?? null };
}

export function groupByDay<T extends TimedItem>(items: T[], timeZone: string): Map<number, T[]> {
  const map = new Map<number, T[]>();
  for (const item of items) {
    const dn = dayNumber(zonedParts(item.startMs, timeZone));
    const bucket = map.get(dn);
    if (bucket) bucket.push(item);
    else map.set(dn, [item]);
  }
  return map;
}

export function statsForRange<T extends TimedItem>(items: T[], startMs: number, endMs: number): { count: number; hours: number } {
  const inRange = items.filter((item) => item.startMs >= startMs && item.startMs < endMs);
  const hours = inRange.reduce((sum, item) => sum + (item.endMs - item.startMs) / 3_600_000, 0);
  return { count: inRange.length, hours };
}

export interface Countdown {
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
}

export function formatCountdown(remainingMs: number): Countdown {
  const totalSeconds = Math.max(0, Math.floor(remainingMs / 1000));
  return {
    days: Math.floor(totalSeconds / 86_400),
    hours: Math.floor((totalSeconds % 86_400) / 3600),
    minutes: Math.floor((totalSeconds % 3600) / 60),
    seconds: totalSeconds % 60,
  };
}
