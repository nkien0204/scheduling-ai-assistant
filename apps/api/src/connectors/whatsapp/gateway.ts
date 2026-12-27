// WhatsApp gateway protocol (F9). Connector-specific shapes stay in this
// folder (CLAUDE.md rule 3); the rest of the app sees only normalized messages.
//
// WhatsApp has no bot API for personal accounts, and the official Cloud API
// can't join ordinary groups. So each user runs a small program
// (gateway/whatsapp/ at the repo root) that logs a spare WhatsApp number in
// as a linked device, the way WhatsApp Web does, and forwards messages here:
//
//   POST /api/webhooks/whatsapp/:connectionId
//   X-Gateway-Secret: <the connection's webhook_secret>
//
// Unlike Zalo, the backend can't call the gateway back (it usually runs on a
// laptop behind NAT), so replies travel back in the response body:
//   { "ok": true, "replies": ["...", "..."] }
// and the gateway sends them to the chat the message came from.
import { z } from "zod";

export const GATEWAY_SECRET_HEADER = "X-Gateway-Secret";

// WhatsApp's own limit is 4,096 characters; stay under it.
export const WHATSAPP_TEXT_LIMIT = 4000;

// Identities the gateway sends:
// - a phone number in international format, digits only ("84912345678"), or
// - "lid:<digits>" when WhatsApp hides the number behind a linked identity.
// A group chat id is the group's JID ("1203...@g.us").
const identity = z.string().regex(/^(\d{6,20}|lid:\d{6,30})$/);

// Sent when the gateway (re)connects and every few minutes after, so the app
// can show which number the bot runs on.
export const gatewayHelloSchema = z.object({
  type: z.literal("hello"),
  botNumber: z.string().regex(/^\d{6,20}$/),
});

// One chat message. The gateway forwards a group message only when it tags the
// bot or replies to one of the bot's messages, with the tag already removed —
// the same rule Zalo applies to group messages (CLAUDE.md, Zalo quick reference).
export const gatewayMessageSchema = z.object({
  type: z.literal("message"),
  messageId: z.string().min(1).max(128),
  chatType: z.enum(["PRIVATE", "GROUP"]),
  // PRIVATE: the sender's identity. GROUP: the group's JID.
  chatId: z.string().min(1).max(128),
  senderId: identity,
  // The sender's other identity, when the gateway knows both the number and
  // the LID, so a link made under one still matches messages under the other.
  senderAltId: identity.optional(),
  text: z.string().max(8000),
});

export const gatewayEventSchema = z.discriminatedUnion("type", [gatewayHelloSchema, gatewayMessageSchema]);
export type GatewayEvent = z.infer<typeof gatewayEventSchema>;
export type GatewayMessage = z.infer<typeof gatewayMessageSchema>;

export type GatewayResponse = { ok: true; replies: string[] };

export function gatewayResponse(replies: string[]): GatewayResponse {
  return {
    ok: true,
    replies: replies.map((r) => (r.length > WHATSAPP_TEXT_LIMIT ? `${r.slice(0, WHATSAPP_TEXT_LIMIT - 1)}…` : r)),
  };
}

// What the app shows as the connection's "bot name": the bot's number.
export function botDisplayNameFor(botNumber: string): string {
  return `+${botNumber}`;
}

// A WhatsApp tag looks like "@84912345678" (the bot's number) or
// "@<lid digits>". The gateway removes it already; this is a second guard so a
// one-time code typed after the tag still matches.
export function stripLeadingTag(text: string, botDisplayName: string | null): string {
  const trimmed = text.trim();
  const digits = botDisplayName?.replace(/\D/g, "");
  if (digits && trimmed.startsWith(`@${digits}`)) return trimmed.slice(digits.length + 1).trim();
  return trimmed;
}

export function gatewayWebhookUrlFor(connectionId: string): string {
  const base = process.env.API_PUBLIC_URL;
  if (!base) throw new Error("Missing required env var: API_PUBLIC_URL");
  return `${base.replace(/\/$/, "")}/api/webhooks/whatsapp/${connectionId}`;
}
