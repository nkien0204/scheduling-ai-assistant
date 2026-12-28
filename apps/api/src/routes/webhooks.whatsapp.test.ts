// F9 webhook tests: the WhatsApp gateway route. Same F2 linking rules and F8
// replies as the Zalo route (webhooks.test.ts), but replies come back in the
// response body for the gateway to send. Extraction itself is F3 and mocked
// here, as in webhooks.test.ts. Supabase is faked (../test/fakes/supabase.ts).
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabase, type FakeSupabaseClient } from "../test/fakes/supabase.js";
import { encryptToken } from "../lib/crypto.js";
import { hashOneTimeCode } from "../lib/one-time-code.js";

vi.mock("../lib/supabase.js");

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

// Invented identities only (CLAUDE.md "Secrets and data").
const BOT_NUMBER = "84900000001";
const USER_NUMBER = "84900000002";
const USER_LID = "lid:201234567890123";
const OTHER_NUMBER = "84900000003";
const GROUP_JID = "120363000000000001@g.us";
const SECRET = "gateway-secret-for-tests";

function seedConnection(overrides: Record<string, unknown> = {}) {
  return {
    id: crypto.randomUUID(),
    user_id: "11111111-1111-1111-1111-111111111111",
    platform: "whatsapp",
    webhook_secret: SECRET,
    status: "pending_link",
    encrypted_token: encryptToken(""),
    bot_display_name: `+${BOT_NUMBER}`,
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

function post(connectionId: string, secret: string | undefined, body: unknown) {
  return app().request(`/api/webhooks/whatsapp/${connectionId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(secret ? { "X-Gateway-Secret": secret } : {}) },
    body: JSON.stringify(body),
  });
}

let nextId = 0;
function privateMessage(text: string, senderId = USER_NUMBER, senderAltId?: string) {
  return { type: "message", messageId: `3EB0${++nextId}`, chatType: "PRIVATE", chatId: senderId, senderId, senderAltId, text };
}
function groupMessage(text: string, chatId = GROUP_JID, senderId = USER_NUMBER) {
  return { type: "message", messageId: `3EB0${++nextId}`, chatType: "GROUP", chatId, senderId, text };
}

// res.json() is typed unknown; every response here is this API's own JSON.
async function json(res: Response): Promise<any> {
  return res.json();
}

beforeEach(() => {
  vi.clearAllMocks();
  extractionMocks.applyExtraction.mockResolvedValue([]);
});

describe("POST /api/webhooks/whatsapp/:connectionId — authentication", () => {
  it("rejects a wrong or missing gateway secret", async () => {
    const conn = seedConnection();
    setupDb(createFakeSupabase({ connections: [conn] }));
    expect((await post(conn.id, "wrong", privateMessage("hi"))).status).toBe(401);
    expect((await post(conn.id, undefined, privateMessage("hi"))).status).toBe(401);
  });

  it("rejects a Zalo connection even with its secret, and an unknown connection", async () => {
    const zalo = seedConnection({ platform: "zalo" });
    setupDb(createFakeSupabase({ connections: [zalo] }));
    expect((await post(zalo.id, SECRET, privateMessage("hi"))).status).toBe(401);
    expect((await post(crypto.randomUUID(), SECRET, privateMessage("hi"))).status).toBe(401);
  });

  it("400s on a payload outside the gateway protocol", async () => {
    const conn = seedConnection();
    setupDb(createFakeSupabase({ connections: [conn] }));
    const res = await post(conn.id, SECRET, { type: "message", text: "no ids" });
    expect(res.status).toBe(400);
  });
});

describe("hello", () => {
  it("records the bot's number as the connection's display name", async () => {
    const conn = seedConnection({ bot_display_name: null });
    const fake = createFakeSupabase({ connections: [conn] });
    setupDb(fake);

    const res = await post(conn.id, SECRET, { type: "hello", botNumber: BOT_NUMBER });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ ok: true, replies: [] });
    expect(fake.tables.connections![0]!.bot_display_name).toBe(`+${BOT_NUMBER}`);
  });
});

describe("private chat linking (F2)", () => {
  it("links the sender who sends the one-time code, and replies nothing", async () => {
    const conn = seedConnection({ private_link_code_hash: hashOneTimeCode("ABC234"), private_link_code_expires_at: futureExpiry() });
    const fake = createFakeSupabase({ connections: [conn] });
    setupDb(fake);

    const res = await post(conn.id, SECRET, privateMessage(" abc234 "));
    expect(await json(res)).toEqual({ ok: true, replies: [] });
    const row = fake.tables.connections![0]!;
    expect(row.linked_chat_id).toBe(USER_NUMBER);
    expect(row.status).toBe("connected");
    expect(row.private_link_code_hash).toBeNull();
  });

  it("ignores a wrong or expired code and anything else before linking", async () => {
    const expired = new Date(Date.now() - 1000).toISOString();
    const conn = seedConnection({ private_link_code_hash: hashOneTimeCode("ABC234"), private_link_code_expires_at: expired });
    const fake = createFakeSupabase({ connections: [conn] });
    setupDb(fake);

    await post(conn.id, SECRET, privateMessage("ABC234"));
    await post(conn.id, SECRET, privateMessage("lịch mai thế nào"));
    expect(fake.tables.connections![0]!.linked_chat_id).toBeNull();
    expect(extractionMocks.applyExtraction).not.toHaveBeenCalled();
  });

  it("finds the code among other words in the message", async () => {
    const conn = seedConnection({ private_link_code_hash: hashOneTimeCode("ABC234"), private_link_code_expires_at: futureExpiry() });
    const fake = createFakeSupabase({ connections: [conn] });
    setupDb(fake);

    await post(conn.id, SECRET, privateMessage("Mã của tôi: abc234."));
    expect(fake.tables.connections![0]!.linked_chat_id).toBe(USER_NUMBER);
  });

  it("checks only the first three code-shaped words, so one message can't try many codes", async () => {
    const conn = seedConnection({ private_link_code_hash: hashOneTimeCode("ABC234"), private_link_code_expires_at: futureExpiry() });
    const fake = createFakeSupabase({ connections: [conn] });
    setupDb(fake);

    await post(conn.id, SECRET, privateMessage("AAAAAA BBBBBB CCCCCC ABC234"));
    expect(fake.tables.connections![0]!.linked_chat_id).toBeNull();
  });

  it("ignores private messages from anyone but the linked user", async () => {
    const conn = seedConnection({ status: "connected", linked_chat_id: USER_NUMBER });
    setupDb(createFakeSupabase({ connections: [conn] }));

    const res = await post(conn.id, SECRET, privateMessage("Họp lúc 9h mai", OTHER_NUMBER));
    expect(await json(res)).toEqual({ ok: true, replies: [] });
    expect(extractionMocks.applyExtraction).not.toHaveBeenCalled();
  });
});

describe("linked private chat (F3 + F8)", () => {
  it("extracts the message and returns the confirmation as the reply", async () => {
    const conn = seedConnection({ status: "connected", linked_chat_id: USER_NUMBER });
    const fake = createFakeSupabase({ connections: [conn] });
    setupDb(fake);
    extractionMocks.applyExtraction.mockResolvedValue([{ kind: "created", title: "Họp nhóm", dateLabel: "24/12 09:00-10:00" }]);

    const res = await post(conn.id, SECRET, privateMessage("Họp nhóm 9h thứ Năm"));
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ ok: true, replies: ["Đã ghi nhận: Họp nhóm, 24/12 09:00-10:00"] });
    expect(extractionMocks.applyExtraction).toHaveBeenCalledTimes(1);
    expect(extractionMocks.applyExtraction.mock.calls[0]![0]).toMatchObject({
      userId: conn.user_id,
      connectionId: conn.id,
      groupId: null,
      senderChatId: USER_NUMBER,
      text: "Họp nhóm 9h thứ Năm",
    });
    expect(fake.tables.raw_messages).toHaveLength(1);
  });

  it("matches the linked user under their other identity (number vs. linked id)", async () => {
    const conn = seedConnection({ status: "connected", linked_chat_id: USER_NUMBER });
    setupDb(createFakeSupabase({ connections: [conn] }));

    const res = await post(conn.id, SECRET, privateMessage("lịch mai", USER_LID, USER_NUMBER));
    expect((await json(res)).replies).toHaveLength(1);
    expect(extractionMocks.applyExtraction).toHaveBeenCalledTimes(1);
  });

  it("still replies when nothing schedule-related was found", async () => {
    const conn = seedConnection({ status: "connected", linked_chat_id: USER_NUMBER });
    setupDb(createFakeSupabase({ connections: [conn] }));

    const res = await post(conn.id, SECRET, privateMessage("cảm ơn nhé"));
    expect((await json(res)).replies).toEqual(["Đã nhận tin nhắn, nhưng không thấy nội dung lịch nào để ghi nhận."]);
  });

  it("processes a re-delivered message only once", async () => {
    const conn = seedConnection({ status: "connected", linked_chat_id: USER_NUMBER });
    setupDb(createFakeSupabase({ connections: [conn] }));
    const msg = privateMessage("Họp 9h mai");

    const first = await json(await post(conn.id, SECRET, msg));
    const second = await json(await post(conn.id, SECRET, msg));
    expect(first.replies).toHaveLength(1);
    expect(second.replies).toEqual([]);
    expect(extractionMocks.applyExtraction).toHaveBeenCalledTimes(1);
  });

  it("tells the sender when processing fails, instead of staying silent", async () => {
    const conn = seedConnection({ status: "connected", linked_chat_id: USER_NUMBER });
    setupDb(createFakeSupabase({ connections: [conn] }));
    extractionMocks.applyExtraction.mockRejectedValue(new Error("model unavailable"));

    const res = await post(conn.id, SECRET, privateMessage("Họp 9h mai"));
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.replies).toHaveLength(1);
    expect(body.replies[0]).toMatch(/lỗi hệ thống/);
  });

  it("keeps each reply under WhatsApp's length limit", async () => {
    const conn = seedConnection({ status: "connected", linked_chat_id: USER_NUMBER });
    setupDb(createFakeSupabase({ connections: [conn] }));
    extractionMocks.applyExtraction.mockResolvedValue([{ kind: "answered", text: "x".repeat(5000) }]);

    const body = await json(await post(conn.id, SECRET, privateMessage("lịch tuần này")));
    expect(body.replies[0].length).toBe(4000);
  });
});

describe("groups (F2 + F3)", () => {
  it("links a group when the bot is tagged with the group code", async () => {
    const conn = seedConnection({
      status: "connected",
      linked_chat_id: USER_NUMBER,
      group_link_code_hash: hashOneTimeCode("GRP789"),
      group_link_code_expires_at: futureExpiry(),
    });
    const fake = createFakeSupabase({ connections: [conn], connection_groups: [] });
    setupDb(fake);

    const res = await post(conn.id, SECRET, groupMessage(`@${BOT_NUMBER} GRP789`));
    expect(await json(res)).toEqual({ ok: true, replies: [] });
    expect(fake.tables.connection_groups).toHaveLength(1);
    expect(fake.tables.connection_groups![0]!.chat_id).toBe(GROUP_JID);
    expect(fake.tables.connections![0]!.group_link_code_hash).toBeNull();
  });

  it("links a group when a tag the gateway couldn't strip is left in front of the code", async () => {
    const conn = seedConnection({
      status: "connected",
      linked_chat_id: USER_NUMBER,
      group_link_code_hash: hashOneTimeCode("GRP789"),
      group_link_code_expires_at: futureExpiry(),
    });
    const fake = createFakeSupabase({ connections: [conn], connection_groups: [] });
    setupDb(fake);

    await post(conn.id, SECRET, groupMessage("@201234567890123 grp789"));
    expect(fake.tables.connection_groups).toHaveLength(1);
  });

  it("extracts from a linked group with the group's id and replies in the group", async () => {
    const conn = seedConnection({ status: "connected", linked_chat_id: USER_NUMBER });
    const groupId = crypto.randomUUID();
    setupDb(createFakeSupabase({ connections: [conn], connection_groups: [{ id: groupId, connection_id: conn.id, chat_id: GROUP_JID, name: null }] }));
    extractionMocks.applyExtraction.mockResolvedValue([
      { kind: "proposed", title: "Thực hành", question: "Huỷ “Thực hành”?", code: 7 },
    ]);

    const res = await post(conn.id, SECRET, groupMessage(`@${BOT_NUMBER} nghỉ thực hành chiều nay`, GROUP_JID, OTHER_NUMBER));
    expect((await json(res)).replies).toEqual([
      // The question itself stays out of the group (it waits in the web chat).
      "Đã nhận yêu cầu thay đổi: Thực hành. Đang chờ chủ lịch xác nhận.",
    ]);
    expect(extractionMocks.applyExtraction.mock.calls[0]![0]).toMatchObject({
      groupId,
      senderChatId: OTHER_NUMBER,
      text: "nghỉ thực hành chiều nay",
    });
  });

  it("ignores an unlinked group", async () => {
    const conn = seedConnection({ status: "connected", linked_chat_id: USER_NUMBER });
    setupDb(createFakeSupabase({ connections: [conn], connection_groups: [] }));

    const res = await post(conn.id, SECRET, groupMessage("Họp 9h mai"));
    expect(await json(res)).toEqual({ ok: true, replies: [] });
    expect(extractionMocks.applyExtraction).not.toHaveBeenCalled();
  });
});
