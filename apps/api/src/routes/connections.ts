import { randomBytes } from "node:crypto";
import { Hono, type Context } from "hono";
import {
  connectionsListResponseSchema,
  createConnectionRequestSchema,
  createConnectionResponseSchema,
  deleteConnectionRequestSchema,
  gatewaySecretResponseSchema,
  groupLinkCodeResponseSchema,
  updateConnectionRequestSchema,
  updateConnectionResponseSchema,
  type Connection,
} from "@scheduling/shared";
import { gatewayWebhookUrlFor } from "../connectors/whatsapp/gateway.js";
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
  // Zalo: the bot token. WhatsApp has no token; the column (NOT NULL) holds
  // an encrypted empty string so the schema needs no change for F9.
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

function newWebhookSecret(): string {
  return randomBytes(24).toString("base64url");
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
  if (parsed.data.platform === "whatsapp") {
    return createWhatsappConnection(c, user.id);
  }
  const { platform, botToken } = parsed.data;

  const zalo = new ZaloClient(botToken);
  let me: Awaited<ReturnType<typeof zalo.getMe>>;
  try {
    me = await zalo.getMe();
  } catch (err) {
    return c.json({ error: zaloErrorMessage(err, "Zalo rejected the bot token") }, 422);
  }

  const db = getServiceClient();
  const webhookSecret = newWebhookSecret();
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
  if (existing.platform === "whatsapp") {
    return c.json({ error: "A WhatsApp connection has no bot token; rotate its gateway secret instead" }, 400);
  }

  const zalo = new ZaloClient(parsed.data.botToken);
  let me: Awaited<ReturnType<typeof zalo.getMe>>;
  try {
    me = await zalo.getMe();
  } catch (err) {
    return c.json({ error: zaloErrorMessage(err, "Zalo rejected the bot token") }, 422);
  }

  const webhookSecret = newWebhookSecret();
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

  if (existing.platform === "zalo") {
    try {
      const zalo = new ZaloClient(decryptToken(existing.encrypted_token));
      await zalo.deleteWebhook();
    } catch {
      // Best-effort: the bot token may already be invalid. Still remove our
      // own record of the connection and its secret below.
    }
  }
  // WhatsApp: deleting the row is enough — the gateway's secret stops
  // matching any connection, so its calls are rejected from now on.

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

// F9: replaces a WhatsApp connection's gateway secret. Shown once, like on
// creation; the gateway keeps working only after its config is updated.
connectionsRouter.post("/:id/gateway-secret", async (c) => {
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
    console.error("POST /api/connections/:id/gateway-secret load failed:", loadError);
    return c.json({ error: "Failed to load connection" }, 500);
  }
  if (!existing) return c.json({ error: "Connection not found" }, 404);
  if (existing.platform !== "whatsapp") {
    return c.json({ error: "Only WhatsApp connections have a gateway secret" }, 400);
  }

  const webhookSecret = newWebhookSecret();
  const { error: updateError } = await db
    .from("connections")
    .update({ webhook_secret: webhookSecret })
    .eq("id", id)
    .eq("user_id", user.id);
  if (updateError) {
    console.error("POST /api/connections/:id/gateway-secret update failed:", updateError);
    return c.json({ error: "Failed to rotate the gateway secret" }, 500);
  }

  return c.json(
    gatewaySecretResponseSchema.parse({ gateway: { webhookUrl: gatewayWebhookUrlFor(id), secret: webhookSecret } }),
  );
});

// F9: a WhatsApp connection starts with nothing to verify (no bot token).
// The user copies the returned gateway config into the gateway program, which
// then reports the bot's number (hello) and forwards messages; linking with
// the one-time code works exactly as for Zalo.
async function createWhatsappConnection(c: Context, userId: string) {
  const db = getServiceClient();
  const webhookSecret = newWebhookSecret();
  const { code, expiresAt } = generateOneTimeCode();

  const { data: inserted, error: insertError } = await db
    .from("connections")
    .insert({
      user_id: userId,
      platform: "whatsapp",
      status: "pending_link",
      encrypted_token: encryptToken(""),
      bot_display_name: null,
      webhook_secret: webhookSecret,
      private_link_code_hash: hashOneTimeCode(code),
      private_link_code_expires_at: expiresAt,
    })
    .select("*")
    .single();
  if (insertError || !inserted) {
    console.error("POST /api/connections (whatsapp) insert failed:", insertError);
    return c.json({ error: "Failed to create connection" }, 500);
  }

  return c.json(
    createConnectionResponseSchema.parse({
      connection: toConnection(inserted, []),
      linkCode: { code, expiresAt },
      gateway: { webhookUrl: gatewayWebhookUrlFor(inserted.id), secret: webhookSecret },
    }),
    201,
  );
}
