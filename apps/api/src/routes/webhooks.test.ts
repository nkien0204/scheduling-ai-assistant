// F2 webhook-linking tests (business-requirements.md §F2), plus F8's
// confirmation-reply wiring. Schedule extraction itself is F3 and tested in
// apply-extraction.test.ts, not here — applyExtraction is mocked below so
// these tests cover only webhooks.ts's own logic (routing, and turning
// ExtractionOutcome[] into Zalo replies). Supabase is faked
// (../test/fakes/supabase.ts).
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabase, type FakeSupabaseClient } from "../test/fakes/supabase.js";
import { encryptToken } from "../lib/crypto.js";
import { hashOneTimeCode } from "../lib/one-time-code.js";

vi.mock("../lib/supabase.js");

const zaloMocks = vi.hoisted(() => ({ sendMessage: vi.fn() }));
vi.mock("../connectors/zalo/client.js", () => {
  class ZaloClient {
    constructor(private readonly token: string) {}
    sendMessage(chatId: string, text: string) {
      return zaloMocks.sendMessage(this.token, chatId, text);
    }
  }
  return { ZaloClient };
});

const extractionMocks = vi.hoisted(() => ({ applyExtraction: vi.fn() }));
vi.mock("../schedule/apply-extraction.js", () => ({ applyExtraction: extractionMocks.applyExtraction }));

process.env.GEMINI_MODEL ??= "test-model";

const { webhooksRouter } = await import("./webhooks.js");
const { getServiceClient } = await import("../lib/supabase.js");

function setupDb(fake: FakeSupabaseClient) {
  vi.mocked(getServiceClient).mockReturnValue(fake as unknown as ReturnType<typeof getServiceClient>);
}

function app() {
  return new Hono().route("/api/webhooks", webhooksRouter);
}

const BOT_TOKEN = "fake-bot-token";

function seedConnection(overrides: Record<string, unknown>) {
  return {
    id: crypto.randomUUID(),
    webhook_secret: "the-secret",
    status: "pending_link",
    encrypted_token: encryptToken(BOT_TOKEN),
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
  extractionMocks.applyExtraction.mockResolvedValue([]);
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

describe("extraction confirmation replies (F8)", () => {
  it("replies in the private chat with a confirmation for a captured item", async () => {
    const connection = seedConnection({ status: "connected", linked_chat_id: "chat-1" });
    const fake = createFakeSupabase({ connections: [connection] });
    setupDb(fake);
    extractionMocks.applyExtraction.mockResolvedValue([
      { kind: "created", title: "Giải tích 2", dateLabel: "20/12 09:00-10:00" },
    ]);

    const res = await post(connection.id, "the-secret", privateMessage("Lớp Giải tích 2 lúc 9h-10h thứ 2."));
    expect(res.status).toBe(200);

    expect(zaloMocks.sendMessage).toHaveBeenCalledWith(BOT_TOKEN, "chat-1", "Đã ghi nhận: Giải tích 2, 20/12 09:00-10:00");
  });

  it("replies to the clarifying question in a private chat for an 'ask' outcome", async () => {
    const connection = seedConnection({ status: "connected", linked_chat_id: "chat-1" });
    const fake = createFakeSupabase({ connections: [connection] });
    setupDb(fake);
    extractionMocks.applyExtraction.mockResolvedValue([{ kind: "asked", reason: "no end time is stated" }]);

    const res = await post(connection.id, "the-secret", privateMessage("Có buổi họp lúc 9h."));
    expect(res.status).toBe(200);

    expect(zaloMocks.sendMessage).toHaveBeenCalledWith(
      BOT_TOKEN,
      "chat-1",
      "Chưa rõ: no end time is stated. Bạn xác nhận lại giúp mình nhé?",
    );
  });

  it("replies in the group (not the sender's own chat) with a confirmation for a captured item", async () => {
    const connection = seedConnection({ status: "connected" });
    const group = { id: crypto.randomUUID(), connection_id: connection.id, chat_id: "zgr-1" };
    const fake = createFakeSupabase({ connections: [connection], connection_groups: [group] });
    setupDb(fake);
    extractionMocks.applyExtraction.mockResolvedValue([{ kind: "created", title: "Buổi họp", dateLabel: "20/12 09:00-10:00" }]);

    const res = await post(connection.id, "the-secret", groupMessage("Họp 9h-10h ngày 20/12.", "zgr-1"));
    expect(res.status).toBe(200);

    // The reply goes to the group's chat_id, never the individual sender's id (from.id = "u2").
    expect(zaloMocks.sendMessage).toHaveBeenCalledWith(BOT_TOKEN, "zgr-1", "Đã ghi nhận: Buổi họp, 20/12 09:00-10:00");
  });

  it("replies in a group with the same reason text recorded for the pending question (F8)", async () => {
    const connection = seedConnection({ status: "connected" });
    const group = { id: crypto.randomUUID(), connection_id: connection.id, chat_id: "zgr-1" };
    const fake = createFakeSupabase({ connections: [connection], connection_groups: [group] });
    setupDb(fake);
    extractionMocks.applyExtraction.mockResolvedValue([{ kind: "asked", reason: "ambiguous time" }]);

    const res = await post(connection.id, "the-secret", groupMessage("Có gì đó lúc 9h.", "zgr-1"));
    expect(res.status).toBe(200);

    expect(zaloMocks.sendMessage).toHaveBeenCalledTimes(1);
    expect(zaloMocks.sendMessage).toHaveBeenCalledWith(
      BOT_TOKEN,
      "zgr-1",
      "Chưa rõ: ambiguous time. Bạn xác nhận lại giúp mình nhé?",
    );
  });

  it("replies with the already-formatted answer text verbatim for an 'answered' outcome (schedule Q&A)", async () => {
    const connection = seedConnection({ status: "connected", linked_chat_id: "chat-1" });
    const fake = createFakeSupabase({ connections: [connection] });
    setupDb(fake);
    extractionMocks.applyExtraction.mockResolvedValue([
      { kind: "answered", text: "Lịch ngày 14/12:\n- Họp nhóm, 09:00-11:00" },
    ]);

    const res = await post(connection.id, "the-secret", privateMessage("Hôm nay có lịch gì?"));
    expect(res.status).toBe(200);

    expect(zaloMocks.sendMessage).toHaveBeenCalledWith(BOT_TOKEN, "chat-1", "Lịch ngày 14/12:\n- Họp nhóm, 09:00-11:00");
  });

  it("replies with a generic acknowledgement when nothing schedule-related was extracted (private)", async () => {
    const connection = seedConnection({ status: "connected", linked_chat_id: "chat-1" });
    const fake = createFakeSupabase({ connections: [connection] });
    setupDb(fake);
    extractionMocks.applyExtraction.mockResolvedValue([]);

    const res = await post(connection.id, "the-secret", privateMessage("Chào bạn, hôm nay thế nào?"));
    expect(res.status).toBe(200);

    expect(zaloMocks.sendMessage).toHaveBeenCalledWith(
      BOT_TOKEN,
      "chat-1",
      "Đã nhận tin nhắn, nhưng không thấy nội dung lịch nào để ghi nhận.",
    );
  });

  it("replies with a generic acknowledgement when nothing schedule-related was extracted (group)", async () => {
    const connection = seedConnection({ status: "connected" });
    const group = { id: crypto.randomUUID(), connection_id: connection.id, chat_id: "zgr-1" };
    const fake = createFakeSupabase({ connections: [connection], connection_groups: [group] });
    setupDb(fake);
    extractionMocks.applyExtraction.mockResolvedValue([]);

    const res = await post(connection.id, "the-secret", groupMessage("Chào mọi người nha.", "zgr-1"));
    expect(res.status).toBe(200);

    expect(zaloMocks.sendMessage).toHaveBeenCalledWith(
      BOT_TOKEN,
      "zgr-1",
      "Đã nhận tin nhắn, nhưng không thấy nội dung lịch nào để ghi nhận.",
    );
  });
});

describe("duplicate delivery (F3: a retried webhook has no additional effect)", () => {
  it("processes a re-delivered Zalo message only once", async () => {
    const connection = seedConnection({ status: "connected", linked_chat_id: "chat-1" });
    const fake = createFakeSupabase({ connections: [connection] });
    setupDb(fake);

    await post(connection.id, "the-secret", privateMessage("Họp 9h mai"));
    await post(connection.id, "the-secret", privateMessage("Họp 9h mai"));

    expect(extractionMocks.applyExtraction).toHaveBeenCalledTimes(1);
    expect(zaloMocks.sendMessage).toHaveBeenCalledTimes(1);
    expect(fake.tables.raw_messages).toHaveLength(1);
  });
});

describe("confirming a move or cancellation (F5/F8)", () => {
  const ITEM = {
    id: "item-1",
    user_id: "user-1",
    title: "Buổi họp",
    status: "confirmed",
    start: "2026-12-16T00:00:00.000Z",
    end: "2026-12-16T02:00:00.000Z",
  };
  const question = (connectionId: string | undefined, seq: number, over: Record<string, unknown> = {}) => ({
    id: `q${seq}`,
    seq,
    user_id: "user-1",
    role: "assistant",
    text: `Huỷ “Buổi họp” (${seq})?`,
    proposal: {
      kind: "cancel",
      language: "vi",
      itemId: "item-1",
      title: "Buổi họp",
      from: { start: ITEM.start, end: ITEM.end },
      ...(connectionId ? { connectionId } : {}),
    },
    proposal_status: "pending",
    created_at: new Date().toISOString(),
    ...over,
  });

  function setup(questions: (connectionId: string) => Record<string, unknown>[], connectionOver = {}) {
    const connection = seedConnection({ user_id: "user-1", status: "connected", linked_chat_id: "chat-1", ...connectionOver });
    const fake = createFakeSupabase({
      connections: [connection],
      connection_groups: [{ id: "group-1", connection_id: connection.id, chat_id: "zgr-1" }],
      schedule_items: [ITEM],
      chat_messages: questions(connection.id),
    });
    setupDb(fake);
    return { connection, fake, itemStatus: () => fake.tables.schedule_items![0]!.status };
  }
  const sent = () => zaloMocks.sendMessage.mock.calls.map(([, chatId, text]) => [chatId, text]);
  const proposed = [{ kind: "proposed", title: "Buổi họp", question: "Huỷ “Buổi họp”?", code: 7 }];

  it("asks in the private chat how to answer", async () => {
    const { connection } = setup(() => []);
    extractionMocks.applyExtraction.mockResolvedValue(proposed);
    await post(connection.id, "the-secret", privateMessage("Huỷ buổi họp"));
    expect(sent()).toEqual([
      ["chat-1", "Huỷ “Buổi họp”?\nTrả lời “có 7” để đồng ý, hoặc “không 7” để giữ nguyên."],
    ]);
  });

  it("asks the owner privately about a group request; the group only hears that it's waiting", async () => {
    const { connection } = setup(() => []);
    extractionMocks.applyExtraction.mockResolvedValue(proposed);
    await post(connection.id, "the-secret", groupMessage("Huỷ buổi họp"));
    expect(sent()).toEqual([
      ["chat-1", expect.stringContaining("Trả lời “có 7”")],
      ["zgr-1", "Đã nhận yêu cầu thay đổi: Buổi họp. Đang chờ chủ lịch xác nhận."],
    ]);
  });

  it.each(["có", "Có 7", "OK", "đồng ý.", "có".normalize("NFD")])("applies the change on %j", async (text) => {
    const { connection, fake, itemStatus } = setup((id) => [question(id, 7)]);
    await post(connection.id, "the-secret", privateMessage(text));
    expect(itemStatus()).toBe("cancelled");
    // Closed for the web app too.
    expect(fake.tables.chat_messages![0]!.proposal_status).toBe("confirmed");
    expect(sent()).toEqual([["chat-1", "Đã huỷ “Buổi họp”."]]);
    expect(extractionMocks.applyExtraction).not.toHaveBeenCalled();
  });

  it("keeps the item on 'không'", async () => {
    const { connection, fake, itemStatus } = setup((id) => [question(id, 7)]);
    await post(connection.id, "the-secret", privateMessage("Không"));
    expect(itemStatus()).toBe("confirmed");
    expect(fake.tables.chat_messages![0]!.proposal_status).toBe("dismissed");
  });

  it("asks which one when several are open", async () => {
    const { connection, itemStatus } = setup((id) => [question(id, 7), question(id, 8)]);
    await post(connection.id, "the-secret", privateMessage("có"));
    expect(itemStatus()).toBe("confirmed");
    expect(sent()[0]![1]).toMatch(/có 7[\s\S]*có 8/);
  });

  it("says so when the question was already answered in the web app", async () => {
    const { connection, itemStatus } = setup((id) => [question(id, 7, { proposal_status: "dismissed" })]);
    await post(connection.id, "the-secret", privateMessage("có 7"));
    expect(itemStatus()).toBe("confirmed");
    expect(sent()).toEqual([["chat-1", "Yêu cầu 7 không còn chờ xác nhận."]]);
  });

  it.each([
    ["another user's question", (id: string) => question(id, 7, { user_id: "user-2" })],
    ["a question asked only in the web chat", () => question(undefined, 7)],
    ["a question from days ago", (id: string) => question(id, 7, { created_at: "2020-01-01T00:00:00.000Z" })],
  ])("doesn't take a bare 'ok' as the answer to %s", async (_name, make) => {
    const { connection, itemStatus } = setup((id) => [make(id)]);
    await post(connection.id, "the-secret", privateMessage("ok"));
    expect(itemStatus()).toBe("confirmed");
    expect(extractionMocks.applyExtraction).toHaveBeenCalledTimes(1);
  });

  it("never accepts an answer from a group", async () => {
    const { connection, itemStatus } = setup((id) => [question(id, 7)]);
    await post(connection.id, "the-secret", groupMessage("có 7"));
    expect(itemStatus()).toBe("confirmed");
  });

  it("treats a longer message as a normal message, not an answer", async () => {
    const { connection, itemStatus } = setup((id) => [question(id, 7)]);
    await post(connection.id, "the-secret", privateMessage("có họp lúc 9h mai"));
    expect(itemStatus()).toBe("confirmed");
    expect(extractionMocks.applyExtraction).toHaveBeenCalledTimes(1);
  });
});
