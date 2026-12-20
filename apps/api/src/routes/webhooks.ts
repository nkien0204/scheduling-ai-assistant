import { GoogleGenAI } from "@google/genai";
import { Hono, type Context } from "hono";
import { ZaloClient } from "../connectors/zalo/client.js";
import { decryptToken } from "../lib/crypto.js";
import type { ExtractionOutcome } from "../schedule/apply-extraction.js";
import { applyExtraction } from "../schedule/apply-extraction.js";
import { hashOneTimeCode, isCodeExpired, safeEqual } from "../lib/one-time-code.js";
import { getServiceClient } from "../lib/supabase.js";

const MAX_GROUPS = 3;
const UNIQUE_VIOLATION = "23505";

type ZaloWebhookEvent = {
  event_name?: string;
  message?: {
    message_id?: string;
    date?: number;
    from?: { id?: string };
    chat?: { id?: string; chat_type?: "PRIVATE" | "GROUP" };
    text?: string;
  };
};

type ConnectionRow = {
  id: string;
  user_id: string;
  webhook_secret: string;
  status: "pending_link" | "connected" | "error";
  encrypted_token: string;
  bot_display_name: string | null;
  linked_chat_id: string | null;
  private_link_code_hash: string | null;
  private_link_code_expires_at: string | null;
  group_link_code_hash: string | null;
  group_link_code_expires_at: string | null;
};

// F8: a reply Zalo gets back is a short confirmation of the item captured,
// or the specific reason a message couldn't be acted on — the same text
// recorded as that pending_question's reason (CLAUDE.md rule 6/9: this is a
// same-turn statement of why, not the interactive confirm/deny flow; a group
// never gets a question it's expected to answer back into the group). Never
// any other schedule data beyond what's needed to identify the item.
function formatOutcomeText(outcome: ExtractionOutcome): string {
  switch (outcome.kind) {
    case "created":
      return `Đã ghi nhận: ${outcome.title}, ${outcome.dateLabel}`;
    case "updated":
      return `Đã cập nhật: ${outcome.title}, ${outcome.dateLabel}`;
    case "cancelled":
      return `Đã huỷ: ${outcome.title}`;
    case "answered":
      return outcome.text;
    case "asked":
      return `Chưa rõ: ${outcome.reason}. Bạn xác nhận lại giúp mình nhé?`;
  }
}

// F8: the sender always gets a reply. A confirmation or an "asked" reason
// goes out the same way in a private chat or a group — both are already
// about the item/message just sent, never a question the recipient is
// expected to answer. Only when there's truly nothing schedule-related (no
// outcomes at all, so no reason to show) does it fall back to this generic
// acknowledgement, so the sender still knows the bot received the message.
const NOTHING_CAPTURED_TEXT = "Đã nhận tin nhắn, nhưng không thấy nội dung lịch nào để ghi nhận.";

async function sendOutcomeReplies(connection: ConnectionRow, chatId: string, outcomes: ExtractionOutcome[]): Promise<void> {
  const zalo = new ZaloClient(decryptToken(connection.encrypted_token));
  if (outcomes.length === 0) {
    await zalo.sendMessage(chatId, NOTHING_CAPTURED_TEXT);
    return;
  }
  for (const outcome of outcomes) {
    await zalo.sendMessage(chatId, formatOutcomeText(outcome));
  }
}

// Strips a leading "@<bot display name>" mention. CLAUDE.md: match the bot's
// known name rather than cutting at the first space, since the display name
// itself can contain spaces.
function stripBotMention(text: string, botDisplayName: string | null): string {
  const trimmed = text.trim();
  if (!botDisplayName) return trimmed;
  const prefix = `@${botDisplayName}`;
  if (trimmed.toLowerCase().startsWith(prefix.toLowerCase())) {
    return trimmed.slice(prefix.length).trim();
  }
  return trimmed;
}

// CLAUDE.md architecture rule 4: store the message under a unique key on
// connection + message ID before doing anything else with it, so a retried
// or duplicate-delivered webhook has no additional effect (F3 criteria).
// Returns false when this (connection, messageId) pair was already seen.
async function recordMessageOnce(
  db: ReturnType<typeof getServiceClient>,
  connectionId: string,
  messageId: string,
  chatId: string,
  text: string,
): Promise<boolean> {
  const { error } = await db
    .from("raw_messages")
    .insert({ connection_id: connectionId, zalo_message_id: messageId, chat_id: chatId, text });
  if (!error) return true;
  if (error.code === UNIQUE_VIOLATION) return false;
  throw error;
}

function getGeminiModel(): { client: GoogleGenAI; model: string } {
  const model = process.env.GEMINI_MODEL;
  if (!model) throw new Error("Missing required env var: GEMINI_MODEL");
  return { client: new GoogleGenAI({}), model };
}

// Hono's `c.executionCtx` getter throws (rather than returning undefined)
// when no ExecutionContext is available, e.g. the local node dev server —
// so it needs a try/catch, not optional chaining, to detect that case. With
// one available (Vercel), hand it the promise and return immediately, per
// CLAUDE.md rule 4 ("respond, then process in the background with
// waitUntil"); without one, there's no early-termination risk, so just await.
async function runInBackground(c: Context, run: () => Promise<void>): Promise<void> {
  const guarded = () => run().catch((err) => console.error("background message processing failed:", err));
  try {
    c.executionCtx.waitUntil(guarded());
  } catch {
    await guarded();
  }
}

export const webhooksRouter = new Hono();

webhooksRouter.post("/zalo/:connectionId", async (c) => {
  const connectionId = c.req.param("connectionId");
  const secret = c.req.header("X-Bot-Api-Secret-Token");

  const db = getServiceClient();
  const { data: connection, error } = await db
    .from("connections")
    .select("*")
    .eq("id", connectionId)
    .maybeSingle<ConnectionRow>();
  if (error) {
    console.error("POST /api/webhooks/zalo/:connectionId load connection failed:", error);
    return c.json({ error: "Failed to load connection" }, 500);
  }
  if (!connection || !secret || !safeEqual(secret, connection.webhook_secret)) {
    console.info("[webhook] rejected: invalid or missing secret", { connectionId, hasConnection: !!connection });
    return c.json({ error: "Invalid secret" }, 401);
  }

  const event = (await c.req.json().catch(() => null)) as ZaloWebhookEvent | null;
  const message = event?.message;
  const chatId = message?.chat?.id;
  const chatType = message?.chat?.chat_type;
  const text = message?.text;
  const messageId = message?.message_id;
  const senderChatId = message?.from?.id ?? chatId;
  if (!chatId || !chatType || typeof text !== "string" || !messageId || !senderChatId) {
    console.info("[webhook] ignored: missing required fields on payload", {
      connectionId,
      hasChatId: !!chatId,
      hasChatType: !!chatType,
      hasText: typeof text === "string",
      hasMessageId: !!messageId,
    });
    return c.json({ ok: true });
  }

  if (chatType === "PRIVATE") {
    if (!connection.linked_chat_id) {
      const codeMatches =
        safeEqual(connection.private_link_code_hash, hashOneTimeCode(text)) &&
        !isCodeExpired(connection.private_link_code_expires_at);
      if (codeMatches) {
        await db
          .from("connections")
          .update({
            linked_chat_id: chatId,
            status: "connected",
            private_link_code_hash: null,
            private_link_code_expires_at: null,
          })
          .eq("id", connection.id);
      }
      console.info("[webhook] private, not yet linked", { connectionId, chatId, codeMatches });
      // Any other private message before linking is from an unlinked
      // sender (F2: "ignored").
      return c.json({ ok: true });
    }
    if (chatId !== connection.linked_chat_id) {
      console.info("[webhook] private, message from non-linked chat: ignored", { connectionId, chatId });
      // Private message from someone other than the linked user: ignored (F2).
      return c.json({ ok: true });
    }

    const isNew = await recordMessageOnce(db, connection.id, messageId, chatId, text);
    console.info("[webhook] private, linked", { connectionId, chatId, isNew });
    if (isNew) {
      const { client, model } = getGeminiModel();
      await runInBackground(c, async () => {
        const outcomes = await applyExtraction({
          gemini: client,
          model,
          userId: connection.user_id,
          connectionId: connection.id,
          groupId: null,
          senderChatId,
          text,
        });
        await sendOutcomeReplies(connection, chatId, outcomes);
      });
    }
    return c.json({ ok: true });
  }

  // GROUP
  const { data: existingGroups, error: groupsError } = await db
    .from("connection_groups")
    .select("id, chat_id")
    .eq("connection_id", connection.id);
  if (groupsError) {
    console.error("POST /api/webhooks/zalo/:connectionId load groups failed:", groupsError);
    return c.json({ error: "Failed to load groups" }, 500);
  }

  const linkedGroup = (existingGroups ?? []).find((g) => g.chat_id === chatId);
  const remainingText = stripBotMention(text, connection.bot_display_name);

  if (linkedGroup) {
    const isNew = await recordMessageOnce(db, connection.id, messageId, chatId, remainingText);
    console.info("[webhook] group, linked: entering extraction", {
      connectionId,
      chatId,
      groupId: linkedGroup.id,
      isNew,
    });
    if (isNew) {
      const { client, model } = getGeminiModel();
      await runInBackground(c, async () => {
        const outcomes = await applyExtraction({
          gemini: client,
          model,
          userId: connection.user_id,
          connectionId: connection.id,
          groupId: linkedGroup.id,
          senderChatId,
          text: remainingText,
        });
        await sendOutcomeReplies(connection, chatId, outcomes);
      });
    }
    return c.json({ ok: true });
  }

  const codeMatches =
    safeEqual(connection.group_link_code_hash, hashOneTimeCode(remainingText)) &&
    !isCodeExpired(connection.group_link_code_expires_at);
  const groupLinked = codeMatches && (existingGroups ?? []).length < MAX_GROUPS;
  if (groupLinked) {
    await db.from("connection_groups").insert({ connection_id: connection.id, chat_id: chatId, name: null });
    await db
      .from("connections")
      .update({ group_link_code_hash: null, group_link_code_expires_at: null })
      .eq("id", connection.id);
  }
  console.info("[webhook] group, not yet linked", {
    connectionId,
    chatId,
    codeMatches,
    groupCount: (existingGroups ?? []).length,
    groupLinked,
  });
  // Unlinked group, or no matching code: ignored (F2).
  return c.json({ ok: true });
});
