// Covers F3's schedule-items list (business-requirements.md §F3): sort order,
// the sender/group label fallbacks frontend flagged, cancelled-item rendering,
// and the empty state. Fetch and Supabase auth are mocked; no real network calls.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { waitFor } from "@testing-library/react";
import { ScheduleItems } from "./ScheduleItems";
import { installFetchMock, jsonResponse } from "../test/fetch-mock";
import { scheduleItemsConnections } from "../test/fixtures/schedule-items";
import {
  cancelledItem,
  groupItemFromLinkedUser,
  groupItemFromOtherMember,
  itemFromRemovedGroup,
  itemsByType,
  privateItem,
} from "../test/fixtures/schedule-items";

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

function mockApis(items: unknown[], connections = scheduleItemsConnections) {
  installFetchMock([
    { method: "GET", match: (url) => url.endsWith("/api/schedule-items"), respond: () => jsonResponse({ items }) },
    { method: "GET", match: (url) => url.endsWith("/api/connections"), respond: () => jsonResponse({ connections }) },
  ]);
}

describe("ScheduleItems", () => {
  it("shows the empty state when there is nothing captured", async () => {
    mockApis([]);
    render(<ScheduleItems />);
    await waitFor(() => expect(screen.getByText(/Nothing captured yet/)).toBeInTheDocument());
  });

  it("sorts items ascending by start time regardless of input order", async () => {
    mockApis([groupItemFromOtherMember, privateItem, groupItemFromLinkedUser]); // exam(18th), class(16th), meeting(17th)
    render(<ScheduleItems />);

    await waitFor(() => expect(screen.getByText(privateItem.title)).toBeInTheDocument());
    const titles = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(titles).toEqual([privateItem.title, groupItemFromLinkedUser.title, groupItemFromOtherMember.title]);
  });

  it("labels a private-chat item as from 'You' in 'Private chat'", async () => {
    mockApis([privateItem]);
    render(<ScheduleItems />);
    await waitFor(() => expect(screen.getByText(privateItem.title)).toBeInTheDocument());
    expect(screen.getByText("From Private chat · You")).toBeInTheDocument();
  });

  it("labels the linked user's own group message as 'You', under the group's name", async () => {
    mockApis([groupItemFromLinkedUser]);
    render(<ScheduleItems />);
    await waitFor(() => expect(screen.getByText(groupItemFromLinkedUser.title)).toBeInTheDocument());
    const group = scheduleItemsConnections[0]!.groups[0]!;
    expect(screen.getByText(`From ${group.name} · You`)).toBeInTheDocument();
  });

  it("labels another group member's message as 'A group member'", async () => {
    mockApis([groupItemFromOtherMember]);
    render(<ScheduleItems />);
    await waitFor(() => expect(screen.getByText(groupItemFromOtherMember.title)).toBeInTheDocument());
    const group = scheduleItemsConnections[0]!.groups[0]!;
    expect(screen.getByText(`From ${group.name} · A group member`)).toBeInTheDocument();
  });

  it("falls back to 'A removed group' when no connection has that group id anymore", async () => {
    mockApis([itemFromRemovedGroup]);
    render(<ScheduleItems />);
    await waitFor(() => expect(screen.getByText(itemFromRemovedGroup.title)).toBeInTheDocument());
    expect(screen.getByText(/From A removed group/)).toBeInTheDocument();
  });

  it("renders a cancelled item with a Cancelled tag and strikethrough, not hidden", async () => {
    mockApis([cancelledItem]);
    render(<ScheduleItems />);
    await waitFor(() => expect(screen.getByText(cancelledItem.title)).toBeInTheDocument());
    expect(screen.getByText("Cancelled")).toBeInTheDocument();
    expect(screen.getByText(cancelledItem.title)).toHaveStyle({ textDecoration: "line-through" });
  });

  it("shows the location only when the item has one", async () => {
    mockApis([privateItem, { ...groupItemFromOtherMember, location: null }]);
    render(<ScheduleItems />);
    await waitFor(() => expect(screen.getByText(privateItem.title)).toBeInTheDocument());
    expect(screen.getByText(privateItem.location!)).toBeInTheDocument();
    expect(screen.queryByText("hội trường B")).not.toBeInTheDocument();
  });

  it("shows the right type label for each schedule item type", async () => {
    const all = Object.values(itemsByType);
    mockApis(all);
    render(<ScheduleItems />);
    await waitFor(() => expect(screen.getByText(itemsByType.class.title)).toBeInTheDocument());
    for (const label of ["Class", "Exam", "Meeting", "Presentation", "Other"]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });

  it("surfaces a load error", async () => {
    installFetchMock([
      { method: "GET", match: (url) => url.endsWith("/api/schedule-items"), respond: () => jsonResponse({ error: "boom" }, 500) },
      { method: "GET", match: (url) => url.endsWith("/api/connections"), respond: () => jsonResponse({ connections: [] }) },
    ]);
    render(<ScheduleItems />);
    await waitFor(() => expect(screen.getByText("Couldn't load schedule items.")).toBeInTheDocument());
  });
});
