// Covers the web side of F5 (business-requirements.md §F5): history survives a
// reload, changes wait for confirmation, and open pages hear about changes.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ChatMessage } from "@scheduling/shared";
import { ChatBox } from "./ChatBox";
import { installFetchMock, jsonResponse, type Route } from "../test/fetch-mock";

vi.mock("../lib/supabaseClient", () => ({
  supabase: { auth: { getSession: vi.fn().mockResolvedValue({ data: { session: { access_token: "test-token" } } }) } },
}));

const message = (over: Partial<ChatMessage>): ChatMessage => ({
  id: "m1",
  role: "assistant",
  text: "Hello",
  proposalStatus: null,
  createdAt: "2026-12-21T02:00:00.000Z",
  ...over,
});
const history = (messages: ChatMessage[]): Route => ({
  method: "GET",
  match: (url) => url.endsWith("/api/chat/messages"),
  respond: () => jsonResponse({ messages }),
});
const post = (path: string, respond: Route["respond"]): Route => ({
  method: "POST",
  match: (url) => url.endsWith(path),
  respond,
});

async function openChat() {
  render(<ChatBox />);
  fireEvent.click(screen.getByRole("button", { name: "Ask assistant" }));
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Message" })).toBeEnabled());
}
function sendText(text: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ChatBox", () => {
  it("shows the saved conversation when opened", async () => {
    installFetchMock([history([message({ text: "Earlier answer" })])]);
    await openChat();
    expect(screen.getByText("Earlier answer")).toBeInTheDocument();
  });

  it("sends a message and shows the answer", async () => {
    const fetchMock = installFetchMock([
      history([]),
      post("/api/chat/messages", () =>
        jsonResponse({
          messages: [message({ id: "u1", role: "user", text: "Tomorrow?" }), message({ id: "a1", text: "Nothing scheduled" })],
          scheduleChanged: false,
        }),
      ),
    ]);
    await openChat();
    sendText("Tomorrow?");

    await waitFor(() => expect(screen.getByText("Nothing scheduled")).toBeInTheDocument());
    expect(screen.getAllByText("Tomorrow?")).toHaveLength(1);
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1]?.body))).toEqual({ text: "Tomorrow?" });
  });

  it("applies a proposed change on Confirm and announces it", async () => {
    const changed = vi.fn();
    window.addEventListener("schedule-changed", changed);
    installFetchMock([
      history([message({ id: "p1", text: "Cancel “Budget review”?", proposalStatus: "pending" })]),
      post("/api/chat/messages/p1/confirm", () =>
        jsonResponse({
          messages: [
            message({ id: "p1", text: "Cancel “Budget review”?", proposalStatus: "confirmed" }),
            message({ id: "a1", text: "Cancelled “Budget review”." }),
          ],
          scheduleChanged: true,
        }),
      ),
    ]);
    await openChat();
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));

    await waitFor(() => expect(screen.getByText("Cancelled “Budget review”.")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Confirm" })).not.toBeInTheDocument();
    expect(changed).toHaveBeenCalledTimes(1);
    window.removeEventListener("schedule-changed", changed);
  });

  it("keeps the text when sending fails, so it can be sent again", async () => {
    installFetchMock([
      history([]),
      post("/api/chat/messages", () => jsonResponse({ error: "The assistant couldn't answer just now." }, 502)),
    ]);
    await openChat();
    sendText("Tomorrow?");

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("couldn't answer just now"));
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("Tomorrow?");
  });
});

describe("ChatBox and other chat apps", () => {
  it("picks up a question raised in Zalo when reopened", async () => {
    const saved: ChatMessage[] = [];
    installFetchMock([history(saved)]);
    await openChat();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    saved.push(message({ id: "z1", text: "Huỷ “Buổi họp”?", proposalStatus: "pending" }));
    fireEvent.click(screen.getByRole("button", { name: "Ask assistant" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Confirm" })).toBeInTheDocument());
  });

  it("drops a question that was already answered in Zalo", async () => {
    const question = message({ id: "z1", text: "Huỷ “Buổi họp”?", proposalStatus: "pending" });
    const saved = [question];
    installFetchMock([
      history(saved),
      post("/api/chat/messages/z1/confirm", () => jsonResponse({ error: "This suggestion is no longer open" }, 409)),
    ]);
    await openChat();
    saved[0] = { ...question, proposalStatus: "confirmed" };
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));

    await waitFor(() => expect(screen.queryByRole("button", { name: "Confirm" })).not.toBeInTheDocument());
    expect(screen.getByRole("alert")).toHaveTextContent("no longer open");
  });
});
