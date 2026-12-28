import { Hono } from "hono";
import { scheduleItemsListResponseSchema, type ScheduleItem } from "@scheduling/shared";
import { getServiceClient } from "../lib/supabase.js";
import { requireAuth } from "../middleware/auth.js";

type ScheduleItemRow = {
  id: string;
  connection_id: string | null;
  group_id: string | null;
  sender_chat_id: string | null;
  title: string;
  type: ScheduleItem["type"];
  status: ScheduleItem["status"];
  start: string;
  end: string;
  location: string | null;
  created_at: string;
  updated_at: string;
};

function toScheduleItem(row: ScheduleItemRow): ScheduleItem {
  return {
    id: row.id,
    title: row.title,
    start: row.start,
    end: row.end,
    location: row.location,
    type: row.type,
    status: row.status,
    source: { connectionId: row.connection_id, groupId: row.group_id, senderChatId: row.sender_chat_id },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// Every query filters by user_id itself: the service client bypasses RLS
// (CLAUDE.md architecture rule 2).
export const scheduleItemsRouter = new Hono();
scheduleItemsRouter.use("*", requireAuth);

scheduleItemsRouter.get("/", async (c) => {
  const user = c.get("user");
  const db = getServiceClient();
  const { data: rows, error } = await db.from("schedule_items").select("*").eq("user_id", user.id);
  if (error) {
    console.error("GET /api/schedule-items failed:", error);
    return c.json({ error: "Failed to load schedule items" }, 500);
  }

  const items = (rows ?? []).map(toScheduleItem);
  return c.json(scheduleItemsListResponseSchema.parse({ items }));
});
