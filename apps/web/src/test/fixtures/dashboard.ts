// Fixed fixtures for the F4 dashboard (business-requirements.md §F4). All
// content is invented (CLAUDE.md "Secrets and data"). Times are anchored
// around FIXED_NOW so countdown/week/month tests are deterministic.
import type { ScheduleItem } from "@scheduling/shared";

// Monday 2026-12-21, 15:00 Asia/Ho_Chi_Minh (UTC+7) == 08:00Z.
export const FIXED_NOW = new Date("2026-12-21T08:00:00Z");

function scheduleItem(overrides: Partial<ScheduleItem> & Pick<ScheduleItem, "id" | "title" | "start" | "end">): ScheduleItem {
  return {
    location: null,
    type: "class",
    status: "confirmed",
    source: { connectionId: "conn-1", groupId: null, senderChatId: "user-1" },
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

// In progress at FIXED_NOW: 14:00-16:00 +07 (07:00Z-09:00Z).
export const liveItem = scheduleItem({
  id: "dash-live",
  title: "Buổi họp dự án",
  start: "2026-12-21T07:00:00Z",
  end: "2026-12-21T09:00:00Z",
  type: "meeting",
  location: "Phòng 302",
});

// Later the same day: 17:00-18:00 +07 — the "then: …" preview.
export const laterTodayItem = scheduleItem({
  id: "dash-later-today",
  title: "Ôn tập cuối kỳ",
  start: "2026-12-21T10:00:00Z",
  end: "2026-12-21T11:00:00Z",
  type: "class",
});

// Tomorrow (Tue 22 Dec).
export const tomorrowItem = scheduleItem({
  id: "dash-tomorrow",
  title: "Kiểm tra giữa kỳ",
  start: "2026-12-22T03:00:00Z",
  end: "2026-12-22T04:30:00Z",
  type: "exam",
});

// Two overlapping items on Wed 23 Dec, for week-rhythm clash detection.
export const clashItemA = scheduleItem({
  id: "dash-clash-a",
  title: "Thuyết trình đồ án",
  start: "2026-12-23T07:00:00Z",
  end: "2026-12-23T09:00:00Z",
  type: "presentation",
});

export const clashItemB = scheduleItem({
  id: "dash-clash-b",
  title: "Phỏng vấn thực tập",
  start: "2026-12-23T08:00:00Z",
  end: "2026-12-23T10:00:00Z",
  type: "other",
});

// Cancelled — should never surface as "next up" or count toward week stats.
export const cancelledSoonItem = scheduleItem({
  id: "dash-cancelled",
  title: "Lớp học bị huỷ",
  start: "2026-12-21T07:30:00Z",
  end: "2026-12-21T08:30:00Z",
  status: "cancelled",
});

export const dashboardItems: ScheduleItem[] = [liveItem, laterTodayItem, tomorrowItem, clashItemA, clashItemB, cancelledSoonItem];
