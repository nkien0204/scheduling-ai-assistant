import { describe, expect, it } from "vitest";
import {
  assignLanes,
  dayNumber,
  findClashes,
  findNextUp,
  formatCountdown,
  groupByDay,
  hourFraction,
  monthGridDays,
  startOfWeek,
  statsForRange,
  weekdayIndex,
  zonedMidnightMs,
  zonedParts,
} from "./scheduleMath";

const TZ = "Asia/Ho_Chi_Minh"; // fixed UTC+7, no DST

describe("zonedParts", () => {
  it("reads wall-clock parts in the target zone", () => {
    // 2026-12-19T23:32:00+07:00 == 2026-12-19T16:32:00Z
    const parts = zonedParts(Date.UTC(2026, 11, 19, 16, 32), TZ);
    expect(parts).toEqual({ year: 2026, month: 12, day: 19, hour: 23, minute: 32 });
  });
});

describe("dayNumber / weekdayIndex / startOfWeek", () => {
  it("gives a stable, comparable day index", () => {
    const d1 = dayNumber({ year: 2026, month: 12, day: 19 });
    const d2 = dayNumber({ year: 2026, month: 12, day: 20 });
    expect(d2).toBe(d1 + 1);
  });

  it("2026-12-21 is a Monday (weekdayIndex 0)", () => {
    const monday = dayNumber({ year: 2026, month: 12, day: 21 });
    expect(weekdayIndex(monday)).toBe(0);
    expect(startOfWeek(monday)).toBe(monday);
  });

  it("finds Monday for a mid-week day", () => {
    const thursday = dayNumber({ year: 2026, month: 12, day: 24 });
    const monday = dayNumber({ year: 2026, month: 12, day: 21 });
    expect(startOfWeek(thursday)).toBe(monday);
  });
});

describe("hourFraction", () => {
  it("converts hour/minute to a fractional hour", () => {
    expect(hourFraction({ hour: 18, minute: 30 })).toBe(18.5);
  });
});

describe("monthGridDays", () => {
  it("returns a whole number of weeks covering the month", () => {
    const days = monthGridDays(2026, 12);
    expect(days.length % 7).toBe(0);
    const firstOfMonth = dayNumber({ year: 2026, month: 12, day: 1 });
    const lastOfMonth = dayNumber({ year: 2026, month: 12, day: 31 });
    expect(days[0]).toBeLessThanOrEqual(firstOfMonth);
    expect(days[days.length - 1]).toBeGreaterThanOrEqual(lastOfMonth);
    expect(days).toContain(firstOfMonth);
    expect(days).toContain(lastOfMonth);
  });

  it("starts every row on a Monday", () => {
    const days = monthGridDays(2027, 2);
    for (let i = 0; i < days.length; i += 7) expect(weekdayIndex(days[i]!)).toBe(0);
  });
});

describe("overlaps / findClashes", () => {
  const a = { id: "a", startMs: 1000, endMs: 2000 };
  const b = { id: "b", startMs: 1500, endMs: 2500 };
  const c = { id: "c", startMs: 3000, endMs: 4000 };

  it("flags only the items that actually overlap", () => {
    expect(findClashes([a, b, c])).toEqual(new Set(["a", "b"]));
  });

  it("touching but not overlapping items are not a clash", () => {
    const d = { id: "d", startMs: 2000, endMs: 3000 };
    expect(findClashes([a, d])).toEqual(new Set());
  });
});

describe("assignLanes", () => {
  it("gives overlapping items distinct lanes", () => {
    const a = { id: "a", startMs: 0, endMs: 100 };
    const b = { id: "b", startMs: 50, endMs: 150 };
    const lanes = assignLanes([a, b]);
    expect(lanes.get("a")).toBe(0);
    expect(lanes.get("b")).toBe(1);
  });

  it("reuses a lane once it frees up", () => {
    const a = { id: "a", startMs: 0, endMs: 100 };
    const b = { id: "b", startMs: 50, endMs: 150 };
    const c = { id: "c", startMs: 200, endMs: 300 };
    const lanes = assignLanes([a, b, c]);
    expect(lanes.get("c")).toBe(0);
  });

  it("non-overlapping items all share lane 0", () => {
    const a = { id: "a", startMs: 0, endMs: 100 };
    const b = { id: "b", startMs: 200, endMs: 300 };
    const lanes = assignLanes([a, b]);
    expect(lanes.get("a")).toBe(0);
    expect(lanes.get("b")).toBe(0);
  });
});

describe("findNextUp", () => {
  const past = { id: "past", startMs: 0, endMs: 100 };
  const live = { id: "live", startMs: 100, endMs: 300 };
  const upcoming = { id: "upcoming", startMs: 400, endMs: 500 };

  it("picks the currently live item over a future one", () => {
    const result = findNextUp([past, live, upcoming], 200);
    expect(result?.current.id).toBe("live");
    expect(result?.next?.id).toBe("upcoming");
  });

  it("picks the next upcoming item when nothing is live", () => {
    const result = findNextUp([past, upcoming], 350);
    expect(result?.current.id).toBe("upcoming");
    expect(result?.next).toBeNull();
  });

  it("returns null once everything is in the past", () => {
    expect(findNextUp([past], 1000)).toBeNull();
  });
});

describe("groupByDay", () => {
  it("buckets items by their local-zone calendar day", () => {
    const itemLate = { id: "late", startMs: Date.UTC(2026, 11, 19, 18, 0), endMs: Date.UTC(2026, 11, 19, 19, 0) }; // 01:00 +07 next day
    const itemEarly = { id: "early", startMs: Date.UTC(2026, 11, 19, 10, 0), endMs: Date.UTC(2026, 11, 19, 11, 0) }; // 17:00 +07 same day
    const groups = groupByDay([itemLate, itemEarly], TZ);
    const day19 = dayNumber({ year: 2026, month: 12, day: 19 });
    const day20 = dayNumber({ year: 2026, month: 12, day: 20 });
    expect(groups.get(day19)?.map((i) => i.id)).toEqual(["early"]);
    expect(groups.get(day20)?.map((i) => i.id)).toEqual(["late"]);
  });
});

describe("zonedMidnightMs", () => {
  it("matches local midnight for a fixed UTC+7 zone", () => {
    const dn = dayNumber({ year: 2026, month: 12, day: 19 });
    const ms = zonedMidnightMs(dn, TZ);
    expect(ms).toBe(Date.UTC(2026, 11, 19, 0, 0) - 7 * 3_600_000);
  });
});

describe("statsForRange", () => {
  it("counts items and sums hours within [start, end)", () => {
    const items = [
      { id: "a", startMs: 1000, endMs: 1000 + 3_600_000 },
      { id: "b", startMs: 5000, endMs: 5000 + 1_800_000 },
      { id: "outside", startMs: 999_999_999, endMs: 999_999_999 + 1000 },
    ];
    const { count, hours } = statsForRange(items, 0, 10_000);
    expect(count).toBe(2);
    expect(hours).toBeCloseTo(1.5, 5);
  });
});

describe("formatCountdown", () => {
  it("splits a duration into days/hours/minutes/seconds", () => {
    const oneDayTwoHoursThreeMinFourSec = ((1 * 24 + 2) * 60 + 3) * 60 + 4;
    expect(formatCountdown(oneDayTwoHoursThreeMinFourSec * 1000)).toEqual({ days: 1, hours: 2, minutes: 3, seconds: 4 });
  });

  it("clamps negative durations to zero", () => {
    expect(formatCountdown(-5000)).toEqual({ days: 0, hours: 0, minutes: 0, seconds: 0 });
  });
});
