// Covers F5 (business-requirements.md §F5): answers come only from the user's
// own schedule, changes need confirmation, and history is stored per user.
// The model is scripted; this doesn't test how well it understands language.
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@scheduling/shared";
import type { RawChatAction } from "../ai/chat.js";
import { createFakeSupabase, type FakeSupabaseClient } from "../test/fakes/supabase.js";

vi.mock("../lib/supabase.js");
const generateContent = vi.hoisted(() => vi.fn());
vi.mock("../ai/client.js", () => ({
  getGeminiModel: () => ({ client: { models: { generateContent } }, model: "test-model" }),
}));

const { chatRouter } = await import("./chat.js");
const { getAnonClient, getServiceClient } = await import("../lib/supabase.js");

const USERS: Record<string, { id: string; email: string }> = {
  "token-a": { id: "user-a", email: "a@test.local" },
  "token-b": { id: "user-b", email: "b@test.local" },
};
// Monday 21 December 2026, 09:00 in Asia/Ho_Chi_Minh (UTC+7).
const NOW = new Date("2026-12-21T02:00:00.000Z");

const item = (over: Record<string, unknown>) => ({
  id: "item-1",
  user_id: "user-a",
  connection_id: "conn-1",
  group_id: null,
  sender_chat_id: "sender",
  title: "Budget review",
  type: "meeting",
  status: "confirmed",
  start: "2026-12-22T08:00:00.000Z", // Tue 15:00–16:00 local
  end: "2026-12-22T09:00:00.000Z",
  location: "Room 5",
  ...over,
});

const action = (over: Partial<RawChatAction>): RawChatAction => ({
  action: "ask",
  title: null,
  type: null,
  targetItemRef: null,
  dateKind: null,
  explicitYear: null,
  explicitMonth: null,
  explicitDay: null,
  relativeOffsetDays: null,
  weekdayIso: null,
  weekOffset: null,
  startHour: null,
  startMinute: null,
  endHour: null,
  endMinute: null,
  location: null,
  reason: null,
  queryDays: null,
  queryItemRefs: null,
  ...over,
});

let fake: FakeSupabaseClient;

function seed(items: Record<string, unknown>[]) {
  fake = createFakeSupabase({ schedule_items: items, chat_messages: [] });
  vi.mocked(getServiceClient).mockReturnValue(fake as unknown as ReturnType<typeof getServiceClient>);
}

function modelReturns(actions: RawChatAction[], language: "vi" | "en" = "en") {
  generateContent.mockResolvedValueOnce({ functionCalls: [{ name: "record_chat_intent", args: { language, actions } }] });
}

async function call(method: string, path: string, { token = "token-a", body }: { token?: string; body?: unknown } = {}) {
  const res = await new Hono().route("/api/chat", chatRouter).request(`/api/chat${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as { messages: ChatMessage[]; scheduleChanged?: boolean } };
}
const send = (text: string, token?: string) => call("POST", "/messages", { token, body: { text } });

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  generateContent.mockReset();
  vi.mocked(getAnonClient).mockReturnValue({
    auth: {
      getUser: async (token: string) =>
        USERS[token]
          ? { data: { user: USERS[token] }, error: null }
          : { data: { user: null }, error: { message: "invalid" } },
    },
  } as unknown as ReturnType<typeof getAnonClient>);
  seed([item({})]);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("asking about the schedule", () => {
  it("lists only the user's own confirmed items for the day, in local time", async () => {
    seed([
      item({}),
      item({ id: "item-2", title: "Cancelled call", status: "cancelled" }),
      item({ id: "item-3", title: "Someone else's exam", user_id: "user-b" }),
      item({ id: "item-4", title: "Later class", start: "2026-12-23T08:00:00.000Z", end: "2026-12-23T09:00:00.000Z" }),
    ]);
    modelReturns([action({ action: "query", dateKind: "relativeDay", relativeOffsetDays: 1, queryDays: 1 })]);

    const { status, body } = await send("What do I have tomorrow?");

    expect(status).toBe(200);
    expect(body.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(body.messages[1]!.text).toBe("Your schedule on 22/12:\n• Tue 22/12, 15:00–16:00 · Budget review · Room 5");
    expect(body.scheduleChanged).toBe(false);
    // Nor does another user's data reach the model.
    expect(JSON.stringify(generateContent.mock.calls[0])).not.toContain("Someone else's exam");
  });

  it("covers a whole week and marks overlaps", async () => {
    seed([
      item({}),
      item({ id: "item-2", title: "Dentist", start: "2026-12-22T08:30:00.000Z", end: "2026-12-22T09:30:00.000Z", location: null }),
      item({ id: "item-3", title: "Next week", start: "2026-12-28T08:00:00.000Z", end: "2026-12-28T09:00:00.000Z" }),
    ]);
    modelReturns([action({ action: "query", dateKind: "weekday", weekdayIso: 1, weekOffset: 0, queryDays: 7 })]);

    const text = (await send("What's on this week?")).body.messages[1]!.text;

    expect(text).toContain("from 21/12 to 27/12");
    expect(text).toContain("Budget review · Room 5 (overlaps)");
    expect(text).toContain("Dentist (overlaps)");
    expect(text).not.toContain("Next week");
  });

  it("answers for the day when the model also sends an empty item list", async () => {
    modelReturns([
      action({ action: "query", dateKind: "relativeDay", relativeOffsetDays: 1, queryDays: 1, queryItemRefs: [] }),
    ]);
    expect((await send("What do I have tomorrow?")).body.messages[1]!.text).toContain("Budget review");
  });

  it("says so when nothing matches, in the user's language", async () => {
    modelReturns([action({ action: "query", dateKind: "relativeDay", relativeOffsetDays: 0 })], "vi");
    expect((await send("Hôm nay có gì?")).body.messages[1]!.text).toBe("Bạn không có lịch nào ngày 21/12.");

    modelReturns([action({ action: "query", queryItemRefs: [] })]);
    expect((await send("When is my exam?")).body.messages[1]!.text).toBe(
      "I couldn't find an exact match. Here's what's coming up:\n• Tue 22/12, 15:00–16:00 · Budget review · Room 5",
    );
  });

  it("says when there's no match and nothing upcoming, leaving out past items", async () => {
    seed([item({ start: "2026-12-18T08:00:00.000Z", end: "2026-12-18T09:00:00.000Z" })]);
    modelReturns([action({ action: "query", queryItemRefs: [] })]);
    expect((await send("When is my exam?")).body.messages[1]!.text).toBe(
      "I couldn't find a match, and you have nothing coming up.",
    );
  });
});

describe("changing the schedule", () => {
  const moveToFriday = action({ action: "update", targetItemRef: "1", dateKind: "weekday", weekdayIso: 5, weekOffset: 0 });
  const stored = () => fake.tables.schedule_items!.find((row) => row.id === "item-1")!;

  it("moves an item only after confirmation, and only once", async () => {
    modelReturns([moveToFriday]);
    const proposed = (await send("Move my 3pm to Friday")).body;
    const proposal = proposed.messages[1]!;

    expect(proposal.proposalStatus).toBe("pending");
    expect(proposal.text).toBe("Move “Budget review” from Tue 22/12, 15:00–16:00 to Fri 25/12, 15:00–16:00?");
    expect(stored().start).toBe("2026-12-22T08:00:00.000Z");

    const confirmed = await call("POST", `/messages/${proposal.id}/confirm`);
    expect(confirmed.body.scheduleChanged).toBe(true);
    expect(confirmed.body.messages.map((m) => m.proposalStatus)).toEqual(["confirmed", null]);
    expect(stored()).toMatchObject({ start: "2026-12-25T08:00:00.000Z", end: "2026-12-25T09:00:00.000Z" });

    expect((await call("POST", `/messages/${proposal.id}/confirm`)).status).toBe(409);
  });

  it("keeps the item's length when only the start time changes", async () => {
    modelReturns([action({ action: "update", targetItemRef: "1", startHour: 17, startMinute: 0 })]);
    const proposal = (await send("Move it to 5pm")).body.messages[1]!;
    expect(proposal.text).toContain("to Tue 22/12, 17:00–18:00?");
  });

  it("cancels after confirmation, and leaves it alone when dismissed", async () => {
    modelReturns([action({ action: "cancel", targetItemRef: "1" })]);
    const first = (await send("Cancel the budget review")).body.messages[1]!;
    const dismissed = await call("POST", `/messages/${first.id}/dismiss`);
    expect(dismissed.body.scheduleChanged).toBe(false);
    expect(stored().status).toBe("confirmed");

    modelReturns([action({ action: "cancel", targetItemRef: "1" })]);
    const second = (await send("Actually, cancel it")).body.messages[1]!;
    await call("POST", `/messages/${second.id}/confirm`);
    expect(stored().status).toBe("cancelled");
  });

  it("does nothing if the item changed after the proposal", async () => {
    modelReturns([moveToFriday]);
    const proposal = (await send("Move my 3pm to Friday")).body.messages[1]!;
    stored().start = "2026-12-22T07:00:00.000Z";

    const { body } = await call("POST", `/messages/${proposal.id}/confirm`);

    expect(body.scheduleChanged).toBe(false);
    expect(body.messages[1]!.text).toContain("changed after I suggested that");
    expect(stored().start).toBe("2026-12-22T07:00:00.000Z");
  });

  it("adds an item without a connection and warns about an overlap", async () => {
    modelReturns([
      action({
        action: "create",
        title: "Dentist",
        type: "other",
        dateKind: "relativeDay",
        relativeOffsetDays: 1,
        startHour: 15,
        startMinute: 30,
        endHour: 16,
        endMinute: 30,
      }),
    ]);
    const { body } = await send("Dentist tomorrow 3:30 to 4:30pm");

    expect(body.scheduleChanged).toBe(true);
    expect(body.messages[1]!.text).toBe("Added: Dentist · Tue 22/12, 15:30–16:30.\nNote: this overlaps with “Budget review”.");
    expect(fake.tables.schedule_items!.at(-1)).toMatchObject({
      user_id: "user-a",
      connection_id: null,
      start: "2026-12-22T08:30:00.000Z",
    });
  });

  it("asks instead of acting on an item the model made up", async () => {
    modelReturns([action({ action: "cancel", targetItemRef: "99" })]);
    const reply = (await send("Cancel my flight")).body.messages[1]!;
    expect(reply.proposalStatus).toBeNull();
    expect(reply.text).toContain("Which item is it");
  });
});

describe("conversation", () => {
  it("returns history in order and gives it to the model for follow-ups", async () => {
    modelReturns([action({ reason: "When does it end?" })]);
    await send("Add dentist tomorrow 3pm");
    modelReturns([]);
    await send("Thanks!");

    const { body } = await call("GET", "/messages");
    expect(body.messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(body.messages[1]!.text).toBe("When does it end?");
    expect(generateContent.mock.calls[1]![0].contents).toContain("When does it end?");
  });

  it("keeps users apart: no reading, confirming or dismissing someone else's messages", async () => {
    modelReturns([action({ action: "cancel", targetItemRef: "1" })]);
    const proposal = (await send("Cancel the budget review")).body.messages[1]!;

    expect((await call("GET", "/messages", { token: "token-b" })).body.messages).toEqual([]);
    expect((await call("POST", `/messages/${proposal.id}/confirm`, { token: "token-b" })).status).toBe(409);
    expect((await call("POST", `/messages/${proposal.id}/dismiss`, { token: "token-b" })).status).toBe(409);
    expect(fake.tables.schedule_items![0]!.status).toBe("confirmed");
  });

  it("requires a session and a sensible message", async () => {
    expect((await call("GET", "/messages", { token: "" })).status).toBe(401);
    expect((await send("   ")).status).toBe(400);
    expect((await send("x".repeat(1001))).status).toBe(400);
    expect(generateContent).not.toHaveBeenCalled();
  });

  it("stores nothing when the model call fails", async () => {
    generateContent.mockRejectedValueOnce(Object.assign(new Error("quota"), { status: 429 }));
    expect((await send("What do I have tomorrow?")).status).toBe(502);
    expect(fake.tables.chat_messages).toEqual([]);
  });

  it("asks for clarification when the model gives no usable result", async () => {
    generateContent.mockResolvedValueOnce({ functionCalls: undefined });
    const { status, body } = await send("???");
    expect(status).toBe(200);
    expect(body.messages[1]!.text).toContain("Which item is it");
  });
});
