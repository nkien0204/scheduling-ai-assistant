// Covers F2 (business-requirements.md §F2): status display, the 3-group cap,
// create/rotate against the 4xx-vs-persisted-error split backend and frontend
// settled on, and delete. Fetch and Supabase auth are mocked; no real network calls.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Connections } from "./Connections";
import { installFetchMock, jsonResponse } from "../test/fetch-mock";
import {
  connectionConnectedNoGroups,
  connectionConnectedThreeGroups,
  connectionPendingLink,
  connectionWebhookError,
  connectionWhatsappConnected,
  createWhatsappConnectionSuccess,
  rotateGatewaySecretSuccess,
  createConnectionBadTokenError,
  createConnectionSuccess,
  rotateTokenBadTokenError,
  rotateTokenSuccess,
  rotateTokenWebhookError,
} from "../test/fixtures/connections";

vi.mock("../lib/supabaseClient", () => ({
  supabase: {
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: { access_token: "test-token" } } }),
    },
  },
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Connections", () => {
  it("renders each connection's status, error reason, and the group cap", async () => {
    installFetchMock([
      {
        method: "GET",
        match: (url) => url.endsWith("/api/connections"),
        respond: () =>
          jsonResponse({
            connections: [connectionPendingLink, connectionConnectedNoGroups, connectionConnectedThreeGroups, connectionWebhookError],
          }),
      },
    ]);

    render(<Connections />);

    await waitFor(() => expect(screen.getByText("Waiting for link")).toBeInTheDocument());
    expect(screen.getAllByText("Connected")).toHaveLength(2);
    expect(screen.getByText("Error")).toBeInTheDocument();
    expect(screen.getByText(connectionWebhookError.errorReason!)).toBeInTheDocument();

    // botDisplayName is rendered as a sibling text node (" — " + name) inside the same
    // <span>, so match by substring rather than the exact node text.
    function panelFor(botDisplayName: string): HTMLElement {
      return screen.getByText(new RegExp(botDisplayName)).closest<HTMLElement>(".panel")!;
    }

    // Full (3/3) group connection: no "Get group link code" button.
    const fullGroupsPanel = panelFor(connectionConnectedThreeGroups.botDisplayName!);
    expect(within(fullGroupsPanel).getByText("Groups (3/3)")).toBeInTheDocument();
    expect(within(fullGroupsPanel).queryByText("Get group link code")).not.toBeInTheDocument();

    // Connected with room (0/3): button is offered.
    const openGroupsPanel = panelFor(connectionConnectedNoGroups.botDisplayName!);
    expect(within(openGroupsPanel).getByText("Groups (0/3)")).toBeInTheDocument();
    expect(within(openGroupsPanel).getByText("Get group link code")).toBeInTheDocument();
  });

  it("does not offer a group link code for a connection still pending link", async () => {
    installFetchMock([
      {
        method: "GET",
        match: (url) => url.endsWith("/api/connections"),
        respond: () => jsonResponse({ connections: [connectionPendingLink] }),
      },
    ]);

    render(<Connections />);

    await waitFor(() => expect(screen.getByText("Waiting for link")).toBeInTheDocument());
    expect(screen.queryByText("Get group link code")).not.toBeInTheDocument();
  });

  it("shows the one-time link code after a successful create", async () => {
    installFetchMock([
      { method: "GET", match: (url) => url.endsWith("/api/connections"), respond: () => jsonResponse({ connections: [] }) },
      { method: "POST", match: (url) => url.endsWith("/api/connections"), respond: () => jsonResponse(createConnectionSuccess, 201) },
    ]);

    render(<Connections />);
    await waitFor(() => expect(screen.getByText("No connections yet.")).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText("Bot token"), { target: { value: "a-valid-token" } });
    fireEvent.click(screen.getByRole("button", { name: "Add connection" }));

    await waitFor(() => expect(screen.getByText(createConnectionSuccess.linkCode.code)).toBeInTheDocument());
    expect(screen.getByText("Link your Zalo account")).toBeInTheDocument();
    expect(screen.getByLabelText("Bot token")).toHaveValue("");
  });

  it("surfaces a 422 bad-token error on create without persisting anything", async () => {
    installFetchMock([
      { method: "GET", match: (url) => url.endsWith("/api/connections"), respond: () => jsonResponse({ connections: [] }) },
      {
        method: "POST",
        match: (url) => url.endsWith("/api/connections"),
        respond: () => jsonResponse(createConnectionBadTokenError.body, createConnectionBadTokenError.status),
      },
    ]);

    render(<Connections />);
    await waitFor(() => expect(screen.getByText("No connections yet.")).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText("Bot token"), { target: { value: "not-a-real-token" } });
    fireEvent.click(screen.getByRole("button", { name: "Add connection" }));

    await waitFor(() => expect(screen.getByText(createConnectionBadTokenError.body.error)).toBeInTheDocument());
    expect(screen.queryByText("Link your Zalo account")).not.toBeInTheDocument();
    expect(screen.getByText("No connections yet.")).toBeInTheDocument();
  });

  it("on a 422 rotate error, keeps the token editor open and shows the error inline", async () => {
    installFetchMock([
      {
        method: "GET",
        match: (url) => url.endsWith("/api/connections"),
        respond: () => jsonResponse({ connections: [connectionConnectedNoGroups] }),
      },
      {
        method: "PATCH",
        match: (url) => url.endsWith(`/api/connections/${connectionConnectedNoGroups.id}`),
        respond: () => jsonResponse(rotateTokenBadTokenError.body, rotateTokenBadTokenError.status),
      },
    ]);

    render(<Connections />);
    await waitFor(() => expect(screen.getByText("Connected")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Replace token" }));
    fireEvent.change(screen.getByPlaceholderText("New bot token"), { target: { value: "still-not-valid" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.getByText(rotateTokenBadTokenError.body.error)).toBeInTheDocument());
    // Editor stays open on a rejected token so the user can retry.
    expect(screen.getByPlaceholderText("New bot token")).toBeInTheDocument();
  });

  it("on rotate with a valid token but a failed webhook, closes the editor and shows the persisted error status", async () => {
    installFetchMock([
      {
        method: "GET",
        match: (url) => url.endsWith("/api/connections"),
        respond: () => jsonResponse({ connections: [connectionConnectedNoGroups] }),
      },
      {
        method: "PATCH",
        match: (url) => url.endsWith(`/api/connections/${connectionConnectedNoGroups.id}`),
        respond: () => jsonResponse(rotateTokenWebhookError, 200),
      },
    ]);

    render(<Connections />);
    await waitFor(() => expect(screen.getByText("Connected")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Replace token" }));
    fireEvent.change(screen.getByPlaceholderText("New bot token"), { target: { value: "valid-but-webhook-fails" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.getByText("Error")).toBeInTheDocument());
    expect(screen.getByText(connectionWebhookError.errorReason!)).toBeInTheDocument();
    // A 2xx response always closes the editor, even though the resulting status is "error".
    expect(screen.queryByPlaceholderText("New bot token")).not.toBeInTheDocument();
  });

  it("rotates successfully and reflects the updated connection", async () => {
    // rotateTokenSuccess.connection shares connectionConnectedNoGroups's id: replaceConnection
    // matches the response to the existing row by id, so the "before" fixture used for the
    // GET must be the same connection the PATCH response claims to update.
    installFetchMock([
      {
        method: "GET",
        match: (url) => url.endsWith("/api/connections"),
        respond: () => jsonResponse({ connections: [connectionConnectedNoGroups] }),
      },
      {
        method: "PATCH",
        match: (url) => url.endsWith(`/api/connections/${connectionConnectedNoGroups.id}`),
        respond: () => jsonResponse(rotateTokenSuccess, 200),
      },
    ]);

    render(<Connections />);
    await waitFor(() => expect(screen.getByText("Connected")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Replace token" }));
    fireEvent.change(screen.getByPlaceholderText("New bot token"), { target: { value: "a-fresh-valid-token" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByPlaceholderText("New bot token")).not.toBeInTheDocument());
    expect(screen.getByText("Connected")).toBeInTheDocument();
  });

  it("removes a connection from the list after a confirmed delete", async () => {
    installFetchMock([
      {
        method: "GET",
        match: (url) => url.endsWith("/api/connections"),
        respond: () => jsonResponse({ connections: [connectionConnectedNoGroups] }),
      },
      {
        method: "DELETE",
        match: (url) => url.endsWith(`/api/connections/${connectionConnectedNoGroups.id}`),
        respond: () => jsonResponse({ ok: true }, 200),
      },
    ]);

    render(<Connections />);
    await waitFor(() => expect(screen.getByText("Connected")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Delete connection" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    await waitFor(() => expect(screen.getByText("No connections yet.")).toBeInTheDocument());
  });

  // F9: WhatsApp connections go through the gateway, so no bot token.
  it("creates a WhatsApp connection without a token and shows the gateway settings once", async () => {
    const fetchMock = installFetchMock([
      { method: "GET", match: (url) => url.endsWith("/api/connections"), respond: () => jsonResponse({ connections: [] }) },
      {
        method: "POST",
        match: (url) => url.endsWith("/api/connections"),
        respond: () => jsonResponse(createWhatsappConnectionSuccess, 201),
      },
    ]);

    render(<Connections />);
    await waitFor(() => expect(screen.getByText("No connections yet.")).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText("Platform"), { target: { value: "whatsapp" } });
    expect(screen.queryByLabelText("Bot token")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add connection" }));

    await waitFor(() => expect(screen.getByText(createWhatsappConnectionSuccess.linkCode.code)).toBeInTheDocument());
    expect(screen.getByText("Link your WhatsApp account")).toBeInTheDocument();
    const settings = screen.getByLabelText("WhatsApp gateway settings");
    expect(within(settings).getByText(/GATEWAY_SECRET=invented-secret-1/)).toBeInTheDocument();
    expect(screen.getByText(/gateway not connected yet/)).toBeInTheDocument();

    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST")!;
    expect(JSON.parse(String(post[1]!.body))).toEqual({ platform: "whatsapp" });
  });

  it("rotates a WhatsApp gateway secret and shows the new one", async () => {
    installFetchMock([
      {
        method: "GET",
        match: (url) => url.endsWith("/api/connections"),
        respond: () => jsonResponse({ connections: [connectionWhatsappConnected] }),
      },
      {
        method: "POST",
        match: (url) => url.endsWith(`/api/connections/${connectionWhatsappConnected.id}/gateway-secret`),
        respond: () => jsonResponse(rotateGatewaySecretSuccess),
      },
    ]);

    render(<Connections />);
    await waitFor(() => expect(screen.getByText(/\+84900000001/)).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Replace token" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "New gateway secret" }));
    await waitFor(() => expect(screen.getByText(/GATEWAY_SECRET=invented-secret-2/)).toBeInTheDocument());
  });
});
