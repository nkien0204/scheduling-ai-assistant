import { useState } from "react";
import { DEFAULT_TIME_ZONE, type ScheduleItem } from "@scheduling/shared";
import { dayNumber, dayNumberToDate, groupByDay, monthGridDays, zonedParts, type TimedItem } from "../../lib/scheduleMath";
import { TYPE_COLOR } from "../../lib/scheduleDisplay";
import { useNow } from "../../lib/useNow";

type Timed = ScheduleItem & TimedItem;

const WEEKDAY_LABEL = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTH_LABEL = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const MAX_PILLS_PER_DAY = 3;

const dayLabelFormatter = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", day: "numeric" });
const detailDayFormatter = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", weekday: "long", month: "short", day: "numeric" });
const detailTimeFormatter = new Intl.DateTimeFormat(undefined, { timeZone: DEFAULT_TIME_ZONE, hour: "2-digit", minute: "2-digit" });

export function MonthGrid({ items }: { items: ScheduleItem[] }) {
  const now = useNow(60_000);
  const todayParts = zonedParts(now, DEFAULT_TIME_ZONE);
  const todayDn = dayNumber(todayParts);

  const [viewed, setViewed] = useState({ year: todayParts.year, month: todayParts.month });
  const [selectedDn, setSelectedDn] = useState<number | null>(todayDn);

  const active: Timed[] = items
    .filter((item) => item.status !== "cancelled")
    .map((item) => ({ ...item, startMs: Date.parse(item.start), endMs: Date.parse(item.end) }));
  const byDay = groupByDay(active, DEFAULT_TIME_ZONE);

  const monthStartDn = dayNumber({ year: viewed.year, month: viewed.month, day: 1 });
  const monthEndExclusiveDn = dayNumber(
    viewed.month === 12 ? { year: viewed.year + 1, month: 1, day: 1 } : { year: viewed.year, month: viewed.month + 1, day: 1 },
  );
  const days = monthGridDays(viewed.year, viewed.month);

  function goToMonth(delta: number) {
    const total = viewed.year * 12 + (viewed.month - 1) + delta;
    setViewed({ year: Math.floor(total / 12), month: (total % 12) + 1 });
  }

  const selectedItems = selectedDn !== null ? (byDay.get(selectedDn) ?? []).sort((a, b) => a.startMs - b.startMs) : [];

  return (
    <section className="sec" aria-labelledby="month-grid-heading">
      <div className="sec-head">
        <h2 id="month-grid-heading">
          {MONTH_LABEL[viewed.month - 1]} {viewed.year}
        </h2>
        <p className="hint">Select a day to see its items</p>
      </div>
      <div className="panel">
        <div className="month-bar">
          <button type="button" onClick={() => goToMonth(-1)} aria-label="Previous month">
            ‹
          </button>
          <button type="button" onClick={() => goToMonth(1)} aria-label="Next month">
            ›
          </button>
        </div>

        <div className="month-grid">
          {WEEKDAY_LABEL.map((label) => (
            <div className="month-grid__heading" key={label}>
              {label}
            </div>
          ))}
          {days.map((dn) => {
            const outOfMonth = dn < monthStartDn || dn >= monthEndExclusiveDn;
            const dayItems = byDay.get(dn) ?? [];
            const isToday = dn === todayDn;
            const isSelected = dn === selectedDn;
            return (
              <button
                type="button"
                key={dn}
                disabled={outOfMonth}
                onClick={() => setSelectedDn(dn)}
                className={`month-day${outOfMonth ? " month-day--out" : ""}${isToday ? " month-day--today" : ""}${isSelected ? " month-day--selected" : ""}`}
                aria-pressed={isSelected}
                aria-label={`${detailDayFormatter.format(dayNumberToDate(dn))}, ${dayItems.length} item(s)`}
              >
                <span className="month-day__number mono">{dayLabelFormatter.format(dayNumberToDate(dn))}</span>
                {dayItems.slice(0, MAX_PILLS_PER_DAY).map((item) => (
                  <span key={item.id} className="month-day__pill" style={{ background: TYPE_COLOR[item.type] }}>
                    {item.title}
                  </span>
                ))}
                {dayItems.length > MAX_PILLS_PER_DAY && <span className="month-day__more">+{dayItems.length - MAX_PILLS_PER_DAY} more</span>}
              </button>
            );
          })}
        </div>

        <div className="month-detail">
          {selectedDn !== null && (
            <>
              <h3>{detailDayFormatter.format(dayNumberToDate(selectedDn))}</h3>
              {selectedItems.length === 0 ? (
                <p className="empty">Nothing on this day.</p>
              ) : (
                selectedItems.map((item) => (
                  <div className="month-detail__row" key={item.id}>
                    <span className="month-detail__dot" style={{ background: TYPE_COLOR[item.type] }} />
                    <div>
                      <div>{item.title}</div>
                      <div className="mono month-detail__time">
                        {detailTimeFormatter.format(item.startMs)}–{detailTimeFormatter.format(item.endMs)}
                        {item.location ? ` · ${item.location}` : ""}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
