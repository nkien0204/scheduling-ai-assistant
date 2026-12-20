import { useEffect, useState } from "react";
import {
  connectionsListResponseSchema,
  scheduleItemsListResponseSchema,
  DEFAULT_TIME_ZONE,
  type Connection,
  type ScheduleItem,
  type ScheduleItemType,
} from "@scheduling/shared";
import { getJson } from "../lib/api";

const TYPE_LABEL: Record<ScheduleItemType, string> = {
  class: "Class",
  exam: "Exam",
  meeting: "Meeting",
  presentation: "Presentation",
  other: "Other",
};

const TYPE_COLOR: Record<ScheduleItemType, string> = {
  class: "var(--c0)",
  exam: "var(--c1)",
  meeting: "var(--c2)",
  presentation: "var(--c3)",
  other: "var(--muted)",
};

const dateFormatter = new Intl.DateTimeFormat(undefined, {
  timeZone: DEFAULT_TIME_ZONE,
  weekday: "short",
  month: "short",
  day: "numeric",
});
const timeFormatter = new Intl.DateTimeFormat(undefined, {
  timeZone: DEFAULT_TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
});

function formatRange(start: string, end: string): string {
  const startDate = new Date(start);
  const endDate = new Date(end);
  return `${dateFormatter.format(startDate)} · ${timeFormatter.format(startDate)}–${timeFormatter.format(endDate)}`;
}

// Zalo gives us only a raw user id for the sender (CLAUDE.md quick reference),
// never a display name, so this is the best label we can show (see
// scheduleItemSourceSchema in packages/shared for the id-only rationale).
function senderLabel(item: ScheduleItem, connections: Connection[]): string {
  if (item.source.groupId === null) return "You";
  const connection = connections.find((c) => c.id === item.source.connectionId);
  if (connection && item.source.senderChatId === connection.linkedChatId) return "You";
  return "A group member";
}

function groupLabel(item: ScheduleItem, connections: Connection[]): string {
  if (item.source.groupId === null) return "Private chat";
  for (const connection of connections) {
    const group = connection.groups.find((g) => g.id === item.source.groupId);
    if (group) return group.name ?? group.chatId;
  }
  return "A removed group";
}

export function ScheduleItems() {
  const [items, setItems] = useState<ScheduleItem[] | "loading" | "error">("loading");
  const [connections, setConnections] = useState<Connection[]>([]);

  useEffect(() => {
    getJson("/api/schedule-items", scheduleItemsListResponseSchema)
      .then((r) => setItems([...r.items].sort((a, b) => a.start.localeCompare(b.start))))
      .catch(() => setItems("error"));
    getJson("/api/connections", connectionsListResponseSchema)
      .then((r) => setConnections(r.connections))
      .catch(() => setConnections([]));
  }, []);

  return (
    <div className="page">
      <div className="panel-hero">
        <h1>Schedule items</h1>
        <p>Everything captured from your connected chats.</p>
      </div>

      {items === "loading" && <p>Loading schedule items…</p>}
      {items === "error" && <p className="error-text">Couldn't load schedule items.</p>}

      {Array.isArray(items) &&
        (items.length === 0 ? (
          <p>Nothing captured yet. Tag your bot in a linked chat to add something.</p>
        ) : (
          items.map((item) => (
            <div
              className="panel"
              key={item.id}
              style={item.status === "cancelled" ? { opacity: 0.6 } : undefined}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <h3 style={{ margin: 0, textDecoration: item.status === "cancelled" ? "line-through" : "none" }}>
                  {item.title}
                </h3>
                <span className="mono" style={{ color: TYPE_COLOR[item.type], fontSize: "0.8rem" }}>
                  {TYPE_LABEL[item.type]}
                </span>
              </div>
              <p className="mono" style={{ textDecoration: item.status === "cancelled" ? "line-through" : "none" }}>
                {formatRange(item.start, item.end)}
              </p>
              {item.location && <p style={{ color: "var(--muted)" }}>{item.location}</p>}
              {item.status === "cancelled" && <p className="error-text">Cancelled</p>}
              <p style={{ color: "var(--muted)", fontSize: "0.9rem" }}>
                From {groupLabel(item, connections)} · {senderLabel(item, connections)}
              </p>
            </div>
          ))
        ))}
    </div>
  );
}
