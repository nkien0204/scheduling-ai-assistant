import type { GoogleGenAI } from "@google/genai";
import { DEFAULT_TIME_ZONE } from "@scheduling/shared";
import type { CandidateItem } from "../ai/extract.js";
import { ExtractionFailedError, extractScheduleActions } from "../ai/extract.js";
import { normalizeAction } from "../ai/extraction-schema.js";
import { getServiceClient } from "../lib/supabase.js";
import { getZonedNowParts, resolveDateExpression, utcIsoToZonedParts, zonedTimeToUtcIso } from "./resolve-datetime.js";

type ScheduleItemRow = { id: string; title: string; start: string; end: string; location: string | null };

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
}): Promise<void> {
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
      return;
    }
    throw err;
  }

  for (const raw of result.actions) {
    const action = normalizeAction(raw, candidateRefs);

    if (action.action === "ask") {
      await insertPendingQuestion(db, { userId, connectionId, groupId, text, reason: action.reason });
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
      continue;
    }

    if (action.action === "cancel") {
      const { error } = await db
        .from("schedule_items")
        .update({ status: "cancelled" })
        .eq("id", action.targetItemRef)
        .eq("user_id", userId);
      if (error) throw error;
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
  }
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
