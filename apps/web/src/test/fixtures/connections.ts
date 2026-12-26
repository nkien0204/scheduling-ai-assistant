// Fixed fixtures for F2 connector-management UI tests (business-requirements.md §F2).
// All content is invented (CLAUDE.md "Secrets and data"). Bodies mirror the real API
// shapes, including the 4xx-vs-persisted-error split backend and frontend settled on:
//   - token verification fails (create or rotate) -> 422 { error }, nothing persisted/changed
//   - webhook registration fails *after* a valid token -> 2xx, connection persisted/updated
//     with status: "error" + errorReason
import type { Connection, ConnectionGroup, CreateConnectionResponse, UpdateConnectionResponse } from "@scheduling/shared";

function group(overrides: Partial<ConnectionGroup> & Pick<ConnectionGroup, "id" | "chatId">): ConnectionGroup {
  return { name: null, linkedAt: "2026-12-10T03:00:00Z", ...overrides };
}

function connection(overrides: Partial<Connection> & Pick<Connection, "id" | "status">): Connection {
  return {
    platform: "zalo",
    errorReason: null,
    botDisplayName: null,
    linkedChatId: null,
    groups: [],
    createdAt: "2026-12-10T02:00:00Z",
    updatedAt: "2026-12-10T02:00:00Z",
    ...overrides,
  };
}

// Each fixture below gets its own bot display name (plausible: every connection is a
// different user's own bot, per CLAUDE.md "Each user connects their own bot") so tests
// can scope queries to one connection's panel without colliding on shared text like a
// repeated "Groups (0/3)" heading.

export const connectionPendingLink = connection({
  id: "conn-pending",
  status: "pending_link",
  botDisplayName: "Bot Thời Khoá Biểu",
});

export const connectionConnectedNoGroups = connection({
  id: "conn-connected-0g",
  status: "connected",
  botDisplayName: "Bot Nhắc Lịch",
  linkedChatId: "9d4e0c4a3f04d65a8f15",
});

export const connectionConnectedOneGroup = connection({
  id: "conn-connected-1g",
  status: "connected",
  botDisplayName: "Bot Nhóm Dự Án",
  linkedChatId: "9d4e0c4a3f04d65a8f15",
  groups: [group({ id: "grp-1", chatId: "zgr-class-2026a", name: "Lớp CNTT K20" })],
});

export const connectionConnectedTwoGroups = connection({
  id: "conn-connected-2g",
  status: "connected",
  botDisplayName: "Bot Lớp Học",
  linkedChatId: "9d4e0c4a3f04d65a8f15",
  groups: [
    group({ id: "grp-1", chatId: "zgr-class-2026a", name: "Lớp CNTT K20" }),
    group({ id: "grp-2", chatId: "zgr-project-team", name: "Nhóm đồ án" }),
  ],
});

export const connectionConnectedThreeGroups = connection({
  id: "conn-connected-3g",
  status: "connected",
  botDisplayName: "Bot Đa Nhóm",
  linkedChatId: "9d4e0c4a3f04d65a8f15",
  groups: [
    group({ id: "grp-1", chatId: "zgr-class-2026a", name: "Lớp CNTT K20" }),
    group({ id: "grp-2", chatId: "zgr-project-team", name: "Nhóm đồ án" }),
    group({ id: "grp-3", chatId: "zgr-work-standup", name: "Standup nhóm" }),
  ],
});

export const connectionWebhookError = connection({
  id: "conn-error",
  status: "error",
  errorReason: "Could not register the webhook with Zalo. Try again in a few minutes.",
  botDisplayName: "Bot Gặp Lỗi",
});

// Same identity as connectionConnectedNoGroups, after a token rotation whose webhook
// re-registration failed (token itself was valid). Used to assert replaceConnection
// matches by id, not by object identity.
export const connectionConnectedNoGroupsWebhookError = connection({
  id: connectionConnectedNoGroups.id,
  status: "error",
  errorReason: "Could not register the webhook with Zalo. Try again in a few minutes.",
  botDisplayName: connectionConnectedNoGroups.botDisplayName,
  linkedChatId: connectionConnectedNoGroups.linkedChatId,
});

// POST /api/connections — happy path (token verified, webhook registered).
export const createConnectionSuccess: CreateConnectionResponse = {
  connection: connectionPendingLink,
  linkCode: { code: "482917", expiresAt: "2026-12-10T02:15:00Z" },
};

// POST /api/connections — token verification failed. 422, nothing persisted.
export const createConnectionBadTokenError = {
  status: 422,
  body: { error: "Zalo rejected this bot token. Check it and try again." },
};

// POST /api/connections — token valid, webhook registration failed. 201, persisted as status: "error".
export const createConnectionWebhookError: CreateConnectionResponse = {
  connection: connectionWebhookError,
  linkCode: { code: "118204", expiresAt: "2026-12-10T02:15:00Z" },
};

// PATCH /api/connections/:id — token rotation succeeds.
export const rotateTokenSuccess: UpdateConnectionResponse = {
  connection: connectionConnectedNoGroups,
};

// PATCH /api/connections/:id — new token rejected by Zalo. 422, existing connection unchanged.
export const rotateTokenBadTokenError = {
  status: 422,
  body: { error: "Zalo rejected this bot token. Check it and try again." },
};

// PATCH /api/connections/:id — new token valid, webhook re-registration failed. 200, status becomes "error".
// Same id as connectionConnectedNoGroups: this is that connection, after the failed rotation.
export const rotateTokenWebhookError: UpdateConnectionResponse = {
  connection: connectionConnectedNoGroupsWebhookError,
};

export const groupLinkCodeSuccess = { code: "775310", expiresAt: "2026-12-10T02:20:00Z" };

// F9: WhatsApp. No bot token; the backend returns the gateway config once.
export const connectionWhatsappPending = connection({
  id: "conn-wa-pending",
  platform: "whatsapp",
  status: "pending_link",
  botDisplayName: null,
});

export const connectionWhatsappConnected = connection({
  id: "conn-wa-connected",
  platform: "whatsapp",
  status: "connected",
  botDisplayName: "+84900000001",
  linkedChatId: "84900000002",
});

export const createWhatsappConnectionSuccess: CreateConnectionResponse = {
  connection: connectionWhatsappPending,
  linkCode: { code: "K7M2QX", expiresAt: "2026-12-10T02:15:00Z" },
  gateway: { webhookUrl: "https://api.example.test/api/webhooks/whatsapp/conn-wa-pending", secret: "invented-secret-1" },
};

export const rotateGatewaySecretSuccess = {
  gateway: { webhookUrl: "https://api.example.test/api/webhooks/whatsapp/conn-wa-connected", secret: "invented-secret-2" },
};
