// Covers F4's dashboard (business-requirements.md §F4): next up + live
// countdown + "then" preview, week rhythm toggle + overlap highlighting, and
// the month grid's day-selection detail panel. Fetch and Supabase auth are
// mocked; no real network calls. Time is frozen at FIXED_NOW for determinism.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Dashboard } from "./Dashboard";
import { installFetchMock, jsonResponse } from "../test/fetch-mock";
import {
  FIXED_NOW,
  cancelledSoonItem,
  clashItemA,
  clashItemB,
  dashboardItems,
  laterTodayItem,
  liveItem,
  tomorrowItem,
} from "../test/fixtures/dashboard";

vi.mock("../lib/supabaseClient", () => ({
  supabase: {
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: { access_token: "test-token" } } }),
    },
  },
}));

beforeEach(() => {
  vi.setSystemTime(FIXED_NOW);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function mockItems(items: unknown[]) {
  installFetchMock([{ method: "GET", match: (url) => url.endsWith("/api/schedule-items"), respond: () => jsonResponse({ items }) }]);
}

async function waitForLoaded() {
  await waitFor(() => expect(screen.queryByText("Loading your schedule…")).not.toBeInTheDocument());
}

function nextUpPanel(): HTMLElement {
  return document.querySelector(".next-up") as HTMLElement;
}

function weekSection(): HTMLElement {
  return screen.getByRole("heading", { name: "Week rhythm" }).closest(".sec") as HTMLElement;
}

function monthSection(): HTMLElement {
  return screen.getByRole("heading", { name: /\d{4}/ }).closest(".sec") as HTMLElement;
}

describe("Dashboard next up", () => {
  it("shows the in-progress item counting down to its end, and the next one as 'then'", async () => {
    mockItems(dashboardItems);
    render(<Dashboard />);
    await waitForLoaded();

    const hero = within(nextUpPanel());
    expect(hero.getByText("In progress")).toBeInTheDocument();
    expect(hero.getByText(liveItem.title)).toBeInTheDocument();
    // live until 09:00Z, now is 08:00Z -> 1 hour left
    expect(hero.getByText("01")).toBeInTheDocument();
    expect(hero.getByText(new RegExp(laterTodayItem.title))).toBeInTheDocument();
  });

  it("never surfaces a cancelled item as next up even if it's the soonest", async () => {
    mockItems([cancelledSoonItem, tomorrowItem]);
    render(<Dashboard />);
    await waitForLoaded();

    const hero = within(nextUpPanel());
    expect(hero.getByText(tomorrowItem.title)).toBeInTheDocument();
    expect(hero.queryByText(cancelledSoonItem.title)).not.toBeInTheDocument();
  });

  it("shows an empty state when there is nothing upcoming", async () => {
    mockItems([]);
    render(<Dashboard />);
    await waitForLoaded();
    expect(within(nextUpPanel()).getByText("Nothing upcoming")).toBeInTheDocument();
  });
});

describe("Dashboard week rhythm", () => {
  it("highlights two overlapping items on the same day as a clash", async () => {
    mockItems([clashItemA, clashItemB]);
    render(<Dashboard />);
    await waitForLoaded();

    const week = within(weekSection());
    expect(week.getByTitle(new RegExp(`${clashItemA.title}.*overlaps another item`))).toBeInTheDocument();
    expect(week.getByTitle(new RegExp(`${clashItemB.title}.*overlaps another item`))).toBeInTheDocument();
  });

  it("switches to next week's items when toggled", async () => {
    mockItems(dashboardItems);
    render(<Dashboard />);
    await waitForLoaded();

    const week = within(weekSection());
    expect(week.getByText(laterTodayItem.title)).toBeInTheDocument();

    fireEvent.click(week.getByRole("button", { name: "Next week" }));
    expect(week.queryByText(laterTodayItem.title)).not.toBeInTheDocument();
  });
});

describe("Dashboard month grid", () => {
  it("shows the selected day's items in the detail panel below", async () => {
    mockItems(dashboardItems);
    render(<Dashboard />);
    await waitForLoaded();

    const month = within(monthSection());
    fireEvent.click(month.getByRole("button", { name: /Dec 22,/ }));

    const detail = month.getByText("Tuesday, Dec 22").closest(".month-detail") as HTMLElement;
    expect(within(detail).getByText(tomorrowItem.title)).toBeInTheDocument();
  });

  it("shows an empty state for a day with nothing on it", async () => {
    mockItems([liveItem]);
    render(<Dashboard />);
    await waitForLoaded();

    const month = within(monthSection());
    fireEvent.click(month.getByRole("button", { name: /Dec 25,/ }));

    expect(month.getByText("Nothing on this day.")).toBeInTheDocument();
  });
});
