import { Hono, type Context } from "hono";
import { DEFAULT_TIME_ZONE } from "@scheduling/shared";
import { getGeminiModel } from "../ai/client.js";
import { answerProposal, withAnswerHint } from "../chat/answer.js";
import {
  GATEWAY_SECRET_HEADER,
  botDisplayNameFor,
  gatewayEventSchema,
  gatewayResponse,
  stripLeadingTag,
} from "../connectors/whatsapp/gateway.js";
import { ZaloClient } from "../connectors/zalo/client.js";
import { decryptToken } from "../lib/crypto.js";
import type { ExtractionOutcome } from "../schedule/apply-extraction.js";
import { applyExtraction } from "../schedule/apply-extraction.js";
import { matchesOneTimeCode, safeEqual } from "../lib/one-time-code.js";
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
  platform: "zalo" | "whatsapp";
  webhook_secret: string;
  status: "pending_link" | "connected" | "error";
  // Zalo bot token. A WhatsApp connection has none (see connections.ts).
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
function formatOutcomeText(outcome: ExtractionOutcome, inGroup: boolean): string {
  switch (outcome.kind) {
    case "created":
      return `Đã ghi nhận: ${outcome.title}, ${outcome.dateLabel}`;
    case "proposed":
      return inGroup
        ? `Đã nhận yêu cầu thay đổi: ${outcome.title}. Đang chờ chủ lịch xác nhận.`
        : withAnswerHint(outcome.question, outcome.code);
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

// The reply texts for one processed message, the same on every platform.
function outcomeTexts(outcomes: ExtractionOutcome[], inGroup: boolean): string[] {
  return outcomes.length === 0 ? [NOTHING_CAPTURED_TEXT] : outcomes.map((o) => formatOutcomeText(o, inGroup));
}

async function sendZaloTexts(connection: ConnectionRow, chatId: string, texts: string[]): Promise<void> {
  const zalo = new ZaloClient(decryptToken(connection.encrypted_token));
  for (const text of texts) {
    await zalo.sendMessage(chatId, text);
  }
}

// WhatsApp only: processing runs inline (see the WhatsApp route), so a failure
// can still be reported in the same reply instead of leaving the sender with
// no answer.
const PROCESSING_FAILED_TEXT = "Chưa xử lý được tin nhắn này do lỗi hệ thống. Bạn gửi lại sau ít phút giúp mình nhé.";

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

// A chat message after the platform-specific parsing. Everything from here on
// — linking, F2's "ignore unlinked senders and groups", dedup, extraction,
// replies — is the same for Zalo and WhatsApp (business-requirements.md F9:
// "same behavior as F2, F3 and F8, through the same connector interface").
type IncomingMessage = {
  // Stored as raw_messages.zalo_message_id; that column holds the platform's
  // message id whichever platform it came from.
  messageId: string;
  chatId: string;
  chatType: "PRIVATE" | "GROUP";
  senderChatId: string;
  // PRIVATE only: other ids the same sender may appear under (WhatsApp's
  // number vs. linked id). A link made under any of them matches.
  senderAltIds?: string[];
  // For a group message, already without the bot's tag.
  text: string;
};

type Delivery = {
  // Replies in the chat the message came from.
  reply: (chatId: string, texts: string[]) => Promise<void>;
  // Writes to the user's private chat first, for confirming a change asked for
  // in a group. WhatsApp can't do this (its gateway only answers), so there
  // the question waits in the web app's chat.
  startPrivate?: (chatId: string, texts: string[]) => Promise<void>;
};

// "background": CLAUDE.md rule 4 — respond first, process with waitUntil
// (Zalo). "inline": process before responding, because the WhatsApp gateway
// can only receive replies in the response body.
type ProcessMode = "background" | "inline";

async function handleIncoming(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  connection: ConnectionRow,
  msg: IncomingMessage,
  delivery: Delivery,
  mode: ProcessMode,
): Promise<{ error: string } | null> {
  const { chatId, chatType, messageId, senderChatId, text } = msg;
  const connectionId = connection.id;
  const tag = `[webhook:${connection.platform}]`;

  const extract = async (groupId: string | null) => {
    const { client, model } = getGeminiModel();
    const run = async () => {
      if (!groupId) {
        const answer = await answerProposal({
          db,
          userId: connection.user_id,
          connectionId: connection.id,
          text,
          now: new Date(),
          timeZone: DEFAULT_TIME_ZONE,
        });
        if (answer) return delivery.reply(chatId, [answer]);
      }
      const outcomes = await applyExtraction({
        gemini: client,
        model,
        userId: connection.user_id,
        connectionId: connection.id,
        groupId,
        senderChatId,
        text,
      });
      const questions = outcomes.flatMap((o) => (o.kind === "proposed" ? [withAnswerHint(o.question, o.code)] : []));
      if (groupId && questions.length > 0 && connection.linked_chat_id) {
        await delivery.startPrivate?.(connection.linked_chat_id, questions);
      }
      await delivery.reply(chatId, outcomeTexts(outcomes, groupId !== null));
    };
    if (mode === "background") await runInBackground(c, run);
    else await run();
  };

  if (chatType === "PRIVATE") {
    if (!connection.linked_chat_id) {
      const codeMatches = matchesOneTimeCode(
        connection.private_link_code_hash,
        connection.private_link_code_expires_at,
        text,
      );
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
      console.info(`${tag} private, not yet linked`, { connectionId, chatId, codeMatches });
      // Any other private message before linking is from an unlinked
      // sender (F2: "ignored").
      return null;
    }
    const fromLinkedUser = [chatId, ...(msg.senderAltIds ?? [])].includes(connection.linked_chat_id);
    if (!fromLinkedUser) {
      console.info(`${tag} private, message from non-linked chat: ignored`, { connectionId, chatId });
      // Private message from someone other than the linked user: ignored (F2).
      return null;
    }

    const isNew = await recordMessageOnce(db, connection.id, messageId, chatId, text);
    console.info(`${tag} private, linked`, { connectionId, chatId, isNew });
    if (isNew) await extract(null);
    return null;
  }

  // GROUP
  const { data: existingGroups, error: groupsError } = await db
    .from("connection_groups")
    .select("id, chat_id")
    .eq("connection_id", connection.id);
  if (groupsError) {
    console.error(`${tag} load groups failed:`, groupsError);
    return { error: "Failed to load groups" };
  }

  const linkedGroup = (existingGroups ?? []).find((g) => g.chat_id === chatId);

  if (linkedGroup) {
    const isNew = await recordMessageOnce(db, connection.id, messageId, chatId, text);
    console.info(`${tag} group, linked: entering extraction`, {
      connectionId,
      chatId,
      groupId: linkedGroup.id,
      isNew,
    });
    if (isNew) await extract(linkedGroup.id);
    return null;
  }

  const codeMatches = matchesOneTimeCode(connection.group_link_code_hash, connection.group_link_code_expires_at, text);
  const groupLinked = codeMatches && (existingGroups ?? []).length < MAX_GROUPS;
  if (groupLinked) {
    await db.from("connection_groups").insert({ connection_id: connection.id, chat_id: chatId, name: null });
    await db
      .from("connections")
      .update({ group_link_code_hash: null, group_link_code_expires_at: null })
      .eq("id", connection.id);
  }
  console.info(`${tag} group, not yet linked`, {
    connectionId,
    chatId,
    codeMatches,
    groupCount: (existingGroups ?? []).length,
    groupLinked,
  });
  // Unlinked group, or no matching code: ignored (F2).
  return null;
}

async function loadConnection(db: ReturnType<typeof getServiceClient>, connectionId: string) {
  return db.from("connections").select("*").eq("id", connectionId).maybeSingle<ConnectionRow>();
}

export const webhooksRouter = new Hono();

webhooksRouter.post("/zalo/:connectionId", async (c) => {
  const connectionId = c.req.param("connectionId");
  const secret = c.req.header("X-Bot-Api-Secret-Token");

  const db = getServiceClient();
  const { data: connection, error } = await loadConnection(db, connectionId);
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

  const failure = await handleIncoming(
    c,
    db,
    connection,
    {
      messageId,
      chatId,
      chatType,
      senderChatId,
      text: chatType === "GROUP" ? stripBotMention(text, connection.bot_display_name) : text,
    },
    {
      reply: (replyChatId, texts) => sendZaloTexts(connection, replyChatId, texts),
      startPrivate: (privateChatId, texts) => sendZaloTexts(connection, privateChatId, texts),
    },
    "background",
  );
  if (failure) return c.json({ error: failure.error }, 500);
  return c.json({ ok: true });
});

// F9: the WhatsApp gateway (connectors/whatsapp/gateway.ts has the protocol).
webhooksRouter.post("/whatsapp/:connectionId", async (c) => {
  const connectionId = c.req.param("connectionId");
  const secret = c.req.header(GATEWAY_SECRET_HEADER);

  const db = getServiceClient();
  const { data: connection, error } = await loadConnection(db, connectionId);
  if (error) {
    console.error("POST /api/webhooks/whatsapp/:connectionId load connection failed:", error);
    return c.json({ error: "Failed to load connection" }, 500);
  }
  if (!connection || connection.platform !== "whatsapp" || !secret || !safeEqual(secret, connection.webhook_secret)) {
    console.info("[webhook:whatsapp] rejected: invalid or missing secret", { connectionId, hasConnection: !!connection });
    return c.json({ error: "Invalid secret" }, 401);
  }

  const parsed = gatewayEventSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    console.info("[webhook:whatsapp] ignored: payload does not match the gateway protocol", { connectionId });
    return c.json({ error: "Invalid payload" }, 400);
  }
  const event = parsed.data;

  if (event.type === "hello") {
    const name = botDisplayNameFor(event.botNumber);
    if (connection.bot_display_name !== name) {
      await db.from("connections").update({ bot_display_name: name }).eq("id", connection.id);
    }
    return c.json(gatewayResponse([]));
  }

  // A private chat is identified by its sender, so a link made from one
  // device's chat still matches the same person's other chats.
  const chatId = event.chatType === "PRIVATE" ? event.senderId : event.chatId;
  const replies: string[] = [];
  try {
    const failure = await handleIncoming(
      c,
      db,
      connection,
      {
        // Gateway message ids are unique per chat, not per account.
        messageId: `${chatId}:${event.messageId}`,
        chatId,
        chatType: event.chatType,
        senderChatId: event.senderId,
        senderAltIds: event.senderAltId ? [event.senderAltId] : [],
        text: event.chatType === "GROUP" ? stripLeadingTag(event.text, connection.bot_display_name) : event.text,
      },
      {
        reply: async (_chatId, texts) => {
          replies.push(...texts);
        },
      },
      "inline",
    );
    if (failure) return c.json({ error: failure.error }, 500);
  } catch (err) {
    console.error("POST /api/webhooks/whatsapp/:connectionId processing failed:", err);
    replies.push(PROCESSING_FAILED_TEXT);
  }
  return c.json(gatewayResponse(replies));
});
