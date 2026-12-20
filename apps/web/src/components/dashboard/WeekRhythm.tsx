import { useState } from "react";
import { DEFAULT_TIME_ZONE, type ScheduleItem } from "@scheduling/shared";
import {
  assignLanes,
  dayNumber,
  dayNumberToDate,
  findClashes,
  groupByDay,
  hourFraction,
  startOfWeek,
  weekdayIndex,
  zonedParts,
  type TimedItem,
} from "../../lib/scheduleMath";
import { TYPE_COLOR } from "../../lib/scheduleDisplay";
import { useNow } from "../../lib/useNow";

type Timed = ScheduleItem & TimedItem;

const AXIS_START_HOUR = 6;
const AXIS_END_HOUR = 22;
const AXIS_SPAN = AXIS_END_HOUR - AXIS_START_HOUR;

const WEEKDAY_LABEL = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const dateFormatter = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", month: "short", day: "numeric" });
const timeFormatter = new Intl.DateTimeFormat(undefined, { timeZone: DEFAULT_TIME_ZONE, hour: "2-digit", minute: "2-digit" });

function toPercent(hour: number): number {
  return Math.min(100, Math.max(0, ((hour - AXIS_START_HOUR) / AXIS_SPAN) * 100));
}

export function WeekRhythm({ items }: { items: ScheduleItem[] }) {
  const now = useNow(60_000);
  const [weekOffset, setWeekOffset] = useState<0 | 1>(0);

  const active: Timed[] = items
    .filter((item) => item.status !== "cancelled")
    .map((item) => ({ ...item, startMs: Date.parse(item.start), endMs: Date.parse(item.end) }));

  const todayDn = dayNumber(zonedParts(now, DEFAULT_TIME_ZONE));
  const weekStartDn = startOfWeek(todayDn) + weekOffset * 7;
  const byDay = groupByDay(active, DEFAULT_TIME_ZONE);

  const days = Array.from({ length: 7 }, (_, i) => weekStartDn + i);
  const totalItems = days.reduce((sum, dn) => sum + (byDay.get(dn)?.length ?? 0), 0);
  const eveningItems = days.reduce(
    (sum, dn) => sum + (byDay.get(dn) ?? []).filter((item) => hourFraction(zonedParts(item.startMs, DEFAULT_TIME_ZONE)) >= 17).length,
    0,
  );
  const freeDays = days.filter((dn) => !(byDay.get(dn) ?? []).length).length;

  return (
    <section className="sec" aria-labelledby="week-rhythm-heading">
      <div className="sec-head">
        <h2 id="week-rhythm-heading">Week rhythm</h2>
        <p className="hint">6:00–22:00 axis · blocks drawn to scale</p>
      </div>
      <div className="panel">
        <div className="week-bar">
          <div className="toggle" role="group" aria-label="Choose week">
            <button type="button" aria-pressed={weekOffset === 0} onClick={() => setWeekOffset(0)}>
              This week
            </button>
            <button type="button" aria-pressed={weekOffset === 1} onClick={() => setWeekOffset(1)}>
              Next week
            </button>
          </div>
          <p className="week-range mono">
            {dateFormatter.format(dayNumberToDate(weekStartDn))} – {dateFormatter.format(dayNumberToDate(weekStartDn + 6))}
          </p>
        </div>

        <div className="week-grid">
          <div />
          <div className="week-axis">
            {Array.from({ length: AXIS_SPAN / 2 + 1 }, (_, i) => AXIS_START_HOUR + i * 2).map((hour) => (
              <i key={hour} style={{ left: `${toPercent(hour)}%` }}>
                {hour}:00
              </i>
            ))}
          </div>
          {days.map((dn) => (
            <WeekDayRow key={dn} dn={dn} isToday={dn === todayDn} items={byDay.get(dn) ?? []} now={now} />
          ))}
        </div>

        <p className="week-summary">
          {totalItems ? (
            <>
              <b className="mono">
                {eveningItems}/{totalItems}
              </b>{" "}
              items {weekOffset ? "next week" : "this week"} start at 17:00 or later
            </>
          ) : (
            <>Nothing {weekOffset ? "next week" : "this week"}</>
          )}
          {freeDays > 0 && freeDays < 7 && <> · {freeDays} free day{freeDays === 1 ? "" : "s"}</>}
        </p>
      </div>
    </section>
  );
}

function WeekDayRow({ dn, isToday, items, now }: { dn: number; isToday: boolean; items: Timed[]; now: number }) {
  const sorted = [...items].sort((a, b) => a.startMs - b.startMs);
  const lanes = assignLanes(sorted);
  const laneCount = Math.max(1, ...Array.from(lanes.values(), (l) => l + 1));
  const clashedIds = findClashes(sorted);
  const hasClash = clashedIds.size > 0;

  const nowParts = isToday ? zonedParts(now, DEFAULT_TIME_ZONE) : null;
  const nowHour = nowParts ? hourFraction(nowParts) : null;

  return (
    <>
      <div className={`week-day-label${isToday ? " week-day-label--today" : ""}`}>
        {WEEKDAY_LABEL[weekdayIndex(dn)]}
        <small>{isToday ? "today" : dateFormatter.format(dayNumberToDate(dn))}</small>
      </div>
      <div className={`week-track${isToday ? " week-track--today" : ""}${hasClash ? " week-track--clash" : ""}`}>
        {sorted.length === 0 && <span className="week-track__free">Nothing planned</span>}
        {sorted.map((item) => {
          const startParts = zonedParts(item.startMs, DEFAULT_TIME_ZONE);
          const startHour = hourFraction(startParts);
          const durationHours = (item.endMs - item.startMs) / 3_600_000;
          const left = toPercent(startHour);
          const width = Math.max(2, toPercent(startHour + durationHours) - left);
          const lane = lanes.get(item.id) ?? 0;
          const clashed = clashedIds.has(item.id);
          const laneHeight = 100 / laneCount;
          return (
            <div
              key={item.id}
              className={`week-block${clashed ? " week-block--clash" : ""}`}
              style={{
                left: `${left}%`,
                width: `${width}%`,
                top: `${lane * laneHeight}%`,
                height: `${laneHeight}%`,
                background: TYPE_COLOR[item.type],
              }}
              title={`${item.title} · ${timeFormatter.format(item.startMs)}–${timeFormatter.format(item.endMs)}${clashed ? " · overlaps another item" : ""}`}
            >
              <b>{item.title}</b>
              <span>
                {timeFormatter.format(item.startMs)}–{timeFormatter.format(item.endMs)}
              </span>
            </div>
          );
        })}
        {isToday && nowHour !== null && <div className="week-now-line" style={{ left: `${toPercent(nowHour)}%` }} />}
      </div>
    </>
  );
}
