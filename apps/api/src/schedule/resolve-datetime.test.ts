// Pure date-arithmetic unit tests for the "code decides facts" half of F3
// (CLAUDE.md rule 6). Anchor matches apps/api/src/ai/extraction-fixtures.ts
// (Monday 2026-12-14, Asia/Ho_Chi_Minh) so the weekday math here double-checks
// the start/end values hand-computed in that fixture file.
import { describe, expect, it } from "vitest";
import { getZonedNowParts, resolveDateExpression, utcIsoToZonedParts, zonedTimeToUtcIso } from "./resolve-datetime.js";

const TZ = "Asia/Ho_Chi_Minh";
const ANCHOR = new Date("2026-12-14T09:00:00+07:00"); // Monday

describe("getZonedNowParts", () => {
  it("reads the anchor's calendar date and ISO weekday in the target time zone", () => {
    expect(getZonedNowParts(ANCHOR, TZ)).toEqual({ year: 2026, month: 12, day: 14, isoWeekday: 1 });
  });
});

describe("resolveDateExpression", () => {
  const now = getZonedNowParts(ANCHOR, TZ);

  it("explicit date passes through unchanged", () => {
    expect(resolveDateExpression({ kind: "explicit", year: 2026, month: 12, day: 20 }, now)).toEqual({
      year: 2026,
      month: 12,
      day: 20,
    });
  });

  it("relativeDay: tomorrow (offset 1)", () => {
    expect(resolveDateExpression({ kind: "relativeDay", offsetDays: 1 }, now)).toEqual({ year: 2026, month: 12, day: 15 });
  });

  it("weekday: this week's Wednesday (matches vi-explicit-class fixture)", () => {
    expect(resolveDateExpression({ kind: "weekday", isoWeekday: 3, weekOffset: 0 }, now)).toEqual({
      year: 2026,
      month: 12,
      day: 16,
    });
  });

  it("weekday: this week's Friday (matches vi-multi-item fixture)", () => {
    expect(resolveDateExpression({ kind: "weekday", isoWeekday: 5, weekOffset: 0 }, now)).toEqual({
      year: 2026,
      month: 12,
      day: 18,
    });
  });

  it("weekday: next week's Thursday — thứ 5 tuần sau (matches vi-explicit-exam fixture)", () => {
    expect(resolveDateExpression({ kind: "weekday", isoWeekday: 4, weekOffset: 1 }, now)).toEqual({
      year: 2026,
      month: 12,
      day: 24,
    });
  });

  it("weekday: resolves to a day earlier in the same week as today correctly (Monday itself)", () => {
    expect(resolveDateExpression({ kind: "weekday", isoWeekday: 1, weekOffset: 0 }, now)).toEqual({
      year: 2026,
      month: 12,
      day: 14,
    });
  });
});

describe("zonedTimeToUtcIso / utcIsoToZonedParts round-trip", () => {
  it("converts local wall-clock time to the matching UTC instant (UTC+7, no DST)", () => {
    const iso = zonedTimeToUtcIso({ year: 2026, month: 12, day: 16 }, { hour: 7, minute: 0 }, TZ);
    expect(iso).toBe("2026-12-16T00:00:00.000Z");
  });

  it("round-trips back to the same local date and time", () => {
    const iso = zonedTimeToUtcIso({ year: 2026, month: 12, day: 24 }, { hour: 9, minute: 30 }, TZ);
    expect(utcIsoToZonedParts(iso, TZ)).toEqual({
      date: { year: 2026, month: 12, day: 24 },
      time: { hour: 9, minute: 30 },
    });
  });
});
