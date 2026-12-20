// normalizeAction is the second half of validating untrusted model output
// (CLAUDE.md rule 6: structural Zod schema, then semantic normalization) and
// the only place candidate-ref scoping (rule 9) is enforced for update/cancel.
import { describe, expect, it } from "vitest";
import { normalizeAction } from "./extraction-schema.js";
import { rawAction } from "../test/fixtures/raw-actions.js";

describe("normalizeAction: ask", () => {
  it("passes through a trimmed reason", () => {
    expect(normalizeAction(rawAction({ action: "ask", reason: "  no end time given  " }), new Set())).toEqual({
      action: "ask",
      reason: "no end time given",
    });
  });

  it("falls back to a generic reason when the model gave none", () => {
    expect(normalizeAction(rawAction({ action: "ask", reason: null }), new Set())).toEqual({
      action: "ask",
      reason: "could not understand this message with enough confidence to act on it",
    });
  });
});

describe("normalizeAction: query", () => {
  it("resolves the date expression for a single-day schedule question", () => {
    const result = normalizeAction(rawAction({ action: "query", dateKind: "relativeDay", relativeOffsetDays: 0 }), new Set());
    expect(result).toEqual({ action: "query", date: { kind: "relativeDay", offsetDays: 0 } });
  });

  it("asks with a specific reason when no date is given at all", () => {
    const result = normalizeAction(rawAction({ action: "query", dateKind: null }), new Set());
    expect(result).toEqual({ action: "ask", reason: "which date this question is about isn't clear" });
  });

  it("asks with a specific reason when the date given isn't valid", () => {
    const result = normalizeAction(rawAction({ action: "query", dateKind: "weekday", weekdayIso: 8, weekOffset: 0 }), new Set());
    expect(result).toEqual({ action: "ask", reason: "which date this question is about isn't clear" });
  });
});

describe("normalizeAction: create", () => {
  const validCreate = rawAction({
    action: "create",
    title: "  Giải tích 2  ",
    type: "class",
    dateKind: "weekday",
    weekdayIso: 3,
    weekOffset: 0,
    startHour: 7,
    startMinute: 0,
    endHour: 9,
    endMinute: 0,
    location: "A305",
  });

  it("accepts a fully-specified create and trims the title", () => {
    expect(normalizeAction(validCreate, new Set())).toEqual({
      action: "create",
      title: "Giải tích 2",
      type: "class",
      date: { kind: "weekday", isoWeekday: 3, weekOffset: 0 },
      startTime: { hour: 7, minute: 0 },
      endTime: { hour: 9, minute: 0 },
      location: "A305",
    });
  });

  it.each([
    ["missing title", { title: null }, "missing title or type"],
    ["blank title", { title: "   " }, "missing title or type"],
    ["missing type", { type: null }, "missing title or type"],
    ["missing dateKind", { dateKind: null }, "no date given"],
    ["out-of-range weekday", { weekdayIso: 8 }, "no date given"],
    ["out-of-range month", { dateKind: "explicit" as const, explicitYear: 2026, explicitMonth: 13, explicitDay: 1 }, "no date given"],
    ["missing end time", { endHour: null }, "no end time given"],
    ["out-of-range hour", { startHour: 24 }, "no start time given"],
  ])("asks with a specific reason instead of guessing when %s", (_label, patch, reason) => {
    const result = normalizeAction({ ...validCreate, ...patch }, new Set());
    expect(result).toEqual({ action: "ask", reason });
  });
});

describe("normalizeAction: update", () => {
  it("resolves against a known candidate ref and only applies the fields given", () => {
    const result = normalizeAction(
      rawAction({ action: "update", targetItemRef: "item-1", startHour: 8, startMinute: 0 }),
      new Set(["item-1"]),
    );
    expect(result).toEqual({
      action: "update",
      targetItemRef: "item-1",
      date: null,
      startTime: { hour: 8, minute: 0 },
      endTime: null,
    });
  });

  it("asks when the ref is not among this chat's own candidates (CLAUDE.md rule 9)", () => {
    const result = normalizeAction(rawAction({ action: "update", targetItemRef: "item-from-another-group" }), new Set(["item-1"]));
    expect(result).toEqual({ action: "ask", reason: "no matching item among this chat's own items" });
  });

  it("asks when no ref was given at all", () => {
    const result = normalizeAction(rawAction({ action: "update", targetItemRef: null }), new Set(["item-1"]));
    expect(result.action).toBe("ask");
  });

  it("asks with a specific reason when the date given isn't valid", () => {
    const result = normalizeAction(
      rawAction({ action: "update", targetItemRef: "item-1", dateKind: "weekday", weekdayIso: 8, weekOffset: 0 }),
      new Set(["item-1"]),
    );
    expect(result).toEqual({ action: "ask", reason: "the date given isn't valid" });
  });

  it("asks with a specific reason when the start time given isn't valid", () => {
    const result = normalizeAction(
      rawAction({ action: "update", targetItemRef: "item-1", startHour: 24, startMinute: 0 }),
      new Set(["item-1"]),
    );
    expect(result).toEqual({ action: "ask", reason: "the start time given isn't valid" });
  });

  it("asks with a specific reason when the end time given isn't valid", () => {
    const result = normalizeAction(
      rawAction({ action: "update", targetItemRef: "item-1", endHour: 24, endMinute: 0 }),
      new Set(["item-1"]),
    );
    expect(result).toEqual({ action: "ask", reason: "the end time given isn't valid" });
  });
});

describe("normalizeAction: cancel", () => {
  it("resolves against a known candidate ref", () => {
    expect(normalizeAction(rawAction({ action: "cancel", targetItemRef: "item-1" }), new Set(["item-1"]))).toEqual({
      action: "cancel",
      targetItemRef: "item-1",
    });
  });

  it("asks when the ref is unknown", () => {
    expect(normalizeAction(rawAction({ action: "cancel", targetItemRef: "unknown" }), new Set(["item-1"]))).toEqual({
      action: "ask",
      reason: "no matching item among this chat's own items",
    });
  });
});
