// F2 route tests (business-requirements.md §F2). Supabase and the Zalo API are
// faked (see ../test/fakes/supabase.ts) so these run without a real project or
// network calls, and so a missing user_id filter (CLAUDE.md architecture rule 2)
// shows up as a failing test rather than a cross-user data leak in production.
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabase, type FakeSupabaseClient } from "../test/fakes/supabase.js";
import { encryptToken, decryptToken } from "../lib/crypto.js";

const zaloMocks = vi.hoisted(() => ({
  getMe: vi.fn(),
  setWebhook: vi.fn(),
  deleteWebhook: vi.fn(),
}));

vi.mock("../connectors/zalo/client.js", () => {
  class ZaloApiError extends Error {
    constructor(
      public method: string,
      public code: number | undefined,
      message: string,
    ) {
      super(`Zalo ${method} failed: ${message}`);
    }
  }
  class ZaloClient {
    constructor(public token: string) {}
    getMe() {
      return zaloMocks.getMe(this.token);
    }
    setWebhook(url: string, secret: string) {
      return zaloMocks.setWebhook(url, secret);
    }
    deleteWebhook() {
      return zaloMocks.deleteWebhook(this.token);
    }
  }
  return { ZaloClient, ZaloApiError };
});

vi.mock("../lib/supabase.js");

const { connectionsRouter } = await import("./connections.js");
const { getAnonClient, getServiceClient } = await import("../lib/supabase.js");

const USER_A = { id: "11111111-1111-1111-1111-111111111111", email: "a@test.local" };
const USER_B = { id: "22222222-2222-2222-2222-222222222222", email: "b@test.local" };
const TOKENS: Record<string, typeof USER_A> = { "token-a": USER_A, "token-b": USER_B };

function setupAuth(fake: FakeSupabaseClient) {
  vi.mocked(getServiceClient).mockReturnValue(fake as unknown as ReturnType<typeof getServiceClient>);
  vi.mocked(getAnonClient).mockReturnValue({
    auth: {
      getUser: vi.fn(async (token?: string) => {
        const user = token ? TOKENS[token] : undefined;
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: "invalid" } };
      }),
    },
  } as unknown as ReturnType<typeof getAnonClient>);
}

function app() {
  return new Hono().route("/api/connections", connectionsRouter);
}

function authed(token: string, init: RequestInit = {}) {
  return { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } };
}

// res.json() is typed unknown; every response here is this API's own JSON.
async function json(res: Response): Promise<any> {
  return res.json();
}

function seedConnection(overrides: Record<string, unknown>) {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    platform: "zalo",
    status: "pending_link",
    error_reason: null,
    encrypted_token: encryptToken("seed-bot-token"),
    bot_display_name: "Seed Bot",
    webhook_secret: "seed-secret",
    linked_chat_id: null,
    private_link_code_hash: null,
    private_link_code_expires_at: null,
    group_link_code_hash: null,
    group_link_code_expires_at: null,
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/connections", () => {
  it("only returns the authenticated user's own connections", async () => {
    const mine = seedConnection({ user_id: USER_A.id, bot_display_name: "Mine" });
    const theirs = seedConnection({ user_id: USER_B.id, bot_display_name: "Theirs" });
    const fake = createFakeSupabase({ connections: [mine, theirs] });
    setupAuth(fake);

    const res = await app().request("/api/connections", authed("token-a"));
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.connections).toHaveLength(1);
    expect(body.connections[0].botDisplayName).toBe("Mine");
  });

  it("401s without a bearer token", async () => {
    setupAuth(createFakeSupabase());
    const res = await app().request("/api/connections");
    expect(res.status).toBe(401);
  });
});

describe("POST /api/connections", () => {
  it("creates a pending_link connection on a valid token, and never returns the token", async () => {
    const fake = createFakeSupabase();
    setupAuth(fake);
    zaloMocks.getMe.mockResolvedValue({ id: "bot1", display_name: "My Bot" });
    zaloMocks.setWebhook.mockResolvedValue(true);

    const res = await app().request(
      "/api/connections",
      authed("token-a", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform: "zalo", botToken: "a-real-token" }),
      }),
    );

    expect(res.status).toBe(201);
    const body = await json(res);
    expect(body.connection.status).toBe("pending_link");
    expect(body.connection.botDisplayName).toBe("My Bot");
    expect(body).not.toHaveProperty("connection.encrypted_token");
    expect(JSON.stringify(body)).not.toContain("a-real-token");
    expect(body.linkCode.code).toMatch(/^[A-Z0-9]{6}$/);

    const stored = fake.tables.connections![0]!;
    expect(stored.user_id).toBe(USER_A.id);
    expect(decryptToken(stored.encrypted_token as string)).toBe("a-real-token");
  });

  it("rejects an invalid token with 422 and persists nothing", async () => {
    const fake = createFakeSupabase();
    setupAuth(fake);
    const { ZaloApiError } = await import("../connectors/zalo/client.js");
    zaloMocks.getMe.mockRejectedValue(new ZaloApiError("getMe", 401, "invalid token"));

    const res = await app().request(
      "/api/connections",
      authed("token-a", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform: "zalo", botToken: "not-a-real-token" }),
      }),
    );

    expect(res.status).toBe(422);
    expect(fake.tables.connections ?? []).toHaveLength(0);
  });

  it("persists status: error with a reason when the token is valid but webhook registration fails", async () => {
    const fake = createFakeSupabase();
    setupAuth(fake);
    zaloMocks.getMe.mockResolvedValue({ id: "bot1", display_name: "My Bot" });
    zaloMocks.setWebhook.mockRejectedValue(new Error("Zalo setWebhook failed: HTTP 500"));

    const res = await app().request(
      "/api/connections",
      authed("token-a", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform: "zalo", botToken: "a-real-token" }),
      }),
    );

    expect(res.status).toBe(201);
    const body = await json(res);
    expect(body.connection.status).toBe("error");
    expect(body.connection.errorReason).toBeTruthy();
    expect(fake.tables.connections!).toHaveLength(1);
  });
});

describe("PATCH /api/connections/:id", () => {
  it("rotates the token and re-checks status against the existing link state", async () => {
    const existing = seedConnection({ user_id: USER_A.id, status: "connected", linked_chat_id: "chat-123" });
    const fake = createFakeSupabase({ connections: [existing] });
    setupAuth(fake);
    zaloMocks.getMe.mockResolvedValue({ id: "bot1", display_name: "Renamed Bot" });
    zaloMocks.setWebhook.mockResolvedValue(true);

    const res = await app().request(
      `/api/connections/${existing.id}`,
      authed("token-a", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ botToken: "a-fresh-token" }),
      }),
    );

    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.connection.status).toBe("connected");
    expect(body.connection.botDisplayName).toBe("Renamed Bot");
  });

  it("rejects an invalid replacement token with 422 and leaves the stored token untouched", async () => {
    const existing = seedConnection({ user_id: USER_A.id, status: "connected", linked_chat_id: "chat-123" });
    const fake = createFakeSupabase({ connections: [existing] });
    setupAuth(fake);
    const { ZaloApiError } = await import("../connectors/zalo/client.js");
    zaloMocks.getMe.mockRejectedValue(new ZaloApiError("getMe", 401, "invalid token"));

    const res = await app().request(
      `/api/connections/${existing.id}`,
      authed("token-a", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ botToken: "still-not-valid" }),
      }),
    );

    expect(res.status).toBe(422);
    expect(fake.tables.connections![0]!.encrypted_token).toBe(existing.encrypted_token);
  });

  it("404s when the connection belongs to a different user", async () => {
    const theirs = seedConnection({ user_id: USER_B.id });
    const fake = createFakeSupabase({ connections: [theirs] });
    setupAuth(fake);

    const res = await app().request(
      `/api/connections/${theirs.id}`,
      authed("token-a", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ botToken: "whatever" }),
      }),
    );

    expect(res.status).toBe(404);
  });
});

describe("DELETE /api/connections/:id", () => {
  it("removes the connection and attempts to delete the webhook with the decrypted token", async () => {
    const existing = seedConnection({ user_id: USER_A.id });
    const fake = createFakeSupabase({ connections: [existing] });
    setupAuth(fake);
    zaloMocks.deleteWebhook.mockResolvedValue(true);

    const res = await app().request(
      `/api/connections/${existing.id}`,
      authed("token-a", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keepScheduleItems: true }),
      }),
    );

    expect(res.status).toBe(200);
    expect(fake.tables.connections!).toHaveLength(0);
    expect(zaloMocks.deleteWebhook).toHaveBeenCalledWith("seed-bot-token");
  });

  it("still deletes the row even if the stored token is now invalid (best-effort webhook removal)", async () => {
    const existing = seedConnection({ user_id: USER_A.id });
    const fake = createFakeSupabase({ connections: [existing] });
    setupAuth(fake);
    zaloMocks.deleteWebhook.mockRejectedValue(new Error("Zalo deleteWebhook failed: HTTP 401"));

    const res = await app().request(
      `/api/connections/${existing.id}`,
      authed("token-a", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keepScheduleItems: false }),
      }),
    );

    expect(res.status).toBe(200);
    expect(fake.tables.connections!).toHaveLength(0);
  });

  it("404s when deleting a connection that belongs to a different user", async () => {
    const theirs = seedConnection({ user_id: USER_B.id });
    const fake = createFakeSupabase({ connections: [theirs] });
    setupAuth(fake);

    const res = await app().request(
      `/api/connections/${theirs.id}`,
      authed("token-a", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keepScheduleItems: true }),
      }),
    );

    expect(res.status).toBe(404);
    expect(fake.tables.connections!).toHaveLength(1);
  });
});

describe("group link codes", () => {
  it("rejects a 4th group link code once 3 groups are already linked", async () => {
    const existing = seedConnection({ user_id: USER_A.id, status: "connected" });
    const groups = [1, 2, 3].map((n) => ({
      id: crypto.randomUUID(),
      connection_id: existing.id,
      chat_id: `zgr-${n}`,
      name: null,
      linked_at: new Date().toISOString(),
    }));
    const fake = createFakeSupabase({ connections: [existing], connection_groups: groups });
    setupAuth(fake);

    const res = await app().request(
      `/api/connections/${existing.id}/groups/link-code`,
      authed("token-a", { method: "POST" }),
    );

    expect(res.status).toBe(400);
  });

  it("removes a linked group", async () => {
    const existing = seedConnection({ user_id: USER_A.id, status: "connected" });
    const group = { id: crypto.randomUUID(), connection_id: existing.id, chat_id: "zgr-1", name: "Class group", linked_at: new Date().toISOString() };
    const fake = createFakeSupabase({ connections: [existing], connection_groups: [group] });
    setupAuth(fake);

    const res = await app().request(`/api/connections/${existing.id}/groups/${group.id}`, authed("token-a", { method: "DELETE" }));

    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.connection.groups).toHaveLength(0);
  });
});

// F9: WhatsApp connections have no bot token; the gateway authenticates with a
// secret the backend generates and returns once.
describe("WhatsApp connections", () => {
  async function createWhatsapp(fake: FakeSupabaseClient) {
    setupAuth(fake);
    return app().request(
      "/api/connections",
      authed("token-a", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform: "whatsapp" }),
      }),
    );
  }

  it("creates a connection without asking Zalo, returning the link code and gateway config once", async () => {
    const fake = createFakeSupabase();
    const res = await createWhatsapp(fake);
    expect(res.status).toBe(201);
    const body = await json(res);

    expect(body.connection.platform).toBe("whatsapp");
    expect(body.connection.status).toBe("pending_link");
    expect(body.connection.botDisplayName).toBeNull();
    expect(body.linkCode.code).toMatch(/^[A-Z2-9]{6}$/);
    expect(body.gateway.webhookUrl).toBe(`https://api.example.test/api/webhooks/whatsapp/${body.connection.id}`);
    expect(zaloMocks.getMe).not.toHaveBeenCalled();

    const row = fake.tables.connections![0]!;
    expect(row.user_id).toBe(USER_A.id);
    expect(row.webhook_secret).toBe(body.gateway.secret);
    expect(decryptToken(row.encrypted_token as string)).toBe("");
  });

  it("never returns the gateway secret from GET", async () => {
    const fake = createFakeSupabase();
    const created = await json(await createWhatsapp(fake));
    const res = await app().request("/api/connections", authed("token-a"));
    const text = await res.text();
    expect(text).not.toContain(created.gateway.secret);
  });

  it("still requires a bot token for Zalo", async () => {
    setupAuth(createFakeSupabase());
    const res = await app().request(
      "/api/connections",
      authed("token-a", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform: "zalo" }),
      }),
    );
    expect(res.status).toBe(400);
  });

  it("rotates the gateway secret for its owner only, and only for WhatsApp", async () => {
    const wa = seedConnection({ user_id: USER_A.id, platform: "whatsapp", webhook_secret: "old-secret" });
    const zalo = seedConnection({ user_id: USER_A.id });
    const fake = createFakeSupabase({ connections: [wa, zalo] });
    setupAuth(fake);

    const res = await app().request(`/api/connections/${wa.id}/gateway-secret`, authed("token-a", { method: "POST" }));
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.gateway.secret).not.toBe("old-secret");
    expect(body.gateway.webhookUrl).toBe(`https://api.example.test/api/webhooks/whatsapp/${wa.id}`);
    expect(fake.tables.connections!.find((r) => r.id === wa.id)!.webhook_secret).toBe(body.gateway.secret);

    const otherUser = await app().request(`/api/connections/${wa.id}/gateway-secret`, authed("token-b", { method: "POST" }));
    expect(otherUser.status).toBe(404);
    const notWhatsapp = await app().request(`/api/connections/${zalo.id}/gateway-secret`, authed("token-a", { method: "POST" }));
    expect(notWhatsapp.status).toBe(400);
  });

  it("refuses PATCH (bot token rotation) for WhatsApp", async () => {
    const wa = seedConnection({ user_id: USER_A.id, platform: "whatsapp" });
    setupAuth(createFakeSupabase({ connections: [wa] }));
    const res = await app().request(
      `/api/connections/${wa.id}`,
      authed("token-a", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ botToken: "anything" }),
      }),
    );
    expect(res.status).toBe(400);
    expect(zaloMocks.getMe).not.toHaveBeenCalled();
  });

  it("deletes without calling Zalo", async () => {
    const wa = seedConnection({ user_id: USER_A.id, platform: "whatsapp" });
    const fake = createFakeSupabase({ connections: [wa] });
    setupAuth(fake);
    const res = await app().request(
      `/api/connections/${wa.id}`,
      authed("token-a", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keepScheduleItems: true }),
      }),
    );
    expect(res.status).toBe(200);
    expect(fake.tables.connections).toHaveLength(0);
    expect(zaloMocks.deleteWebhook).not.toHaveBeenCalled();
  });
});
