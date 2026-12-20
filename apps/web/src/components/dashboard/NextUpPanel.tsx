import { DEFAULT_TIME_ZONE, type ScheduleItem } from "@scheduling/shared";
import {
  dayNumber,
  findNextUp,
  formatCountdown,
  startOfWeek,
  statsForRange,
  zonedMidnightMs,
  zonedParts,
  type TimedItem,
} from "../../lib/scheduleMath";
import { TYPE_COLOR, TYPE_LABEL } from "../../lib/scheduleDisplay";
import { useNow } from "../../lib/useNow";

type Timed = ScheduleItem & TimedItem;

const dayFormatter = new Intl.DateTimeFormat(undefined, {
  timeZone: DEFAULT_TIME_ZONE,
  weekday: "long",
  month: "short",
  day: "numeric",
});
const timeFormatter = new Intl.DateTimeFormat(undefined, {
  timeZone: DEFAULT_TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
});

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

export function NextUpPanel({ items }: { items: ScheduleItem[] }) {
  const now = useNow(1000);
  const active: Timed[] = items
    .filter((item) => item.status !== "cancelled")
    .map((item) => ({ ...item, startMs: Date.parse(item.start), endMs: Date.parse(item.end) }));

  const upNext = findNextUp(active, now);

  const todayDn = dayNumber(zonedParts(now, DEFAULT_TIME_ZONE));
  const weekStartDn = startOfWeek(todayDn);
  const weekStartMs = zonedMidnightMs(weekStartDn, DEFAULT_TIME_ZONE);
  const weekEndMs = zonedMidnightMs(weekStartDn + 7, DEFAULT_TIME_ZONE);
  const weekStats = statsForRange(active, weekStartMs, weekEndMs);

  const monthParts = zonedParts(now, DEFAULT_TIME_ZONE);
  const monthStartDn = dayNumber({ year: monthParts.year, month: monthParts.month, day: 1 });
  const nextMonth = monthParts.month === 12 ? { year: monthParts.year + 1, month: 1 } : { year: monthParts.year, month: monthParts.month + 1 };
  const nextMonthStartDn = dayNumber({ year: nextMonth.year, month: nextMonth.month, day: 1 });
  const monthStartMs = zonedMidnightMs(monthStartDn, DEFAULT_TIME_ZONE);
  const monthEndMs = zonedMidnightMs(nextMonthStartDn, DEFAULT_TIME_ZONE);
  const monthStats = statsForRange(active, monthStartMs, monthEndMs);

  return (
    <div className="panel-hero next-up">
      {!upNext ? (
        <div className="next-up__main">
          <p className="next-up__eyebrow">Nothing scheduled</p>
          <p className="next-up__title">Nothing upcoming</p>
          <p className="next-up__when">Items you capture from a chat will show up here.</p>
        </div>
      ) : (
        <NextUpMain current={upNext.current} next={upNext.next} now={now} todayDn={todayDn} />
      )}
      <div className="next-up__stats">
        <div className="next-up__stat">
          <b className="mono">{weekStats.count}</b>
          <span>items this week</span>
        </div>
        <div className="next-up__stat">
          <b className="mono">{Math.round(weekStats.hours * 10) / 10}</b>
          <span>hours this week</span>
        </div>
        <div className="next-up__stat">
          <b className="mono">{monthStats.count}</b>
          <span>items this month</span>
        </div>
        <div className="next-up__stat">
          <b className="mono">{Math.round(monthStats.hours * 10) / 10}</b>
          <span>hours this month</span>
        </div>
      </div>
    </div>
  );
}

function NextUpMain({ current, next, now, todayDn }: { current: Timed; next: Timed | null; now: number; todayDn: number }) {
  const live = now >= current.startMs;
  const countdown = formatCountdown(live ? current.endMs - now : current.startMs - now);
  const dn = dayNumber(zonedParts(current.startMs, DEFAULT_TIME_ZONE));
  const eyebrow = live ? "In progress" : dn === todayDn ? "Next up · today" : dn === todayDn + 1 ? "Next up · tomorrow" : "Next up";

  return (
    <div className="next-up__main">
      <p className="next-up__eyebrow">{eyebrow}</p>
      <p className="next-up__title">
        <span className="next-up__dot" style={{ background: TYPE_COLOR[current.type] }} />
        {current.title}
      </p>
      <p className="next-up__when mono">
        {dayFormatter.format(current.startMs)} · {timeFormatter.format(current.startMs)}–{timeFormatter.format(current.endMs)}
        {current.location ? ` · ${current.location}` : ""}
      </p>
      <div className="next-up__countdown">
        <div>
          <b className="mono">{countdown.days}</b>
          <span>days</span>
        </div>
        <div>
          <b className="mono">{pad(countdown.hours)}</b>
          <span>hours</span>
        </div>
        <div>
          <b className="mono">{pad(countdown.minutes)}</b>
          <span>min</span>
        </div>
        <div>
          <b className="mono">{pad(countdown.seconds)}</b>
          <span>sec</span>
        </div>
      </div>
      <p className="next-up__tag">{TYPE_LABEL[current.type]}</p>
      {next && (
        <p className="next-up__then">
          Then: <b>{next.title}</b> · {dayFormatter.format(next.startMs)} · {timeFormatter.format(next.startMs)}
        </p>
      )}
    </div>
  );
}
