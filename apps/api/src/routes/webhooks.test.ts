// F2 webhook-linking tests (business-requirements.md §F2). Schedule extraction
// itself is F3 and not covered here. Supabase is faked (../test/fakes/supabase.ts).
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabase, type FakeSupabaseClient } from "../test/fakes/supabase.js";
import { hashOneTimeCode } from "../lib/one-time-code.js";

vi.mock("../lib/supabase.js");

const { webhooksRouter } = await import("./webhooks.js");
const { getServiceClient } = await import("../lib/supabase.js");

function setupDb(fake: FakeSupabaseClient) {
  vi.mocked(getServiceClient).mockReturnValue(fake as unknown as ReturnType<typeof getServiceClient>);
}

function app() {
  return new Hono().route("/api/webhooks", webhooksRouter);
}

function seedConnection(overrides: Record<string, unknown>) {
  return {
    id: crypto.randomUUID(),
    webhook_secret: "the-secret",
    status: "pending_link",
    bot_display_name: "Bot Trợ lí lịch trình",
    linked_chat_id: null,
    private_link_code_hash: null,
    private_link_code_expires_at: null,
    group_link_code_hash: null,
    group_link_code_expires_at: null,
    ...overrides,
  };
}

function futureExpiry(): string {
  return new Date(Date.now() + 10 * 60 * 1000).toISOString();
}

function post(connectionId: string, secret: string | undefined, event: unknown) {
  return app().request(`/api/webhooks/zalo/${connectionId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(secret ? { "X-Bot-Api-Secret-Token": secret } : {}) },
    body: JSON.stringify(event),
  });
}

function privateMessage(text: string) {
  return { message: { message_id: "m1", date: Date.now(), from: { id: "u1" }, chat: { id: "chat-1", chat_type: "PRIVATE" }, text } };
}

function groupMessage(text: string, chatId = "zgr-1") {
  return { message: { message_id: "m2", date: Date.now(), from: { id: "u2" }, chat: { id: chatId, chat_type: "GROUP" }, text } };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("webhook secret", () => {
  it("401s on a missing or wrong X-Bot-Api-Secret-Token", async () => {
    const connection = seedConnection({});
    const fake = createFakeSupabase({ connections: [connection] });
    setupDb(fake);

    const wrongSecret = await post(connection.id, "wrong-secret", privateMessage("hi"));
    expect(wrongSecret.status).toBe(401);

    const missing = await post(connection.id, undefined, privateMessage("hi"));
    expect(missing.status).toBe(401);
  });
});

describe("private chat linking", () => {
  it("links the private chat when the message text matches the unexpired code", async () => {
    const code = "ABC234";
    const connection = seedConnection({
      private_link_code_hash: hashOneTimeCode(code),
      private_link_code_expires_at: futureExpiry(),
    });
    const fake = createFakeSupabase({ connections: [connection] });
    setupDb(fake);

    const res = await post(connection.id, "the-secret", privateMessage(code));
    expect(res.status).toBe(200);

    const stored = fake.tables.connections![0]!;
    expect(stored.status).toBe("connected");
    expect(stored.linked_chat_id).toBe("chat-1");
    expect(stored.private_link_code_hash).toBeNull();
  });

  it("ignores a non-matching code and leaves the connection pending", async () => {
    const connection = seedConnection({
      private_link_code_hash: hashOneTimeCode("ABC234"),
      private_link_code_expires_at: futureExpiry(),
    });
    const fake = createFakeSupabase({ connections: [connection] });
    setupDb(fake);

    const res = await post(connection.id, "the-secret", privateMessage("hello there"));
    expect(res.status).toBe(200);
    expect(fake.tables.connections![0]!.status).toBe("pending_link");
    expect(fake.tables.connections![0]!.linked_chat_id).toBeNull();
  });

  it("ignores an expired code", async () => {
    const connection = seedConnection({
      private_link_code_hash: hashOneTimeCode("ABC234"),
      private_link_code_expires_at: new Date(Date.now() - 1000).toISOString(),
    });
    const fake = createFakeSupabase({ connections: [connection] });
    setupDb(fake);

    const res = await post(connection.id, "the-secret", privateMessage("ABC234"));
    expect(res.status).toBe(200);
    expect(fake.tables.connections![0]!.status).toBe("pending_link");
  });
});

describe("group linking", () => {
  it("strips the bot's (space-containing) display name before matching the group code", async () => {
    const code = "XYZ789";
    const connection = seedConnection({
      status: "connected",
      group_link_code_hash: hashOneTimeCode(code),
      group_link_code_expires_at: futureExpiry(),
    });
    const fake = createFakeSupabase({ connections: [connection], connection_groups: [] });
    setupDb(fake);

    const res = await post(connection.id, "the-secret", groupMessage(`@Bot Trợ lí lịch trình ${code}`, "zgr-new"));
    expect(res.status).toBe(200);

    expect(fake.tables.connection_groups!).toHaveLength(1);
    expect(fake.tables.connection_groups![0]!.chat_id).toBe("zgr-new");
    expect(fake.tables.connections![0]!.group_link_code_hash).toBeNull();
  });

  it("does not add a 4th group even if the code matches", async () => {
    const code = "CAP0001";
    const connection = seedConnection({
      status: "connected",
      group_link_code_hash: hashOneTimeCode(code),
      group_link_code_expires_at: futureExpiry(),
    });
    const existingGroups = [1, 2, 3].map((n) => ({ id: crypto.randomUUID(), connection_id: connection.id, chat_id: `zgr-${n}` }));
    const fake = createFakeSupabase({ connections: [connection], connection_groups: existingGroups });
    setupDb(fake);

    const res = await post(connection.id, "the-secret", groupMessage(code, "zgr-4th"));
    expect(res.status).toBe(200);
    expect(fake.tables.connection_groups!).toHaveLength(3);
  });

  it("does nothing for a message from a group that is not yet linked and has no matching code", async () => {
    const connection = seedConnection({ status: "connected" });
    const fake = createFakeSupabase({ connections: [connection], connection_groups: [] });
    setupDb(fake);

    const res = await post(connection.id, "the-secret", groupMessage("just chatting, no code here", "zgr-random"));
    expect(res.status).toBe(200);
    expect(fake.tables.connection_groups ?? []).toHaveLength(0);
  });
});
