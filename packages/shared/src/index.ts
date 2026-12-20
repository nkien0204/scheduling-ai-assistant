import { z } from "zod";

export const DEFAULT_TIME_ZONE = "Asia/Ho_Chi_Minh";

export const healthResponseSchema = z.object({
  status: z.literal("ok"),
  time: z.string(),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

export const meResponseSchema = z.object({
  id: z.string(),
  email: z.string().nullable(),
});
export type MeResponse = z.infer<typeof meResponseSchema>;

// F2: connector management

export const connectionPlatformSchema = z.enum(["zalo", "whatsapp"]);
export type ConnectionPlatform = z.infer<typeof connectionPlatformSchema>;

export const connectionStatusSchema = z.enum(["pending_link", "connected", "error"]);
export type ConnectionStatus = z.infer<typeof connectionStatusSchema>;

export const connectionGroupSchema = z.object({
  id: z.string(),
  chatId: z.string(),
  name: z.string().nullable(),
  linkedAt: z.string(),
});
export type ConnectionGroup = z.infer<typeof connectionGroupSchema>;

// Never includes the bot token (CLAUDE.md: encrypt, never return it from the API).
export const connectionSchema = z.object({
  id: z.string(),
  platform: connectionPlatformSchema,
  status: connectionStatusSchema,
  errorReason: z.string().nullable(),
  botDisplayName: z.string().nullable(),
  linkedChatId: z.string().nullable(),
  groups: z.array(connectionGroupSchema).max(3),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Connection = z.infer<typeof connectionSchema>;

export const connectionsListResponseSchema = z.object({
  connections: z.array(connectionSchema),
});
export type ConnectionsListResponse = z.infer<typeof connectionsListResponseSchema>;

export const createConnectionRequestSchema = z.object({
  platform: connectionPlatformSchema,
  botToken: z.string().min(1),
});
export type CreateConnectionRequest = z.infer<typeof createConnectionRequestSchema>;

export const linkCodeSchema = z.object({
  code: z.string(),
  expiresAt: z.string(),
});
export type LinkCode = z.infer<typeof linkCodeSchema>;

// Returned once on creation. The private-chat link code is not persisted for re-fetching.
export const createConnectionResponseSchema = z.object({
  connection: connectionSchema,
  linkCode: linkCodeSchema,
});
export type CreateConnectionResponse = z.infer<typeof createConnectionResponseSchema>;

// PATCH: rotates the bot token (re-verifies with Zalo, re-registers the webhook).
// Groups and linkedChatId are kept.
export const updateConnectionRequestSchema = z.object({
  botToken: z.string().min(1),
});
export type UpdateConnectionRequest = z.infer<typeof updateConnectionRequestSchema>;

export const updateConnectionResponseSchema = z.object({
  connection: connectionSchema,
});
export type UpdateConnectionResponse = z.infer<typeof updateConnectionResponseSchema>;

export const deleteConnectionRequestSchema = z.object({
  keepScheduleItems: z.boolean(),
});
export type DeleteConnectionRequest = z.infer<typeof deleteConnectionRequestSchema>;

// POST /api/connections/:id/groups/link-code — generates (or regenerates) a
// one-time code to link a group. Not persisted for re-fetching.
export const groupLinkCodeResponseSchema = z.object({
  code: z.string(),
  expiresAt: z.string(),
});
export type GroupLinkCodeResponse = z.infer<typeof groupLinkCodeResponseSchema>;

// F3: Zalo message intake and schedule extraction

export const scheduleItemTypeSchema = z.enum(["class", "exam", "meeting", "presentation", "other"]);
export type ScheduleItemType = z.infer<typeof scheduleItemTypeSchema>;

export const scheduleItemStatusSchema = z.enum(["confirmed", "cancelled"]);
export type ScheduleItemStatus = z.infer<typeof scheduleItemStatusSchema>;

// groupId matches ConnectionGroup.id (null for a private-chat item).
// senderChatId is the raw Zalo user id from the webhook payload — Zalo's
// `message.from` carries no display name, so the frontend falls back to its
// own label (e.g. "you" when it equals the connection's linked chat, else
// "a group member") rather than showing the id.
export const scheduleItemSourceSchema = z.object({
  connectionId: z.string(),
  groupId: z.string().nullable(),
  senderChatId: z.string(),
});
export type ScheduleItemSource = z.infer<typeof scheduleItemSourceSchema>;

export const scheduleItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  start: z.string(), // UTC timestamptz ISO (CLAUDE.md rule 8)
  end: z.string(),
  location: z.string().nullable(),
  type: scheduleItemTypeSchema,
  status: scheduleItemStatusSchema,
  source: scheduleItemSourceSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ScheduleItem = z.infer<typeof scheduleItemSchema>;

export const scheduleItemsListResponseSchema = z.object({
  items: z.array(scheduleItemSchema),
});
export type ScheduleItemsListResponse = z.infer<typeof scheduleItemsListResponseSchema>;
