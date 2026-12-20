// Fixed fixtures for F3's schedule-items list UI (business-requirements.md §F3).
// All content is invented (CLAUDE.md "Secrets and data"). Sources are built
// against connectionConnectedOneGroup so sender/group label resolution in
// ScheduleItems.tsx has a real connection + group to match against.
import type { ScheduleItem, ScheduleItemType } from "@scheduling/shared";
import { connectionConnectedOneGroup } from "./connections";

const CONNECTION_ID = connectionConnectedOneGroup.id;
const LINKED_CHAT_ID = connectionConnectedOneGroup.linkedChatId!;
const GROUP = connectionConnectedOneGroup.groups[0]!;

export const scheduleItemsConnections = [connectionConnectedOneGroup];

function scheduleItem(overrides: Partial<ScheduleItem> & Pick<ScheduleItem, "id" | "title" | "start" | "end">): ScheduleItem {
  return {
    location: null,
    type: "class",
    status: "confirmed",
    source: { connectionId: CONNECTION_ID, groupId: null, senderChatId: LINKED_CHAT_ID },
    createdAt: "2026-12-10T00:00:00Z",
    updatedAt: "2026-12-10T00:00:00Z",
    ...overrides,
  };
}

// Private chat: sender is always "You" regardless of senderChatId.
export const privateItem = scheduleItem({
  id: "item-private",
  title: "Giải tích 2",
  start: "2026-12-16T00:00:00Z",
  end: "2026-12-16T02:00:00Z",
  location: "A305",
});

// Same user tags their own bot inside the group they linked — still "You".
export const groupItemFromLinkedUser = scheduleItem({
  id: "item-group-linked-user",
  title: "Họp nhóm đồ án",
  start: "2026-12-17T01:00:00Z",
  end: "2026-12-17T03:00:00Z",
  type: "meeting",
  source: { connectionId: CONNECTION_ID, groupId: GROUP.id, senderChatId: LINKED_CHAT_ID },
});

// A different member of the linked group — sender is anonymized to "A group member".
export const groupItemFromOtherMember = scheduleItem({
  id: "item-group-other-member",
  title: "Thi giữa kỳ Xác suất thống kê",
  start: "2026-12-18T02:00:00Z",
  end: "2026-12-18T03:30:00Z",
  type: "exam",
  location: "hội trường B",
  source: { connectionId: CONNECTION_ID, groupId: GROUP.id, senderChatId: "other-zalo-user-id" },
});

// References a group id no connection has anymore (e.g. unlinked since this item was captured).
export const itemFromRemovedGroup = scheduleItem({
  id: "item-removed-group",
  title: "Bảo vệ đồ án tốt nghiệp",
  start: "2026-12-20T02:00:00Z",
  end: "2026-12-20T04:00:00Z",
  type: "presentation",
  source: { connectionId: CONNECTION_ID, groupId: "grp-no-longer-linked", senderChatId: "some-user-id" },
});

export const cancelledItem = scheduleItem({
  id: "item-cancelled",
  title: "Buổi học bị huỷ",
  start: "2026-12-19T00:00:00Z",
  end: "2026-12-19T02:00:00Z",
  status: "cancelled",
});

export const itemsByType: Record<ScheduleItemType, ScheduleItem> = {
  class: scheduleItem({ id: "item-type-class", title: "Class sample", type: "class", start: "2026-12-21T00:00:00Z", end: "2026-12-21T01:00:00Z" }),
  exam: scheduleItem({ id: "item-type-exam", title: "Exam sample", type: "exam", start: "2026-12-21T00:00:00Z", end: "2026-12-21T01:00:00Z" }),
  meeting: scheduleItem({ id: "item-type-meeting", title: "Meeting sample", type: "meeting", start: "2026-12-21T00:00:00Z", end: "2026-12-21T01:00:00Z" }),
  presentation: scheduleItem({ id: "item-type-presentation", title: "Presentation sample", type: "presentation", start: "2026-12-21T00:00:00Z", end: "2026-12-21T01:00:00Z" }),
  other: scheduleItem({ id: "item-type-other", title: "Other sample", type: "other", start: "2026-12-21T00:00:00Z", end: "2026-12-21T01:00:00Z" }),
};
