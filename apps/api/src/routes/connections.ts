import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import {
  connectionsListResponseSchema,
  createConnectionRequestSchema,
  createConnectionResponseSchema,
  deleteConnectionRequestSchema,
  groupLinkCodeResponseSchema,
  updateConnectionRequestSchema,
  updateConnectionResponseSchema,
  type Connection,
} from "@scheduling/shared";
import { ZaloApiError, ZaloClient } from "../connectors/zalo/client.js";
import { decryptToken, encryptToken } from "../lib/crypto.js";
import { generateOneTimeCode, hashOneTimeCode } from "../lib/one-time-code.js";
import { getServiceClient } from "../lib/supabase.js";
import { requireAuth } from "../middleware/auth.js";

const MAX_GROUPS = 3;

type ConnectionRow = {
  id: string;
  platform: "zalo" | "whatsapp";
  status: "pending_link" | "connected" | "error";
  error_reason: string | null;
  encrypted_token: string;
  bot_display_name: string | null;
  webhook_secret: string;
  linked_chat_id: string | null;
  created_at: string;
  updated_at: string;
};
type GroupRow = { id: string; connection_id: string; chat_id: string; name: string | null; linked_at: string };

function toConnection(row: ConnectionRow, groups: GroupRow[]): Connection {
  return {
    id: row.id,
    platform: row.platform,
    status: row.status,
    errorReason: row.error_reason,
    botDisplayName: row.bot_display_name,
    linkedChatId: row.linked_chat_id,
    groups: groups.map((g) => ({ id: g.id, chatId: g.chat_id, name: g.name, linkedAt: g.linked_at })),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function webhookUrlFor(connectionId: string): string {
  const base = process.env.API_PUBLIC_URL;
  if (!base) throw new Error("Missing required env var: API_PUBLIC_URL");
  return `${base.replace(/\/$/, "")}/api/webhooks/zalo/${connectionId}`;
}

function zaloErrorMessage(err: unknown, fallback: string): string {
  return err instanceof ZaloApiError ? err.message : fallback;
}

async function fetchGroups(connectionIds: string[]): Promise<GroupRow[]> {
  if (connectionIds.length === 0) return [];
  const db = getServiceClient();
  const { data, error } = await db.from("connection_groups").select("*").in("connection_id", connectionIds);
  if (error) throw error;
  return data ?? [];
}

// Every query below filters by user_id itself: the service client bypasses
// RLS (CLAUDE.md architecture rule 2).
export const connectionsRouter = new Hono();
connectionsRouter.use("*", requireAuth);

connectionsRouter.get("/", async (c) => {
  const user = c.get("user");
  const db = getServiceClient();
  const { data: rows, error } = await db.from("connections").select("*").eq("user_id", user.id);
  if (error) {
    console.error("GET /api/connections failed:", error);
    return c.json({ error: "Failed to load connections" }, 500);
  }

  const groups = await fetchGroups((rows ?? []).map((r) => r.id));
  const connections = (rows ?? []).map((row) => toConnection(row, groups.filter((g) => g.connection_id === row.id)));
  return c.json(connectionsListResponseSchema.parse({ connections }));
});

connectionsRouter.post("/", async (c) => {
  const user = c.get("user");
  const body = await c.req.json().catch(() => null);
  const parsed = createConnectionRequestSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: "Invalid request body" }, 400);
  const { platform, botToken } = parsed.data;

  if (platform !== "zalo") {
    return c.json({ error: "WhatsApp is not available yet" }, 400);
  }

  const zalo = new ZaloClient(botToken);
  let me: Awaited<ReturnType<typeof zalo.getMe>>;
  try {
    me = await zalo.getMe();
  } catch (err) {
    return c.json({ error: zaloErrorMessage(err, "Zalo rejected the bot token") }, 422);
  }

  const db = getServiceClient();
  const webhookSecret = randomBytes(24).toString("base64url");
  const { code, expiresAt } = generateOneTimeCode();

  const { data: inserted, error: insertError } = await db
    .from("connections")
    .insert({
      user_id: user.id,
      platform,
      status: "pending_link",
      encrypted_token: encryptToken(botToken),
      bot_display_name: me.display_name,
      webhook_secret: webhookSecret,
      private_link_code_hash: hashOneTimeCode(code),
      private_link_code_expires_at: expiresAt,
    })
    .select("*")
    .single();
  if (insertError || !inserted) {
    console.error("POST /api/connections insert failed:", insertError);
    return c.json({ error: "Failed to create connection" }, 500);
  }

  try {
    await zalo.setWebhook(webhookUrlFor(inserted.id), webhookSecret);
  } catch (err) {
    console.error("POST /api/connections setWebhook failed:", err);
    const reason = zaloErrorMessage(err, "Webhook registration failed");
    const { data: updated } = await db
      .from("connections")
      .update({ status: "error", error_reason: reason })
      .eq("id", inserted.id)
      .eq("user_id", user.id)
      .select("*")
      .single();
    return c.json(
      createConnectionResponseSchema.parse({
        connection: toConnection(updated ?? inserted, []),
        linkCode: { code, expiresAt },
      }),
      201,
    );
  }

  return c.json(
    createConnectionResponseSchema.parse({ connection: toConnection(inserted, []), linkCode: { code, expiresAt } }),
    201,
  );
});

connectionsRouter.patch("/:id", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  const parsed = updateConnectionRequestSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: "Invalid request body" }, 400);

  const db = getServiceClient();
  const { data: existing, error: loadError } = await db
    .from("connections")
    .select("*")
    .eq("id", id)
    .eq("user_id", user.id)
    .maybeSingle();
  if (loadError) {
    console.error("PATCH /api/connections/:id load failed:", loadError);
    return c.json({ error: "Failed to load connection" }, 500);
  }
  if (!existing) return c.json({ error: "Connection not found" }, 404);

  const zalo = new ZaloClient(parsed.data.botToken);
  let me: Awaited<ReturnType<typeof zalo.getMe>>;
  try {
    me = await zalo.getMe();
  } catch (err) {
    return c.json({ error: zaloErrorMessage(err, "Zalo rejected the bot token") }, 422);
  }

  const webhookSecret = randomBytes(24).toString("base64url");
  try {
    await zalo.setWebhook(webhookUrlFor(existing.id), webhookSecret);
  } catch (err) {
    console.error("PATCH /api/connections/:id setWebhook failed:", err);
    const reason = zaloErrorMessage(err, "Webhook registration failed");
    const { data: updated, error: updateError } = await db
      .from("connections")
      .update({
        status: "error",
        error_reason: reason,
        encrypted_token: encryptToken(parsed.data.botToken),
        bot_display_name: me.display_name,
        webhook_secret: webhookSecret,
      })
      .eq("id", id)
      .eq("user_id", user.id)
      .select("*")
      .single();
    if (updateError || !updated) {
      console.error("PATCH /api/connections/:id update (error path) failed:", updateError);
      return c.json({ error: "Failed to update connection" }, 500);
    }
    const groups = await fetchGroups([id]);
    return c.json(updateConnectionResponseSchema.parse({ connection: toConnection(updated, groups) }));
  }

  const { data: updated, error: updateError } = await db
    .from("connections")
    .update({
      status: existing.linked_chat_id ? "connected" : "pending_link",
      error_reason: null,
      encrypted_token: encryptToken(parsed.data.botToken),
      bot_display_name: me.display_name,
      webhook_secret: webhookSecret,
    })
    .eq("id", id)
    .eq("user_id", user.id)
    .select("*")
    .single();
  if (updateError || !updated) {
    console.error("PATCH /api/connections/:id update failed:", updateError);
    return c.json({ error: "Failed to update connection" }, 500);
  }
  const groups = await fetchGroups([id]);
  return c.json(updateConnectionResponseSchema.parse({ connection: toConnection(updated, groups) }));
});

connectionsRouter.delete("/:id", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  const parsed = deleteConnectionRequestSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: "Invalid request body" }, 400);

  const db = getServiceClient();
  const { data: existing, error: loadError } = await db
    .from("connections")
    .select("*")
    .eq("id", id)
    .eq("user_id", user.id)
    .maybeSingle();
  if (loadError) {
    console.error("DELETE /api/connections/:id load failed:", loadError);
    return c.json({ error: "Failed to load connection" }, 500);
  }
  if (!existing) return c.json({ error: "Connection not found" }, 404);

  try {
    const zalo = new ZaloClient(decryptToken(existing.encrypted_token));
    await zalo.deleteWebhook();
  } catch {
    // Best-effort: the bot token may already be invalid. Still remove our
    // own record of the connection and its secret below.
  }

  if (!parsed.data.keepScheduleItems) {
    // Schedule items belong to F3's schema; deleting them here is a no-op
    // today and becomes real once that table exists.
  }

  const { error: deleteError } = await db.from("connections").delete().eq("id", id).eq("user_id", user.id);
  if (deleteError) {
    console.error("DELETE /api/connections/:id delete failed:", deleteError);
    return c.json({ error: "Failed to delete connection" }, 500);
  }

  return c.json({ ok: true });
});

connectionsRouter.post("/:id/groups/link-code", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");

  const db = getServiceClient();
  const { data: existing, error: loadError } = await db
    .from("connections")
    .select("*")
    .eq("id", id)
    .eq("user_id", user.id)
    .maybeSingle();
  if (loadError) {
    console.error("POST /api/connections/:id/groups/link-code load failed:", loadError);
    return c.json({ error: "Failed to load connection" }, 500);
  }
  if (!existing) return c.json({ error: "Connection not found" }, 404);

  const groups = await fetchGroups([id]);
  if (groups.length >= MAX_GROUPS) {
    return c.json({ error: `A connection can have at most ${MAX_GROUPS} groups` }, 400);
  }

  const { code, expiresAt } = generateOneTimeCode();
  const { error: updateError } = await db
    .from("connections")
    .update({ group_link_code_hash: hashOneTimeCode(code), group_link_code_expires_at: expiresAt })
    .eq("id", id)
    .eq("user_id", user.id);
  if (updateError) {
    console.error("POST /api/connections/:id/groups/link-code update failed:", updateError);
    return c.json({ error: "Failed to generate link code" }, 500);
  }

  return c.json(groupLinkCodeResponseSchema.parse({ code, expiresAt }));
});

connectionsRouter.delete("/:id/groups/:groupId", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const groupId = c.req.param("groupId");

  const db = getServiceClient();
  const { data: existing, error: loadError } = await db
    .from("connections")
    .select("*")
    .eq("id", id)
    .eq("user_id", user.id)
    .maybeSingle();
  if (loadError) {
    console.error("DELETE /api/connections/:id/groups/:groupId load failed:", loadError);
    return c.json({ error: "Failed to load connection" }, 500);
  }
  if (!existing) return c.json({ error: "Connection not found" }, 404);

  const { error: deleteError } = await db
    .from("connection_groups")
    .delete()
    .eq("id", groupId)
    .eq("connection_id", id);
  if (deleteError) {
    console.error("DELETE /api/connections/:id/groups/:groupId delete failed:", deleteError);
    return c.json({ error: "Failed to remove group" }, 500);
  }

  const groups = await fetchGroups([id]);
  return c.json(updateConnectionResponseSchema.parse({ connection: toConnection(existing, groups) }));
});
