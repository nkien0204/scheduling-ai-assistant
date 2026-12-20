import { z } from "zod";
import type { DateExpression, ExtractedTime } from "../schedule/resolve-datetime.js";

export const scheduleItemTypes = ["class", "exam", "meeting", "presentation", "other"] as const;
export type ScheduleItemType = (typeof scheduleItemTypes)[number];

// Every field is nullable rather than split into a discriminated union: a
// strict tool schema requires every property to be listed in "required" at
// every level, so "not applicable to this action" is expressed as null
// rather than by omitting the key. normalizeAction() below enforces which
// fields are actually required for a given `action` value — the model's
// output is untrusted input validated twice: structurally by this schema,
// then semantically by normalizeAction (CLAUDE.md rule 6: validate all model
// output with Zod before saving).
export const rawActionSchema = z.object({
  action: z.enum(["create", "update", "cancel", "ask", "query"]),
  title: z.string().nullable(),
  type: z.enum(scheduleItemTypes).nullable(),
  // Must echo one of the candidate item refs given in the prompt (update/cancel only).
  targetItemRef: z.string().nullable(),
  dateKind: z.enum(["explicit", "relativeDay", "weekday"]).nullable(),
  explicitYear: z.number().int().nullable(),
  explicitMonth: z.number().int().nullable(),
  explicitDay: z.number().int().nullable(),
  relativeOffsetDays: z.number().int().nullable(),
  weekdayIso: z.number().int().nullable(),
  weekOffset: z.number().int().nullable(),
  startHour: z.number().int().nullable(),
  startMinute: z.number().int().nullable(),
  endHour: z.number().int().nullable(),
  endMinute: z.number().int().nullable(),
  location: z.string().nullable(),
  reason: z.string().nullable(),
});
export type RawAction = z.infer<typeof rawActionSchema>;

export const extractionResultSchema = z.object({ actions: z.array(rawActionSchema) });
export type ExtractionResult = z.infer<typeof extractionResultSchema>;

export type NormalizedAction =
  | {
      action: "create";
      title: string;
      type: ScheduleItemType;
      date: DateExpression;
      startTime: ExtractedTime;
      endTime: ExtractedTime;
      location: string | null;
    }
  | {
      action: "update";
      targetItemRef: string;
      date: DateExpression | null;
      startTime: ExtractedTime | null;
      endTime: ExtractedTime | null;
    }
  | { action: "cancel"; targetItemRef: string }
  // A direct question about existing items on one specific day — answered
  // from the user's full stored schedule (CLAUDE.md rule 9's deliberate
  // exception), not scoped to this chat's own candidates like update/cancel.
  | { action: "query"; date: DateExpression }
  | { action: "ask"; reason: string };

const FALLBACK_REASON = "could not understand this message with enough confidence to act on it";

function readDateExpression(raw: RawAction): DateExpression | null {
  switch (raw.dateKind) {
    case "explicit":
      if (raw.explicitYear == null || raw.explicitMonth == null || raw.explicitDay == null) return null;
      if (raw.explicitMonth < 1 || raw.explicitMonth > 12 || raw.explicitDay < 1 || raw.explicitDay > 31) return null;
      return { kind: "explicit", year: raw.explicitYear, month: raw.explicitMonth, day: raw.explicitDay };
    case "relativeDay":
      if (raw.relativeOffsetDays == null) return null;
      return { kind: "relativeDay", offsetDays: raw.relativeOffsetDays };
    case "weekday":
      if (raw.weekdayIso == null || raw.weekOffset == null) return null;
      if (raw.weekdayIso < 1 || raw.weekdayIso > 7 || raw.weekOffset < 0 || raw.weekOffset > 1) return null;
      return { kind: "weekday", isoWeekday: raw.weekdayIso, weekOffset: raw.weekOffset };
    case null:
      return null;
  }
}

function readTime(hour: number | null, minute: number | null): ExtractedTime | null {
  if (hour == null || minute == null) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

// Enforces the fields each `action` actually requires, and that update/cancel
// reference a real candidate item (never one from another source — the
// caller only offers in-scope candidates, so an unknown ref is either a
// hallucination or an out-of-scope item; either way it becomes an "ask").
export function normalizeAction(raw: RawAction, candidateRefs: ReadonlySet<string>): NormalizedAction {
  if (raw.action === "ask") {
    return { action: "ask", reason: raw.reason?.trim() || FALLBACK_REASON };
  }

  if (raw.action === "query") {
    const date = raw.dateKind ? readDateExpression(raw) : null;
    if (!date) return { action: "ask", reason: "which date this question is about isn't clear" };
    return { action: "query", date };
  }

  if (raw.action === "cancel" || raw.action === "update") {
    if (!raw.targetItemRef || !candidateRefs.has(raw.targetItemRef)) {
      return { action: "ask", reason: "no matching item among this chat's own items" };
    }
    if (raw.action === "cancel") {
      return { action: "cancel", targetItemRef: raw.targetItemRef };
    }
    const date = raw.dateKind ? readDateExpression(raw) : null;
    if (raw.dateKind && !date) return { action: "ask", reason: "the date given isn't valid" };
    const startTime = raw.startHour != null ? readTime(raw.startHour, raw.startMinute) : null;
    if (raw.startHour != null && !startTime) return { action: "ask", reason: "the start time given isn't valid" };
    const endTime = raw.endHour != null ? readTime(raw.endHour, raw.endMinute) : null;
    if (raw.endHour != null && !endTime) return { action: "ask", reason: "the end time given isn't valid" };
    return { action: "update", targetItemRef: raw.targetItemRef, date, startTime, endTime };
  }

  // create
  const date = readDateExpression(raw);
  const startTime = readTime(raw.startHour, raw.startMinute);
  const endTime = readTime(raw.endHour, raw.endMinute);
  if (!raw.title?.trim() || !raw.type) return { action: "ask", reason: "missing title or type" };
  if (!date) return { action: "ask", reason: "no date given" };
  if (!startTime) return { action: "ask", reason: "no start time given" };
  if (!endTime) return { action: "ask", reason: "no end time given" };
  return { action: "create", title: raw.title.trim(), type: raw.type, date, startTime, endTime, location: raw.location };
}
