import type { GoogleGenAI } from "@google/genai";
import { parseChatIntent, type ChatLanguage, type RawChatAction } from "../ai/chat.js";
import { normalizeAction } from "../ai/extraction-schema.js";
import type { getServiceClient } from "../lib/supabase.js";
import {
  getZonedNowParts,
  resolveDateExpression,
  resolveTimeRange,
  utcIsoToZonedParts,
} from "../schedule/resolve-datetime.js";
import { resolveMove, type Proposal } from "./proposal.js";
import { formatItemList, formatWhen, overlapping, replies } from "./replies.js";

type ItemRow = { id: string; title: string; type: string; start: string; end: string; location: string | null };
type Reply = { text: string; proposal?: Proposal };

const DAY_MS = 86_400_000;
const PAST_DAYS = 31;
const MAX_QUERY_DAYS = 31;
const MAX_ACTIONS = 5;
const MAX_UPCOMING = 5;

// Turns one chat message into the assistant's replies. The model only says
// what the user wants (ai/chat.ts); everything stated or changed here comes
// from the user's own rows (CLAUDE.md rules 2, 6 and 7).
export async function respondToChat(params: {
  db: ReturnType<typeof getServiceClient>;
  gemini: GoogleGenAI;
  model: string;
  userId: string;
  text: string;
  history: { role: "user" | "assistant"; text: string }[];
  now: Date;
  timeZone: string;
}): Promise<{ replies: Reply[]; scheduleChanged: boolean }> {
  const { db, gemini, model, userId, text, history, now, timeZone } = params;

  const { data, error } = await db
    .from("schedule_items")
    .select("id, title, type, start, end, location")
    .eq("user_id", userId)
    .eq("status", "confirmed")
    .gte("end", new Date(now.getTime() - PAST_DAYS * DAY_MS).toISOString())
    .order("start");
  if (error) throw error;
  const items = (data ?? []) as ItemRow[];

  // Short refs: easier for the model to copy exactly than a uuid.
  const byRef = new Map(items.map((item, i) => [String(i + 1), item]));
  const intent = await parseChatIntent({
    client: gemini,
    model,
    text,
    history,
    items: [...byRef].map(([ref, { title, type, start, end, location }]) => ({ ref, title, type, start, end, location })),
    now,
    timeZone,
  });
  if (!intent) return { replies: [{ text: `${replies.vi.unclear}\n${replies.en.unclear}` }], scheduleChanged: false };

  const language = intent.language;
  if (intent.actions.length === 0) return { replies: [{ text: replies[language].help }], scheduleChanged: false };

  const result: Reply[] = [];
  let scheduleChanged = false;
  for (const raw of intent.actions.slice(0, MAX_ACTIONS)) {
    const outcome = await handleAction(raw, { db, userId, items, byRef, now, timeZone, language });
    result.push(outcome.reply);
    scheduleChanged ||= outcome.created;
  }
  return { replies: result, scheduleChanged };
}

async function handleAction(
  raw: RawChatAction,
  ctx: {
    db: ReturnType<typeof getServiceClient>;
    userId: string;
    items: ItemRow[];
    byRef: Map<string, ItemRow>;
    now: Date;
    timeZone: string;
    language: ChatLanguage;
  },
): Promise<{ reply: Reply; created: boolean }> {
  const { db, userId, items, byRef, now, timeZone, language } = ctx;
  const say = replies[language];
  const answer = (text: string, proposal?: Proposal) => ({ reply: { text, proposal }, created: false });
  const overlapNote = (when: { start: string; end: string }, exceptId?: string) => {
    const clashes = overlapping(when, items.filter((item) => item.id !== exceptId));
    return clashes.length > 0 ? `\n${say.overlaps(clashes.map((c) => `“${c.title}”`).join(", "))}` : "";
  };

  if (raw.action === "query" && raw.queryItemRefs) {
    const found = [...new Set(raw.queryItemRefs)].flatMap((ref) => byRef.get(ref) ?? []);
    if (found.length > 0) return answer(`${say.foundHeading}\n${formatItemList(found, items, timeZone, language)}`);
    // The model sometimes sends an empty list along with a date: then the
    // question is about that period, answered below.
    if (!raw.dateKind) {
      // Show what's coming up rather than a dead end: the question may have
      // been a general one, or the model may have missed the item.
      const upcoming = items
        .filter((item) => Date.parse(item.end) > now.getTime())
        .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
        .slice(0, MAX_UPCOMING);
      if (upcoming.length === 0) return answer(say.nothingUpcoming);
      return answer(`${say.noMatchUpcoming}\n${formatItemList(upcoming, items, timeZone, language)}`);
    }
  }

  const action = normalizeAction(raw, new Set(byRef.keys()));
  const today = getZonedNowParts(now, timeZone);

  if (action.action === "ask") {
    // The model's own question is in the user's language. When validation
    // rejected the action instead, its reason is an internal English string.
    return answer(raw.action === "ask" && raw.reason?.trim() ? raw.reason.trim() : say.unclear);
  }

  if (action.action === "query") {
    const days = Math.min(Math.max(raw.queryDays ?? 1, 1), MAX_QUERY_DAYS);
    const first = resolveDateExpression(action.date, today);
    // Plain calendar arithmetic; the UTC timestamp only stands for a date.
    const dayNumber = (d: { year: number; month: number; day: number }) => Date.UTC(d.year, d.month - 1, d.day) / DAY_MS;
    const label = (n: number) => {
      const d = new Date(n * DAY_MS);
      return `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    };
    const from = dayNumber(first);
    const to = from + days - 1;
    const period = say.period(label(from), label(to));
    const found = items.filter((item) => {
      const day = dayNumber(utcIsoToZonedParts(item.start, timeZone).date);
      return day >= from && day <= to;
    });
    if (found.length === 0) return answer(say.emptyPeriod(period));
    return answer(`${say.listHeading(period)}\n${formatItemList(found, items, timeZone, language)}`);
  }

  if (action.action === "create") {
    const date = resolveDateExpression(action.date, today);
    const when = resolveTimeRange(date, action.startTime, action.endTime, timeZone);
    if (!when) return answer(say.unclear);
    const { error } = await db.from("schedule_items").insert({
      user_id: userId,
      connection_id: null,
      group_id: null,
      sender_chat_id: null,
      title: action.title,
      type: action.type,
      status: "confirmed",
      ...when,
      location: action.location,
    });
    if (error) throw error;
    const what = [action.title, formatWhen(when.start, when.end, timeZone, language), action.location]
      .filter(Boolean)
      .join(" · ");
    return { reply: { text: say.created(what) + overlapNote(when) }, created: true };
  }

  const item = byRef.get(action.targetItemRef)!; // normalizeAction checked the ref
  const common = { language, itemId: item.id, title: item.title, from: { start: item.start, end: item.end } };
  const currentWhen = formatWhen(item.start, item.end, timeZone, language);

  if (action.action === "cancel") {
    return answer(say.proposeCancel(item.title, currentWhen), { kind: "cancel", ...common });
  }

  const to = resolveMove(item, action, now, timeZone);
  if (!to) return answer(say.unclear);
  return answer(
    say.proposeMove(item.title, currentWhen, formatWhen(to.start, to.end, timeZone, language)) + overlapNote(to, item.id),
    { kind: "move", ...common, to },
  );
}
