import { Hono, type Context } from "hono";
import {
  DEFAULT_TIME_ZONE,
  chatHistoryResponseSchema,
  chatUpdateResponseSchema,
  sendChatMessageRequestSchema,
  type ChatMessage,
} from "@scheduling/shared";
import { getGeminiModel } from "../ai/client.js";
import { insertMessage, resolveProposal, type ChatMessageRow } from "../chat/messages.js";
import { respondToChat } from "../chat/respond.js";
import { getServiceClient } from "../lib/supabase.js";
import { requireAuth } from "../middleware/auth.js";

const HISTORY_SHOWN = 50;
const HISTORY_FOR_MODEL = 10;

type Db = ReturnType<typeof getServiceClient>;

function toChatMessage(row: ChatMessageRow): ChatMessage {
  return {
    id: row.id,
    role: row.role,
    text: row.text,
    proposalStatus: row.proposal_status,
    createdAt: row.created_at,
  };
}

async function loadRecent(db: Db, userId: string, count: number): Promise<ChatMessageRow[]> {
  const { data, error } = await db
    .from("chat_messages")
    .select("*")
    .eq("user_id", userId)
    .order("seq", { ascending: false })
    .limit(count);
  if (error) throw error;
  return ((data ?? []) as ChatMessageRow[]).reverse();
}

// Every query filters by user_id itself: the service client bypasses RLS
// (CLAUDE.md architecture rule 2).
export const chatRouter = new Hono();
chatRouter.use("*", requireAuth);

chatRouter.get("/messages", async (c) => {
  try {
    const rows = await loadRecent(getServiceClient(), c.get("user").id, HISTORY_SHOWN);
    return c.json(chatHistoryResponseSchema.parse({ messages: rows.map(toChatMessage) }));
  } catch (err) {
    console.error("GET /api/chat/messages failed:", err);
    return c.json({ error: "Failed to load the conversation" }, 500);
  }
});

chatRouter.post("/messages", async (c) => {
  const user = c.get("user");
  const parsed = sendChatMessageRequestSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Write a message of up to 1,000 characters" }, 400);
  const { text } = parsed.data;

  try {
    const db = getServiceClient();
    const { client, model } = getGeminiModel();
    const recent = await loadRecent(db, user.id, HISTORY_FOR_MODEL);
    const response = await respondToChat({
      db,
      gemini: client,
      model,
      userId: user.id,
      text,
      history: recent.map(({ role, text }) => ({ role, text })),
      now: new Date(),
      timeZone: DEFAULT_TIME_ZONE,
    });

    // Saved only once there's an answer, so a failed request leaves nothing
    // behind and the user can simply send it again.
    const messages = [toChatMessage(await insertMessage(db, user.id, { role: "user", text }))];
    for (const reply of response.replies) {
      messages.push(toChatMessage(await insertMessage(db, user.id, { role: "assistant", ...reply })));
    }
    return c.json(chatUpdateResponseSchema.parse({ messages, scheduleChanged: response.scheduleChanged }));
  } catch (err) {
    console.error("POST /api/chat/messages failed:", err);
    return c.json({ error: "The assistant couldn't answer just now. Please try again." }, 502);
  }
});

async function resolve(c: Context, id: string, status: "confirmed" | "dismissed") {
  try {
    const result = await resolveProposal(getServiceClient(), c.get("user").id, id, status, DEFAULT_TIME_ZONE);
    if (!result) return c.json({ error: "This suggestion is no longer open" }, 409);
    return c.json(
      chatUpdateResponseSchema.parse({
        messages: [toChatMessage(result.question), toChatMessage(result.reply)],
        scheduleChanged: result.changed,
      }),
    );
  } catch (err) {
    console.error(`POST /api/chat/messages/:id/${status} failed:`, err);
    return c.json({ error: "Couldn't update your schedule. Please try again." }, 500);
  }
}

chatRouter.post("/messages/:id/confirm", (c) => resolve(c, c.req.param("id"), "confirmed"));
chatRouter.post("/messages/:id/dismiss", (c) => resolve(c, c.req.param("id"), "dismissed"));
