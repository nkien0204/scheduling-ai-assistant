import type { GoogleGenAI } from "@google/genai";
import { DEFAULT_TIME_ZONE } from "@scheduling/shared";
import type { CandidateItem } from "../ai/extract.js";
import { ExtractionFailedError, extractScheduleActions } from "../ai/extract.js";
import { normalizeAction } from "../ai/extraction-schema.js";
import { getServiceClient } from "../lib/supabase.js";
import type { ExtractedTime } from "./resolve-datetime.js";
import { getZonedNowParts, resolveDateExpression, utcIsoToZonedParts, zonedTimeToUtcIso } from "./resolve-datetime.js";

type ScheduleItemRow = { id: string; title: string; start: string; end: string; location: string | null };

// What happened to a message, for the caller (webhooks.ts) to turn into a
// short Zalo confirmation reply (F8). Kept free of any Zalo-specific shape —
// connector code stays in src/connectors/<name>/ (CLAUDE.md rule 3).
export type ExtractionOutcome =
  | { kind: "created"; title: string; dateLabel: string }
  | { kind: "updated"; title: string; dateLabel: string }
  | { kind: "cancelled"; title: string }
  | { kind: "answered"; text: string }
  | { kind: "asked"; reason: string };

function pad2(n: number): string {
  return n.toString().padStart(2, "0");
}

function formatDateLabel(date: { day: number; month: number }, start: ExtractedTime, end: ExtractedTime): string {
  return `${pad2(date.day)}/${pad2(date.month)} ${pad2(start.hour)}:${pad2(start.minute)}-${pad2(end.hour)}:${pad2(end.minute)}`;
}

type QueryItemRow = { title: string; start: string; end: string; location: string | null };

// CLAUDE.md rule 9's confirmed exception: a direct schedule question is
// answered from the user's FULL stored schedule across every
// connection/group — deliberately not scoped by connection_id/group_id the
// way loadCandidates() above is for create/update/cancel
// (business-requirements.md F3/F5). Still always filtered by user_id: the
// service client bypasses RLS (rule 2).
async function answerScheduleQuery(
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  dateParts: { year: number; month: number; day: number },
  timeZone: string,
): Promise<string> {
  const { data, error } = await db
    .from("schedule_items")
    .select("title, start, end, location")
    .eq("user_id", userId)
    .eq("status", "confirmed");
  if (error) throw error;

  const matches = ((data ?? []) as QueryItemRow[])
    .filter((row) => {
      const itemDate = utcIsoToZonedParts(row.start, timeZone).date;
      return itemDate.year === dateParts.year && itemDate.month === dateParts.month && itemDate.day === dateParts.day;
    })
    .sort((a, b) => a.start.localeCompare(b.start));

  const dateLabel = `${pad2(dateParts.day)}/${pad2(dateParts.month)}`;
  if (matches.length === 0) return `Không có lịch nào vào ngày ${dateLabel}.`;

  const lines = matches.map((m) => {
    const start = utcIsoToZonedParts(m.start, timeZone).time;
    const end = utcIsoToZonedParts(m.end, timeZone).time;
    const timeRange = `${pad2(start.hour)}:${pad2(start.minute)}-${pad2(end.hour)}:${pad2(end.minute)}`;
    return `- ${m.title}, ${timeRange}${m.location ? `, ${m.location}` : ""}`;
  });
  return `Lịch ngày ${dateLabel}:\n${lines.join("\n")}`;
}

// Scope per CLAUDE.md rule 9: a group message may only create items or
// change items from that same group; a private message may only touch
// items from that same connection's private chat (group_id null).
async function loadCandidates(
  userId: string,
  connectionId: string,
  groupId: string | null,
): Promise<{ candidates: CandidateItem[]; rowsByRef: Map<string, ScheduleItemRow> }> {
  const db = getServiceClient();
  let query = db
    .from("schedule_items")
    .select("id, title, start, end, location")
    .eq("user_id", userId)
    .eq("connection_id", connectionId)
    .eq("status", "confirmed");
  query = groupId ? query.eq("group_id", groupId) : query.is("group_id", null);

  const { data, error } = await query;
  if (error) throw error;

  const rows = (data ?? []) as ScheduleItemRow[];
  const rowsByRef = new Map(rows.map((r) => [r.id, r]));
  const candidates = rows.map((r) => ({ ref: r.id, title: r.title, startIso: r.start, endIso: r.end, location: r.location }));
  return { candidates, rowsByRef };
}

export async function applyExtraction(params: {
  gemini: GoogleGenAI;
  model: string;
  userId: string;
  connectionId: string;
  groupId: string | null;
  senderChatId: string;
  text: string;
  anchorNow?: Date;
  timeZone?: string;
}): Promise<ExtractionOutcome[]> {
  const { gemini, model, userId, connectionId, groupId, senderChatId, text } = params;
  const anchorNow = params.anchorNow ?? new Date();
  const timeZone = params.timeZone ?? DEFAULT_TIME_ZONE;
  const db = getServiceClient();

  const { candidates, rowsByRef } = await loadCandidates(userId, connectionId, groupId);
  const candidateRefs = new Set(candidates.map((c) => c.ref));

  let result;
  try {
    result = await extractScheduleActions({ client: gemini, model, text, anchorNow, timeZone, candidates });
  } catch (err) {
    if (err instanceof ExtractionFailedError) {
      await insertPendingQuestion(db, { userId, connectionId, groupId, text, reason: err.reason });
      return [{ kind: "asked", reason: err.reason }];
    }
    throw err;
  }

  const outcomes: ExtractionOutcome[] = [];

  for (const raw of result.actions) {
    const action = normalizeAction(raw, candidateRefs);

    if (action.action === "ask") {
      await insertPendingQuestion(db, { userId, connectionId, groupId, text, reason: action.reason });
      outcomes.push({ kind: "asked", reason: action.reason });
      continue;
    }

    if (action.action === "create") {
      const dateParts = resolveDateExpression(action.date, getZonedNowParts(anchorNow, timeZone));
      const start = zonedTimeToUtcIso(dateParts, action.startTime, timeZone);
      const end = zonedTimeToUtcIso(dateParts, action.endTime, timeZone);
      const { error } = await db.from("schedule_items").insert({
        user_id: userId,
        connection_id: connectionId,
        group_id: groupId,
        sender_chat_id: senderChatId,
        title: action.title,
        type: action.type,
        status: "confirmed",
        start,
        end,
        location: action.location,
      });
      if (error) throw error;
      outcomes.push({
        kind: "created",
        title: action.title,
        dateLabel: formatDateLabel(dateParts, action.startTime, action.endTime),
      });
      continue;
    }

    if (action.action === "cancel") {
      const existing = rowsByRef.get(action.targetItemRef);
      const { error } = await db
        .from("schedule_items")
        .update({ status: "cancelled" })
        .eq("id", action.targetItemRef)
        .eq("user_id", userId);
      if (error) throw error;
      outcomes.push({ kind: "cancelled", title: existing?.title ?? action.targetItemRef });
      continue;
    }

    if (action.action === "query") {
      const dateParts = resolveDateExpression(action.date, getZonedNowParts(anchorNow, timeZone));
      const answerText = await answerScheduleQuery(db, userId, dateParts, timeZone);
      outcomes.push({ kind: "answered", text: answerText });
      continue;
    }

    // update
    const existing = rowsByRef.get(action.targetItemRef);
    if (!existing) continue; // normalizeAction already validated the ref against candidateRefs
    const existingStart = utcIsoToZonedParts(existing.start, timeZone);
    const existingEnd = utcIsoToZonedParts(existing.end, timeZone);
    const dateParts = action.date
      ? resolveDateExpression(action.date, getZonedNowParts(anchorNow, timeZone))
      : existingStart.date;
    const startTime = action.startTime ?? existingStart.time;
    const endTime = action.endTime ?? existingEnd.time;
    const { error } = await db
      .from("schedule_items")
      .update({
        start: zonedTimeToUtcIso(dateParts, startTime, timeZone),
        end: zonedTimeToUtcIso(dateParts, endTime, timeZone),
      })
      .eq("id", action.targetItemRef)
      .eq("user_id", userId);
    if (error) throw error;
    outcomes.push({ kind: "updated", title: existing.title, dateLabel: formatDateLabel(dateParts, startTime, endTime) });
  }

  return outcomes;
}

async function insertPendingQuestion(
  db: ReturnType<typeof getServiceClient>,
  params: { userId: string; connectionId: string; groupId: string | null; text: string; reason: string },
): Promise<void> {
  const { error } = await db.from("pending_questions").insert({
    user_id: params.userId,
    connection_id: params.connectionId,
    group_id: params.groupId,
    raw_text: params.text,
    reason: params.reason,
  });
  if (error) throw error;
}
