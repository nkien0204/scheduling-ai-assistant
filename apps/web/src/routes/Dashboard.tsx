import { useEffect, useState } from "react";
import { scheduleItemsListResponseSchema, type ScheduleItem } from "@scheduling/shared";
import { getJson } from "../lib/api";
import { NextUpPanel } from "../components/dashboard/NextUpPanel";
import { WeekRhythm } from "../components/dashboard/WeekRhythm";
import { MonthGrid } from "../components/dashboard/MonthGrid";

export function Dashboard() {
  const [items, setItems] = useState<ScheduleItem[] | "loading" | "error">("loading");

  useEffect(() => {
    getJson("/api/schedule-items", scheduleItemsListResponseSchema)
      .then((r) => setItems(r.items))
      .catch(() => setItems("error"));
  }, []);

  if (items === "loading") return <div className="page">Loading your schedule…</div>;
  if (items === "error") return <div className="page error-text">Couldn't load your schedule.</div>;

  return (
    <div className="page">
      <NextUpPanel items={items} />
      <WeekRhythm items={items} />
      <MonthGrid items={items} />
    </div>
  );
}
