import { z } from "zod";
import type { getServiceClient } from "../lib/supabase.js";
import type { DateExpression, ExtractedTime } from "../schedule/resolve-datetime.js";
import {
  getZonedNowParts,
  resolveDateExpression,
  resolveTimeRange,
  utcIsoToZonedParts,
  zonedTimeToUtcIso,
} from "../schedule/resolve-datetime.js";
import { formatWhen, replies } from "./replies.js";

// A change waiting for the user's confirmation (F5), stored on the assistant
// message that proposed it. `from` is the item as the user saw it: if it has
// changed since, the proposal no longer describes what would happen.
const base = {
  language: z.enum(["vi", "en"]),
  itemId: z.string(),
  title: z.string(),
  from: z.object({ start: z.string(), end: z.string() }),
  // Set when the request came through Zalo or WhatsApp, so it can be answered there.
  connectionId: z.string().optional(),
};
export const proposalSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("move"), ...base, to: z.object({ start: z.string(), end: z.string() }) }),
  z.object({ kind: z.literal("cancel"), ...base }),
]);
export type Proposal = z.infer<typeof proposalSchema>;

// The new start and end of a moved item, or null if that isn't a real change.
// Without a new end time, the item keeps its length.
export function resolveMove(
  item: { start: string; end: string },
  change: { date: DateExpression | null; startTime: ExtractedTime | null; endTime: ExtractedTime | null },
  now: Date,
  timeZone: string,
): { start: string; end: string } | null {
  const current = utcIsoToZonedParts(item.start, timeZone);
  const date = change.date ? resolveDateExpression(change.date, getZonedNowParts(now, timeZone)) : current.date;
  const startTime = change.startTime ?? current.time;
  if (change.endTime) {
    const to = resolveTimeRange(date, startTime, change.endTime, timeZone);
    const same = to && Date.parse(to.start) === Date.parse(item.start) && Date.parse(to.end) === Date.parse(item.end);
    return same ? null : to;
  }
  const start = zonedTimeToUtcIso(date, startTime, timeZone);
  const end = new Date(Date.parse(start) + Date.parse(item.end) - Date.parse(item.start)).toISOString();
  const unchanged = Date.parse(start) === Date.parse(item.start) && Date.parse(end) === Date.parse(item.end);
  return end <= start || unchanged ? null : { start, end };
}

export async function applyProposal(
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  proposal: Proposal,
  timeZone: string,
): Promise<{ text: string; changed: boolean }> {
  const change =
    proposal.kind === "move" ? { start: proposal.to.start, end: proposal.to.end } : { status: "cancelled" as const };
  const { data, error } = await db
    .from("schedule_items")
    .update(change)
    .eq("id", proposal.itemId)
    .eq("user_id", userId)
    .eq("status", "confirmed")
    .eq("start", proposal.from.start)
    .eq("end", proposal.from.end)
    .select("id");
  if (error) throw error;

  const say = replies[proposal.language];
  if (!data || data.length === 0) return { text: say.stale, changed: false };
  if (proposal.kind === "cancel") return { text: say.cancelled(proposal.title), changed: true };
  const when = formatWhen(proposal.to.start, proposal.to.end, timeZone, proposal.language);
  return { text: say.moved(proposal.title, when), changed: true };
}
