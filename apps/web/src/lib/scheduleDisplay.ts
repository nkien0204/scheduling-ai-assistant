import type { ScheduleItemType } from "@scheduling/shared";

// One fixed color per item type, used everywhere an item is drawn (ScheduleItems list, dashboard).
export const TYPE_LABEL: Record<ScheduleItemType, string> = {
  class: "Class",
  exam: "Exam",
  meeting: "Meeting",
  presentation: "Presentation",
  other: "Other",
};

export const TYPE_COLOR: Record<ScheduleItemType, string> = {
  class: "var(--c0)",
  exam: "var(--c1)",
  meeting: "var(--c2)",
  presentation: "var(--c3)",
  other: "var(--muted)",
};
